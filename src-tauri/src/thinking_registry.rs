use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, RwLock},
    time::Duration,
};
use tauri::Emitter;

const SOURCE: &str = "https://aistudio.google.com/docs/thinking.md";
const SNAPSHOT: &str = include_str!("google_thinking_snapshot.md");
static REGISTRY: LazyLock<RwLock<HashMap<String, Value>>> =
    LazyLock::new(|| RwLock::new(parse(SNAPSHOT).expect("Bundled thinking table must be valid")));

fn parse(document: &str) -> Result<HashMap<String, Value>, String> {
    let mut lines = document.lines();
    if !lines.any(|line| line.trim() == "| Model | Default Thinking | Levels Supported |") {
        return Err("Thinking table not found".into());
    }
    let mut found = HashMap::new();
    for line in lines {
        let text = line.trim();
        if !text.starts_with('|') {
            if !found.is_empty() {
                break;
            }
            continue;
        }
        let fields: Vec<&str> = text.trim_matches('|').split('|').map(str::trim).collect();
        if fields.len() != 3 {
            return Err("Invalid thinking table".into());
        }
        let model = fields[0].trim_matches('`');
        if model.starts_with('-') {
            continue;
        }
        if !model.starts_with("gemini-")
            || model.len() > 100
            || !model
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'.' | b'-'))
        {
            return Err("Invalid model identifier".into());
        }
        // An Off default requires explicit disable semantics that this table alone does not specify.
        if fields[1] == "Off" {
            continue;
        }
        let default = if fields[1] == "On" {
            None
        } else {
            Some(
                fields[1]
                    .strip_prefix("On (")
                    .and_then(|v| v.strip_suffix(')'))
                    .ok_or("Invalid model default")?,
            )
        };
        let values: Vec<&str> = fields[2].split(',').map(str::trim).collect();
        if values.is_empty()
            || values.len() > 5
            || values
                .iter()
                .any(|v| !matches!(*v, "minimal" | "low" | "medium" | "high" | "xhigh"))
            || default.is_some_and(|v| !values.contains(&v))
        {
            return Err("Invalid thinking levels".into());
        }
        if found.insert(model.to_owned(),json!({"mode":"levels","values":values,"default":default,"reason":"google_registry"})).is_some(){return Err("Duplicate model".into());}
    }
    if found.len() < 2 {
        return Err("Incomplete thinking table".into());
    }
    Ok(found)
}

pub fn lookup(model: &str) -> Option<Value> {
    REGISTRY
        .read()
        .ok()?
        .get(model.trim().trim_start_matches("models/"))
        .cloned()
}
fn prepare(db: &rusqlite::Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS thinking_registry_cache(source TEXT PRIMARY KEY, document TEXT NOT NULL, updated_at INTEGER NOT NULL)").map_err(|e|e.to_string())
}
fn cache(app: &tauri::AppHandle) -> Result<rusqlite::Connection, String> {
    let db = crate::storage::workspace_db(&crate::storage::root(app)?)?;
    prepare(&db)?;
    Ok(db)
}
fn cached(db: &rusqlite::Connection) -> Result<Option<HashMap<String, Value>>, String> {
    use rusqlite::OptionalExtension;
    let document: Option<String> = db
        .query_row(
            "SELECT document FROM thinking_registry_cache WHERE source=?1",
            [SOURCE],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(document
        .filter(|document| document.len() <= 512 * 1024)
        .and_then(|document| parse(&document).ok()))
}
fn store(db: &rusqlite::Connection, document: &str) -> Result<HashMap<String, Value>, String> {
    if document.len() > 512 * 1024 {
        return Err("Registry too large".into());
    }
    let parsed = parse(document)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    db.execute("INSERT INTO thinking_registry_cache(source,document,updated_at) VALUES(?1,?2,?3) ON CONFLICT(source) DO UPDATE SET document=excluded.document,updated_at=excluded.updated_at",rusqlite::params![SOURCE,document,now]).map_err(|e|e.to_string())?;
    Ok(parsed)
}
fn load(app: &tauri::AppHandle) -> Result<(), String> {
    if let Some(parsed) = cached(&cache(app)?)? {
        *REGISTRY.write().map_err(|e| e.to_string())? = parsed;
    }
    Ok(())
}
async fn refresh(app: &tauri::AppHandle) -> Result<(), String> {
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = http
        .get(SOURCE)
        .header("User-Agent", "CosmoCode/0.1")
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > 512 * 1024 {
            return Err("Registry too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let document = String::from_utf8(bytes).map_err(|e| e.to_string())?;
    let parsed = store(&cache(app)?, &document)?;
    *REGISTRY.write().map_err(|e| e.to_string())? = parsed;
    let _ = app.emit("cosmocode-thinking-registry-updated", ());
    Ok(())
}
pub fn start(app: &tauri::AppHandle) {
    let _ = load(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let _ = refresh(&app).await;
            tokio::time::sleep(Duration::from_secs(12 * 60 * 60)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_official_rows_and_rejects_untrusted_shapes() {
        let values = parse(SNAPSHOT).unwrap();
        assert_eq!(
            values["gemini-4-neon"]["values"],
            json!(["low", "medium", "high", "xhigh"])
        );
        assert_eq!(values["gemini-4-neon"]["default"], "high");
        assert!(!values.contains_key("gemini-2.5-flash-lite"));
        let future="| Model | Default Thinking | Levels Supported |\n| --- | --- | --- |\n| gemini-9-new | On (medium) | low, medium, high |\n| gemini-9-mini | On (low) | low, high |\n";
        assert_eq!(parse(future).unwrap()["gemini-9-new"]["default"], "medium");
        assert!(parse(&future.replace("low, high", "low, injected")).is_err());
        assert!(parse("invalid").is_err());
    }
    #[test]
    fn valid_copy_survives_failed_refresh_and_reopen() {
        let path = std::env::temp_dir().join(format!(
            "cosmocode-registry-{}.db",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        {
            let db = rusqlite::Connection::open(&path).unwrap();
            prepare(&db).unwrap();
            store(&db, SNAPSHOT).unwrap();
            assert!(store(&db, "broken document").is_err());
        }
        let db = rusqlite::Connection::open(&path).unwrap();
        assert_eq!(
            cached(&db).unwrap().unwrap()["gemini-4-neon"]["default"],
            "high"
        );
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    #[ignore]
    fn parses_downloaded_google_document() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../output/google-thinking-test.md");
        let document = std::fs::read_to_string(path).unwrap();
        let values = parse(&document).unwrap();
        assert_eq!(
            values["gemini-4-neon"]["values"],
            json!(["low", "medium", "high", "xhigh"])
        );
        assert!(values.len() >= 10);
        println!("Parsed {} Google models", values.len());
    }
}
