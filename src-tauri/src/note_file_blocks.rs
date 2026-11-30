// Persistent note file blocks and atomic commits from the note editor.
use super::{attachment_bytes, attachment_path, database, get, root, valid_id};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri_plugin_opener::OpenerExt;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteFileBlock {
    pub id: String,
    pub note_id: String,
    pub name: String,
    pub extension: String,
    pub size: u64,
    pub width: u32,
    pub height: u32,
    pub position: i64,
    pub created_at: u64,
    #[serde(default = "default_placement")]
    pub placement: String,
    #[serde(default = "default_alignment")]
    pub alignment: String,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub left: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default = "default_preset")]
    pub preset: String,
}
fn dimensions(width: u32, height: u32) -> Result<(), String> {
    if !(80..=4096).contains(&width) || !(48..=4096).contains(&height) {
        return Err("Invalid file block dimensions".into());
    }
    Ok(())
}
fn read(db: &Connection, note_id: &str, id: &str) -> Result<NoteFileBlock, String> {
    valid_id(note_id)?;
    valid_id(id)?;
    let body: String = db
        .query_row(
            "SELECT metadata FROM note_file_blocks WHERE note_id=?1 AND id=?2",
            params![note_id, id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&body).map_err(|e| e.to_string())
}
fn file_path(app: &tauri::AppHandle, block: &NoteFileBlock) -> Result<PathBuf, String> {
    if block.extension.len() > 12 || !block.extension.bytes().all(|ch| ch.is_ascii_alphanumeric()) {
        return Err("Invalid file extension".into());
    }
    let raw = attachment_path(app, &block.id)?.with_extension(&block.extension);
    let path = raw.canonicalize().map_err(|e| e.to_string())?;
    if path.parent() != raw.parent() {
        return Err("Invalid file location".into());
    }
    Ok(path)
}
fn touch(db: &Connection, note_id: &str) -> Result<(), String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
    db.execute("UPDATE notes SET body=json_set(body,'$.fileBlockCount',(SELECT COUNT(*) FROM note_file_blocks WHERE note_id=?1 AND staged=0),'$.updatedAt',?2),summary=json_set(summary,'$.fileBlockCount',(SELECT COUNT(*) FROM note_file_blocks WHERE note_id=?1),'$.updatedAt',?2) WHERE id=?1",params![note_id,now as i64]).map_err(|e|e.to_string())?;
    Ok(())
}
#[tauri::command]
pub fn list_note_file_blocks(
    app: tauri::AppHandle,
    note_id: String,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<Value, String> {
    valid_id(&note_id)?;
    let db = database(&app)?;
    get(&db, &note_id)?;
    let offset = offset.unwrap_or(0);
    let limit = limit.unwrap_or(100).clamp(1, 200);
    let mut statement=db.prepare("SELECT metadata FROM note_file_blocks WHERE note_id=?1 AND staged=0 ORDER BY position,id LIMIT ?2 OFFSET ?3").map_err(|e|e.to_string())?;
    let mut blocks = statement
        .query_map(params![note_id, limit + 1, offset], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?
        .map(|r| {
            r.map_err(|e| e.to_string()).and_then(|body| {
                serde_json::from_str::<NoteFileBlock>(&body).map_err(|e| e.to_string())
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let has_more = blocks.len() > limit as usize;
    blocks.truncate(limit as usize);
    Ok(json!({"blocks":blocks,"hasMore":has_more}))
}
#[tauri::command]
pub async fn add_note_file_block(
    app: tauri::AppHandle,
    note_id: String,
    id: String,
    attachment: Value,
    width: u32,
    height: u32,
    staged: Option<bool>,
) -> Result<NoteFileBlock, String> {
    tauri::async_runtime::spawn_blocking(move || {
        valid_id(&note_id)?;
        valid_id(&id)?;
        dimensions(width, height)?;
        let mut db = database(&app)?;
        let staged=staged.unwrap_or(false);
        if !staged{get(&db, &note_id)?;}
        // Reuse the existing 25 MB limit and supported-file checks.
        let (bytes, name, extension) = attachment_bytes(&app, attachment)?;
        let path = attachment_path(&app, &id)?.with_extension(&extension);
        let tmp = path.with_extension("tmp");
        if path.exists() || tmp.exists() {
            return Err("File block already exists".into());
        }
        let mut owned_tmp = false;
        let mut owned_file = false;
        let result = (|| {
            use std::io::Write;
            let mut output = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp)
                .map_err(|e| e.to_string())?;
            owned_tmp = true;
            output.write_all(&bytes).map_err(|e| e.to_string())?;
            output.sync_all().map_err(|e| e.to_string())?;
            drop(output);
            fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
            owned_tmp = false;
            owned_file = true;
            let tx = db.transaction().map_err(|e| e.to_string())?;
            if !staged{get(&tx, &note_id)?;}
            let position: i64 = tx
                .query_row(
                    "SELECT COALESCE(MAX(position),-1)+1 FROM note_file_blocks WHERE note_id=?1",
                    [&note_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let block = NoteFileBlock {
                id: id.clone(),
                note_id: note_id.clone(),
                name,
                extension,
                size: bytes.len() as u64,
                width,
                height,
                position,
                placement:"footer".into(),alignment:"left".into(),x: None,
                left: None,y:None,preset:default_preset(),
                created_at: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|e| e.to_string())?
                    .as_millis() as u64,
            };
            tx.execute(
                "INSERT INTO note_file_blocks(id,note_id,position,metadata,staged) VALUES(?1,?2,?3,?4,?5)",
                params![
                    id,
                    note_id,
                    position,
                    serde_json::to_string(&block).map_err(|e| e.to_string())?,staged
                ],
            )
            .map_err(|e| e.to_string())?;
            if !staged{touch(&tx, &note_id)?;}
            tx.commit().map_err(|e| e.to_string())?;
            Ok(block)
        })();
        if result.is_err() {
            if owned_tmp {
                let _ = fs::remove_file(tmp);
            }
            if owned_file {
                let _ = fs::remove_file(path);
            }
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn update_note_file_block(
    app: tauri::AppHandle,
    note_id: String,
    id: String,
    width: u32,
    height: u32,
    position: i64,
) -> Result<NoteFileBlock, String> {
    dimensions(width, height)?;
    if position < 0 {
        return Err("Invalid file block position".into());
    }
    let mut db = database(&app)?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    let mut block = read(&tx, &note_id, &id)?;
    block.width = width;
    block.height = height;
    block.position = position;
    tx.execute(
        "UPDATE note_file_blocks SET position=?3,metadata=?4 WHERE note_id=?1 AND id=?2",
        params![
            note_id,
            id,
            position,
            serde_json::to_string(&block).map_err(|e| e.to_string())?
        ],
    )
    .map_err(|e| e.to_string())?;
    touch(&tx, &note_id)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(block)
}
#[tauri::command]
pub fn remove_note_file_block(
    app: tauri::AppHandle,
    note_id: String,
    id: String,
) -> Result<(), String> {
    let mut db = database(&app)?;
    let block = read(&db, &note_id, &id)?;
    let staged: bool = db
        .query_row(
            "SELECT staged FROM note_file_blocks WHERE note_id=?1 AND id=?2",
            params![note_id, id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let path = file_path(&app, &block)?;
    let trash = path.with_extension("removing");
    if trash.exists() {
        return Err("File block removal already in progress".into());
    }
    fs::rename(&path, &trash).map_err(|e| e.to_string())?;
    let result = (|| {
        let tx = db.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM note_file_blocks WHERE note_id=?1 AND id=?2",
            params![note_id, id],
        )
        .map_err(|e| e.to_string())?;
        if !staged {
            touch(&tx, &note_id)?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok::<(), String>(())
    })();
    if let Err(reason) = result {
        fs::rename(&trash, &path).map_err(|e| format!("{reason}; restoring file failed: {e}"))?;
        return Err(reason);
    }
    fs::remove_file(&trash).map_err(|e| e.to_string())?;
    if let Some(parent) = path.parent() {
        let _ = fs::remove_dir(parent);
    }
    Ok(())
}
#[tauri::command]
pub fn open_note_file_block(
    app: tauri::AppHandle,
    note_id: String,
    id: String,
) -> Result<(), String> {
    let block = read(&database(&app)?, &note_id, &id)?;
    if ![
        "pdf", "docx", "pptx", "txt", "md", "csv", "tsv", "png", "jpg", "jpeg", "gif", "webp",
        "bmp", "xlsx",
    ]
    .contains(&block.extension.as_str())
    {
        return Err("Save a copy to open this file".into());
    }
    let path = file_path(&app, &block)?;
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub fn export_note_file_block(
    app: tauri::AppHandle,
    note_id: String,
    id: String,
    destination: String,
) -> Result<(), String> {
    let block = read(&database(&app)?, &note_id, &id)?;
    let source = file_path(&app, &block)?;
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
pub(super) fn files_for_note(
    app: &tauri::AppHandle,
    db: &Connection,
    note_id: &str,
) -> Result<Vec<PathBuf>, String> {
    let mut statement = db
        .prepare("SELECT metadata FROM note_file_blocks WHERE note_id=?1")
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([note_id], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    for row in rows {
        let block: NoteFileBlock =
            serde_json::from_str(&row.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        match file_path(app, &block) {
            Ok(path) => files.push(path),
            Err(reason) => {
                let raw = attachment_path(app, &block.id)?.with_extension(&block.extension);
                if raw.exists() {
                    return Err(reason);
                }
            }
        }
    }
    Ok(files)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileBlockLayout {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub position: i64,
    pub placement: String,
    pub alignment: String,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub left: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default = "default_preset")]
    pub preset: String,
}
#[tauri::command]
pub fn commit_note_file_blocks(
    app: tauri::AppHandle,
    mut note: Value,
    layouts: Vec<FileBlockLayout>,
    removed: Vec<String>,
) -> Result<Value, String> {
    let id = note["id"].as_str().ok_or("Invalid note ID")?.to_owned();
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
    let mut db = database(&app)?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    if let Some(folder) = note["folderId"].as_str() {
        valid_id(folder)?;
        tx.query_row("SELECT id FROM folders WHERE id=?1", [folder], |r| {
            r.get::<_, String>(0)
        })
        .map_err(|e| e.to_string())?;
    }
    let old = get(&tx, &id).ok();
    let mut seen = std::collections::HashSet::new();
    for layout in layouts {
        if !seen.insert(layout.id.clone()) {
            return Err("Duplicate file block".into());
        }
        dimensions(layout.width, layout.height)?;
        if layout.position < 0
            || !["inline", "footer"].contains(&layout.placement.as_str())
            || !["left", "center", "right"].contains(&layout.alignment.as_str())
        {
            return Err("Invalid file block layout".into());
        }
        let mut block = read(&tx, &id, &layout.id)?;
        block.width = layout.width;
        block.height = layout.height;
        block.position = layout.position;
        block.placement = layout.placement;
        block.alignment = layout.alignment;
        if layout
            .x
            .is_some_and(|v| !v.is_finite() || !(0.0..=1.0).contains(&v))
            || layout
                .y
                .is_some_and(|v| !v.is_finite() || !(0.0..=1_000_000.0).contains(&v))
            || !["row", "square", "rectangle"].contains(&layout.preset.as_str())
        {
            return Err("Invalid file position or preset".into());
        }
        if layout
            .left
            .is_some_and(|v| !v.is_finite() || !(0.0..=1_000_000.0).contains(&v))
        {
            return Err("Invalid horizontal file position".into());
        }
        block.left = layout.left;
        block.x = layout.x;
        block.y = layout.y;
        block.preset = layout.preset;
        tx.execute("UPDATE note_file_blocks SET staged=0,position=?3,metadata=?4 WHERE note_id=?1 AND id=?2",params![id,block.id,block.position,serde_json::to_string(&block).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
    }
    let mut deleted_files = Vec::new();
    for block_id in removed {
        if seen.contains(&block_id) {
            return Err("Conflicting file block changes".into());
        }
        let block = read(&tx, &id, &block_id)?;
        if let Ok(path) = file_path(&app, &block) {
            deleted_files.push(path);
        }
        tx.execute(
            "DELETE FROM note_file_blocks WHERE note_id=?1 AND id=?2",
            params![id, block_id],
        )
        .map_err(|e| e.to_string())?;
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_millis() as u64;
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
    if let Some(old) = old {
        for key in ["sourceChatId", "sourceMessageId", "sourceChatTitle"] {
            note[key] = old[key].clone();
        }
    }
    let count: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM note_file_blocks WHERE note_id=?1 AND staged=0",
            [&id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    note["fileBlockCount"] = json!(count);
    super::write(&tx, &note)?;
    tx.commit().map_err(|e| e.to_string())?;
    // The saved note is committed even if the OS temporarily locks an old file.
    for path in deleted_files {
        let _ = fs::remove_file(&path);
        if let Some(parent) = path.parent() {
            let _ = fs::remove_dir(parent);
        }
    }
    Ok(note)
}
fn default_placement() -> String {
    "footer".into()
}
fn default_alignment() -> String {
    "left".into()
}

fn default_preset() -> String {
    "rectangle".into()
}

#[tauri::command]
pub async fn read_note_file_image(
    app: tauri::AppHandle,
    note_id: String,
    id: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        use std::io::Read;
        let db = database(&app)?;
        get(&db, &note_id)?;
        let block = read(&db, &note_id, &id)?;
        let mime = match block.extension.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "bmp" => "image/bmp",
            _ => return Err("Not a supported image".into()),
        };
        let file = fs::File::open(file_path(&app, &block)?).map_err(|e| e.to_string())?;
        let limit = 25 * 1024 * 1024;
        if file.metadata().map_err(|e| e.to_string())?.len() > limit {
            return Err("Image exceeds 25 MB".into());
        }
        let mut bytes = Vec::new();
        file.take(limit + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > limit {
            return Err("Image exceeds 25 MB".into());
        }
        Ok(json!({"mime":mime,"base64":STANDARD.encode(bytes)}))
    })
    .await
    .map_err(|e| e.to_string())?
}
