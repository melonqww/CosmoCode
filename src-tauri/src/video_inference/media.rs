//! Bounded native validation and app-owned artifact storage (no remote URLs).
use super::{folder, plain, segment};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};
use tauri::{Emitter, Manager};
pub const MAX_BYTES: usize = 128 * 1024 * 1024;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    pub path: String,
    pub mime_type: String,
    pub format: String,
    pub bytes: u64,
    pub model: String,
    pub prompt: String,
    pub created_at: u64,
    pub generation_ms: u64,
    #[serde(default)]
    pub timing_identity: String,
    #[serde(default)]
    pub settings: serde_json::Value,
    pub duration: Option<f64>,
    #[serde(default)]
    pub confirmed_cost_usd: Option<f64>,
}
#[derive(Default)]
struct Probe {
    video: bool,
    audio: bool,
    width: u32,
    height: u32,
    media: bool,
    duration: Option<f64>,
    webm_duration_units: Option<f64>,
    webm_scale_ns: Option<u64>,
}
fn boxes(b: &[u8], depth: u8, p: &mut Probe) -> Result<(), String> {
    if depth > 8 {
        return Err("video_container".into());
    }
    let mut i = 0;
    let mut count = 0;
    while i < b.len() {
        count += 1;
        if count > 100_000 || b.len() - i < 8 {
            return Err("video_container".into());
        }
        let len = u32::from_be_bytes(b[i..i + 4].try_into().unwrap()) as usize;
        let kind = &b[i + 4..i + 8];
        let (size, head) = if len == 1 {
            if b.len() - i < 16 {
                return Err("video_container".into());
            }
            (
                usize::try_from(u64::from_be_bytes(b[i + 8..i + 16].try_into().unwrap()))
                    .map_err(|_| "video_container")?,
                16,
            )
        } else if len == 0 {
            (b.len() - i, 8)
        } else {
            (len, 8)
        };
        if size < head || size > b.len() - i {
            return Err("video_container".into());
        }
        let body = &b[i + head..i + size];
        match kind {
            b"moov" | b"trak" | b"mdia" => boxes(body, depth + 1, p)?,
            b"mdat" if depth == 0 && body.len() > 8 => p.media = true,
            b"hdlr" if depth >= 3 && body.len() >= 12 && &body[8..12] == b"vide" => p.video = true,
            b"tkhd" if depth == 2 && body.len() >= 84 => {
                let w =
                    u32::from_be_bytes(body[body.len() - 8..body.len() - 4].try_into().unwrap())
                        >> 16;
                let h = u32::from_be_bytes(body[body.len() - 4..].try_into().unwrap()) >> 16;
                p.width = p.width.max(w);
                p.height = p.height.max(h);
            }
            b"mvhd" if depth == 1 && body.len() >= 20 => {
                let (scale, dur) = if body[0] == 0 {
                    (
                        u32::from_be_bytes(body[12..16].try_into().unwrap()),
                        u32::from_be_bytes(body[16..20].try_into().unwrap()) as u64,
                    )
                } else if body[0] == 1 && body.len() >= 32 {
                    (
                        u32::from_be_bytes(body[20..24].try_into().unwrap()),
                        u64::from_be_bytes(body[24..32].try_into().unwrap()),
                    )
                } else {
                    (0, 0)
                };
                if scale > 0 {
                    p.duration = Some(dur as f64 / scale as f64)
                }
            }
            _ => {}
        }
        i += size;
    }
    Ok(())
}
fn vint(b: &[u8], id: bool) -> Option<(u64, usize, bool)> {
    let first = *b.first()?;
    let n = first.leading_zeros() as usize + 1;
    if n > 8 || n > b.len() || id && n > 4 {
        return None;
    }
    let mut v = (if id {
        first
    } else {
        first & ((1u16 << (8 - n)) - 1) as u8
    }) as u64;
    for x in &b[1..n] {
        v = (v << 8) | *x as u64
    }
    let unknown = !id && v == ((1u64 << (7 * n)) - 1);
    Some((v, n, unknown))
}
fn ebml(b: &[u8], depth: u8, parent: u64, p: &mut Probe, count: &mut usize) -> Result<(), String> {
    if depth > 6 {
        return Err("video_container".into());
    }
    let mut i = 0;
    while i < b.len() {
        *count += 1;
        if *count > 100_000 {
            return Err("video_container".into());
        }
        let (id, n, _) = vint(&b[i..], true).ok_or("video_container")?;
        i += n;
        let (length, n, unknown) = vint(&b[i..], false).ok_or("video_container")?;
        i += n;
        let length = if unknown && id == 0x18538067 {
            b.len() - i
        } else if unknown {
            return Err("video_container".into());
        } else {
            usize::try_from(length).map_err(|_| "video_container")?
        };
        if length > b.len() - i {
            return Err("video_container".into());
        }
        let body = &b[i..i + length];
        match id {
            0x18538067 | 0x1549a966 | 0x1654ae6b | 0xae | 0xe0 | 0x1f43b675 | 0xa0 => {
                ebml(body, depth + 1, id, p, count)?
            }
            0x2ad7b1 if parent == 0x1549a966 && !body.is_empty() && body.len() <= 8 => {
                p.webm_scale_ns = Some(body.iter().fold(0u64, |n, b| (n << 8) | *b as u64));
            }
            0x4489 if parent == 0x1549a966 => {
                p.webm_duration_units = match body.len() {
                    4 => Some(f32::from_be_bytes(body.try_into().unwrap()) as f64),
                    8 => Some(f64::from_be_bytes(body.try_into().unwrap())),
                    _ => None,
                };
            }
            0xb0 if parent == 0xe0 && !body.is_empty() && body.len() <= 4 => {
                p.width = p
                    .width
                    .max(body.iter().fold(0u32, |n, b| (n << 8) | *b as u32));
            }
            0xba if parent == 0xe0 && !body.is_empty() && body.len() <= 4 => {
                p.height = p
                    .height
                    .max(body.iter().fold(0u32, |n, b| (n << 8) | *b as u32));
            }
            0x83 if parent == 0xae && body == [1] => p.video = true,
            0x83 if parent == 0xae && body == [2] => p.audio = true,
            0xa3 | 0xa1 if matches!(parent, 0x1f43b675 | 0xa0) && body.len() > 5 => p.media = true,
            _ => {}
        }
        i += length;
    }
    Ok(())
}
pub(crate) fn webm_audio_only(b: &[u8]) -> bool {
    let mut p = Probe::default();
    b.len() >= 32
        && b.len() <= MAX_BYTES
        && b.starts_with(&[0x1a, 0x45, 0xdf, 0xa3])
        && ebml(b, 0, 0, &mut p, &mut 0).is_ok()
        && p.audio
        && !p.video
        && p.media
}
pub(crate) fn video_dimensions(b: &[u8]) -> Option<(u32, u32)> {
    let mut p = Probe::default();
    if b.get(4..8) == Some(b"ftyp") {
        boxes(b, 0, &mut p).ok()?;
    } else if b.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        ebml(b, 0, 0, &mut p, &mut 0).ok()?;
    } else {
        return None;
    }
    if p.video && p.width > 0 && p.height > 0 {
        Some((p.width, p.height))
    } else {
        None
    }
}
pub fn validate(b: &[u8]) -> Result<(&'static str, &'static str, Option<f64>), String> {
    if b.len() < 32 || b.len() > MAX_BYTES {
        return Err("video_size".into());
    }
    let mut p = Probe::default();
    let (mime, ext) = if b.get(4..8) == Some(b"ftyp") {
        boxes(b, 0, &mut p)?;
        ("video/mp4", "mp4")
    } else if b.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) {
        ebml(b, 0, 0, &mut p, &mut 0)?;
        p.duration = p
            .webm_duration_units
            .map(|d| d * p.webm_scale_ns.unwrap_or(1_000_000) as f64 / 1e9);
        ("video/webm", "webm")
    } else {
        return Err("video_container".into());
    };
    if !p.video
        || !p.media
        || p.duration
            .is_some_and(|v| !v.is_finite() || v <= 0. || v > 120.)
    {
        return Err("video_container".into());
    }
    Ok((mime, ext, p.duration))
}
fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    folder(&crate::storage::root(app)?, "generated-video")
}
fn resolve(root: &Path, raw: &str) -> Result<PathBuf, String> {
    let (chat, file) = raw.split_once('/').ok_or("video_path")?;
    let (stem, ext) = file.rsplit_once('.').ok_or("video_path")?;
    if !segment(chat) || !segment(stem) || !matches!(ext, "mp4" | "webm") {
        return Err("video_path".into());
    }
    let dir = root.join(chat);
    let path = dir.join(file);
    if !plain(&dir)
        || !plain(&path)
        || !path.is_file()
        || dir.canonicalize().map_err(|_| "video_path")?.parent()
            != Some(root.canonicalize().map_err(|_| "video_path")?.as_path())
        || path.canonicalize().map_err(|_| "video_path")?.parent()
            != Some(dir.canonicalize().map_err(|_| "video_path")?.as_path())
    {
        return Err("video_path".into());
    }
    Ok(path)
}
pub fn read_bounded(path: &Path) -> Result<Vec<u8>, String> {
    if !plain(path) || !fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() <= MAX_BYTES as u64)
    {
        return Err("video_size".into());
    }
    let mut b = vec![];
    fs::File::open(path)
        .map_err(|_| "video_path")?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut b)
        .map_err(|_| "video_path")?;
    validate(&b)?;
    Ok(b)
}
// Artifact scope, timing and sample bytes are explicit so a recovered receipt cannot silently substitute another request.
#[allow(clippy::too_many_arguments)]
pub fn save(
    app: &tauri::AppHandle,
    chat: &str,
    model: &str,
    prompt: &str,
    bytes: &[u8],
    generation_ms: u64,
    timing_identity: String,
    settings: serde_json::Value,
    confirmed_cost_usd: Option<f64>,
    stable_id: Option<&str>,
) -> Result<Record, String> {
    let (mime, ext, duration) = validate(bytes)?;
    let dir = folder(&root(app)?, chat)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let id = format!(
        "video-{:x}-{:x}",
        now.as_nanos(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    );
    let id = stable_id.map(|s| format!("video-job-{s}")).unwrap_or(id);
    if !segment(&id) {
        return Err("video_path".into());
    }
    let name = format!("{id}.{ext}");
    let record = Record {
        id: id.clone(),
        path: format!("{chat}/{name}"),
        mime_type: mime.into(),
        format: ext.into(),
        bytes: bytes.len() as u64,
        model: model.into(),
        prompt: prompt.chars().take(4000).collect(),
        created_at: now.as_millis() as u64,
        generation_ms,
        timing_identity,
        settings,
        duration,
        confirmed_cost_usd,
    };
    let path = dir.join(name);
    let meta = dir.join(format!("{id}.json"));
    if stable_id.is_some() && meta.is_file() && plain(&meta) {
        if let Ok(old) =
            serde_json::from_slice::<Record>(&fs::read(&meta).map_err(|_| "video_save")?)
        {
            if old.id == id
                && old.path == record.path
                && old.model == model
                && old.bytes == bytes.len() as u64
                && read_bounded(&path)? == bytes
            {
                return Ok(old);
            }
        }
        return Err("video_save".into());
    }

    // Publish complete, synced files by atomic rename. A crash after data publication
    // can reconstruct metadata from the same immutable provider response.
    fn publish(path: &Path, bytes: &[u8]) -> Result<(), String> {
        let nonce = SEQ.fetch_add(1, Ordering::Relaxed);
        let temp = path.with_extension(format!("partial-{}-{nonce}", std::process::id()));
        let result = (|| {
            let mut f = fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&temp)
                .map_err(|_| "video_save")?;
            f.write_all(bytes)
                .and_then(|_| f.sync_all())
                .map_err(|_| "video_save")?;
            drop(f);
            fs::rename(&temp, path).map_err(|_| "video_save")
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temp);
        }
        result.map_err(str::to_owned)
    }
    if stable_id.is_some() && path.exists() {
        if read_bounded(&path)? != bytes {
            return Err("video_save".into());
        }
    } else {
        publish(&path, bytes)?;
    }
    publish(
        &meta,
        &serde_json::to_vec(&record).map_err(|_| "video_save")?,
    )?;
    let _ = app.emit("stored-video-changed", ());
    Ok(record)
}
pub fn list(app: &tauri::AppHandle, chat: Option<&str>) -> Result<Vec<Record>, String> {
    let root = root(app)?;
    if chat.is_some_and(|s| !segment(s)) {
        return Err("video_path".into());
    }
    let mut rows = vec![];
    for dir in fs::read_dir(&root).map_err(|_| "video_path")?.flatten() {
        if !plain(&dir.path())
            || !dir.file_type().is_ok_and(|f| f.is_dir())
            || chat.is_some_and(|s| dir.file_name() != s)
        {
            continue;
        }
        for meta in fs::read_dir(dir.path())
            .map_err(|_| "video_path")?
            .flatten()
        {
            if rows.len() >= 2000 {
                break;
            }
            if !plain(&meta.path())
                || !meta
                    .metadata()
                    .is_ok_and(|m| m.is_file() && m.len() < 32000)
                || meta.path().extension().is_none_or(|x| x != "json")
            {
                continue;
            }
            let Ok(b) = fs::read(meta.path()) else {
                continue;
            };
            let Ok(record) = serde_json::from_slice::<Record>(&b) else {
                continue;
            };
            if record.path.split('/').next() != dir.file_name().to_str()
                || meta.path().file_stem() != Some(std::ffi::OsStr::new(&record.id))
            {
                continue;
            }
            if let Ok(path) = resolve(&root, &record.path) {
                if fs::metadata(path)
                    .is_ok_and(|m| m.len() == record.bytes && m.len() <= MAX_BYTES as u64)
                {
                    rows.push(record)
                }
            }
        }
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r.created_at));
    Ok(rows)
}
// Resolve a saved artifact by its scoped metadata. The UI never supplies an OS path.
fn reveal_record_path(root: &Path, owner: &str, id: &str) -> Result<PathBuf, String> {
    if !segment(owner) || !segment(id) {
        return Err("video_path".into());
    }
    let dir = root.join(owner);
    if !plain(&dir)
        || dir.canonicalize().map_err(|_| "video_path")?.parent()
            != Some(root.canonicalize().map_err(|_| "video_path")?.as_path())
    {
        return Err("video_path".into());
    }
    let meta = dir.join(format!("{id}.json"));
    if !plain(&meta) || !fs::metadata(&meta).is_ok_and(|m| m.is_file() && m.len() < 32000) {
        return Err("video_path".into());
    }
    let mut raw = Vec::new();
    fs::File::open(&meta)
        .map_err(|_| "video_path")?
        .take(32000)
        .read_to_end(&mut raw)
        .map_err(|_| "video_path")?;
    if raw.len() >= 32000 {
        return Err("video_path".into());
    }
    let record: Record = serde_json::from_slice(&raw).map_err(|_| "video_path")?;
    let (ext, mime) = match record.format.as_str() {
        "mp4" => ("mp4", "video/mp4"),
        "webm" => ("webm", "video/webm"),
        _ => return Err("video_path".into()),
    };
    if record.id != id || record.path != format!("{owner}/{id}.{ext}") || record.mime_type != mime {
        return Err("video_path".into());
    }
    let resolved = resolve(root, &record.path)?
        .canonicalize()
        .map_err(|_| "video_path")?;
    if resolved
        .parent()
        .and_then(Path::file_name)
        .and_then(|s| s.to_str())
        != Some(owner)
        || resolved.file_name().and_then(|s| s.to_str()) != Some(format!("{id}.{ext}").as_str())
        || !fs::metadata(&resolved).is_ok_and(|m| {
            m.is_file() && m.len() == record.bytes && m.len() > 0 && m.len() <= MAX_BYTES as u64
        })
    {
        return Err("video_path".into());
    }
    Ok(resolved)
}

