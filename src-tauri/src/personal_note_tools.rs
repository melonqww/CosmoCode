// Model tools use the same note/file storage as the editor.
use super::file_blocks::{self, FileBlockLayout};
use super::{database, get, valid_id};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tokio::sync::Notify;

pub fn is_tool(name: &str) -> bool {
    matches!(name, "list_note_folders" | "create_personal_note")
}
pub fn definitions() -> Vec<Value> {
    vec![
        json!({"type":"function","function":{"name":"list_note_folders","description":"List existing personal-note folders and subfolders with IDs. Use before choosing a folder; never invent folder IDs.","parameters":{"type":"object","properties":{},"additionalProperties":false}}}),
        json!({"type":"function","function":{"name":"create_personal_note","description":"Save in CosmoCode Personal Notes only when the user requests saving there. Not for answering questions, summarizing attachments, or project files. content is Markdown. Optional folderId must come from list_note_folders. Attach current-message files by chatFileIndex (1-based), generated documents by documentId, or local files by absolute path. Files appear only below the note; no coordinates. Does not edit existing notes or create folders.","parameters":{"type":"object","properties":{
   "title":{"type":"string","minLength":1,"maxLength":160},
   "content":{"type":"string","minLength":1,"maxLength":100000},
   "folderId":{"type":"string","minLength":36,"maxLength":36},
   "attachments":{"type":"array","items":{"type":"object","properties":{"chatFileIndex":{"type":"integer","minimum":1},"path":{"type":"string","minLength":1,"maxLength":4096},"documentId":{"type":"string","minLength":36,"maxLength":36}},"oneOf":[{"required":["path"]},{"required":["documentId"]},{"required":["chatFileIndex"]}],"additionalProperties":false}}
  },"required":["title","content"],"additionalProperties":false}}}),
    ]
}
fn attachments(args: &Value) -> Result<Vec<&Value>, String> {
    match args.get("attachments") {
        None => Ok(Vec::new()),
        Some(Value::Array(items)) => Ok(items.iter().collect()),
        _ => Err("Invalid attachments".into()),
    }
}
fn validate(name: &str, args: &Value) -> Result<(), String> {
    let object = args.as_object().ok_or("Invalid note parameters")?;
    let allowed = if name == "list_note_folders" {
        Vec::new()
    } else {
        vec!["title", "content", "folderId", "attachments"]
    };
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("Unknown note parameter".into());
    }
    if name == "list_note_folders" {
        return Ok(());
    }
    for (key, max) in [("title", 160), ("content", 100000)] {
        let text = args[key]
            .as_str()
            .ok_or("Note title and content are required")?;
        if text.trim().is_empty() || text.chars().count() > max {
            return Err(format!("Invalid note {key}"));
        }
    }
    if let Some(folder) = args.get("folderId") {
        valid_id(folder.as_str().ok_or("Invalid folder ID")?)?;
    }
    if serde_json::to_vec(args).map_err(|e| e.to_string())?.len() > 1024 * 1024 {
        return Err("Note parameters too large".into());
    }
    for item in attachments(args)? {
        let object = item.as_object().ok_or("Invalid attachment")?;
        if object
            .keys()
            .any(|key| !["path", "documentId", "chatFileIndex"].contains(&key.as_str()))
            || object.len() != 1
        {
            return Err("Use exactly one path, documentId or chatFileIndex per attachment".into());
        }
        if let Some(index) = item.get("chatFileIndex") {
            if index.as_u64().is_none_or(|value| value == 0) {
                return Err("Invalid chat file index".into());
            }
        }
        if let Some(id) = item.get("documentId") {
            valid_id(id.as_str().ok_or("Invalid document ID")?)?;
        }
        if let Some(path) = item.get("path") {
            let path = path.as_str().ok_or("Invalid attachment path")?;
            if path.is_empty() || path.len() > 4096 || !PathBuf::from(path).is_absolute() {
                return Err("Attachment needs an absolute local path".into());
            }
        }
    }
    Ok(())
}
fn local_path(path: &str) -> Result<PathBuf, String> {
    let path = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !path.is_file() {
        return Err("Attachment must be a file".into());
    }
    Ok(path)
}
fn key(path: &std::path::Path) -> String {
    crate::fs_util::strip_windows_prefix(path)
        .to_string_lossy()
        .replace('\\', "/")
        .to_lowercase()
}
fn inside(path: &std::path::Path, roots: &[String]) -> bool {
    let target = key(path);
    roots
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .any(|root| {
            let root = key(&root);
            target.starts_with(&(root.trim_end_matches('/').to_owned() + "/"))
        })
}
pub fn policy(
    app: &tauri::AppHandle,
    name: &str,
    args: &Value,
    roots: &[String],
    mode: &str,
) -> Result<Value, String> {
    validate(name, args)?;
    let mut paths = Vec::new();
    let mut outside = Vec::new();
    for item in attachments(args)? {
        if let Some(id) = item["documentId"].as_str() {
            crate::documents::resolve(app, id)?;
        }
        if let Some(raw) = item["path"].as_str() {
            let path = local_path(raw)?;
            let path_string = crate::fs_util::strip_windows_prefix(&path)
                .to_string_lossy()
                .into_owned();
            if !inside(&path, roots) {
                outside.push(path_string.clone());
            }
            paths.push(path_string);
        }
    }
    if let Some(folder) = args["folderId"].as_str() {
        database(app)?
            .query_row("SELECT id FROM folders WHERE id=?1", [folder], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|_| "Note folder not found")?;
    }
    Ok(
        json!({"requiresApproval":mode=="confirm"||!outside.is_empty(),"reason":if !outside.is_empty(){"Прикрепление файлов вне проекта к личной заметке"}else{"Создание личной заметки"},"paths":paths,"outsidePaths":outside,"unconfinedCommand":false}),
    )
}
pub async fn execute(
    app: tauri::AppHandle,
    name: String,
    args: Value,
    draft: Option<Value>,
    allowed_paths: Vec<String>,
    cancel: Arc<Notify>,
) -> Result<Value, String> {
    let stopped = Arc::new(AtomicBool::new(false));
    let flag = stopped.clone();
    let mut job = tauri::async_runtime::spawn_blocking(move || {
        execute_blocking(app, name, args, draft, allowed_paths, flag)
    });
    tokio::select! {
     result=&mut job => result.map_err(|e|e.to_string())?,
     _=cancel.notified()=>{stopped.store(true,Ordering::SeqCst);job.await.map_err(|e|e.to_string())?}
    }
}
fn execute_blocking(
    app: tauri::AppHandle,
    name: String,
    args: Value,
    draft: Option<Value>,
    allowed_paths: Vec<String>,
    stopped: Arc<AtomicBool>,
) -> Result<Value, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use std::io::Read;
    validate(&name, &args)?;
    if name == "list_note_folders" {
        let db = database(&app)?;
        let mut statement = db
            .prepare("SELECT id,name,parent_id FROM folders ORDER BY name COLLATE NOCASE")
            .map_err(|e| e.to_string())?;
        let folders=statement.query_map([],|row|Ok(json!({"id":row.get::<_,String>(0)?,"name":row.get::<_,String>(1)?,"parentId":row.get::<_,Option<String>>(2)?}))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
        return Ok(json!({"folders":folders,"verification":{"status":"verified"}}));
    }
    let draft = draft.ok_or("Missing prepared note")?;
    let id = draft["id"].as_str().ok_or("Missing note ID")?.to_owned();
    valid_id(&id)?;
    let html = draft["html"].as_str().ok_or("Missing note content")?;
    if html.len() > 1024 * 1024 || html.is_empty() {
        return Err("Invalid prepared note".into());
    }
    if get(&database(&app)?, &id).is_ok() {
        return Err("Note already exists".into());
    }
    let mut note = json!({"id":id,"title":args["title"],"html":html,"folderId":args.get("folderId").cloned().unwrap_or(Value::Null)});
    for field in ["sourceChatId", "sourceMessageId", "sourceChatTitle"] {
        if let Some(value) = draft.get(field) {
            note[field] = value.clone();
        }
    }
    let file_ids = draft["fileIds"]
        .as_array()
        .ok_or("Missing attachment IDs")?;
    let items = attachments(&args)?;
    if file_ids.len() != items.len() {
        return Err("Attachment count changed".into());
    }
    let mut staged = Vec::new();
    let mut layouts = Vec::new();
    let result = (|| -> Result<Value, String> {
        for (index, item) in items.iter().enumerate() {
            if stopped.load(Ordering::SeqCst) {
                return Err("Note creation stopped".into());
            }
            let block_id = file_ids[index]
                .as_str()
                .ok_or("Invalid attachment ID")?
                .to_owned();
            valid_id(&block_id)?;
            let attachment = if let Some(index) = item["chatFileIndex"].as_u64() {
                let attachment = draft["chatFiles"][index.to_string()].clone();
                if !attachment.is_object() {
                    return Err("Requested chat attachment is not available".into());
                }
                attachment
            } else if item["documentId"].is_string() {
                json!({"documentId":item["documentId"]})
            } else {
                let path = local_path(item["path"].as_str().ok_or("Missing file path")?)?;
                if !allowed_paths
                    .iter()
                    .any(|allowed| key(&path) == key(&PathBuf::from(allowed)))
                {
                    return Err("Attachment path changed; request permission again".into());
                }
                let file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
                let limit = 25 * 1024 * 1024;
                if file.metadata().map_err(|e| e.to_string())?.len() > limit {
                    return Err("File exceeds 25 MB".into());
                }
                let mut bytes = Vec::new();
                file.take(limit + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|e| e.to_string())?;
                if bytes.len() as u64 > limit {
                    return Err("File exceeds 25 MB".into());
                }
                json!({"name":path.file_name().ok_or("Missing filename")?.to_string_lossy(),"dataUrl":format!("data:application/octet-stream;base64,{}",STANDARD.encode(bytes))})
            };
            // add_note_file_block shares the editor's validation and staging.
            let block = tauri::async_runtime::block_on(file_blocks::add_note_file_block(
                app.clone(),
                id.clone(),
                block_id.clone(),
                attachment,
                360,
                56,
                Some(true),
            ))?;
            staged.push(block_id);
            layouts.push(FileBlockLayout {
                id: block.id,
                width: 360,
                height: 56,
                position: index as i64,
                placement: "footer".into(),
                alignment: "left".into(),
                x: None,
                left: None,
                y: None,
                preset: "row".into(),
            });
        }
        if stopped.load(Ordering::SeqCst) {
            return Err("Note creation stopped".into());
        }
        let saved = file_blocks::commit_note_file_blocks(app.clone(), note, layouts, Vec::new())?;
        let persisted = get(&database(&app)?, &id)?;
        if persisted["fileBlockCount"].as_u64() != Some(items.len() as u64) {
            return Err("Saved attachment count could not be verified".into());
        }
        Ok(
            json!({"note":{"id":saved["id"],"title":saved["title"],"folderId":saved["folderId"],"fileBlockCount":saved["fileBlockCount"]},"verification":{"status":"verified","reason":"Note and attachments committed to local storage"}}),
        )
    })();
    if result.is_err() && get(&database(&app)?, &id).is_err() {
        for block in staged {
            file_blocks::remove_note_file_block(app.clone(), id.clone(), block)?;
        }
    }
    result
}
