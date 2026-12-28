use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{LazyLock, RwLock},
};
mod cache;
mod catalog;
pub(crate) mod image_params;
mod modalities;
mod refresh;

use cache::{db, load_cached, load_cached_openrouter, load_cached_openrouter_images};
#[cfg(test)]
use cache::{now, prepare, store};
use catalog::parse;
use image_params::{
    local_sd_image_capabilities, lookup_openrouter_image_params, merge_image_capabilities,
};
#[allow(unused_imports)]
// Preserve the crate-facing parser API while implementations live below.
pub(crate) use modalities::{extract_detailed_modalities, parse_modality_tokens};
use modalities::{parse_modalities_catalog, resolve_modality_for_id};
pub use refresh::refresh;
#[cfg(test)]
use std::time::{SystemTime, UNIX_EPOCH};
const URL: &str = "https://models.dev/experimental/v2.0/api.json";
const OPENROUTER_MODELS_URL: &str = "https://openrouter.ai/api/v1/models";
const CACHE_SCHEMA_VERSION: u64 = 3;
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
static MODALITIES_INDEX: LazyLock<RwLock<HashMap<String, HashMap<String, Value>>>> =
    LazyLock::new(|| RwLock::new(parse_modalities_catalog(SNAPSHOT).unwrap_or_default()));
static OPENROUTER_FALLBACK: LazyLock<RwLock<HashMap<String, Value>>> =
    LazyLock::new(|| RwLock::new(HashMap::new()));
static OPENROUTER_IMAGE_MODELS: LazyLock<RwLock<HashMap<String, Value>>> =
    LazyLock::new(|| RwLock::new(HashMap::new()));
fn canonical_base(raw: &str) -> &str {
    let trimmed = raw.trim_end_matches('/');
    if trimmed == "https://api.deepseek.com" {
        "https://api.deepseek.com/v1"
    } else {
        trimmed
    }
}

