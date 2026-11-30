#[path = "personal_note_tools.rs"]
pub mod agent;
#[path = "note_file_blocks.rs"]
pub mod file_blocks;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri_plugin_opener::OpenerExt;
fn valid_id(id: &str) -> Result<(), String> {
    if id.len() != 36 || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return Err("Invalid note ID".into());
    }
    Ok(())
}
fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let root = crate::storage::root(app)?;
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    Ok(root)
}
fn database(app: &tauri::AppHandle) -> Result<Connection, String> {
    let db = Connection::open(crate::storage::database(app, "personal-notes.sqlite3")?)
        .map_err(|e| e.to_string())?;
    db.busy_timeout(std::time::Duration::from_secs(10))
        .map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, body TEXT NOT NULL, summary TEXT NOT NULL); CREATE TABLE IF NOT EXISTS folders(id TEXT PRIMARY KEY, name TEXT NOT NULL);").map_err(|e|e.to_string())?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS note_file_blocks(id TEXT PRIMARY KEY,note_id TEXT NOT NULL,position INTEGER NOT NULL,metadata TEXT NOT NULL); CREATE INDEX IF NOT EXISTS note_file_blocks_note_position ON note_file_blocks(note_id,position);").map_err(|e|e.to_string())?;
    let has_staged = db
        .prepare("PRAGMA table_info(note_file_blocks)")
        .map_err(|e| e.to_string())?
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?
        .iter()
        .any(|name| name == "staged");
    if !has_staged {
        db.execute(
            "ALTER TABLE note_file_blocks ADD COLUMN staged INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|e| e.to_string())?;
    }
    let has_parent = db
        .prepare("PRAGMA table_info(folders)")
        .map_err(|e| e.to_string())?
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?
        .iter()
        .any(|name| name == "parent_id");
    if !has_parent {
        db.execute("ALTER TABLE folders ADD COLUMN parent_id TEXT", [])
            .map_err(|e| e.to_string())?;
    }
    let has_pin = db
        .prepare("PRAGMA table_info(folders)")
        .map_err(|e| e.to_string())?
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?
        .iter()
        .any(|name| name == "pinned");
    if !has_pin {
        db.execute(
            "ALTER TABLE folders ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0",
            [],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(db)
}
fn get(db: &Connection, id: &str) -> Result<Value, String> {
    valid_id(id)?;
    let text: String = db
        .query_row("SELECT body FROM notes WHERE id=?1", [id], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}
fn write(db: &Connection, note: &Value) -> Result<(), String> {
    let mut summary = note.clone();
    summary
        .as_object_mut()
        .ok_or("Invalid note")?
        .remove("html");
    db.execute("INSERT INTO notes(id,body,summary) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET body=excluded.body,summary=excluded.summary",params![note["id"].as_str().ok_or("Invalid ID")?,note.to_string(),summary.to_string()]).map_err(|e|e.to_string())?;
    Ok(())
}
fn attachment_path(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    valid_id(id)?;
    let data_root = root(app)?.canonicalize().map_err(|e| e.to_string())?;
    let base = data_root.join("personal-note-files");
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let base = base.canonicalize().map_err(|e| e.to_string())?;
    if base.parent() != Some(data_root.as_path()) {
        return Err("Invalid attachment storage".into());
    }
    let path = base.join(id);
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    if path.parent() != Some(base.as_path()) {
        return Err("Invalid attachment location".into());
    }
    Ok(path.join("attachment"))
}
fn existing_attachment(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    let note = get(&database(app)?, id)?;
    let ext = note["attachment"]["extension"]
        .as_str()
        .ok_or("No attachment")?;
    if ext.len() > 12 || !ext.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("Invalid extension".into());
    }
    let raw = attachment_path(app, id)?.with_extension(ext);
    let path = raw.canonicalize().map_err(|e| e.to_string())?;
    if path.parent() != raw.parent() {
        return Err("Invalid attachment location".into());
    }
    Ok(path)
}
#[tauri::command]
pub fn list_personal_notes(app: tauri::AppHandle) -> Result<Value, String> {
    let db = database(&app)?;
    let mut statement = db
        .prepare("SELECT summary FROM notes ORDER BY json_extract(summary,'$.updatedAt') DESC")
        .map_err(|e| e.to_string())?;
    let notes = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .map(|r| {
            r.map_err(|e| e.to_string())
                .and_then(|s| serde_json::from_str::<Value>(&s).map_err(|e| e.to_string()))
        })
        .collect::<Result<Vec<_>, _>>()?;
    let mut statement = db
        .prepare("SELECT id,name,parent_id,pinned FROM folders ORDER BY name COLLATE NOCASE")
        .map_err(|e| e.to_string())?;
    let folders = statement
        .query_map([], |row| {
            Ok(json!({"id":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,"parentId":row.get::<_,Option<String>>(2)?,"pinned":row.get::<_,bool>(3)?}))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(json!({"notes":notes,"folders":folders}))
}
#[tauri::command]
pub fn personal_note_details(app: tauri::AppHandle, id: String) -> Result<Value, String> {
    get(&database(&app)?, &id)
}
#[tauri::command]
pub fn save_personal_note(
    app: tauri::AppHandle,
    mut note: Value,
    attachment: Option<Value>,
) -> Result<Value, String> {
    let id = note["id"].as_str().ok_or("Invalid ID")?.to_owned();
    valid_id(&id)?;
    if !note.is_object()
        || note["html"].as_str().unwrap_or("").len() > 1024 * 1024
        || note["title"].as_str().unwrap_or("").len() > 800
    {
        return Err("Note is too large".into());
    }
    for key in ["sourceChatId", "sourceMessageId", "sourceChatTitle"] {
        if note[key].as_str().unwrap_or("").len() > 2000 {
            return Err("Invalid source".into());
        }
    }
    let db = database(&app)?;
    if let Some(folder) = note["folderId"].as_str() {
        valid_id(folder)?;
        db.query_row("SELECT id FROM folders WHERE id=?1", [folder], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?;
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
    let old = get(&db, &id).ok();
    let block_count: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM note_file_blocks WHERE note_id=?1 AND staged=0",
            [&id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    note["fileBlockCount"] = json!(block_count);
    if old.is_some() && attachment.is_some() {
        return Err("Attachment already saved".into());
    }
    note["createdAt"] = old
        .as_ref()
        .map(|v| v["createdAt"].clone())
        .unwrap_or(json!(now));
    note["updatedAt"] = json!(now);
    note["pinned"] = json!(old
        .as_ref()
        .and_then(|v| v["pinned"].as_bool())
        .unwrap_or(false));
    note["attachment"] = old
        .as_ref()
        .map(|v| v["attachment"].clone())
        .unwrap_or(Value::Null);
    if let Some(old) = old.as_ref() {
        for key in ["sourceChatId", "sourceMessageId", "sourceChatTitle"] {
            note[key] = old[key].clone();
        }
    }
    let mut copied = None;
    if let Some(input) = attachment {
        let (bytes, name, ext) = attachment_bytes(&app, input)?;
        let path = attachment_path(&app, &id)?.with_extension(&ext);
        let tmp = path.with_extension("tmp");
        let size = bytes.len();
        if path.exists() || tmp.exists() {
            return Err("Attachment location is occupied".into());
        }
        {
            use std::io::Write;
            let mut file = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp)
                .map_err(|e| e.to_string())?;
            file.write_all(&bytes).map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
        }
        fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
        note["attachment"] = json!({"name":name,"size":size,"extension":ext});
        copied = Some(path);
    }
    if let Err(error) = write(&db, &note) {
        if let Some(path) = copied {
            let _ = fs::remove_file(path);
        }
        return Err(error);
    }
    Ok(note)
}
#[tauri::command]
pub fn delete_personal_note(app: tauri::AppHandle, id: String) -> Result<(), String> {
    valid_id(&id)?;
    let db = database(&app)?;
    let file = existing_attachment(&app, &id).ok();
    let block_files = file_blocks::files_for_note(&app, &db, &id)?;
    let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM note_file_blocks WHERE note_id=?1", [&id])
        .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM notes WHERE id=?1", [&id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    for path in block_files {
        if path.exists() {
            fs::remove_file(&path).map_err(|e| e.to_string())?;
        }
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir(parent);
        }
    }
    if let Some(path) = file {
        fs::remove_file(&path).map_err(|e| e.to_string())?;
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir(parent);
        }
    }
    Ok(())
}
#[tauri::command]
pub fn save_note_folder(
    app: tauri::AppHandle,
    id: String,
    name: String,
    parent_id: Option<String>,
) -> Result<(), String> {
    valid_id(&id)?;
    let name = name.trim();
    if name.is_empty() || name.len() > 256 {
        return Err("Invalid folder name".into());
    }
    let db = database(&app)?;
    if let Some(parent) = &parent_id {
        valid_id(parent)?;
        let cycle:bool=db.query_row("WITH RECURSIVE children(id) AS (SELECT ?1 UNION SELECT f.id FROM folders f JOIN children c ON f.parent_id=c.id) SELECT EXISTS(SELECT 1 FROM children WHERE id=?2)",params![id,parent],|r|r.get(0)).map_err(|e|e.to_string())?;
        if cycle {
            return Err("Invalid folder parent".into());
        }
        db.query_row("SELECT id FROM folders WHERE id=?1", [parent], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?;
    }
    db.execute("INSERT INTO folders(id,name,parent_id) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id",params![id,name,parent_id]).map_err(|e|e.to_string())?;
    Ok(())
}
#[tauri::command]
pub fn delete_note_folder(app: tauri::AppHandle, id: String) -> Result<(), String> {
    valid_id(&id)?;
    let mut db = database(&app)?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    tx.execute("UPDATE notes SET body=json_set(body,'$.folderId',NULL),summary=json_set(summary,'$.folderId',NULL) WHERE json_extract(body,'$.folderId')=?1",[&id]).map_err(|e|e.to_string())?;
    tx.execute("UPDATE folders SET parent_id=(SELECT parent_id FROM folders WHERE id=?1) WHERE parent_id=?1",[&id]).map_err(|e|e.to_string())?;
    tx.execute("DELETE FROM folders WHERE id=?1", [id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}
#[tauri::command]
pub fn open_personal_note_attachment(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let path = existing_attachment(&app, &id)?;
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
    if ![
        "pdf", "docx", "pptx", "txt", "md", "csv", "tsv", "png", "jpg", "jpeg", "gif", "webp",
        "bmp", "xlsx",
    ]
    .contains(&ext)
    {
        return Err("Save a copy to open this file".into());
    }
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub fn export_personal_note_attachment(
    app: tauri::AppHandle,
    id: String,
    destination: String,
) -> Result<(), String> {
    let source = existing_attachment(&app, &id)?;
    let destination = PathBuf::from(destination);
    let parent = destination
        .parent()
        .ok_or("Invalid destination")?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if parent.starts_with(root(&app)?.canonicalize().map_err(|e| e.to_string())?) {
        return Err("Choose a folder outside application data".into());
    }
    if destination.exists()
        && destination
            .symlink_metadata()
            .map_err(|e| e.to_string())?
            .file_type()
            .is_symlink()
    {
        return Err("Invalid destination".into());
    }
    fs::copy(source, destination).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn search_personal_notes(
    app: tauri::AppHandle,
    query: String,
) -> Result<Vec<String>, String> {
    let query = query.trim().to_lowercase();
    if query.len() > 800 {
        return Err("Search is too long".into());
    }
    if query.is_empty() {
        return Ok(vec![]);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let db = database(&app)?;
        let mut statement = db
            .prepare("SELECT id,body FROM notes")
            .map_err(|e| e.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        let mut found = Vec::new();
        for row in rows {
            let (id, body) = row.map_err(|e| e.to_string())?;
            let note: Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
            let html = note["html"].as_str().unwrap_or("");
            let mut text = String::with_capacity(html.len());
            let mut tag = false;
            for ch in html.chars() {
                if ch == '<' {
                    tag = true;
                } else if ch == '>' {
                    tag = false;
                } else if !tag {
                    text.push(ch);
                }
            }
            let text = text
                .replace("&nbsp;", " ")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">");
            let combined = format!(
                "{} {} {} {}",
                note["title"].as_str().unwrap_or(""),
                text,
                note["attachment"]["name"].as_str().unwrap_or(""),
                note["sourceChatTitle"].as_str().unwrap_or("")
            )
            .to_lowercase();
            if combined.contains(&query) {
                found.push(id);
            }
        }
        let mut blocks = db
            .prepare("SELECT note_id,metadata FROM note_file_blocks WHERE staged=0")
            .map_err(|e| e.to_string())?;
        let rows = blocks
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        let mut seen: std::collections::HashSet<String> = found.iter().cloned().collect();
        for row in rows {
            let (id, metadata) = row.map_err(|e| e.to_string())?;
            if seen.contains(&id) {
                continue;
            }
            let block: Value = serde_json::from_str(&metadata).map_err(|e| e.to_string())?;
            if block["name"]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .contains(&query)
            {
                seen.insert(id.clone());
                found.push(id);
            }
        }
        Ok(found)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn set_personal_note_pinned(
    app: tauri::AppHandle,
    id: String,
    pinned: bool,
) -> Result<(), String> {
    valid_id(&id)?;
    let db = database(&app)?;
    let count=db.execute("UPDATE notes SET body=json_set(body,'$.pinned',json(?2)),summary=json_set(summary,'$.pinned',json(?2)) WHERE id=?1",params![id,if pinned {"true"}else{"false"}]).map_err(|e|e.to_string())?;
    if count == 0 {
        return Err("Note not found".into());
    }
    Ok(())
}
#[tauri::command]
pub fn set_note_folder_pinned(
    app: tauri::AppHandle,
    id: String,
    pinned: bool,
) -> Result<(), String> {
    valid_id(&id)?;
    let db = database(&app)?;
    let count = db
        .execute(
            "UPDATE folders SET pinned=?2 WHERE id=?1",
            params![id, pinned],
        )
        .map_err(|e| e.to_string())?;
    if count == 0 {
        return Err("Folder not found".into());
    }
    Ok(())
}

fn attachment_bytes(
    app: &tauri::AppHandle,
    input: Value,
) -> Result<(Vec<u8>, String, String), String> {
    let (bytes, name, ext) = if let Some(document) = input["documentId"].as_str() {
        let (path, manifest) = crate::documents::resolve(app, document)?;
        if fs::metadata(&path).map_err(|e| e.to_string())?.len() > 25 * 1024 * 1024 {
            return Err("File exceeds 25 MB".into());
        }
        let ext = manifest["format"]
            .as_str()
            .ok_or("Invalid document")?
            .to_owned();
        (
            fs::read(path).map_err(|e| e.to_string())?,
            manifest["name"].as_str().unwrap_or("Document").to_owned(),
            ext,
        )
    } else {
        let name = input["name"].as_str().ok_or("Invalid file")?.to_owned();
        let ext = std::path::Path::new(&name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("txt")
            .to_ascii_lowercase();
        let data = input["dataUrl"].as_str().ok_or("Missing file data")?;
        if data.len() > 36 * 1024 * 1024 {
            return Err("File exceeds 25 MB".into());
        }
        let (header, data) = data.split_once(',').ok_or("Invalid file data")?;
        if !header.starts_with("data:") || !header.ends_with(";base64") {
            return Err("Invalid file data".into());
        }
        (STANDARD.decode(data).map_err(|e| e.to_string())?, name, ext)
    };
    if bytes.len() > 25 * 1024 * 1024 || name.len() > 1000 {
        return Err("File exceeds 25 MB".into());
    }
    if ![
        "pdf",
        "docx",
        "pptx",
        "txt",
        "md",
        "csv",
        "tsv",
        "json",
        "xml",
        "yaml",
        "yml",
        "log",
        "png",
        "jpg",
        "jpeg",
        "gif",
        "webp",
        "bmp",
        "svg",
        "py",
        "js",
        "ts",
        "tsx",
        "jsx",
        "css",
        "html",
        "rs",
        "go",
        "java",
        "c",
        "cpp",
        "h",
        "sql",
        "toml",
        "ini",
        "xlsx",
        "markdown",
        "jsonl",
        "mjs",
        "cjs",
        "scss",
        "less",
        "htm",
        "sh",
        "bash",
        "zsh",
        "bat",
        "cmd",
        "ps1",
        "cc",
        "cxx",
        "hpp",
        "cs",
        "rb",
        "php",
        "swift",
        "kt",
        "kts",
        "cfg",
        "conf",
        "env",
        "properties",
        "vue",
        "svelte",
        "r",
        "tex",
        "rst",
        "ipynb",
    ]
    .contains(&ext.as_str())
    {
        return Err("Unsupported attachment".into());
    }

    Ok((bytes, name, ext))
}
