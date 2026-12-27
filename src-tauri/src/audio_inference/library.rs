//! Audio artifacts use app-owned identifiers, never model-supplied filesystem paths.
use super::AudioRecord;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};
use tauri::{Emitter, Manager};
pub const MAX_BYTES: usize = 40 * 1024 * 1024;
pub(super) fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = crate::storage::root(app)?.join("generated-audio");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if super::is_reparse(&dir) {
        return Err("audio_path_redirected".into());
    }
    Ok(dir)
}
pub(super) fn segment(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 80
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
        && s != "."
        && s != ".."
}
pub(super) fn confined(root: &Path, id: &str) -> Result<PathBuf, String> {
    let parts = id.split('/').collect::<Vec<_>>();
    if parts.len() != 2
        || !parts.iter().all(|p| segment(p))
        || id.contains('\\')
        || Path::new(id)
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("audio_path".into());
    }
    let path = root.join(id);
    if super::is_reparse(&root.join(parts[0])) || super::is_reparse(&path) {
        return Err("audio_path_redirected".into());
    }
    let base = root.canonicalize().map_err(|e| e.to_string())?;
    let actual = path.canonicalize().map_err(|_| "audio_missing")?;
    if !actual.starts_with(&base)
        || !actual.is_file()
        || fs::metadata(&actual).map_err(|e| e.to_string())?.len() > MAX_BYTES as u64
    {
        return Err("audio_path".into());
    }
    Ok(actual)
}
pub(super) fn sniff(bytes: &[u8]) -> Result<(&'static str, &'static str), String> {
    if bytes.len() >= 44 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Ok(("audio/wav", "wav"));
    }
    if bytes.len() > 10
        && (bytes.starts_with(b"ID3") || (bytes[0] == 255 && bytes[1] & 0xe0 == 0xe0))
    {
        return Ok(("audio/mpeg", "mp3"));
    }
    if bytes.len() > 28 && bytes.starts_with(b"OggS") {
        return Ok(("audio/ogg", "ogg"));
    }
    if bytes.len() > 42 && bytes.starts_with(b"fLaC") {
        return Ok(("audio/flac", "flac"));
    }
    Err("audio_invalid_format".into())
}
pub(super) fn wav_duration(bytes: &[u8]) -> Option<f64> {
    if sniff(bytes).ok()?.1 != "wav" {
        return None;
    }
    let mut cursor = 12;
    let mut byte_rate = None;
    let mut data_len = None;
    while cursor + 8 <= bytes.len() {
        let tag = &bytes[cursor..cursor + 4];
        let len = u32::from_le_bytes(bytes[cursor + 4..cursor + 8].try_into().ok()?) as usize;
        let start = cursor + 8;
        let end = start.checked_add(len)?;
        if end > bytes.len() {
            return None;
        }
        if tag == b"fmt " && len >= 16 {
            byte_rate = Some(u32::from_le_bytes(
                bytes[start + 8..start + 12].try_into().ok()?,
            ));
        } else if tag == b"data" {
            data_len = Some(len);
        }
        cursor = end.checked_add(len % 2)?;
    }
    let rate = byte_rate?;
    let len = data_len?;
    (rate > 0 && len > 0).then_some(len as f64 / rate as f64)
}
pub(super) fn save(
    app: &tauri::AppHandle,
    chat: &str,
    model: &str,
    prompt: &str,
    bytes: &[u8],
    attribution: Option<String>,
    duration: Option<f64>,
) -> Result<AudioRecord, String> {
    if !segment(chat) || bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err("audio_size_or_chat".into());
    }
    let (mime, ext) = sniff(bytes)?;
    let root = root(app)?;
    let folder = root.join(chat);
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    if super::is_reparse(&folder)
        || folder.canonicalize().map_err(|e| e.to_string())?.parent()
            != Some(root.canonicalize().map_err(|e| e.to_string())?.as_path())
    {
        return Err("audio_path_redirected".into());
    }
    let time = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    static SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let id = format!(
        "audio-{:x}-{:x}",
        time.as_nanos(),
        SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );
    let relative = format!("{chat}/{id}.{ext}");
    let path = root.join(&relative);
    let record = AudioRecord {
        id,
        path: relative,
        mime_type: mime.into(),
        format: ext.to_uppercase(),
        bytes: bytes.len() as u64,
        model: model.into(),
        prompt: prompt.chars().take(2000).collect(),
        created_at: time.as_millis() as u64,
        attribution,
        duration,
    };
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    let mut created_meta = false;
    let result = (|| {
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
        let mut meta = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path.with_extension("audio.json"))
            .map_err(|e| e.to_string())?;
        created_meta = true;
        meta.write_all(&serde_json::to_vec(&record).map_err(|e| e.to_string())?)
            .and_then(|_| meta.sync_all())
            .map_err(|e| e.to_string())
    })();
    if let Err(e) = result {
        drop(file);
        let _ = fs::remove_file(&path);
        if created_meta {
            let _ = fs::remove_file(path.with_extension("audio.json"));
        }
        return Err(e);
    }
    let _ = app.emit("stored-audio-changed", ());
    Ok(record)
}
#[tauri::command]
pub fn list_stored_audio(
    app: tauri::AppHandle,
    chat_id: Option<String>,
) -> Result<Vec<AudioRecord>, String> {
    let root = root(&app)?;
    let mut rows = Vec::new();
    if chat_id.as_ref().is_some_and(|id| !segment(id)) {
        return Err("audio_chat".into());
    }
    for folder in fs::read_dir(&root).map_err(|e| e.to_string())?.flatten() {
        if chat_id
            .as_ref()
            .is_some_and(|id| folder.file_name().to_string_lossy() != id.as_str())
            || super::is_reparse(&folder.path())
            || !folder.file_type().is_ok_and(|f| f.is_dir())
        {
            continue;
        }
        for file in fs::read_dir(folder.path())
            .map_err(|e| e.to_string())?
            .flatten()
        {
            if rows.len() >= 2000 {
                return Ok(rows);
            }
            if !file.file_name().to_string_lossy().ends_with(".audio.json")
                || super::is_reparse(&file.path())
                || !file.metadata().is_ok_and(|m| m.len() < 16000)
            {
                continue;
            }
            let Ok(bytes) = fs::read(file.path()) else {
                continue;
            };
            let Ok(mut record) = serde_json::from_slice::<AudioRecord>(&bytes) else {
                continue;
            };
            // Sidecars carry metadata only; enforce actual folder and filename.
            let name = file
                .file_name()
                .to_string_lossy()
                .trim_end_matches(".audio.json")
                .to_owned();
            if !record.path.starts_with(&format!(
                "{}/{}.",
                folder.file_name().to_string_lossy(),
                name
            )) {
                continue;
            }
            if let Ok(path) = confined(&root, &record.path) {
                if let Ok(meta) = fs::metadata(path) {
                    record.bytes = meta.len();
                    rows.push(record);
                }
            }
        }
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r.created_at));
    Ok(rows)
}
#[tauri::command]
pub fn read_generated_audio(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let path = confined(&root(&app)?, &path)?;
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err("audio_size".into());
    }
    let (mime, _) = sniff(&bytes)?;
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}
#[tauri::command]
pub fn export_stored_audio_download(app: tauri::AppHandle, path: String) -> Result<String, String> {
    let source = confined(&root(&app)?, &path)?;
    let destination = app.path().download_dir().map_err(|e| e.to_string())?;
    let bytes = super::conversion::read_bounded_audio(&source, MAX_BYTES)?;
    let (_, ext) = sniff(&bytes)?;
    let name = crate::image_inference::library::write_unique(
        &destination,
        &format!(
            "CosmoCode-audio-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
        ),
        ext,
        &bytes,
    )?;
    Ok(destination.join(name).to_string_lossy().into_owned())
}
#[tauri::command]
pub async fn export_stored_audio_format(
    app: tauri::AppHandle,
    path: String,
    format: String,
) -> Result<String, String> {
    let source = confined(&root(&app)?, &path)?;
    let stage = crate::runtime_install::TempDir::new(&root(&app)?, ".audio-export-")?;
    let stop = tokio::sync::Notify::new();
    let bytes =
        super::conversion::convert_file_for_export(&source, &format, stage.path(), &stop).await?;
    let destination = app.path().download_dir().map_err(|e| e.to_string())?;
    let name = crate::image_inference::library::write_unique(
        &destination,
        &format!(
            "CosmoCode-audio-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
        ),
        &format,
        &bytes,
    )?;
    Ok(destination.join(name).to_string_lossy().into_owned())
}
#[tauri::command]
pub fn reveal_stored_audio(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let path = confined(&root(&app)?, &path)?;
    #[cfg(windows)]
    {
        let mut command = std::process::Command::new("explorer.exe");
        command.arg(format!("/select,{}", path.display()));
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
        command.spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(not(windows))]
    {
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_path(
                path.parent().ok_or("audio_path")?.to_string_lossy(),
                None::<&str>,
            )
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_active_and_unrecognized_payloads() {
        for b in [
            b"<html></html>".as_slice(),
            b"MZxxxxxxxxxxxxxxxxxxxx",
            b"ID3",
        ] {
            assert!(sniff(b).is_err());
        }
    }
    #[test]
    fn segments_deny_traversal() {
        for s in ["..", ".", "a/b", "a\\b", "C:", ""] {
            assert!(!segment(s));
        }
        assert!(segment("chat-123"));
    }
    #[test]
    fn sidecar_is_metadata() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-audio-path-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("chat")).unwrap();
        fs::write(root.join("chat/sample.wav"), b"fixture").unwrap();
        assert!(confined(&root, "chat/sample.wav").is_ok());
        for path in [
            "../secret",
            "chat/../sample.wav",
            "chat/absent.wav",
            "C:/secret",
            "chat\\sample.wav",
            "chat/sample.wav/extra",
        ] {
            assert!(confined(&root, path).is_err(), "{path}");
        }
        fs::remove_file(root.join("chat/sample.wav")).unwrap();
        assert!(confined(&root, "chat/sample.wav").is_err());
        fs::remove_dir(root.join("chat")).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
