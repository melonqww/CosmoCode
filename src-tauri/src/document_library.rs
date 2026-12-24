use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri_plugin_opener::OpenerExt;
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryUpload {
    id: String,
    name: String,
    size: u64,
    date: u64,
}
fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(crate::storage::root(app)?.join("library-uploads"))
}
fn folder(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id.len() > 40 || !id.chars().all(|c| c.is_ascii_digit()) {
        return Err("Invalid file ID".into());
    }
    let root = root(app)?.canonicalize().map_err(|e| e.to_string())?;
    let folder = root.join(id).canonicalize().map_err(|e| e.to_string())?;
    if folder.parent() != Some(root.as_path()) {
        return Err("Invalid file location".into());
    }
    Ok(folder)
}
#[tauri::command]
pub fn list_library_uploads(app: tauri::AppHandle) -> Result<Vec<LibraryUpload>, String> {
    let root = root(&app)?;
    if !root.exists() {
        return Ok(vec![]);
    }
    let mut files = vec![];
    for entry in fs::read_dir(root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let id = entry.file_name().to_string_lossy().to_string();
        let Ok(path) = folder(&app, &id) else {
            continue;
        };
        if let Ok(bytes) = fs::read(path.join("metadata.json")) {
            if let Ok(file) = serde_json::from_slice::<LibraryUpload>(&bytes) {
                if file.id == id {
                    files.push(file);
                }
            }
        }
    }
    files.sort_by_key(|f| std::cmp::Reverse(f.date));
    Ok(files)
}
#[tauri::command]
pub fn import_library_upload(
    app: tauri::AppHandle,
    name: String,
    data_url: String,
) -> Result<LibraryUpload, String> {
    const MAX: usize = 25 * 1024 * 1024;
    if data_url.len() > MAX * 4 / 3 + 2048 {
        return Err("File exceeds 25 MB".into());
    }
    let encoded = data_url.split_once(',').ok_or("Invalid attachment")?.1;
    let bytes = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
    if bytes.len() > MAX {
        return Err("File exceeds 25 MB".into());
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?;
    let name: String = name.chars().filter(|c| !c.is_control()).take(240).collect();
    if name.trim().is_empty() {
        return Err("Invalid file name".into());
    }
    let file = LibraryUpload {
        id: now.as_nanos().to_string(),
        name,
        size: bytes.len() as u64,
        date: now.as_millis() as u64,
    };
    let root = root(&app)?;
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let dir = root.join(&file.id);
    fs::create_dir(&dir).map_err(|e| e.to_string())?;
    let result = (|| {
        fs::write(dir.join("content"), bytes).map_err(|e| e.to_string())?;
        fs::write(
            dir.join("metadata.json"),
            serde_json::to_vec(&file).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(dir.join("content"));
        let _ = fs::remove_dir(&dir);
        return Err(error);
    }
    Ok(file)
}
#[tauri::command]
pub fn open_library_upload(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let folder = folder(&app, &id)?;
    let file: LibraryUpload =
        serde_json::from_slice(&fs::read(folder.join("metadata.json")).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let extension = std::path::Path::new(&file.name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("bin");
    if !extension.chars().all(|c| c.is_ascii_alphanumeric()) || extension.len() > 16 {
        return Err("Invalid extension".into());
    }
    let path = folder.join(format!("preview.{extension}"));
    fs::copy(folder.join("content"), &path).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn load_library_state(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let connection = state_connection(&app)?;
    let value = connection.query_row("SELECT value FROM state WHERE id=1", [], |row| {
        row.get::<_, String>(0)
    });
    match value {
        Ok(text) => serde_json::from_str(&text).map_err(|e| e.to_string()),
        Err(rusqlite::Error::QueryReturnedNoRows) => {
            Ok(serde_json::json!({"groups":{},"hidden":[],"uploadGroups":{}}))
        }
        Err(error) => Err(error.to_string()),
    }
}
fn state_connection(app: &tauri::AppHandle) -> Result<rusqlite::Connection, String> {
    let dir = root(app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let connection =
        rusqlite::Connection::open(dir.join("library-state.sqlite")).map_err(|e| e.to_string())?;
    connection
        .execute(
            "CREATE TABLE IF NOT EXISTS state(id INTEGER PRIMARY KEY,value TEXT NOT NULL)",
            [],
        )
        .map_err(|e| e.to_string())?;
    Ok(connection)
}
#[tauri::command]
pub fn save_library_state(app: tauri::AppHandle, state: serde_json::Value) -> Result<(), String> {
    if !state.is_object() {
        return Err("Invalid library state".into());
    }
    if let Some(groups) = state["groups"].as_object() {
        for group in groups.values() {
            if group["title"]
                .as_str()
                .is_some_and(|s| s.chars().count() > 100)
                || group["text"]
                    .as_str()
                    .is_some_and(|s| s.chars().count() > 350)
            {
                return Err(
                    "Title limit: 100 characters; description limit: 350 characters".into(),
                );
            }
        }
    }
    let text = serde_json::to_string(&state).map_err(|e| e.to_string())?;
    if text.len() > 4 * 1024 * 1024 {
        return Err("Library metadata is too large".into());
    }
    state_connection(&app)?.execute("INSERT INTO state(id,value) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET value=excluded.value",[text]).map_err(|e|e.to_string())?;
    Ok(())
}
#[tauri::command]
pub fn export_library_upload(
    app: tauri::AppHandle,
    id: String,
    destination: String,
) -> Result<(), String> {
    let source = folder(&app, &id)?.join("content");
    export_bytes(&destination, &fs::read(source).map_err(|e| e.to_string())?)
}
#[tauri::command]
pub fn export_library_attachment(data_url: String, destination: String) -> Result<(), String> {
    if data_url.len() > 25 * 1024 * 1024 * 4 / 3 + 2048 {
        return Err("File exceeds 25 MB".into());
    }
    let encoded = data_url.split_once(',').ok_or("Invalid attachment")?.1;
    let bytes = STANDARD.decode(encoded).map_err(|e| e.to_string())?;
    if bytes.len() > 25 * 1024 * 1024 {
        return Err("File exceeds 25 MB".into());
    }
    export_bytes(&destination, &bytes)
}
fn export_bytes(destination: &str, bytes: &[u8]) -> Result<(), String> {
    let path = std::path::Path::new(destination);
    if !path.is_absolute() || !path.parent().is_some_and(|p| p.is_dir()) || path.is_dir() {
        return Err("Invalid destination".into());
    }
    fs::write(path, bytes).map_err(|e| e.to_string())
}
#[tauri::command]
pub fn delete_library_upload(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let dir = folder(&app, &id)?;
    fs::remove_dir_all(dir).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveSource {
    name: String,
    upload_id: Option<String>,
    document_id: Option<String>,
    history_ref: Option<ArchiveHistoryRef>,
    data_url: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ArchiveHistoryRef {
    chat_id: String,
    message_id: String,
    attachment_index: usize,
}
#[tauri::command]
pub async fn export_library_archive(
    app: tauri::AppHandle,
    files: Vec<ArchiveSource>,
    destination: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_archive(&app, files, &destination))
        .await
        .map_err(|e| e.to_string())?
}
fn write_archive(
    app: &tauri::AppHandle,
    files: Vec<ArchiveSource>,
    destination: &str,
) -> Result<(), String> {
    use std::io::{Read, Seek, Write};
    if files.is_empty() || files.len() > 65535 {
        return Err("Archive must contain 1–65535 files".into());
    }
    let target = std::path::Path::new(destination);
    if !target.is_absolute()
        || target
            .extension()
            .and_then(|x| x.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref()
            != Some("zip")
    {
        return Err("Choose a .zip filename".into());
    }
    let parent = target
        .parent()
        .ok_or("Invalid destination")?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let managed = crate::storage::root(app)?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if parent.starts_with(&managed) {
        return Err("Save archive outside the internal application storage".into());
    }
    let target = parent.join(target.file_name().ok_or("Invalid archive name")?);
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let temporary = parent.join(format!(".cosmocode-archive-{nonce}.tmp"));
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|e| e.to_string())?;
    let result = (|| -> Result<(), String> {
        let mut central = vec![];
        let mut names = std::collections::HashSet::new();
        let mut total = 0u64;
        let table: [u32; 256] = std::array::from_fn(|index| {
            let mut crc = index as u32;
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    0xedb88320 ^ (crc >> 1)
                } else {
                    crc >> 1
                };
            }
            crc
        });
        for source in files {
            let leaf = source.name.rsplit(['\\', '/']).next().unwrap_or("file");
            let cleaned: String = leaf
                .chars()
                .filter(|c| !c.is_control() && !"<>:\"/\\|?*".contains(*c))
                .take(240)
                .collect();
            let base = if cleaned.trim_matches('.').trim().is_empty() {
                "file".to_owned()
            } else {
                cleaned
            };
            let mut name = base.clone();
            let mut duplicate = 1;
            while !names.insert(name.to_lowercase()) {
                duplicate += 1;
                let path = std::path::Path::new(&base);
                let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("file");
                name = match path.extension().and_then(|s| s.to_str()) {
                    Some(ext) => format!("{stem} ({duplicate}).{ext}"),
                    None => format!("{base} ({duplicate})"),
                };
            }
            let mut input: Box<dyn Read> = if let Some(id) = source.upload_id {
                Box::new(
                    fs::File::open(folder(app, &id)?.join("content")).map_err(|e| e.to_string())?,
                )
            } else if let Some(id) = source.document_id {
                Box::new(
                    fs::File::open(crate::documents::resolve(app, &id)?.0)
                        .map_err(|e| e.to_string())?,
                )
            } else {
                let data = if let Some(reference) = source.history_ref {
                    crate::history::library_attachment(
                        app,
                        &reference.chat_id,
                        &reference.message_id,
                        reference.attachment_index,
                    )?
                    .1
                } else {
                    source.data_url.ok_or("File data unavailable")?
                };
                if data.len() > 25 * 1024 * 1024 * 4 / 3 + 2048 {
                    return Err("File exceeds 25 MB".into());
                }
                let bytes = STANDARD
                    .decode(data.split_once(',').ok_or("Invalid file data")?.1)
                    .map_err(|e| e.to_string())?;
                Box::new(std::io::Cursor::new(bytes))
            };
            let offset = output.stream_position().map_err(|e| e.to_string())? as u32;
            // ZIP STORE + UTF-8 + data descriptor: files are streamed without a second RAM copy.
            zip_u32(&mut output, 0x04034b50)?;
            zip_u16(&mut output, 20)?;
            zip_u16(&mut output, 0x0808)?;
            zip_u16(&mut output, 0)?;
            zip_u16(&mut output, 0)?;
            zip_u16(&mut output, 33)?;
            for _ in 0..3 {
                zip_u32(&mut output, 0)?;
            }
            zip_u16(&mut output, name.len() as u16)?;
            zip_u16(&mut output, 0)?;
            output
                .write_all(name.as_bytes())
                .map_err(|e| e.to_string())?;
            let mut buffer = [0u8; 65536];
            let mut crc = 0xffffffffu32;
            let mut size = 0u32;
            loop {
                let read = input.read(&mut buffer).map_err(|e| e.to_string())?;
                if read == 0 {
                    break;
                }
                size = size.checked_add(read as u32).ok_or("File is too large")?;
                total += read as u64;
                if size > 25 * 1024 * 1024 || total > 2 * 1024 * 1024 * 1024 {
                    return Err("Archive size limit exceeded".into());
                }
                for byte in &buffer[..read] {
                    crc = table[((crc ^ (*byte as u32)) & 255) as usize] ^ (crc >> 8);
                }
                output
                    .write_all(&buffer[..read])
                    .map_err(|e| e.to_string())?;
            }
            crc ^= 0xffffffff;
            zip_u32(&mut output, 0x08074b50)?;
            zip_u32(&mut output, crc)?;
            zip_u32(&mut output, size)?;
            zip_u32(&mut output, size)?;
            central.push((name, offset, crc, size));
        }
        let start = output.stream_position().map_err(|e| e.to_string())? as u32;
        for (name, offset, crc, size) in &central {
            zip_u32(&mut output, 0x02014b50)?;
            zip_u16(&mut output, 20)?;
            zip_u16(&mut output, 20)?;
            zip_u16(&mut output, 0x0808)?;
            zip_u16(&mut output, 0)?;
            zip_u16(&mut output, 0)?;
            zip_u16(&mut output, 33)?;
            zip_u32(&mut output, *crc)?;
            zip_u32(&mut output, *size)?;
            zip_u32(&mut output, *size)?;
            zip_u16(&mut output, name.len() as u16)?;
            for _ in 0..4 {
                zip_u16(&mut output, 0)?;
            }
            zip_u32(&mut output, 0)?;
            zip_u32(&mut output, *offset)?;
            output
                .write_all(name.as_bytes())
                .map_err(|e| e.to_string())?;
        }
        let end = output.stream_position().map_err(|e| e.to_string())? as u32;
        zip_u32(&mut output, 0x06054b50)?;
        zip_u16(&mut output, 0)?;
        zip_u16(&mut output, 0)?;
        zip_u16(&mut output, central.len() as u16)?;
        zip_u16(&mut output, central.len() as u16)?;
        zip_u32(&mut output, end - start)?;
        zip_u32(&mut output, start)?;
        zip_u16(&mut output, 0)?;
        output.sync_all().map_err(|e| e.to_string())?;
        Ok(())
    })();
    drop(output);
    if let Err(error) = result {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    if let Err(error) = fs::rename(&temporary, &target) {
        let _ = fs::remove_file(&temporary);
        return Err(error.to_string());
    }
    Ok(())
}
fn zip_u16(output: &mut fs::File, value: u16) -> Result<(), String> {
    use std::io::Write;
    output
        .write_all(&value.to_le_bytes())
        .map_err(|e| e.to_string())
}
fn zip_u32(output: &mut fs::File, value: u32) -> Result<(), String> {
    use std::io::Write;
    output
        .write_all(&value.to_le_bytes())
        .map_err(|e| e.to_string())
}

// Read-only source for the built-in image editor; retain the existing upload identity.
pub(crate) fn image_upload_path(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    let dir = folder(app, id)?;
    let path = dir
        .join("content")
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if path.parent() != Some(dir.as_path())
        || fs::metadata(&path).map_err(|e| e.to_string())?.len() > 40 * 1024 * 1024
    {
        return Err("Invalid image upload location or size".into());
    }
    Ok(path)
}

pub(crate) fn scoped_upload_metadata(
    app: &tauri::AppHandle,
    id: &str,
) -> Result<serde_json::Value, String> {
    if id.is_empty() || id.len() > 40 || !id.chars().all(|v| v.is_ascii_digit()) {
        return Err("Material not found.".into());
    }
    let raw_dir = root(app)?.join(id);
    if fs::symlink_metadata(&raw_dir)
        .map(|meta| !meta.is_dir() || crate::agent_file_scope::is_reparse(&meta))
        .unwrap_or(true)
    {
        return Err("Material not found.".into());
    }
    let dir = folder(app, id)?;
    let meta = dir.join("metadata.json");
    let content = dir.join("content");
    for path in [&meta, &content] {
        let info = fs::symlink_metadata(path).map_err(|_| "Material not found.")?;
        if !info.is_file()
            || crate::agent_file_scope::is_reparse(&info)
            || path.canonicalize().ok().as_ref().and_then(|p| p.parent()) != Some(dir.as_path())
        {
            return Err("Material not found.".into());
        }
    }
    if fs::metadata(&meta)
        .map_err(|_| "Material not found.")?
        .len()
        > 16 * 1024
    {
        return Err("Material not found.".into());
    }
    let data: LibraryUpload =
        serde_json::from_slice(&fs::read(meta).map_err(|_| "Material not found.")?)
            .map_err(|_| "Material not found.")?;
    if data.id != id
        || data.size > 25 * 1024 * 1024
        || fs::metadata(&content)
            .map_err(|_| "Material not found.")?
            .len()
            != data.size
    {
        return Err("Material not found.".into());
    }
    serde_json::to_value(data).map_err(|e| e.to_string())
}
pub(crate) fn scoped_upload_content(
    app: &tauri::AppHandle,
    id: &str,
) -> Result<(String, Vec<u8>), String> {
    use std::io::Read;
    let item = scoped_upload_metadata(app, id)?;
    let path = folder(app, id)?.join("content");
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| "Material not found.")?
        .take(25 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Material not found.")?;
    if bytes.len() as u64 != item["size"].as_u64().unwrap_or(u64::MAX) {
        return Err("Material not found.".into());
    }
    Ok((
        item["name"].as_str().unwrap_or("file.txt").to_owned(),
        bytes,
    ))
}
pub(crate) fn scoped_upload_ids(app: &tauri::AppHandle) -> Result<Vec<String>, String> {
    let directory = root(app)?;
    if !directory.is_dir() {
        return Ok(vec![]);
    }
    let mut ids = fs::read_dir(directory)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter_map(|entry| {
            let key = entry.file_name().to_string_lossy().into_owned();
            (!key.is_empty() && key.len() <= 40 && key.chars().all(|c| c.is_ascii_digit()))
                .then_some(key)
        })
        .take(2001)
        .collect::<Vec<_>>();
    ids.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| b.cmp(a)));
    Ok(ids)
}
