#[allow(dead_code)]
mod inference {
    #[derive(Clone, Copy, PartialEq, Eq)]
    pub(crate) enum LocalBackend {
        Llama,
    }
    impl LocalBackend {
        pub(crate) fn for_model(_model: &str) -> Self {
            Self::Llama
        }
    }
}
#[path = "../src/source_index.rs"]
mod source_index;
#[path = "../src/token_count.rs"]
mod token_count;
#[path = "../src/tokenizer_registry.rs"]
mod tokenizer_registry;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
fn main() {
    let file = std::env::args()
        .nth(1)
        .expect("isolated fixture database path");
    let db = Connection::open(file).unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON;CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,data TEXT);CREATE TABLE IF NOT EXISTS messages(chat_id TEXT REFERENCES chats(id) ON DELETE CASCADE,position INTEGER,id TEXT,role TEXT,data TEXT,PRIMARY KEY(chat_id,position));").unwrap();
    source_index::initialize(&db).unwrap();
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let request: Value = serde_json::from_str(&line).unwrap();
        let result = handle(&db, &request);
        println!(
            "{}",
            match result {
                Ok(value) => json!({"id":request["id"],"value":value}),
                Err(error) => json!({"id":request["id"],"error":error}),
            }
        );
        io::stdout().flush().unwrap();
    }
}
fn handle(db: &Connection, r: &Value) -> Result<Value, String> {
    let args = &r["args"];
    let chat = args["chatId"].as_str().unwrap_or("fixture");
    match r["name"].as_str().unwrap_or("") {
        "count_local_tokens" => {
            let model = args["model"].as_str().unwrap_or("qwen3.5:4b");
            let value = if let Some(text) = args["text"].as_str() {
                token_count::text_count(model, text)?
            } else {
                token_count::prompt_count(
                    model,
                    args["messages"].as_array().unwrap(),
                    args["think"].as_bool().unwrap_or(true),
                )?
            };
            Ok(serde_json::to_value(value).unwrap())
        }
        "save" => {
            db.execute("INSERT INTO chats(id,data) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",params![chat,args["metadata"].to_string()]).map_err(|e|e.to_string())?;
            for message in args["messages"].as_array().into_iter().flatten() {
                let position = message["position"].as_u64().unwrap() as usize;
                let value = &message["message"];
                db.execute("INSERT INTO messages(chat_id,position,id,role,data) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(chat_id,position) DO UPDATE SET id=excluded.id,role=excluded.role,data=excluded.data",params![chat,position as i64,value["id"].as_str().unwrap(),value["role"].as_str().unwrap(),value.to_string()]).map_err(|e|e.to_string())?;
                source_index::index_message(db, chat, position, value)?;
            }
            Ok(json!(true))
        }
        "load" => {
            let meta: String = db
                .query_row("SELECT data FROM chats WHERE id=?1", [chat], |row| {
                    row.get(0)
                })
                .map_err(|e| e.to_string())?;
            Ok(serde_json::from_str(&meta).unwrap())
        }
        "search_context_fragments" => source_index::search(
            db,
            chat,
            args["query"].as_str().unwrap(),
            args["beforePosition"].as_u64().unwrap() as usize,
        ),
        "delete" => {
            db.execute("DELETE FROM chats WHERE id=?1", [chat])
                .map_err(|e| e.to_string())?;
            Ok(json!(true))
        }
        _ => Err("unknown fixture command".into()),
    }
}