pub fn load(app: &tauri::AppHandle) {
    if let Ok(db) = db(app) {
        if let Ok(Some((models, modalities, _))) = load_cached(&db) {
            if let Ok(mut cache) = MODELS.write() {
                *cache = models;
            }
            if let Ok(mut mod_cache) = MODALITIES_INDEX.write() {
                *mod_cache = modalities;
            }
        }
        if let Ok(Some((or_mods, _))) = load_cached_openrouter(&db) {
            if let Ok(mut cache) = OPENROUTER_FALLBACK.write() {
                *cache = or_mods;
            }
        }
        if let Ok(Some((or_img, _))) = load_cached_openrouter_images(&db) {
            if let Ok(mut cache) = OPENROUTER_IMAGE_MODELS.write() {
                *cache = or_img;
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
#[allow(dead_code)]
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
            if candidate == needle
                || candidate.starts_with(&needle)
                || needle.starts_with(&candidate)
            {
                return u32::try_from(out).ok().filter(|&v| v >= 256);
            }
        }
    }
    None
}
#[tauri::command]
pub fn models_dev_modalities(
    base_url: String,
    models: Option<Vec<String>>,
) -> HashMap<String, Value> {
    let clean = canonical_base(&base_url);
    let provider = PROVIDERS
        .iter()
        .find(|(_, url)| *url == clean)
        .map(|(p, _)| *p);
    let Ok(index) = MODALITIES_INDEX.read() else {
        return HashMap::new();
    };
    let or_guard = OPENROUTER_FALLBACK.read().ok();
    let empty_or = HashMap::new();
    let or_map = or_guard.as_deref().unwrap_or(&empty_or);

    let mut out = HashMap::new();
    if let Some(p) = provider {
        if let Some(p_map) = index.get(p) {
            for (id, val) in p_map {
                out.insert(id.clone(), val.clone());
            }
        }
    }
    if provider == Some("openrouter") {
        for (id, val) in or_map {
            out.insert(id.clone(), val.clone());
        }
    }
    if let Some(requested) = models {
        for model_id in requested {
            if out.contains_key(&model_id) {
                continue;
            }
            if let Some(resolved) = resolve_modality_for_id(provider, &model_id, &index, or_map) {
                out.insert(model_id, resolved);
            }
        }
    }
    out
}

#[tauri::command]
pub async fn models_image_capabilities(base_url: String, model: String) -> Value {
    if canonical_base(&base_url) == "https://openrouter.ai/api/v1" {
        let _ = discover_openrouter_images().await;
    }
    let clean = canonical_base(&base_url);
    let provider = PROVIDERS
        .iter()
        .find(|(_, url)| *url == clean)
        .map(|(p, _)| *p)
        .or_else(|| {
            if clean == "https://generativelanguage.googleapis.com/v1beta" {
                Some("google")
            } else {
                None
            }
        });

    let entry = lookup(&base_url, &model);

    let modalities_entry = {
        let index = MODALITIES_INDEX.read().ok();
        let or_guard = OPENROUTER_FALLBACK.read().ok();
        let empty_or = HashMap::new();
        let or_map = or_guard.as_deref().unwrap_or(&empty_or);
        index
            .as_deref()
            .and_then(|idx| resolve_modality_for_id(provider, &model, idx, or_map))
    };

    let canonical_id = entry
        .as_ref()
        .and_then(|e| e["canonicalId"].as_str())
        .or_else(|| {
            modalities_entry
                .as_ref()
                .and_then(|m| m["canonicalId"].as_str())
        });

    let or_img = OPENROUTER_IMAGE_MODELS
        .read()
        .ok()
        .and_then(|map| lookup_openrouter_image_params(&map, provider, &model, canonical_id));

    merge_image_capabilities(
        provider,
        &model,
        entry.as_ref(),
        modalities_entry.as_ref(),
        or_img.as_ref(),
    )
}

#[tauri::command]
pub async fn local_image_capabilities(
    app: tauri::AppHandle,
    model: String,
) -> Result<Value, String> {
    if let Ok(gguf) = crate::model_library::gguf(&app, &model).await {
        if gguf.is_image_generator {
            return Ok(local_sd_image_capabilities(
                gguf.primary_file()
                    .and_then(|p| crate::model_library::image_catalog::generation_recipe(p))
                    .is_none(),
            ));
        }
    }
    Ok(json!({
        "isImageGenerator": false,
        "isPureImageModel": false,
        "supportsContext": true,
        "supportsReasoning": false,
        "supportsImageInput": false,
        "apiProtocol": "unknown",
        "aspectRatios": [],
        "resolutions": [],
        "sizes": [],
        "qualities": [],
        "outputFormats": [],
        "supportsStreamingProgress": false,
        "sources": [],
    }))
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
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_lookup_does_not_trust_credentials_queries_or_lookalike_hosts() {
        for base in [
            "http://api.openai.com/v1",
            "https://user:secret@api.openai.com/v1",
            "https://api.openai.com/v1?api_key=secret",
            "https://api.openai.com/v1#fragment",
            "https://api.openai.com.attacker.example/v1",
        ] {
            assert!(lookup(base, "gpt-6.2-sol").is_none(), "{base}");
        }
        assert!(lookup("https://api.openai.com/v1/", "gpt-6.2-sol").is_some());
    }

    #[test]
    fn invalid_cache_does_not_replace_the_bundled_registry() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        prepare(&db).unwrap();
        store(&db, SNAPSHOT).unwrap();
        db.execute("UPDATE models_dev_cache SET data='invalid json'", [])
            .unwrap();
        assert!(load_cached(&db).unwrap().is_none());
        // Invalid cache data must not modify the independently loaded bundled registry.
        assert!(lookup("https://api.openai.com/v1", "gpt-6.2-sol").is_some());
    }
    #[test]
    fn image_modalities_survive_registry_cache_without_name_inference() {
        let mut root: Value = serde_json::from_str(SNAPSHOT).unwrap();
        root["openai"]["models"]["gpt-5.4"]["modalities"] =
            json!({"input":["text","image/png","image/jpeg"],"output":["text"]});
        root["openai"]["models"]["gpt-4.1-nano"] = json!({
            "id": "gpt-4.1-nano",
            "api": {"chat-completions": {"base_url": "https://api.openai.com/v1"}},
            "capabilities": {"vision": {"supported": false}},
            "limit": {"context": 128000}
        });
        root["openai"]["models"]["text-no-vision-fixture"] = json!({
            "id": "text-no-vision-fixture",
            "api": {"chat-completions": {"base_url": "https://api.openai.com/v1"}},
            "capabilities": {},
            "limit": {"context": 128000}
        });
        let db = rusqlite::Connection::open_in_memory().unwrap();
        prepare(&db).unwrap();
        store(&db, &root.to_string()).unwrap();
        let (cached, cached_mods, _) = load_cached(&db).unwrap().unwrap();
        assert_eq!(cached["openai"]["gpt-5.4"]["imageInput"], true);
        assert_eq!(
            cached_mods["openai"]["gpt-5.4"]["input"],
            json!(["text", "image"])
        );
        assert_eq!(
            cached_mods["openai"]["gpt-5.4"]["inputFormats"]["image"],
            json!(["PNG", "JPEG"])
        );
        assert_eq!(cached["openai"]["gpt-4.1-nano"]["imageInput"], false);
        assert!(cached["openai"]["text-no-vision-fixture"]["imageInput"].is_null());
    }

    #[test]
    fn real_models_dev_modalities_and_format_restrictions_are_accurate() {
        // 1. Google gemini-4-neon: text + image + video + audio input, text output
        let google = models_dev_modalities(
            "https://generativelanguage.googleapis.com/v1beta/openai".into(),
            Some(vec!["gemini-4-neon".into()]),
        );
        let neon = &google["gemini-4-neon"];
        assert_eq!(neon["input"], json!(["text", "image", "video", "audio"]));
        assert_eq!(neon["output"], json!(["text"]));
        assert!(neon["inputFormats"]["image"]
            .as_array()
            .unwrap()
            .contains(&json!("PNG")));
        assert!(neon["inputFormats"]["video"]
            .as_array()
            .unwrap()
            .contains(&json!("MP4")));
        assert!(neon["inputFormats"]["audio"]
            .as_array()
            .unwrap()
            .contains(&json!("WAV")));

        // 2. OpenAI gpt-6.3-astra: text + image + audio input, text output (and dated alias!)
        let openai = models_dev_modalities(
            "https://api.openai.com/v1".into(),
            Some(vec![
                "gpt-6.3-astra".into(),
                "gpt-6.3-astra-2026-12-01".into(),
                "gpt-5.4".into(),
                "gpt-image-2.5-sunburst".into(),
                "gpt-audio-1.5".into(),
            ]),
        );
        assert_eq!(
            openai["gpt-6.3-astra"]["input"],
            json!(["text", "image", "audio"])
        );
        assert_eq!(openai["gpt-6.3-astra"]["output"], json!(["text"]));
        assert!(
            !openai.contains_key("gpt-6.3-astra-2026-12-01"),
            "A fabricated dated variant has no verified capability"
        );
        assert_eq!(openai["gpt-5.4"]["input"], json!(["text", "image"]));
        // Image generation model (non-chat type!)
        assert_eq!(openai["gpt-image-2.5-sunburst"]["output"], json!(["image"]));
        // Format-restricted audio input: WAV + MP3 only
        assert_eq!(
            openai["gpt-audio-1.5"]["inputFormats"]["audio"],
            json!(["WAV", "MP3"])
        );

        // 3. Video generation model with MP4-only output restriction
        let openrouter = models_dev_modalities(
            "https://openrouter.ai/api/v1".into(),
            Some(vec![
                "x-ai/grok-imagine-video".into(),
                "google/gemini-4-neon".into(),
            ]),
        );
        assert_eq!(
            openrouter["x-ai/grok-imagine-video"]["output"],
            json!(["video"])
        );
        assert_eq!(
            openrouter["x-ai/grok-imagine-video"]["outputFormats"]["video"],
            json!(["MP4"])
        );
        // Cross-provider canonical match for google/gemini-4-neon on OpenRouter or Custom URL
        let custom = models_dev_modalities(
            "https://my-proxy.example/v1".into(),
            Some(vec!["google/gemini-4-neon".into()]),
        );
        assert!(
            custom.is_empty(),
            "An unrelated custom endpoint cannot inherit provider capability based on an ID"
        );

        // 4. Legacy v1 cache without schemaVersion is automatically invalidated
        let db = rusqlite::Connection::open_in_memory().unwrap();
        prepare(&db).unwrap();
        db.execute(
            "INSERT INTO models_dev_cache(id,data,checked_at) VALUES(1,?1,?2)",
            rusqlite::params![r#"{"openai":{"models":{}}}"#, now()],
        )
        .unwrap();
        assert!(load_cached(&db).unwrap().is_none());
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
        let live = store(&db, &source).unwrap().0;
        assert!(live["google"].contains_key("gemini-4-neon"));
        assert!(live["openai"].len() > 5);
        assert_eq!(live, load_cached(&db).unwrap().unwrap().0);
        println!(
            "Verified {} provider entries",
            live.values().map(HashMap::len).sum::<usize>()
        );
    }
}

pub(crate) async fn discover_openrouter_images() -> Result<HashMap<String, Value>, String> {
    static FRESH: LazyLock<tokio::sync::Mutex<Option<std::time::Instant>>> =
        LazyLock::new(|| tokio::sync::Mutex::new(None));
    let mut last = FRESH.lock().await;
    if last.is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(600)) {
        if let Ok(cache) = OPENROUTER_IMAGE_MODELS.read() {
            if !cache.is_empty() {
                return Ok(cache.clone());
            }
        }
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|_| "image catalog")?;
    let mut res = client
        .get(image_params::OPENROUTER_IMAGE_MODELS_URL)
        .send()
        .await
        .map_err(|_| "image catalog")?;
    if !res.status().is_success() {
        return Err("image catalog".into());
    }
    let mut bytes = vec![];
    while let Some(chunk) = res.chunk().await.map_err(|_| "image catalog")? {
        if chunk.len() > 8 * 1024 * 1024 - bytes.len() {
            return Err("image catalog limit".into());
        }
        bytes.extend_from_slice(&chunk)
    }
    let parsed = image_params::parse_openrouter_image_models(
        std::str::from_utf8(&bytes).map_err(|_| "image catalog")?,
    )?;
    if parsed.is_empty() {
        return Err("image catalog empty".into());
    }
    if let Ok(mut cache) = OPENROUTER_IMAGE_MODELS.write() {
        *cache = parsed.clone();
    }
    *last = Some(std::time::Instant::now());
    Ok(parsed)
}
