use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub fn initialize(db: &Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS context_index_messages(chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,position INTEGER NOT NULL,fingerprint TEXT NOT NULL,PRIMARY KEY(chat_id,position));
      CREATE TABLE IF NOT EXISTS context_fragments(id INTEGER PRIMARY KEY,chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,message_id TEXT NOT NULL,position INTEGER NOT NULL,source TEXT NOT NULL,kind TEXT NOT NULL,start_line INTEGER NOT NULL,end_line INTEGER NOT NULL,partial INTEGER NOT NULL,body TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS context_fragments_chat ON context_fragments(chat_id,position);").map_err(|e|e.to_string())?;
    // Historical evidence only. No background file reads or extra permissions.
    db.execute_batch("CREATE TABLE IF NOT EXISTS context_source_events(chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,position INTEGER NOT NULL,ordinal INTEGER NOT NULL,source TEXT NOT NULL,event TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS context_source_events_lookup ON context_source_events(chat_id,source,position,ordinal);").map_err(|e|e.to_string())?;
    let has_order: bool = {
        let mut stmt = db
            .prepare("PRAGMA table_info(context_fragments)")
            .map_err(|e| e.to_string())?;
        let names = stmt
            .query_map([], |r| r.get::<_, String>(1))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        names.iter().any(|name| name == "snapshot_order")
    };
    if !has_order {
        db.execute_batch(
            "ALTER TABLE context_fragments ADD COLUMN snapshot_order INTEGER NOT NULL DEFAULT 0;
          DELETE FROM context_index_messages;",
        )
        .map_err(|e| e.to_string())?;
        // Only derived markers are reset. Existing history/fragments stay intact;
        // the normal bounded backfill repopulates evidence for old conversations.
    }
    // The bundled SQLite normally provides FTS5. Keep a bounded lexical fallback
    // for a future build without that extension, without breaking chat storage.
    let existed: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='context_fts')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if db.execute_batch("CREATE VIRTUAL TABLE IF NOT EXISTS context_fts USING fts5(body,source,content='context_fragments',content_rowid='id',tokenize='unicode61');
      CREATE TRIGGER IF NOT EXISTS context_fts_insert AFTER INSERT ON context_fragments BEGIN INSERT INTO context_fts(rowid,body,source) VALUES(new.id,new.body,new.source); END;
      CREATE TRIGGER IF NOT EXISTS context_fts_delete AFTER DELETE ON context_fragments BEGIN INSERT INTO context_fts(context_fts,rowid,body,source) VALUES('delete',old.id,old.body,old.source); END;").is_err() { return Ok(()); }
    if !existed {
        db.execute("INSERT INTO context_fts(context_fts) VALUES('rebuild')", [])
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn readable(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return text.to_owned();
    }
    if let Some(items) = value.as_array() {
        return items
            .iter()
            .map(readable)
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
    }
    if let Some(map) = value.as_object() {
        // Only known text fields: never index base64 images or executable arguments.
        return ["text", "content", "pages", "slides", "results", "stdout"]
            .iter()
            .filter_map(|key| map.get(*key))
            .map(readable)
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
    }
    String::new()
}

fn source_key(source: &str) -> String {
    source
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}

pub fn index_message(
    db: &Connection,
    chat: &str,
    position: usize,
    message: &Value,
) -> Result<(), String> {
    if matches!(
        message["run"]["status"].as_str(),
        Some("running" | "compacting")
    ) {
        return Ok(());
    }
    let id = message["id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("{chat}-{position}"));
    let mut sources: Vec<(String, String, String, bool, usize)> = Vec::new();
    let mut events: Vec<(String, String, usize)> = Vec::new();
    if message["supersededBy"].is_null() && message["run"]["demo"].as_bool() != Some(true) {
        if let Some(text) = message["text"].as_str() {
            sources.push((
                format!("message:{id}"),
                message["role"].as_str().unwrap_or("user").to_owned(),
                text.to_owned(),
                false,
                0,
            ));
        }
        for (index, item) in message["attachments"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            if let Some(text) = item["extractedText"].as_str() {
                sources.push((
                    format!(
                        "attachment:{index}:{}",
                        item["name"].as_str().unwrap_or("document")
                    ),
                    "attachment".into(),
                    text.to_owned(),
                    item["documentInfo"]["truncated"].as_bool() == Some(true),
                    0,
                ));
            }
        }
        for item in message["webPages"].as_array().into_iter().flatten() {
            if let Some(text) = item["text"].as_str().filter(|text| !text.is_empty()) {
                sources.push((
                    item["url"].as_str().unwrap_or("page").to_owned(),
                    "web".into(),
                    text.to_owned(),
                    item["truncated"].as_bool() == Some(true),
                    0,
                ));
            }
        }
        let mut paths =
            std::collections::HashMap::<String, std::collections::VecDeque<String>>::new();
        for (ordinal, item) in message["toolTrace"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            for call in item["tool_calls"].as_array().into_iter().flatten() {
                if let Some(name) = call["function"]["name"].as_str() {
                    let args = &call["function"]["arguments"];
                    let label = args["path"]
                        .as_str()
                        .or_else(|| args["url"].as_str())
                        .map(str::to_owned)
                        .unwrap_or_else(|| {
                            if args["paths"].is_array() {
                                args["paths"].to_string()
                            } else {
                                name.to_owned()
                            }
                        });
                    paths.entry(name.to_owned()).or_default().push_back(label);
                }
            }
            if item["role"].as_str() != Some("tool") {
                continue;
            }
            let name = item["tool_name"].as_str().unwrap_or("");
            let source = paths
                .get_mut(name)
                .and_then(|items| items.pop_front())
                .unwrap_or_else(|| name.to_owned());
            if let Some(content) = item["content"].as_str() {
                let result = serde_json::from_str::<Value>(content).unwrap_or(json!({}));
                // A verified mutation invalidates earlier snapshots, even within one reply.
                let failed =
                    !result["error"].is_null() || result["isError"].as_bool() == Some(true);
                if ["write_file", "edit_file", "delete_path"].contains(&name)
                    && result["verification"]["changed"].as_bool() != Some(false)
                    && ((!failed && result["verification"]["status"].as_str() == Some("verified"))
                        || result["resultMayHaveChanged"].as_bool() == Some(true))
                {
                    let event = if name == "delete_path" {
                        "deleted"
                    } else {
                        "changed"
                    };
                    events.push((source_key(&source), event.into(), ordinal));
                    if let Some(path) = result["verification"]["path"].as_str() {
                        events.push((source_key(path), event.into(), ordinal));
                    }
                }
                if failed {
                    continue;
                }
                if ![
                    "read_text_file",
                    "read_multiple_files",
                    "read_document",
                    "read_web_page",
                    "code_search",
                ]
                .contains(&name)
                {
                    continue;
                }
                let text = readable(&result);
                if !text.is_empty() {
                    if ["read_text_file", "read_document"].contains(&name) {
                        events.push((source_key(&source), "read".into(), ordinal));
                    }
                    sources.push((source, "tool-read".into(), text, true, ordinal));
                }
            }
        }
    }
    let fingerprint = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(2, &sources, &events)).map_err(|e| e.to_string())?)
    );
    let old: Option<String> = db
        .query_row(
            "SELECT fingerprint FROM context_index_messages WHERE chat_id=?1 AND position=?2",
            params![chat, position as i64],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if old.as_deref() == Some(&fingerprint) {
        return Ok(());
    }
    db.execute(
        "DELETE FROM context_fragments WHERE chat_id=?1 AND position=?2",
        params![chat, position as i64],
    )
    .map_err(|e| e.to_string())?;
    db.execute(
        "DELETE FROM context_source_events WHERE chat_id=?1 AND position=?2",
        params![chat, position as i64],
    )
    .map_err(|e| e.to_string())?;
    for (source, event, ordinal) in events {
        db.execute("INSERT INTO context_source_events(chat_id,position,ordinal,source,event) VALUES(?1,?2,?3,?4,?5)",params![chat,position as i64,ordinal as i64,source,event]).map_err(|e|e.to_string())?;
    }
    for (source, kind, text, source_partial, ordinal) in sources {
        // Index bounded source text; originals remain intact in message/blob storage.
        let bounded = text.chars().take(120_000).collect::<String>();
        let partial = source_partial || bounded.len() < text.len();
        let mut body = String::new();
        let mut start = 1;
        let mut end = 0;
        let mut fence = false;
        let insert = |body: &str, start: usize, end: usize| -> Result<(), String> {
            if body.trim().is_empty() {
                return Ok(());
            }
            db.execute("INSERT INTO context_fragments(chat_id,message_id,position,source,kind,start_line,end_line,partial,body,snapshot_order) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![chat,id,position as i64,source,kind,start as i64,end as i64,partial,body,ordinal as i64]).map_err(|e|e.to_string())?;
            Ok(())
        };
        for (number, line) in bounded.lines().enumerate() {
            let trimmed = line.trim_start();
            let boundary = !fence
                && (trimmed.starts_with('#')
                    || trimmed.starts_with("Страница ")
                    || trimmed.starts_with("Page ")
                    || trimmed.starts_with("Слайд ")
                    || trimmed.starts_with("Slide ")
                    || trimmed.starts_with("fn ")
                    || trimmed.starts_with("pub fn ")
                    || trimmed.starts_with("function ")
                    || trimmed.starts_with("export function ")
                    || trimmed.starts_with("def ")
                    || trimmed.starts_with("class "));
            if !body.is_empty() && (boundary || body.len() + line.len() > 6_000) {
                insert(&body, start, end)?;
                body.clear();
                start = number + 1;
            }
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                fence = !fence;
            }
            // Exceptionally long lines are split on character boundaries.
            if line.len() > 6_000 {
                if !body.is_empty() {
                    insert(&body, start, end)?;
                    body.clear();
                }
                let mut part = String::new();
                for c in line.chars() {
                    part.push(c);
                    if part.len() >= 6_000 {
                        insert(&part, number + 1, number + 1)?;
                        part.clear();
                    }
                }
                insert(&part, number + 1, number + 1)?;
                start = number + 2;
            } else {
                body.push_str(line);
                body.push('\n');
                end = number + 1;
            }
        }
        insert(&body, start, end)?;
    }
    db.execute("INSERT INTO context_index_messages(chat_id,position,fingerprint) VALUES(?1,?2,?3) ON CONFLICT(chat_id,position) DO UPDATE SET fingerprint=excluded.fingerprint",params![chat,position as i64,fingerprint]).map_err(|e|e.to_string())?;
    Ok(())
}

pub fn search(db: &Connection, chat: &str, query: &str, before: usize) -> Result<Value, String> {
    let stop = [
        "the",
        "and",
        "with",
        "that",
        "this",
        "please",
        "what",
        "сделай",
        "давай",
        "пожалуйста",
        "нужно",
        "тогда",
        "также",
        "чтобы",
        "можешь",
        "который",
        "это",
        "как",
        "для",
        "или",
        "мне",
    ];
    let mut seen = std::collections::HashSet::new();
    let terms = query
        .split(|c: char| !c.is_alphanumeric() && c != '_')
        .filter(|word| word.chars().count() >= 3)
        .map(str::to_lowercase)
        .filter(|word| !stop.contains(&word.as_str()))
        .filter(|word| seen.insert(word.clone()))
        .take(48)
        .collect::<Vec<_>>();
    let pending:i64=db.query_row("SELECT count(*) FROM messages m LEFT JOIN context_index_messages i ON i.chat_id=m.chat_id AND i.position=m.position WHERE m.chat_id=?1 AND m.position<?2 AND i.position IS NULL",params![chat,before as i64],|r|r.get(0)).map_err(|e|e.to_string())?;
    if terms.is_empty() {
        return Ok(json!({"fragments":[],"pendingMessages":pending}));
    }
    let has_fts: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='context_fts')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let (sql, pattern) = if has_fts {
        ("SELECT f.message_id,f.position,f.source,f.kind,f.start_line,f.end_line,f.partial,f.body,f.snapshot_order FROM context_fts JOIN context_fragments f ON f.id=context_fts.rowid WHERE context_fts MATCH ?1 AND f.chat_id=?2 AND f.position<?3 ORDER BY bm25(context_fts),f.position DESC LIMIT 48".to_owned(),terms.iter().map(|word|format!("\"{word}\"*")).collect::<Vec<_>>().join(" OR "))
    } else {
        ("SELECT message_id,position,source,kind,start_line,end_line,partial,body,snapshot_order FROM context_fragments WHERE chat_id=?2 AND position<?3 AND body LIKE ?1 ESCAPE '\\' ORDER BY position DESC LIMIT 48".to_owned(),format!("%{}%",terms[0].replace('_',"\\_")))
    };
    let mut stmt = db.prepare(&sql).map_err(|e| e.to_string())?;
    let rows=stmt.query_map(params![pattern,chat,before as i64],|r|Ok(json!({"messageId":r.get::<_,String>(0)?,"position":r.get::<_,i64>(1)?,"source":r.get::<_,String>(2)?,"kind":r.get::<_,String>(3)?,"startLine":r.get::<_,i64>(4)?,"endLine":r.get::<_,i64>(5)?,"partial":r.get::<_,bool>(6)?,"text":r.get::<_,String>(7)?,"snapshotOrder":r.get::<_,i64>(8)?}))).map_err(|e|e.to_string())?;
    let mut fragments = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    for fragment in &mut fragments {
        if fragment["kind"].as_str() != Some("tool-read") {
            continue;
        }
        let source = fragment["source"].as_str().unwrap_or("");
        let keys =
            serde_json::from_str::<Vec<String>>(source).unwrap_or_else(|_| vec![source.to_owned()]);
        fragment["freshness"] = json!("historical-unverified");
        for key in keys {
            let latest:Option<(i64,i64,String)>=db.query_row("SELECT position,ordinal,event FROM context_source_events WHERE chat_id=?1 AND (source=?2 OR (event='deleted' AND substr(?2,1,length(source)+1)=source||'/')) AND position<?3 ORDER BY position DESC,ordinal DESC LIMIT 1",params![chat,source_key(&key),before as i64],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|e|e.to_string())?;
            if let Some((position, ordinal, event)) = latest {
                let snapshot = (
                    fragment["position"].as_i64().unwrap_or(0),
                    fragment["snapshotOrder"].as_i64().unwrap_or(0),
                );
                if (position, ordinal) > snapshot {
                    if fragment["freshness"].as_str() != Some("changed") {
                        fragment["freshness"] = json!(if event == "read" {
                            "superseded"
                        } else {
                            "changed"
                        });
                    }
                    fragment["newerEvidencePosition"] = json!(position);
                }
            }
        }
    }
    // Keep old evidence searchable for historical questions, but prefer non-stale hits.
    fragments.sort_by_key(|f| matches!(f["freshness"].as_str(), Some("changed" | "superseded")));
    fragments.truncate(12);
    Ok(json!({"fragments":fragments,"pendingMessages":pending}))
}
