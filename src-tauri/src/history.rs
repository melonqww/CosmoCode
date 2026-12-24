use base64::Engine;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, time::Duration};

fn database(app: &tauri::AppHandle) -> Result<Connection, String> {
    let dir = crate::storage::root(app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let db = Connection::open(crate::storage::database(app, "chat-history.sqlite3")?)
        .map_err(|e| e.to_string())?;
    db.busy_timeout(Duration::from_secs(10))
        .map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS drafts(key TEXT PRIMARY KEY,text TEXT NOT NULL,links TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS draft_files(key TEXT NOT NULL,position INTEGER NOT NULL,name TEXT NOT NULL,mime TEXT NOT NULL,modified INTEGER NOT NULL,content BLOB NOT NULL,PRIMARY KEY(key,position));
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,position INTEGER NOT NULL,data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS messages(chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,position INTEGER NOT NULL,id TEXT NOT NULL,role TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(chat_id,position));
        CREATE TABLE IF NOT EXISTS blobs(hash TEXT PRIMARY KEY,content TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS blob_refs(owner TEXT NOT NULL,hash TEXT NOT NULL REFERENCES blobs(hash),PRIMARY KEY(owner,hash)); CREATE INDEX IF NOT EXISTS blob_refs_hash ON blob_refs(hash);").map_err(|e|e.to_string())?;
    crate::source_index::initialize(&db)?;
    Ok(db)
}

fn pdf_sources(db: &Connection, chat_id: &str, query: &str) -> Result<Vec<Value>, String> {
    let mut statement = db
        .prepare("SELECT id,data FROM messages WHERE chat_id=?1 AND role='user' ORDER BY position")
        .map_err(|error| error.to_string())?;
    let rows = statement
        .query_map([chat_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?;
    let mut sources = Vec::new();
    for row in rows {
        let (message_id, data) = row.map_err(|error| error.to_string())?;
        let message: Value = serde_json::from_str(&data).map_err(|error| error.to_string())?;
        for (index, attachment) in message["attachments"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            let source_key = if attachment["pdfSource"]["version"] == 1 {
                "pdfSource"
            } else if attachment["docxSource"]["version"] == 1 {
                "docxSource"
            } else if attachment["xlsxSource"]["version"] == 1 {
                "xlsxSource"
            } else {
                continue;
            };
            sources.push(json!({
                "name": unpack(db, attachment["name"].clone())?,
                (source_key): attachment[source_key].clone(),
                "historyPdf": {"chatId":chat_id,"messageId":message_id,"attachmentIndex":index}
            }));
        }
    }
    sources.reverse();
    let query = query.to_lowercase();
    sources.sort_by_key(|source| {
        !query.contains(&source["name"].as_str().unwrap_or("").to_lowercase())
    });
    let mut seen = std::collections::HashSet::new();
    sources.retain(|source| {
        seen.insert(
            source["pdfSource"]["id"]
                .as_str()
                .or_else(|| source["docxSource"]["id"].as_str())
                .or_else(|| source["xlsxSource"]["id"].as_str())
                .unwrap_or("")
                .to_owned(),
        )
    });
    sources.truncate(8);
    for source in &mut sources {
        let key = if source.get("xlsxSource").is_some() {
            "xlsxSource"
        } else if source.get("docxSource").is_some() {
            "docxSource"
        } else {
            "pdfSource"
        };
        source[key] = unpack(db, source[key].take())?;
    }
    Ok(sources)
}

#[tauri::command]
pub async fn load_history_pdf_sources(
    app: tauri::AppHandle,
    chat_id: String,
    query: Option<String>,
) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pdf_sources(&database(&app)?, &chat_id, query.as_deref().unwrap_or(""))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn read_history_pdf_attachment(
    app: tauri::AppHandle,
    chat_id: String,
    message_id: String,
    attachment_index: usize,
    page: u32,
    view: bool,
) -> Result<Value, String> {
    let reader_app = app.clone();
    let (name, data) = tauri::async_runtime::spawn_blocking(move || {
        library_attachment(&reader_app, &chat_id, &message_id, attachment_index)
    })
    .await
    .map_err(|error| error.to_string())??;
    crate::documents::extract_document_attachment(app, name, data, Some(page), Some(view)).await
}
// Large strings are stored once, shared by tool history and its visible activity.
fn pack(db: &Connection, value: &Value, owner: &str) -> Result<Value, String> {
    Ok(match value {
        Value::String(text) if text.len() >= 4096 => {
            if let Some(split) = text.find("\n\n") {
                if split <= 8192 && text.len() - split - 2 >= 4096 {
                    return Ok(
                        json!({"$cosmo_parts":[pack(db,&json!(&text[..split]),owner)?,"\n\n",pack(db,&json!(&text[split+2..]),owner)?]}),
                    );
                }
            }
            let hash = format!("{:x}", Sha256::digest(text.as_bytes()));
            db.execute(
                "INSERT OR IGNORE INTO blobs(hash,content) VALUES(?1,?2)",
                params![hash, text],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO blob_refs(owner,hash) VALUES(?1,?2)",
                params![owner, hash],
            )
            .map_err(|e| e.to_string())?;
            json!({"$cosmo_blob":hash})
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|v| pack(db, v, owner))
                .collect::<Result<_, _>>()?,
        ),
        Value::Object(map) => {
            let mut out = serde_json::Map::new();
            for (key, v) in map {
                out.insert(key.clone(), pack(db, v, owner)?);
            }
            // Escape user objects that resemble an internal reference.
            if map.contains_key("$cosmo_blob")
                || map.contains_key("$cosmo_object")
                || map.contains_key("$cosmo_parts")
            {
                json!({"$cosmo_object":out})
            } else {
                Value::Object(out)
            }
        }
        other => other.clone(),
    })
}
fn unpack(db: &Connection, value: Value) -> Result<Value, String> {
    match value {
        Value::Object(mut map) => {
            if map.len() == 1 {
                if let Some(Value::Array(parts)) = map.get("$cosmo_parts") {
                    let mut text = String::new();
                    for part in parts {
                        let decoded = unpack(db, part.clone())?;
                        text.push_str(
                            decoded
                                .as_str()
                                .ok_or("Повреждены части сохранённого текста")?,
                        );
                    }
                    return Ok(Value::String(text));
                }
                if let Some(Value::String(hash)) = map.get("$cosmo_blob") {
                    let content: String = db
                        .query_row("SELECT content FROM blobs WHERE hash=?1", [hash], |r| {
                            r.get(0)
                        })
                        .map_err(|e| e.to_string())?;
                    return Ok(Value::String(content));
                }
                if let Some(Value::Object(escaped)) = map.remove("$cosmo_object") {
                    let mut out = serde_json::Map::new();
                    for (k, v) in escaped {
                        out.insert(k, unpack(db, v)?);
                    }
                    return Ok(Value::Object(out));
                }
            }
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                out.insert(k, unpack(db, v)?);
            }
            Ok(Value::Object(out))
        }
        Value::Array(items) => Ok(Value::Array(
            items
                .into_iter()
                .map(|v| unpack(db, v))
                .collect::<Result<_, _>>()?,
        )),
        other => Ok(other),
    }
}
fn encoded(db: &Connection, value: &Value, owner: &str) -> Result<String, String> {
    db.execute("DELETE FROM blob_refs WHERE owner=?1", [owner])
        .map_err(|e| e.to_string())?;
    serde_json::to_string(&pack(db, value, owner)?).map_err(|e| e.to_string())
}
fn decoded(db: &Connection, text: String) -> Result<Value, String> {
    unpack(db, serde_json::from_str(&text).map_err(|e| e.to_string())?)
}
fn write_chat(db: &Connection, chat: &Value, position: usize) -> Result<(), String> {
    let id = chat["id"].as_str().ok_or("У чата нет идентификатора")?;
    let mut meta = chat.clone();
    meta.as_object_mut()
        .ok_or("Некорректный чат")?
        .remove("messages");
    let data = encoded(db, &meta, &format!("chat:{id}"))?;
    db.execute("INSERT INTO chats(id,position,data) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET position=excluded.position,data=excluded.data",params![id,position as i64,data]).map_err(|e|e.to_string())?;
    Ok(())
}
fn write_message(
    db: &Connection,
    id: &str,
    position: usize,
    message: &Value,
) -> Result<(), String> {
    if message["unloaded"].as_bool() == Some(true) {
        return Err("Нельзя сохранить незагруженное сообщение".into());
    }
    let mut value = message.clone();
    let message_id = value["id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("{id}-{position}"));
    value["id"] = json!(message_id);
    let role = value["role"]
        .as_str()
        .ok_or("У сообщения нет роли")?
        .to_owned();
    let data = encoded(db, &value, &format!("message:{id}:{position}"))?;
    db.execute("INSERT INTO messages(chat_id,position,id,role,data) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(chat_id,position) DO UPDATE SET id=excluded.id,role=excluded.role,data=excluded.data",params![id,position as i64,message_id,role,data]).map_err(|e|e.to_string())?;
    // An optional index must never prevent saving the source conversation.
    db.execute_batch("SAVEPOINT context_source_index")
        .map_err(|e| e.to_string())?;
    if let Err(error) = crate::source_index::index_message(db, id, position, &value) {
        db.execute_batch("ROLLBACK TO context_source_index")
            .map_err(|e| e.to_string())?;
        eprintln!("Context index deferred: {error}");
    }
    db.execute_batch("RELEASE context_source_index")
        .map_err(|e| e.to_string())?;
    Ok(())
}
fn imported(db: &Connection) -> Result<bool, String> {
    Ok(db
        .query_row(
            "SELECT value FROM settings WHERE key='initialized'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .is_some())
}
fn import(db: &mut Connection, chats: Value) -> Result<(), String> {
    let chats = chats
        .as_array()
        .ok_or("История чатов имеет неверный формат")?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    if !imported(&tx)? {
        for (position, chat) in chats.iter().enumerate() {
            write_chat(&tx, chat, position)?;
            for (index, message) in chat["messages"]
                .as_array()
                .ok_or("Некорректная переписка")?
                .iter()
                .enumerate()
            {
                write_message(&tx, chat["id"].as_str().unwrap(), index, message)?;
            }
        }
        tx.execute(
            "INSERT INTO settings(key,value) VALUES('initialized','1')",
            [],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}
#[tauri::command]
pub fn import_chat_history(app: tauri::AppHandle, chats: Value) -> Result<(), String> {
    import(
        &mut database(&app)?,
        if crate::storage::is_portable_profile(&app)? {
            json!([])
        } else {
            chats
        },
    )
}
#[tauri::command]
pub fn load_chat_history(app: tauri::AppHandle) -> Result<Option<Value>, String> {
    let mut db = database(&app)?;
    if !imported(&db)? {
        let legacy = crate::storage::root(&app)?.join("chat-history.json");
        match fs::read(&legacy) {
            Ok(bytes) => import(
                &mut db,
                serde_json::from_slice(&bytes)
                    .map_err(|e| format!("Не удалось прочитать исходную историю: {e}"))?,
            )?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        }
        // The original JSON is retained intact as a migration backup.
    }
    let mut stmt = db
        .prepare("SELECT id,data FROM chats ORDER BY position")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|e| e.to_string())?;
    let mut chats = Vec::new();
    for row in rows {
        let (id, data) = row.map_err(|e| e.to_string())?;
        let mut chat = decoded(&db, data)?;
        chat["messages"] = json!(load_message_stubs(&db, &id)?);
        chats.push(chat);
    }
    Ok(Some(json!(chats)))
}
fn normalize_stub_preview(text: &str) -> Option<String> {
    let mut normalized = String::new();
    for word in text.split_whitespace() {
        if !normalized.is_empty() {
            normalized.push(' ');
        }
        normalized.push_str(word);
        if normalized.chars().count() >= 140 {
            break;
        }
    }
    if normalized.is_empty() {
        None
    } else {
        Some(normalized.chars().take(140).collect())
    }
}
fn load_message_stubs(db: &Connection, chat_id: &str) -> Result<Vec<Value>, String> {
    let mut messages = db
        .prepare("SELECT id,role,json_extract(data,'$.revisesMessageId'),json_extract(data,'$.supersededBy'),json_extract(data,'$.sentAt'),CASE WHEN role='user' AND json_type(data,'$.text')='text' THEN substr(json_extract(data,'$.text'),1,280) ELSE NULL END,CASE WHEN role='user' AND json_type(data,'$.text')='object' THEN json_extract(data,'$.text') ELSE NULL END FROM messages WHERE chat_id=?1 ORDER BY position")
        .map_err(|e| e.to_string())?;
    let rows = messages
        .query_map([chat_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<i64>>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<String>>(6)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut stubs = Vec::new();
    for row in rows {
        let (id, role, revises, superseded, sent_at, inline_text, packed_text) =
            row.map_err(|e| e.to_string())?;
        let preview = if role == "user" {
            if let Some(text) = inline_text {
                normalize_stub_preview(&text)
            } else if let Some(raw_json) = packed_text {
                serde_json::from_str::<Value>(&raw_json)
                    .ok()
                    .and_then(|val| unpack(db, val).ok())
                    .and_then(|val| val.as_str().and_then(normalize_stub_preview))
            } else {
                None
            }
        } else {
            None
        };
        let mut stub = json!({
            "id": id,
            "role": role,
            "revisesMessageId": revises,
            "supersededBy": superseded,
            "text": "",
            "unloaded": true
        });
        if let Some(ts) = sent_at {
            stub["sentAt"] = json!(ts);
        }
        if let Some(text) = preview {
            stub["preview"] = json!(text);
        }
        stubs.push(stub);
    }
    Ok(stubs)
}
#[tauri::command]
pub fn load_chat_messages(
    app: tauri::AppHandle,
    chat_id: String,
    start: usize,
    end: usize,
) -> Result<Value, String> {
    let db = database(&app)?;
    let mut stmt=db.prepare("SELECT position,data FROM messages WHERE chat_id=?1 AND position>=?2 AND position<?3 ORDER BY position").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map(params![chat_id, start as i64, end as i64], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        let (position, data) = row.map_err(|e| e.to_string())?;
        result.push(json!({"position":position,"message":decoded(&db,data)?}));
    }
    Ok(json!(result))
}
#[tauri::command]
pub fn save_history_patch(
    app: tauri::AppHandle,
    chats: Value,
    deleted: Vec<String>,
    order: Vec<String>,
) -> Result<(), String> {
    let mut db = database(&app)?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    for id in deleted {
        tx.execute(
            "DELETE FROM blob_refs WHERE owner=?1 OR owner LIKE ?2 ESCAPE '\\'",
            params![
                format!("chat:{id}"),
                format!(
                    "message:{}:%",
                    id.replace('\\', "\\\\")
                        .replace('%', "\\%")
                        .replace('_', "\\_")
                )
            ],
        )
        .map_err(|e| e.to_string())?;
        let draft_key = format!("chat:{id}");
        tx.execute("DELETE FROM draft_files WHERE key=?1", params![draft_key])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM drafts WHERE key=?1", params![draft_key])
            .map_err(|e| e.to_string())?;
        tx.execute("DELETE FROM chats WHERE id=?1", [id])
            .map_err(|e| e.to_string())?;
    }
    for chat in chats.as_array().ok_or("Некорректное обновление истории")?
    {
        let id = chat["id"].as_str().ok_or("Нет идентификатора чата")?;
        let position = order
            .iter()
            .position(|v| v == id)
            .ok_or("Чат отсутствует в порядке истории")?;
        write_chat(&tx, &chat["metadata"], position)?;
        for entry in chat["messages"]
            .as_array()
            .ok_or("Некорректное обновление сообщений")?
        {
            write_message(
                &tx,
                id,
                entry["position"].as_u64().ok_or("Нет позиции сообщения")? as usize,
                &entry["message"],
            )?;
        }
    }
    for (index, id) in order.iter().enumerate() {
        tx.execute(
            "UPDATE chats SET position=?1 WHERE id=?2 AND position<>?1",
            params![index as i64, id],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.execute("DELETE FROM blobs WHERE NOT EXISTS(SELECT 1 FROM blob_refs WHERE blob_refs.hash=blobs.hash)",[]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}
#[cfg(test)]
mod audit_tests {
    use super::*;
    #[test]
    fn token_ledger_survives_metadata_updates_and_unloaded_messages() {
        let db = fixture();
        let records = json!([{"id":"physical-1","requestId":"reply","taskId":"goal","inputTokens":100,"outputTokens":20,"status":"completed"},{"id":"physical-2","requestId":"reply","taskId":"goal","inputTokens":null,"outputTokens":null,"status":"incomplete"}]);
        let mut chat = json!({"id":"usage-chat","tokenUsage":records});
        write_chat(&db, &chat, 0).unwrap();
        write_message(
            &db,
            "usage-chat",
            0,
            &json!({"id":"reply","role":"assistant","text":"Original reply"}),
        )
        .unwrap();
        chat["title"] = json!("Renamed");
        write_chat(&db, &chat, 0).unwrap();
        let data: String = db
            .query_row("SELECT data FROM chats WHERE id='usage-chat'", [], |r| {
                r.get(0)
            })
            .unwrap();
        let restored = decoded(&db, data).unwrap();
        assert_eq!(restored["tokenUsage"], records);
        assert!(restored["tokenUsage"][1]["inputTokens"].is_null());
    }
    #[test]
    fn clarification_metadata_and_drafts_survive_without_replacing_messages() {
        let db = fixture();
        let question = json!({"id":"q1","requestId":"reply","question":"Format?","options":["JSON","CSV"],"status":"pending","createdAt":1,"draft":{"choice":"custom","text":"My answer"}});
        let mut chat = json!({"id":"chat","title":"Original chat","userQuestions":[question]});
        write_chat(&db, &chat, 0).unwrap();
        write_message(
            &db,
            "chat",
            0,
            &json!({"id":"user","role":"user","text":"Create a skill"}),
        )
        .unwrap();
        write_message(&db,"chat",1,&json!({"id":"reply","role":"assistant","text":"","run":{"status":"waiting","demo":false,"startedAt":1},"toolTrace":[{"role":"assistant","content":"","tool_calls":[{"function":{"name":"ask_user","arguments":{"question":"Format?","options":["JSON","CSV"]}}}]},{"role":"tool","tool_name":"ask_user","content":"{\"questionId\":\"q1\",\"status\":\"pending\"}"}]})).unwrap();
        let data: String = db
            .query_row("SELECT data FROM chats WHERE id='chat'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            decoded(&db, data).unwrap()["userQuestions"][0]["draft"]["text"],
            "My answer"
        );
        chat["userQuestions"][0]["status"] = json!("answered");
        chat["userQuestions"][0]["answer"] = json!("JSON");
        write_chat(&db, &chat, 0).unwrap();
        let count: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM messages WHERE chat_id='chat'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 2);
        let data: String = db
            .query_row("SELECT data FROM chats WHERE id='chat'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            decoded(&db, data).unwrap()["userQuestions"][0]["answer"],
            "JSON"
        );
    }
    fn fixture() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON;
          CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
          CREATE TABLE chats(id TEXT PRIMARY KEY,position INTEGER NOT NULL,data TEXT NOT NULL);
          CREATE TABLE messages(chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,position INTEGER,id TEXT,role TEXT,data TEXT,PRIMARY KEY(chat_id,position));
          CREATE TABLE blobs(hash TEXT PRIMARY KEY,content TEXT NOT NULL);
          CREATE TABLE blob_refs(owner TEXT,hash TEXT REFERENCES blobs(hash),PRIMARY KEY(owner,hash));").unwrap();
        crate::source_index::initialize(&db).unwrap();
        db
    }
    #[test]
    fn xlsx_sources_restore_typed_cells_without_unpacking_the_binary() {
        let db = fixture();
        db.execute(
            "INSERT INTO chats(id,position,data) VALUES('xlsx-chat',0,'{}')",
            [],
        )
        .unwrap();
        let source = json!({"version":1,"id":"xlsx-fixture","documentId":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","sha256":"fixture-hash","sheets":[{"name":"Data","cells":[{"cell":"A1","type":"string","value":"0012"},{"cell":"B1","type":"formula","formula":"=SUM(A2:A3)","value":6000,"calculated":true}]}]});
        let message = json!({"attachments":[{"name":"book.xlsx","dataUrl":"original binary".repeat(1000),"xlsxSource":source}]});
        let data = encoded(&db, &message, "message:xlsx-chat:0").unwrap();
        db.execute("INSERT INTO messages(chat_id,position,id,role,data) VALUES('xlsx-chat',0,'xlsx-0','user',?1)",[data]).unwrap();
        let restored = pdf_sources(&db, "xlsx-chat", "book.xlsx").unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0]["xlsxSource"], source);
        assert!(restored[0].get("dataUrl").is_none());
        assert!(pdf_sources(&db, "other-chat", "").unwrap().is_empty());
    }
    #[test]
    fn docx_sources_restore_blocks_and_images_only_from_the_selected_chat() {
        let db = fixture();
        db.execute(
            "INSERT INTO chats(id,position,data) VALUES('docx-chat',0,'{}')",
            [],
        )
        .unwrap();
        let source = json!({"version":1,"id":"docx-fixture","blocks":[{"block":1,"text":"tail evidence".repeat(1000)}],"images":[{"image":1,"dataUrl":"data:image/jpeg;base64,".to_owned()+&"A".repeat(5000)}]});
        let message = json!({"attachments":[{"name":"notes.docx","dataUrl":"original file".repeat(1000),"docxSource":source}]});
        let data = encoded(&db, &message, "message:docx-chat:0").unwrap();
        db.execute("INSERT INTO messages(chat_id,position,id,role,data) VALUES('docx-chat',0,'message-0','user',?1)",[data]).unwrap();
        let restored = pdf_sources(&db, "docx-chat", "").unwrap();
        assert_eq!(restored.len(), 1);
        assert_eq!(restored[0]["docxSource"], source);
        assert!(restored[0].get("dataUrl").is_none());
        assert!(pdf_sources(&db, "other-chat", "").unwrap().is_empty());
    }
    #[test]
    fn pdf_sources_restore_indexes_without_unpacking_file_data_and_stay_in_chat() {
        let db = fixture();
        for chat in ["pdf-chat", "other-chat"] {
            db.execute(
                "INSERT INTO chats(id,position,data) VALUES(?1,0,'{}')",
                [chat],
            )
            .unwrap();
            for position in 0..10 {
                let message = json!({"attachments":[{"name":format!("document-{position}.pdf"),
                    "dataUrl":"pdf-binary-data".repeat(1000),
                    "pdfSource":{"version":1,"id":format!("pdf-{chat}-{position}"),"pages":[{"page":1,"text":"source text".repeat(1000)}]}}]});
                let data = encoded(&db, &message, &format!("test:{chat}:{position}")).unwrap();
                db.execute("INSERT INTO messages(chat_id,position,id,role,data) VALUES(?1,?2,?3,'user',?4)",params![chat,position,format!("message-{position}"),data]).unwrap();
            }
        }
        let binary_hash = format!(
            "{:x}",
            Sha256::digest("pdf-binary-data".repeat(1000).as_bytes())
        );
        db.execute("DELETE FROM blob_refs WHERE hash=?1", [&binary_hash])
            .unwrap();
        db.execute("DELETE FROM blobs WHERE hash=?1", [&binary_hash])
            .unwrap();
        let sources = pdf_sources(&db, "pdf-chat", "Read document-0.pdf").unwrap();
        assert_eq!(sources.len(), 8);
        assert_eq!(sources[0]["name"], "document-0.pdf");
        assert!(sources
            .iter()
            .all(|source| source["historyPdf"]["chatId"] == "pdf-chat"
                && source.get("dataUrl").is_none()));
        assert_eq!(
            sources[0]["pdfSource"]["pages"][0]["text"],
            "source text".repeat(1000)
        );
        assert!(pdf_sources(&db, "missing-chat", "").unwrap().is_empty());
    }
    #[test]
    fn large_tool_outputs_roundtrip_and_share_blobs() {
        let db = fixture();
        let output = "данные\n".repeat(2000);
        let original = json!({"trace":output,"detail":format!("{{}}\n\n{output}"),"reserved":{"$cosmo_blob":"user value"}});
        let data = encoded(&db, &original, "message:test:0").unwrap();
        assert_eq!(decoded(&db, data).unwrap(), original);
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM blobs", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
    #[test]
    fn failed_migration_rolls_back_and_can_retry() {
        let mut db = fixture();
        let invalid = json!([{"id":"one","messages":[{"role":"user","text":"saved?"}]},{"id":"bad","messages":[{"text":"missing role"}]}]);
        assert!(import(&mut db, invalid).is_err());
        assert!(!imported(&db).unwrap());
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM chats", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        let good = json!([{"id":"one","messages":[{"role":"user","text":"original"}]}]);
        import(&mut db, good).unwrap();
        import(&mut db, json!([])).unwrap();
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
    #[test]
    fn unloaded_messages_cannot_overwrite_saved_text() {
        let db = fixture();
        write_chat(&db, &json!({"id":"one"}), 0).unwrap();
        write_message(&db, "one", 0, &json!({"role":"user","text":"keep"})).unwrap();
        assert!(write_message(
            &db,
            "one",
            0,
            &json!({"role":"user","text":"","unloaded":true})
        )
        .is_err());
        let saved: String = db
            .query_row("SELECT data FROM messages", [], |r| r.get(0))
            .unwrap();
        assert_eq!(decoded(&db, saved).unwrap()["text"], "keep");
    }
    #[test]
    fn context_memory_metadata_roundtrips_with_large_protected_quotes() {
        let db = fixture();
        let memory = json!({"id":"chat","taskMemory":{"schemaVersion":1,"entries":[{"id":"early:0","sourceMessageId":"early","kind":"constraint","quote":"Only push as MemoryTester. ".repeat(400)}]}});
        write_chat(&db, &memory, 0).unwrap();
        let data: String = db
            .query_row("SELECT data FROM chats WHERE id='chat'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(decoded(&db, data).unwrap(), memory);
    }
    #[test]
    fn context_index_failure_does_not_lose_saved_message() {
        let db = fixture();
        write_chat(&db, &json!({"id":"chat"}), 0).unwrap();
        db.execute_batch("DROP TABLE context_fragments").unwrap();
        write_message(
            &db,
            "chat",
            0,
            &json!({"id":"source","role":"user","text":"Only push to allowed repository"}),
        )
        .unwrap();
        let data: String = db
            .query_row(
                "SELECT data FROM messages WHERE chat_id='chat'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            decoded(&db, data).unwrap()["text"],
            "Only push to allowed repository"
        );
    }
    #[test]
    fn context_backfill_is_bounded_and_never_reads_attachment_binary() {
        let mut db = fixture();
        write_chat(&db, &json!({"id":"chat"}), 0).unwrap();
        for position in 0..70 {
            let message = json!({"id":format!("old-{position}"),"role":"user","text":"Archived note","attachments":[{"name":"guide.pdf","dataUrl":"binary-placeholder".repeat(500),"extractedText":format!("ORBITAL-{position} recovery code")}]});
            let data = encoded(&db, &message, &format!("message:chat:{position}")).unwrap();
            db.execute("INSERT INTO messages(chat_id,position,id,role,data) VALUES('chat',?1,?2,'user',?3)",params![position,format!("old-{position}"),data]).unwrap();
        }
        // A missing binary blob would fail a full-message unpack. Text-only backfill must work.
        db.execute("DELETE FROM blob_refs", []).unwrap();
        db.execute(
            "DELETE FROM blobs WHERE content LIKE 'binary-placeholder%'",
            [],
        )
        .unwrap();
        let first = search_saved_context(&mut db, "chat", "ORBITAL", 70).unwrap();
        assert_eq!(first["pendingMessages"], 38);
        assert!(!first["fragments"].as_array().unwrap().is_empty());
        assert_eq!(
            search_saved_context(&mut db, "chat", "ORBITAL", 70).unwrap()["pendingMessages"],
            6
        );
        assert_eq!(
            search_saved_context(&mut db, "chat", "ORBITAL", 70).unwrap()["pendingMessages"],
            0
        );
    }
    #[test]
    fn context_import_failure_rolls_back_fulltext_index() {
        let mut db = fixture();
        let invalid = json!([{"id":"one","messages":[{"role":"user","text":"ORBITAL fixture"}]},{"id":"bad","messages":[{"text":"missing role"}]}]);
        assert!(import(&mut db, invalid).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM context_fragments", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            crate::source_index::search(&db, "one", "ORBITAL", 10).unwrap()["fragments"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
    }
    #[test]
    fn unloaded_user_stubs_preserve_preview_and_timestamp() {
        let db = fixture();
        write_chat(&db, &json!({"id":"rail"}), 0).unwrap();
        write_message(
            &db,
            "rail",
            0,
            &json!({"id":"u1","role":"user","text":"  Первое   сообщение\nс переносом  ","sentAt":1700000000000_i64}),
        )
        .unwrap();
        write_message(
            &db,
            "rail",
            1,
            &json!({"id":"a1","role":"assistant","text":"Ответ ассистента","sentAt":1700000005000_i64}),
        )
        .unwrap();
        let long_user = "Большое сообщение ".repeat(300);
        write_message(
            &db,
            "rail",
            2,
            &json!({"id":"u2","role":"user","text":long_user,"sentAt":1700000060000_i64}),
        )
        .unwrap();
        let stubs = load_message_stubs(&db, "rail").unwrap();
        assert_eq!(stubs.len(), 3);
        assert_eq!(stubs[0]["unloaded"], true);
        assert_eq!(stubs[0]["sentAt"], 1700000000000_i64);
        assert_eq!(stubs[0]["preview"], "Первое сообщение с переносом");
        assert!(stubs[1].get("preview").is_none());
        assert_eq!(stubs[2]["sentAt"], 1700000060000_i64);
        assert!(stubs[2]["preview"]
            .as_str()
            .unwrap()
            .starts_with("Большое сообщение"));
    }
}

#[tauri::command]
pub fn load_chat_drafts(app: tauri::AppHandle) -> Result<Value, String> {
    let db = database(&app)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS drafts(key TEXT PRIMARY KEY,text TEXT NOT NULL,links TEXT NOT NULL);") .map_err(|e| e.to_string())?;
    let mut statement = db
        .prepare("SELECT key,text,links FROM drafts")
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut drafts = serde_json::Map::new();
    for row in rows {
        let (key, text, links) = row.map_err(|e| e.to_string())?;
        let links: Vec<String> = serde_json::from_str(&links).map_err(|e| e.to_string())?;
        drafts.insert(key, json!({"text":text,"links":links}));
    }
    Ok(Value::Object(drafts))
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftFile {
    name: String,
    mime: String,
    last_modified: i64,
    data: String,
}
#[tauri::command]
pub fn load_draft_files(app: tauri::AppHandle, key: String) -> Result<Value, String> {
    if key.is_empty() || key.len() > 128 {
        return Err("Invalid draft key".into());
    }
    let db = database(&app)?;
    let mut statement = db
        .prepare(
            "SELECT name,mime,modified,content FROM draft_files WHERE key=?1 ORDER BY position",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![key], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, Vec<u8>>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut files = Vec::new();
    for row in rows {
        let (name, mime, modified, content) = row.map_err(|e| e.to_string())?;
        files.push(json!({"name":name,"mime":mime,"lastModified":modified,"data":base64::engine::general_purpose::STANDARD.encode(content)}));
    }
    Ok(json!(files))
}
#[tauri::command]
pub fn save_chat_draft(
    app: tauri::AppHandle,
    key: String,
    text: String,
    links: Vec<String>,
    files: Option<Vec<DraftFile>>,
) -> Result<(), String> {
    if key.is_empty() || key.len() > 128 {
        return Err("Invalid draft key".into());
    }
    let mut decoded = Vec::new();
    if let Some(ref files) = files {
        if files.len() > 12 {
            return Err("At most twelve draft files".into());
        }
        for file in files {
            if file.name.len() > 1024 || file.mime.len() > 256 || file.data.len() > 34952536 {
                return Err("Draft file exceeds limits".into());
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(&file.data)
                .map_err(|e| e.to_string())?;
            if bytes.len() > 25 * 1024 * 1024 {
                return Err("Draft file exceeds 25 MB".into());
            }
            decoded.push(bytes);
        }
    }
    let mut db = database(&app)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS drafts(key TEXT PRIMARY KEY,text TEXT NOT NULL,links TEXT NOT NULL);").map_err(|e|e.to_string())?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    if let Some(files) = files {
        tx.execute("DELETE FROM draft_files WHERE key=?1", params![key])
            .map_err(|e| e.to_string())?;
        for (position, (file, content)) in files.into_iter().zip(decoded).enumerate() {
            tx.execute("INSERT INTO draft_files(key,position,name,mime,modified,content) VALUES(?1,?2,?3,?4,?5,?6)",params![key,position as i64,file.name,file.mime,file.last_modified,content]).map_err(|e|e.to_string())?;
        }
    }
    let count: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM draft_files WHERE key=?1",
            params![key],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if text.is_empty() && links.is_empty() && count == 0 {
        tx.execute("DELETE FROM drafts WHERE key=?1", params![key])
            .map_err(|e| e.to_string())?;
    } else {
        tx.execute("INSERT INTO drafts(key,text,links) VALUES(?1,?2,?3) ON CONFLICT(key) DO UPDATE SET text=excluded.text,links=excluded.links",params![key,text,serde_json::to_string(&links).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

// Read user text only: old attachments and tool traces stay packed on disk.
#[tauri::command]
pub fn load_task_memory_sources(
    app: tauri::AppHandle,
    chat_id: String,
    after_position: i64,
) -> Result<Value, String> {
    let db = database(&app)?;
    let mut stmt = db.prepare("SELECT position,id,data FROM messages WHERE chat_id=?1 AND role='user' AND position>?2 ORDER BY position").map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![chat_id, after_position], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        let (position, id, data) = row.map_err(|e| e.to_string())?;
        let value: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
        result.push(json!({"position":position,"id":id,"text":unpack(&db,value.get("text").cloned().unwrap_or(json!("")))?,"createdAt":value.get("sentAt"),"revisesMessageId":value.get("revisesMessageId"),"supersededBy":value.get("supersededBy")}));
    }
    Ok(json!(result))
}

#[tauri::command]
pub fn search_context_fragments(
    app: tauri::AppHandle,
    chat_id: String,
    query: String,
    before_position: usize,
) -> Result<Value, String> {
    let mut db = database(&app)?;
    search_saved_context(&mut db, &chat_id, &query, before_position)
}
fn search_saved_context(
    db: &mut Connection,
    chat_id: &str,
    query: &str,
    before_position: usize,
) -> Result<Value, String> {
    let tx = db.transaction().map_err(|e| e.to_string())?;
    {
        let mut stmt=tx.prepare("SELECT m.position,m.data FROM messages m LEFT JOIN context_index_messages i ON i.chat_id=m.chat_id AND i.position=m.position WHERE m.chat_id=?1 AND m.position<?2 AND i.position IS NULL ORDER BY m.position LIMIT 32").map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map(params![chat_id, before_position as i64], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (position, data) = row.map_err(|e| e.to_string())?;
            let mut value: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
            // Do not unpack dataUrl blobs while backfilling old histories.
            if let Some(items) = value["attachments"].as_array_mut() {
                for item in items {
                    item.as_object_mut().map(|map| map.remove("dataUrl"));
                }
            }
            for key in ["text", "attachments", "webPages", "toolTrace"] {
                if let Some(field) = value.get(key).cloned() {
                    value[key] = unpack(&tx, field)?;
                }
            }
            crate::source_index::index_message(&tx, chat_id, position as usize, &value)?;
        }
    }
    let result = crate::source_index::search(&tx, chat_id, query, before_position)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

#[tauri::command]
pub async fn list_history_library_files(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move||{
  let db=database(&app)?;
  let mut stmt=db.prepare("SELECT m.chat_id,m.position,m.id,m.data,c.data FROM messages m JOIN chats c ON c.id=m.chat_id ORDER BY m.rowid").map_err(|e|e.to_string())?;
  let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?))).map_err(|e|e.to_string())?;
  let mut files=vec![];let mut seen=std::collections::HashSet::new();
  for row in rows{
   let (chat_id,_position,message_id,data,chat_data)=row.map_err(|e|e.to_string())?;
   let message:Value=serde_json::from_str(&data).map_err(|e|e.to_string())?;
   let chat:Value=serde_json::from_str(&chat_data).map_err(|e|e.to_string())?;
   let title=unpack(&db,chat["title"].clone())?;let source=json!({"id":chat_id,"title":title});
   let date=message["sentAt"].as_u64().unwrap_or(0);
   if let Some(attachments)=message["attachments"].as_array(){for(index,file)in attachments.iter().enumerate(){
    let name=unpack(&db,file["name"].clone())?;
    files.push(json!({"id":format!("{chat_id}-{message_id}-{index}"),"name":name,"size":file["size"].as_u64().unwrap_or(0),"date":date,"origin":"user","groupId":format!("chat-user-{chat_id}-{message_id}"),"chat":source,"historyRef":{"chatId":chat_id,"messageId":message_id,"attachmentIndex":index}}));
   }}
   if let Some(events)=message["activity"].as_array(){for event in events{
    let artifact=unpack(&db,event["artifact"].clone())?;
    let Some(id)=artifact["id"].as_str() else{continue};if !seen.insert(id.to_owned()){continue;}
    let request=artifact["requestId"].as_str().or_else(||message["checkpointId"].as_str()).unwrap_or(&message_id);
    files.push(json!({"id":id,"documentId":id,"name":artifact["name"],"size":artifact["size"],"date":artifact["createdAt"].as_u64().unwrap_or(date),"origin":"model","groupId":format!("chat-model-{chat_id}-{request}"),"chat":source}));
   }}
  }
  Ok(Value::Array(files))
 }).await.map_err(|e|e.to_string())?
}
pub(crate) fn library_attachment(
    app: &tauri::AppHandle,
    chat_id: &str,
    message_id: &str,
    index: usize,
) -> Result<(String, String), String> {
    let db = database(app)?;
    let text: String = db
        .query_row(
            "SELECT data FROM messages WHERE chat_id=?1 AND id=?2",
            params![chat_id, message_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let message: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let file = message["attachments"]
        .as_array()
        .and_then(|files| files.get(index))
        .ok_or("Attachment not found")?;
    let name = unpack(&db, file["name"].clone())?
        .as_str()
        .ok_or("Missing filename")?
        .to_owned();
    let data = unpack(&db, file["dataUrl"].clone())?
        .as_str()
        .ok_or("Missing file data")?
        .to_owned();
    Ok((name, data))
}
#[tauri::command]
pub fn open_history_library_file(
    app: tauri::AppHandle,
    chat_id: String,
    message_id: String,
    attachment_index: usize,
) -> Result<(), String> {
    let (name, data) = library_attachment(&app, &chat_id, &message_id, attachment_index)?;
    crate::open_attachment_in_default_app(app, name, data)
}
#[tauri::command]
pub fn export_history_library_file(
    app: tauri::AppHandle,
    chat_id: String,
    message_id: String,
    attachment_index: usize,
    destination: String,
) -> Result<(), String> {
    let (_, data) = library_attachment(&app, &chat_id, &message_id, attachment_index)?;
    crate::document_library::export_library_attachment(data, destination)
}
// Scoped material metadata for the Obsidian assistant. The chat is selected by
// the user in the host UI; model arguments cannot change it. Never unpack image
// or attachment bytes during discovery, or inspect another chat's rows.
pub(crate) fn scoped_chat_materials(
    app: &tauri::AppHandle,
    chat_id: &str,
    query: &str,
    exact: bool,
    allow_attachments: bool,
    allow_materials: bool,
) -> Result<Vec<Value>, String> {
    if chat_id.is_empty() || chat_id.len() > 128 || query.len() > 4096 {
        return Err("Invalid material scope".into());
    }
    let db = database(app)?;
    let state = crate::document_library::load_library_state(app.clone())?;
    scoped_chat_materials_filtered(
        &db,
        chat_id,
        query,
        exact,
        allow_attachments,
        allow_materials,
        &|row| crate::storage_materials::visible(row, &state),
    )
}
#[cfg(test)]
fn scoped_chat_materials_at(
    db: &Connection,
    chat_id: &str,
    query: &str,
    exact: bool,
    allow_attachments: bool,
    allow_materials: bool,
) -> Result<Vec<Value>, String> {
    scoped_chat_materials_filtered(
        db,
        chat_id,
        query,
        exact,
        allow_attachments,
        allow_materials,
        &|_| true,
    )
}
pub(crate) fn storage_chat_metadata(
    app: &tauri::AppHandle,
    chat_id: &str,
) -> Result<Option<Value>, String> {
    let db = database(app)?;
    let raw: Option<String> = db
        .query_row("SELECT data FROM chats WHERE id=?1", [chat_id], |row| {
            row.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?;
    raw.map(|data| serde_json::from_str(&data).map_err(|e| e.to_string()))
        .transpose()
}
pub(crate) fn storage_chat_metadata_batch(
    app: &tauri::AppHandle,
    ids: &[String],
) -> Result<std::collections::HashMap<String, Value>, String> {
    let db = database(app)?;
    let mut stmt = db
        .prepare("SELECT data FROM chats WHERE id=?1")
        .map_err(|e| e.to_string())?;
    let mut records = std::collections::HashMap::new();
    for id in ids.iter().take(4096) {
        let raw: Option<String> = stmt
            .query_row([id], |row| row.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(data) = raw {
            records.insert(
                id.clone(),
                serde_json::from_str(&data).map_err(|e| e.to_string())?,
            );
        }
    }
    Ok(records)
}
pub(crate) fn storage_chat_candidates(
    app: &tauri::AppHandle,
    chat_id: &str,
    exact_id: Option<&str>,
    allow_attachments: bool,
    allow_materials: bool,
    filter: &dyn Fn(&Value) -> bool,
) -> Result<Vec<Value>, String> {
    let db = database(app)?;
    scoped_chat_materials_filtered(
        &db,
        chat_id,
        exact_id.unwrap_or(""),
        exact_id.is_some(),
        allow_attachments,
        allow_materials,
        filter,
    )
}
#[allow(clippy::too_many_arguments)]
fn scoped_chat_materials_filtered(
    db: &Connection,
    chat_id: &str,
    query: &str,
    exact: bool,
    allow_attachments: bool,
    allow_materials: bool,
    filter: &dyn Fn(&Value) -> bool,
) -> Result<Vec<Value>, String> {
    let mut statement = db
        .prepare("SELECT id,data FROM messages WHERE chat_id=?1 ORDER BY position DESC LIMIT 1500")
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([chat_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut seen = std::collections::HashSet::new();
    let mut results = Vec::new();
    let needle = query.trim().to_lowercase();
    let mut add = |id: &str,
                   name: &str,
                   kind: &str,
                   filename: &str,
                   storage_key: &str,
                   group_key: &str,
                   date: u64| {
        if id.is_empty() || id.len() > 4096 || !seen.insert(id.to_owned()) {
            return;
        }
        if exact {
            if id != query {
                return;
            }
        } else if !needle.is_empty()
            && !name.to_lowercase().contains(&needle)
            && !filename.to_lowercase().contains(&needle)
            && !id.to_lowercase().contains(&needle)
        {
            return;
        }
        if results.len() < 20 {
            let row = json!({"id":id,"kind":kind,"name":name.chars().take(240).collect::<String>(),"filename":filename.chars().take(200).collect::<String>(),"storageKey":storage_key,"groupKey":group_key,"date":date});
            if filter(&row) {
                results.push(row);
            }
        }
    };
    for row in rows {
        let (message_id, data) = row.map_err(|e| e.to_string())?;
        let msg: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
        if msg["supersededBy"].is_string() {
            continue;
        }
        let date = msg["sentAt"].as_u64().unwrap_or(0);
        let files = if allow_attachments {
            msg["attachments"].as_array()
        } else {
            None
        };
        for (idx, file) in files.into_iter().flatten().enumerate() {
            let name = unpack(db, file["name"].clone())?;
            let name = name.as_str().unwrap_or("");
            let ext = std::path::Path::new(name)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if ![
                "png", "jpg", "jpeg", "webp", "gif", "pdf", "docx", "pptx", "xlsx", "csv", "tsv",
                "md", "txt",
            ]
            .contains(&ext.as_str())
            {
                continue;
            }
            add(
                &format!("attachment:{message_id}:{idx}"),
                name,
                "attachment",
                name,
                &format!("{chat_id}-{message_id}-{idx}"),
                &format!("chat-user-{chat_id}-{message_id}"),
                date,
            );
        }
        if !allow_materials {
            continue;
        }
        let mut collect_image = |raw: &Value| -> Result<(), String> {
            let path_value = unpack(db, raw["path"].clone())?;
            let Some(path) = path_value.as_str() else {
                return Ok(());
            };
            if !allow_attachments
                && (path.starts_with("library-upload:")
                    || raw["userProvided"] == true
                    || raw["originalPath"]
                        .as_str()
                        .is_some_and(|path| path.starts_with("library-upload:")))
            {
                return Ok(());
            }
            if path.starts_with("data:") {
                return Ok(());
            };
            let name = path.rsplit('/').next().unwrap_or(path);
            let title_value = unpack(db, raw["prompt"].clone())?;
            let title = title_value
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(name);
            let original = raw["originalPath"].as_str().unwrap_or(path);
            add(
                &format!("image:{path}"),
                title,
                "image",
                name,
                &format!("image-{path}"),
                &format!("image-{original}"),
                raw["createdAt"].as_u64().unwrap_or(date),
            );
            Ok(())
        };
        for image in msg["generatedImages"].as_array().into_iter().flatten() {
            collect_image(image)?;
        }
        for event in msg["activity"].as_array().into_iter().flatten() {
            for image in event["subagent"]["generatedImages"]
                .as_array()
                .into_iter()
                .flatten()
            {
                collect_image(image)?;
            }
        }
        let mut collect_doc = |raw: &Value| -> Result<(), String> {
            let id_value = unpack(db, raw["id"].clone())?;
            if let Some(id) = id_value.as_str() {
                let name_value = unpack(db, raw["name"].clone())?;
                let name = name_value.as_str().unwrap_or("document");
                let request = raw["requestId"]
                    .as_str()
                    .or_else(|| msg["checkpointId"].as_str())
                    .unwrap_or(&message_id);
                add(
                    &format!("document:{id}"),
                    name,
                    "document",
                    name,
                    id,
                    &format!("chat-model-{chat_id}-{request}"),
                    raw["createdAt"].as_u64().unwrap_or(date),
                );
            }
            Ok(())
        };
        for event in msg["activity"].as_array().into_iter().flatten() {
            collect_doc(&event["artifact"])?;
            for doc in event["subagent"]["artifacts"]
                .as_array()
                .into_iter()
                .flatten()
            {
                collect_doc(doc)?;
            }
        }
    }
    Ok(results)
}

#[cfg(test)]
mod scoped_material_tests {
    use super::*;

    #[test]
    fn scoped_materials_select_chat_and_exact_id_without_decoding_payloads() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE messages(chat_id TEXT,position INTEGER,id TEXT,data TEXT);
            CREATE TABLE blobs(hash TEXT PRIMARY KEY,content TEXT NOT NULL);",
        )
        .unwrap();
        let insert = |chat: &str, position: i32, id: &str, data: Value| {
            db.execute(
                "INSERT INTO messages VALUES(?1,?2,?3,?4)",
                params![chat, position, id, data.to_string()],
            )
            .unwrap();
        };
        // Invalid blob reference deliberately proves discovery never unpacks payload bytes.
        let missing_blob = json!({"$cosmo_blob":"absent"});
        insert(
            "ordinary",
            1,
            "o1",
            json!({
                "generatedImages":[{"path":"ordinary/orange.png","prompt":"Two oranges","dataUrl":missing_blob}],
                "attachments":[{"name":"Manual.pdf","dataUrl":missing_blob}],
                "activity":[{"artifact":{"id":"doc-ordinary","name":"Description.docx","dataUrl":missing_blob}}]
            }),
        );
        insert(
            "project-chat",
            1,
            "p1",
            json!({
                "generatedImages":[{"path":"project/pear.png","prompt":"Pear"}],
                "activity":[{"subagent":{"artifacts":[{"id":"doc-project","name":"Report.docx"}]}}]
            }),
        );
        insert(
            "ordinary",
            0,
            "old",
            json!({"supersededBy":"o1","generatedImages":[{"path":"old/secret.png","prompt":"discarded"}]}),
        );
        let ordinary = scoped_chat_materials_at(&db, "ordinary", "", false, true, true).unwrap();
        assert_eq!(ordinary.len(), 3);
        assert_eq!(
            scoped_chat_materials_at(&db, "ordinary", "", false, false, true)
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            scoped_chat_materials_at(&db, "ordinary", "", false, true, false)
                .unwrap()
                .len(),
            1
        );
        assert!(
            scoped_chat_materials_at(&db, "ordinary", "", false, false, false)
                .unwrap()
                .is_empty()
        );
        assert!(ordinary
            .iter()
            .any(|item| item["id"] == "image:ordinary/orange.png"));
        assert!(ordinary.iter().any(|item| item["id"] == "attachment:o1:0"));
        assert!(ordinary
            .iter()
            .any(|item| item["id"] == "document:doc-ordinary"));
        assert!(!serde_json::to_string(&ordinary).unwrap().contains("absent"));
        assert_eq!(
            scoped_chat_materials_at(&db, "ordinary", "ORANGES", false, true, true)
                .unwrap()
                .len(),
            1
        );
        assert!(scoped_chat_materials_at(
            &db,
            "ordinary",
            "image:project/pear.png",
            true,
            true,
            true
        )
        .unwrap()
        .is_empty());
        assert!(
            scoped_chat_materials_at(&db, "ordinary", "old/secret", false, true, true)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            scoped_chat_materials_at(
                &db,
                "project-chat",
                "document:doc-project",
                true,
                true,
                true
            )
            .unwrap()
            .len(),
            1
        );
        assert!(
            scoped_chat_materials_at(&db, "missing", "", false, true, true)
                .unwrap()
                .is_empty()
        );
    }
}
