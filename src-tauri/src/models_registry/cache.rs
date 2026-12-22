// SQLite persistence accepts only validated catalogs and versioned bounded snapshots.
use super::catalog::parse;
use super::modalities::parse_modalities_catalog;
use super::{CACHE_SCHEMA_VERSION, PROVIDERS};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{SystemTime, UNIX_EPOCH},
};

type ProviderIndex = HashMap<String, HashMap<String, Value>>;
type CachedProviderIndexes = (ProviderIndex, ProviderIndex, i64);
type CachedCatalog = (HashMap<String, Value>, i64);

pub(super) fn prepare(db: &rusqlite::Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS models_dev_cache(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL, checked_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS openrouter_modalities_cache(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL, checked_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS openrouter_image_models_cache(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL, checked_at INTEGER NOT NULL);",
    )
    .map_err(|e| e.to_string())
}
pub(super) fn db(app: &tauri::AppHandle) -> Result<rusqlite::Connection, String> {
    let db = crate::storage::workspace_db(&crate::storage::root(app)?)?;
    prepare(&db)?;
    Ok(db)
}
pub(super) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
pub(super) fn load_cached(
    db: &rusqlite::Connection,
) -> Result<Option<CachedProviderIndexes>, String> {
    use rusqlite::OptionalExtension;
    let row: Option<(String, i64)> = db
        .query_row(
            "SELECT data,checked_at FROM models_dev_cache WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(row.and_then(|(data, time)| {
        if data.len() > 8 * 1024 * 1024 {
            return None;
        }
        let root: Value = serde_json::from_str(&data).ok()?;
        // Invalidate legacy v1 caches that were stored before full MIME modalities existed.
        if root["schemaVersion"].as_u64().unwrap_or(1) < CACHE_SCHEMA_VERSION {
            return None;
        }
        let models = parse(&data).ok()?;
        let modalities = parse_modalities_catalog(&data).ok()?;
        Some((models, modalities, time))
    }))
}
pub(super) fn load_cached_openrouter(
    db: &rusqlite::Connection,
) -> Result<Option<CachedCatalog>, String> {
    use rusqlite::OptionalExtension;
    let row: Option<(String, i64)> = db
        .query_row(
            "SELECT data,checked_at FROM openrouter_modalities_cache WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(row.and_then(|(data, time)| {
        if data.len() > 4 * 1024 * 1024 {
            return None;
        }
        let parsed: HashMap<String, Value> = serde_json::from_str(&data).ok()?;
        Some((parsed, time))
    }))
}
pub(super) fn load_cached_openrouter_images(
    db: &rusqlite::Connection,
) -> Result<Option<CachedCatalog>, String> {
    use rusqlite::OptionalExtension;
    let row: Option<(String, i64)> = db
        .query_row(
            "SELECT data,checked_at FROM openrouter_image_models_cache WHERE id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(row.and_then(|(data, time)| {
        if data.len() > 4 * 1024 * 1024 {
            return None;
        }
        let parsed: HashMap<String, Value> = serde_json::from_str(&data).ok()?;
        Some((parsed, time))
    }))
}
pub(super) fn store(
    db: &rusqlite::Connection,
    raw: &str,
) -> Result<(ProviderIndex, ProviderIndex), String> {
    let parsed = parse(raw)?;
    let modalities_index = parse_modalities_catalog(raw)?;
    let root: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let mut compact = serde_json::Map::new();
    compact.insert("schemaVersion".into(), json!(CACHE_SCHEMA_VERSION));
    for (provider, _) in PROVIDERS {
        let mut models = serde_json::Map::new();
        if let Some(src_models) = root[provider]["models"].as_object() {
            for (id, item) in src_models {
                let in_chat = parsed.get(provider).is_some_and(|m| m.contains_key(id));
                let in_mod = modalities_index
                    .get(provider)
                    .is_some_and(|m| m.contains_key(id));
                if !in_chat && !in_mod {
                    continue;
                }
                let chat_entry = parsed.get(provider).and_then(|m| m.get(id));
                let mut entry = json!({
                    "id": item["id"],
                    "modalities": item["modalities"],
                });
                if let Some(model_type) = item.get("type").filter(|v| v.is_string()) {
                    entry["type"] = model_type.clone();
                }
                if let Some(canonical) = item.get("canonical_id").filter(|v| v.is_string()) {
                    entry["canonical_id"] = canonical.clone();
                }
                if let Some(api_obj) = item.get("api").and_then(Value::as_object) {
                    let mut saved_api = serde_json::Map::new();
                    for ep in ["chat-completions", "images", "generate-content"] {
                        if let Some(base_url) = api_obj
                            .get(ep)
                            .and_then(|v| v.get("base_url"))
                            .filter(|v| v.is_string())
                        {
                            saved_api.insert(ep.into(), json!({"base_url": base_url}));
                        }
                    }
                    if !saved_api.is_empty() {
                        entry["api"] = Value::Object(saved_api);
                    }
                }
                if let Some(ce) = chat_entry {
                    entry["capabilities"] = json!({
                        "reasoning": item["capabilities"]["reasoning"],
                        "vision": {"supported": ce["imageInput"]},
                    });
                    entry["limit"] = json!({
                        "context": ce["contextWindow"],
                        "output": ce["outputLimit"],
                    });
                    entry["cost"] = ce["pricing"].clone();
                } else if let Some(caps) = item.get("capabilities").filter(|v| v.is_object()) {
                    entry["capabilities"] = json!({
                        "vision": caps["vision"],
                        "image_generation": caps["image_generation"],
                    });
                }
                models.insert(id.clone(), entry);
            }
        }
        compact.insert(provider.into(), json!({"models": models}));
    }
    let saved = Value::Object(compact).to_string();
    if saved.len() > 8 * 1024 * 1024 {
        return Err("Обработанный каталог Models.dev слишком большой".into());
    }
    db.execute("INSERT INTO models_dev_cache(id,data,checked_at) VALUES(1,?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data,checked_at=excluded.checked_at",rusqlite::params![saved,now()]).map_err(|e|e.to_string())?;
    Ok((parsed, modalities_index))
}
