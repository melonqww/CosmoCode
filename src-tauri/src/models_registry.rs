use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, RwLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Emitter;
const URL: &str = "https://models.dev/experimental/v2.0/api.json?type=chat";
const SNAPSHOT: &str = include_str!("models_dev_snapshot.json");
const PROVIDERS: [(&str, &str); 5] = [
    ("openai", "https://api.openai.com/v1"),
    (
        "google",
        "https://generativelanguage.googleapis.com/v1beta/openai",
    ),
    ("deepseek", "https://api.deepseek.com/v1"),
    ("xai", "https://api.x.ai/v1"),
    ("openrouter", "https://openrouter.ai/api/v1"),
];
static BUNDLED_PRICING: LazyLock<HashMap<String, HashMap<String, Value>>> = LazyLock::new(|| {
    let root: Value = serde_json::from_str(SNAPSHOT).unwrap_or(Value::Null);
    PROVIDERS
        .iter()
        .map(|(provider, _)| {
            (
                (*provider).to_owned(),
                root[*provider]["models"]
                    .as_object()
                    .map(|models| {
                        models
                            .iter()
                            .filter_map(|(id, item)| {
                                item.get("cost")
                                    .filter(|v| v.is_object())
                                    .map(|cost| (id.clone(), cost.clone()))
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            )
        })
        .collect()
});
static MODELS: LazyLock<RwLock<HashMap<String, HashMap<String, Value>>>> =
    LazyLock::new(|| RwLock::new(parse(SNAPSHOT).expect("Invalid bundled models.dev snapshot")));
fn canonical_base(raw: &str) -> &str {
    let trimmed = raw.trim_end_matches('/');
    if trimmed == "https://api.deepseek.com" {
        "https://api.deepseek.com/v1"
    } else {
        trimmed
    }
}

fn parse(raw: &str) -> Result<HashMap<String, HashMap<String, Value>>, String> {
    let root: Value = serde_json::from_str(raw).map_err(|_| "Некорректный каталог Models.dev")?;
    let mut registry = HashMap::new();
    for (provider, base) in PROVIDERS {
        let mut found = HashMap::new();
        if let Some(models) = root[provider]["models"].as_object() {
            if models.len() > 10000 {
                return Err("Каталог моделей слишком большой".into());
            }
            for (id, item) in models {
                if id.len() > 256
                    || id.is_empty()
                    || item["id"].as_str() != Some(id)
                    || item["api"]["chat-completions"]["base_url"]
                        .as_str()
                        .map(canonical_base)
                        != Some(base)
                {
                    continue;
                }
                let reasoning = &item["capabilities"]["reasoning"];
                let image_input = crate::model_vision::metadata_image_input(item);
                let context = item["limit"]["context"]
                    .as_u64()
                    .filter(|value| *value > 0 && *value <= 100_000_000);
                let output_limit = item["limit"]["output"]
                    .as_u64()
                    .filter(|value| *value > 0 && *value <= 100_000_000);
                let empty = Vec::new();
                let efforts = reasoning["effort"].as_array().unwrap_or(&empty);
                let recognized = reasoning["supported"] == true
                    && !efforts.iter().any(|v| {
                        !matches!(
                            v.as_str(),
                            Some(
                                "default"
                                    | "none"
                                    | "minimal"
                                    | "low"
                                    | "medium"
                                    | "high"
                                    | "xhigh"
                                    | "max"
                            )
                        )
                    });
                let mut levels: Vec<&str> = if recognized {
                    ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
                        .into_iter()
                        .filter(|s| efforts.iter().any(|v| v.as_str() == Some(s)))
                        .collect()
                } else {
                    Vec::new()
                };
                // xAI documents that xhigh is mapped to high on Grok 4.5; do not present it as a distinct level.
                if provider == "xai" && id == "grok-4.5" {
                    levels.retain(|value| *value != "xhigh");
                }
                if !levels.is_empty() && reasoning["toggle"] == true && !levels.contains(&"none") {
                    levels.insert(0, "none");
                }
                // Models.dev records Gemma 4's on/off switch without an effort list.  Only
                // apply Google's documented mapping to its own endpoint and Gemma 4 family.
                let gemma_toggle = provider == "google"
                    && id.starts_with("gemma-4-")
                    && reasoning["supported"] == true
                    && reasoning["toggle"] == true
                    && levels.is_empty();
                let router_toggle = provider == "openrouter"
                    && reasoning["supported"] == true
                    && reasoning["toggle"] == true
                    && efforts.is_empty();
                let toggle = gemma_toggle || router_toggle;
                if levels.is_empty() && context.is_none() && !toggle && image_input.is_none() {
                    continue;
                }
                let default = reasoning["default"]["value"]
                    .as_str()
                    .filter(|v| reasoning["default"]["type"] == "effort" && levels.contains(v));
                let reason = if gemma_toggle {
                    "google_gemma_toggle"
                } else if router_toggle {
                    "openrouter_toggle"
                } else if provider == "openrouter" {
                    "openrouter_metadata"
                } else {
                    "models_dev_metadata"
                };
                let values = if toggle {
                    json!([false, true])
                } else {
                    json!(levels)
                };
                found.insert(id.to_owned(),json!({"mode":if toggle {"toggle"}else if levels.is_empty(){"unknown"}else{"levels"},"values":values,"default":default,"reason":reason,"canToggle":reasoning["supported"]==true && reasoning["toggle"]==true,"contextWindow":context,"outputLimit":output_limit,"imageInput":image_input,"pricing":item.get("cost").filter(|v|v.is_object()).cloned().or_else(||BUNDLED_PRICING.get(provider).and_then(|models|models.get(id)).cloned())}));
            }
        } else {
            return Err(format!(
                "В каталоге Models.dev отсутствует провайдер {provider}"
            ));
        }
        registry.insert(provider.to_owned(), found);
    }
    if registry.values().map(HashMap::len).sum::<usize>() < 10 {
        return Err("Каталог Models.dev не содержит достаточно поддерживаемых моделей".into());
    }
    Ok(registry)
}
fn prepare(db: &rusqlite::Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS models_dev_cache(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL, checked_at INTEGER NOT NULL)").map_err(|e|e.to_string())
}
fn db(app: &tauri::AppHandle) -> Result<rusqlite::Connection, String> {
    let db = crate::storage::workspace_db(&crate::storage::root(app)?)?;
    prepare(&db)?;
    Ok(db)
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn load_cached(
    db: &rusqlite::Connection,
) -> Result<Option<(HashMap<String, HashMap<String, Value>>, i64)>, String> {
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
        if data.len() <= 8 * 1024 * 1024 {
            parse(&data).ok().map(|v| (v, time))
        } else {
            None
        }
    }))
}
pub fn load(app: &tauri::AppHandle) {
    if let Ok(db) = db(app) {
        if let Ok(Some((models, _))) = load_cached(&db) {
            if let Ok(mut cache) = MODELS.write() {
                *cache = models;
            }
        }
    }
}
pub fn lookup(base: &str, model: &str) -> Option<Value> {
    let u = reqwest::Url::parse(base).ok()?;
    if u.scheme() != "https"
        || u.username() != ""
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return None;
    }
    let clean = canonical_base(base);
    let (provider, _) = PROVIDERS.iter().find(|(_, url)| *url == clean)?;
    MODELS.read().ok()?.get(*provider)?.get(model).cloned()
}
#[tauri::command]
pub fn models_dev_context(base_url: String, model: String) -> Option<u64> {
    lookup(&base_url, &model)?.get("contextWindow")?.as_u64()
}

/// Best-effort lookup of a local model tag (e.g. "qwen3.5:4b", "gemma4:12b")
/// against Models.dev entries that publish an explicit `limit.output`.
pub fn local_output_limit(model_tag: &str) -> Option<u32> {
    let norm = |s: &str| -> String {
        s.to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect()
    };
    let needle = norm(model_tag.trim());
    if needle.len() < 4 {
        return None;
    }
    let all = MODELS.read().ok()?;
    for provider in ["openrouter", "google", "deepseek", "openai"] {
        let Some(models) = all.get(provider) else {
            continue;
        };
        for (id, item) in models {
            let Some(out) = item.get("outputLimit").and_then(Value::as_u64) else {
                continue;
            };
            let bare = id.rsplit('/').next().unwrap_or(id);
            let candidate = norm(bare);
            if candidate == needle || candidate.starts_with(&needle) || needle.starts_with(&candidate)
            {
                return u32::try_from(out).ok().filter(|&v| v >= 256);
            }
        }
    }
    None
}
#[tauri::command]
pub fn models_dev_pricing(base_url: String) -> HashMap<String, Value> {
    let clean = canonical_base(&base_url);
    let Some((provider, _)) = PROVIDERS.iter().find(|(_, url)| *url == clean) else {
        return HashMap::new();
    };
    MODELS
        .read()
        .ok()
        .and_then(|all| {
            all.get(*provider).map(|models| {
                models
                    .iter()
                    .filter_map(|(id, item)| {
                        item.get("pricing")
                            .filter(|price| price.is_object())
                            .map(|price| (id.clone(), price.clone()))
                    })
                    .collect()
            })
        })
        .unwrap_or_default()
}
fn store(
    db: &rusqlite::Connection,
    raw: &str,
) -> Result<HashMap<String, HashMap<String, Value>>, String> {
    let parsed = parse(raw)?;
    let root: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let mut compact = serde_json::Map::new();
    for (provider, _) in PROVIDERS {
        let mut models = serde_json::Map::new();
        if let Some(entries) = parsed.get(provider) {
            for id in entries.keys() {
                let item = &root[provider]["models"][id];
                models.insert(id.clone(),json!({"id":item["id"],"api":{"chat-completions":{"base_url":item["api"]["chat-completions"]["base_url"]}},"capabilities":{"reasoning":item["capabilities"]["reasoning"],"vision":{"supported":entries[id]["imageInput"]}},"limit":{"context":entries[id]["contextWindow"]},"cost":entries[id]["pricing"]}));
            }
        }
        compact.insert(provider.into(), json!({"models":models}));
    }
    let saved = Value::Object(compact).to_string();
    if saved.len() > 8 * 1024 * 1024 {
        return Err("Обработанный каталог Models.dev слишком большой".into());
    }
    db.execute("INSERT INTO models_dev_cache(id,data,checked_at) VALUES(1,?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data,checked_at=excluded.checked_at",rusqlite::params![saved,now()]).map_err(|e|e.to_string())?;
    Ok(parsed)
}
pub async fn refresh(app: &tauri::AppHandle, force: bool, cached_only: bool) -> Result<(), String> {
    if cached_only {
        return Ok(());
    }
    let db = db(app)?;
    if !force {
        if let Some((_, checked)) = load_cached(&db)? {
            if checked <= now() && now() - checked < 24 * 3600 {
                return Ok(());
            }
        }
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = client
        .get(URL)
        .header("User-Agent", "CosmoCode/0.1")
        .send()
        .await
        .map_err(|_| "Не удалось подключиться к Models.dev")?
        .error_for_status()
        .map_err(|e| format!("Models.dev HTTP {}", e.status().map_or(0, |s| s.as_u16())))?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Не удалось загрузить каталог Models.dev")?
    {
        if bytes.len() + chunk.len() > 32 * 1024 * 1024 {
            return Err("Каталог Models.dev слишком большой".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let raw =
        String::from_utf8(bytes).map_err(|_| "Каталог Models.dev содержит некорректный текст")?;
    let parsed = store(&db, &raw)?;
    *MODELS.write().map_err(|e| e.to_string())? = parsed;
    let _ = app.emit("cosmocode-thinking-registry-updated", ());
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn image_modalities_survive_registry_cache_without_name_inference() {
        let mut root:Value=serde_json::from_str(SNAPSHOT).unwrap();
        root["openai"]["models"]["o3"]["modalities"]=json!({"input":["text","image"]});
        root["openai"]["models"]["gpt-4.1-nano"]["capabilities"]["vision"]=json!({"supported":false});
        let db=rusqlite::Connection::open_in_memory().unwrap();prepare(&db).unwrap();
        store(&db,&root.to_string()).unwrap();
        let cached=load_cached(&db).unwrap().unwrap().0;
        assert_eq!(cached["openai"]["o3"]["imageInput"],true);
        assert_eq!(cached["openai"]["gpt-4.1-nano"]["imageInput"],false);
        assert!(cached["openai"]["gpt-6.2-sol"]["imageInput"].is_null());
    }
    #[test]
    fn prices_survive_cache_and_zero_is_valid() {
        let mut root: Value = serde_json::from_str(SNAPSHOT).unwrap();
        root["openai"]["models"]["gpt-6.2-sol"]["cost"] =
            json!({"text":{"input":{"price":0},"output":{"price":1.25}}});
        let db = rusqlite::Connection::open_in_memory().unwrap();
        prepare(&db).unwrap();
        store(&db, &root.to_string()).unwrap();
        let parsed = load_cached(&db).unwrap().unwrap().0;
        assert_eq!(
            parsed["openai"]["gpt-6.2-sol"]["pricing"]["text"]["input"]["price"],
            0
        );
        assert_eq!(
            parsed["openai"]["gpt-6.2-sol"]["pricing"]["text"]["output"]["price"],
            1.25
        );
        assert!(models_dev_pricing("https://unknown.example/v1".into()).is_empty());
    }
    #[test]
    fn respects_provider_and_supported_api() {
        let r = parse(SNAPSHOT).unwrap();
        assert!(r["openai"].contains_key("gpt-6.2-sol"));
        assert!(!r["openai"].contains_key("gpt-5.3-codex"));
        assert!(lookup("https://evil.example/v1", "gpt-6.2-sol").is_none());
        assert!(lookup("https://api.openai.com/v1", "gpt-6.2-sol").is_some());
        assert!(lookup("https://api.deepseek.com/v1", "gpt-6.2-sol").is_none());
        assert!(!r["xai"]["grok-4.5"]["values"]
            .as_array()
            .unwrap()
            .contains(&json!("xhigh")));
        assert!(
            models_dev_context(
                "https://generativelanguage.googleapis.com/v1beta/openai".into(),
                "gemini-4-neon".into()
            )
            .unwrap()
                > 100_000
        );
        assert!(
            models_dev_context("https://api.openai.com/v1".into(), "gemini-4-neon".into())
                .is_none()
        );
        assert!(parse("{}").is_err());
    }
    #[test]
    fn deepseek_toggle_includes_none() {
        let r = parse(SNAPSHOT).unwrap();
        let v = &r["deepseek"]["deepseek-flash"]["values"];
        assert!(v.as_array().unwrap().contains(&json!("none")));
    }
    #[test]
    fn valid_cache_survives_failed_update_and_reopen() {
        let path = std::env::temp_dir().join(format!(
            "cosmocode-models-dev-{}.db",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        {
            let db = rusqlite::Connection::open(&path).unwrap();
            prepare(&db).unwrap();
            store(&db, SNAPSHOT).unwrap();
            assert!(store(&db, "{}").is_err());
        }
        let db = rusqlite::Connection::open(&path).unwrap();
        assert!(load_cached(&db).unwrap().unwrap().0["openai"].contains_key("gpt-6.2-sol"));
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    #[ignore]
    fn checks_real_models_dev_catalog() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../output/models-dev-sample.json");
        let source = std::fs::read_to_string(path).unwrap();
        let db = rusqlite::Connection::open_in_memory().unwrap();
        prepare(&db).unwrap();
        let live = store(&db, &source).unwrap();
        assert!(live["google"].contains_key("gemini-4-neon"));
        assert!(live["openai"].len() > 5);
        assert_eq!(live, load_cached(&db).unwrap().unwrap().0);
        println!(
            "Verified {} provider entries",
            live.values().map(HashMap::len).sum::<usize>()
        );
    }
}