pub fn reveal(
    app: &tauri::AppHandle,
    owner: &str,
    id: &str,
    viewing_chat: Option<&str>,
) -> Result<(), String> {
    if viewing_chat.is_some_and(|chat| {
        !segment(chat)
            || !crate::storage_materials::belongs_to_chat(app, chat, &format!("{owner}/{id}"))
    }) {
        return Err("video_scope".into());
    }
    let path = reveal_record_path(&root(app)?, owner, id)?;
    let path = crate::storage::shell_path(&path)?;
    #[cfg(windows)]
    {
        // SHOpenFolderAndSelectItems can block the Tauri command indefinitely
        // on Windows. Use the same fixed Explorer executable as storage_open;
        // /select, plus a strictly validated, quoted file selects the item.
        use std::os::windows::process::CommandExt;
        let windows = std::env::var_os("SystemRoot").ok_or("video_reveal")?;
        let path = path.to_str().ok_or("video_reveal")?;
        if path.contains('"') {
            return Err("video_reveal".into());
        }
        std::process::Command::new(PathBuf::from(windows).join("explorer.exe"))
            .raw_arg(format!("/select,\"{path}\""))
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|_| "video_reveal")?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        tauri_plugin_opener::reveal_item_in_dir(path).map_err(|_| "video_reveal".into())
    }
}

pub fn read(app: &tauri::AppHandle, path: &str) -> Result<String, String> {
    let bytes = read_bounded(&resolve(&root(app)?, path)?)?;
    let (mime, _, _) = validate(&bytes)?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}
pub fn export(app: &tauri::AppHandle, path: &str) -> Result<String, String> {
    let b = read_bounded(&resolve(&root(app)?, path)?)?;
    let (_, ext, _) = validate(&b)?;
    let dir = app.path().download_dir().map_err(|_| "video_export")?;
    crate::image_inference::library::write_unique(&dir, "CosmoCode-video", ext, &b)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn atom(n: &[u8; 4], b: &[u8]) -> Vec<u8> {
        [(b.len() as u32 + 8).to_be_bytes().as_slice(), n, b].concat()
    }
    #[test]
    fn reveal_saved_record_refuses_forged_ids_and_metadata() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-video-reveal-{}-{}",
            std::process::id(),
            super::super::journal::now()
        ));
        let dir = root.join("chat-a");
        fs::create_dir_all(&dir).unwrap();
        let id = "video-real";
        let file = dir.join("video-real.webm");
        let meta = dir.join("video-real.json");
        fs::write(&file, [1u8; 64]).unwrap();
        let mut record = Record {
            id: id.into(),
            path: "chat-a/video-real.webm".into(),
            mime_type: "video/webm".into(),
            format: "webm".into(),
            bytes: 64,
            model: "fixture".into(),
            prompt: "silent abstract".into(),
            created_at: 1,
            generation_ms: 2,
            timing_identity: String::new(),
            settings: serde_json::Value::Null,
            duration: Some(0.5),
            confirmed_cost_usd: None,
        };
        let write = |r: &Record| fs::write(&meta, serde_json::to_vec(r).unwrap()).unwrap();
        write(&record);
        assert_eq!(
            reveal_record_path(&root, "chat-a", id).unwrap(),
            file.canonicalize().unwrap()
        );
        for (owner, id) in [
            ("chat-b", id),
            ("../chat-a", id),
            ("chat-a", "../video-real"),
            ("chat-a", "C:\\Windows"),
            ("chat-a", "video-missing"),
            ("chat-a", "video-real.webm"),
            ("chat-a", "VIDEO-REAL"),
        ] {
            assert!(reveal_record_path(&root, owner, id).is_err());
        }
        record.path = "chat-b/video-real.webm".into();
        write(&record);
        assert!(reveal_record_path(&root, "chat-a", id).is_err());
        record.path = "chat-a/video-real.webm".into();
        record.bytes = 65;
        write(&record);
        assert!(reveal_record_path(&root, "chat-a", id).is_err());
        record.bytes = 64;
        record.mime_type = "application/octet-stream".into();
        write(&record);
        assert!(reveal_record_path(&root, "chat-a", id).is_err());
        record.mime_type = "video/webm".into();
        write(&record);
        fs::remove_file(&file).unwrap();
        assert!(reveal_record_path(&root, "chat-a", id).is_err());
        fs::remove_file(&meta).unwrap();
        fs::remove_dir(&dir).unwrap();
        fs::remove_dir(&root).unwrap();
    }
    #[test]
    fn rejects_fake_video() {
        assert!(validate(b"\0\0\0\x20ftypisomabcdefghijklmnopqrstuv").is_err());
        let h = atom(b"hdlr", &[0, 0, 0, 0, 0, 0, 0, 0, b'v', b'i', b'd', b'e']);
        let mut clip = atom(b"ftyp", b"isom0000");
        clip.extend(atom(b"moov", &atom(b"trak", &atom(b"mdia", &h))));
        clip.extend(atom(b"mdat", b"some samples"));
        assert!(validate(&clip).is_ok());
        assert!(validate(&clip[..clip.len() - 1]).is_err());
    }
}
