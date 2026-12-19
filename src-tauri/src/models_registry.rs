use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{LazyLock, RwLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Emitter;
const URL: &str = "https://models.dev/experimental/v2.0/api.json";
const OPENROUTER_MODELS_URL: &str = "https://openrouter.ai/api/v1/models";
const CACHE_SCHEMA_VERSION: u64 = 2;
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
fn canonical_base(raw: &str) -> &str {
    let trimmed = raw.trim_end_matches('/');
    if trimmed == "https://api.deepseek.com" {
        "https://api.deepseek.com/v1"
    } else {
        trimmed
    }
}

fn mime_subtype_label(category: &str, subtype: &str) -> String {
    match (category, subtype) {
        ("image", "jpeg" | "jpg") => "JPEG".into(),
        ("image", "png") => "PNG".into(),
        ("image", "webp") => "WebP".into(),
        ("image", "gif") => "GIF".into(),
        ("image", "heic") => "HEIC".into(),
        ("image", "heif") => "HEIF".into(),
        ("image", "bmp") => "BMP".into(),
        ("image", "tiff" | "tif") => "TIFF".into(),
        ("image", "svg+xml") => "SVG".into(),
        ("image", "jp2") => "JP2".into(),
        ("image", "x-icon") => "ICO".into(),
        ("image", "x-icns") => "ICNS".into(),
        ("audio", "wav" | "x-wav") => "WAV".into(),
        ("audio", "mpeg" | "mp3") => "MP3".into(),
        ("audio", "ogg") => "OGG".into(),
        ("audio", "opus") => "OPUS".into(),
        ("audio", "flac") => "FLAC".into(),
        ("audio", "aac") => "AAC".into(),
        ("audio", "m4a" | "mp4") => "M4A".into(),
        ("audio", "webm") => "WebM".into(),
        ("audio", "aiff") => "AIFF".into(),
        ("audio", "pcm" | "l16") => "PCM".into(),
        ("audio", "pcmu" | "mulaw") => "PCMU".into(),
        ("audio", "pcma" | "alaw") => "PCMA".into(),
        ("audio", "3gpp") => "3GP".into(),
        ("audio", "amr") => "AMR".into(),
        ("audio", "x-ms-wma") => "WMA".into(),
        ("audio", "basic") => "AU".into(),
        ("video", "mp4") => "MP4".into(),
        ("video", "webm") => "WebM".into(),
        ("video", "mpeg" | "mpg") => "MPEG".into(),
        ("video", "quicktime" | "mov") => "MOV".into(),
        ("video", "avi" | "x-msvideo") => "AVI".into(),
        ("video", "x-flv" | "flv") => "FLV".into(),
        ("video", "wmv" | "x-ms-wmv") => "WMV".into(),
        ("video", "3gpp") => "3GP".into(),
        ("video", "x-matroska" | "mkv") => "MKV".into(),
        ("video", "ogg") => "OGG".into(),
        (_, other) => other.to_ascii_uppercase(),
    }
}

pub(crate) fn parse_modality_tokens(val: Option<&Value>) -> (Vec<String>, BTreeMap<String, Vec<String>>) {
    let mut categories: Vec<String> = Vec::new();
    let mut formats: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut generic_seen: Vec<&'static str> = Vec::new();
    let Some(items) = val.and_then(Value::as_array) else {
        return (categories, formats);
    };
    for item in items {
        let Some(raw) = item.as_str() else {
            continue;
        };
        let lower = raw.trim().to_ascii_lowercase();
        let (cat, fmt): (&'static str, Option<String>) = if lower == "text" || lower.starts_with("text/") {
            ("text", None)
        } else if matches!(lower.as_str(), "image" | "images") {
            generic_seen.push("image");
            ("image", None)
        } else if let Some(sub) = lower.strip_prefix("image/") {
            ("image", Some(mime_subtype_label("image", sub)))
        } else if matches!(lower.as_str(), "audio" | "speech") {
            generic_seen.push("audio");
            ("audio", None)
        } else if let Some(sub) = lower.strip_prefix("audio/") {
            ("audio", Some(mime_subtype_label("audio", sub)))
        } else if lower == "video" {
            generic_seen.push("video");
            ("video", None)
        } else if let Some(sub) = lower.strip_prefix("video/") {
            ("video", Some(mime_subtype_label("video", sub)))
        } else {
            continue;
        };
        if !categories.iter().any(|c| c == cat) {
            categories.push(cat.to_owned());
        }
        if let Some(label) = fmt {
            let entry = formats.entry(cat.to_owned()).or_default();
            if !entry.iter().any(|existing| existing == &label) {
                entry.push(label);
            }
        }
    }
    for cat in generic_seen {
        formats.remove(cat);
    }
    (categories, formats)
}

pub(crate) fn extract_detailed_modalities(item: &Value) -> Option<Value> {
    let (mut input, input_formats) = parse_modality_tokens(
        item.pointer("/modalities/input")
            .or_else(|| item.pointer("/architecture/input_modalities"))
            .or_else(|| item.pointer("/input_modalities")),
    );
    let (mut output, output_formats) = parse_modality_tokens(
        item.pointer("/modalities/output")
            .or_else(|| item.pointer("/architecture/output_modalities"))
            .or_else(|| item.pointer("/output_modalities")),
    );
    if input.is_empty() && crate::model_vision::metadata_image_input(item) == Some(true) {
        input.push("text".into());
        input.push("image".into());
    }
    if item
        .pointer("/capabilities/image_generation")
        .and_then(Value::as_bool)
        == Some(true)
        && !output.iter().any(|m| m == "image")
    {
        output.push("image".into());
    }
    if input.is_empty() && output.is_empty() {
        return None;
    }
    if output.is_empty() && input.iter().any(|m| m == "text") {
        output.push("text".into());
    }
    let mut obj = json!({
        "input": input,
        "output": output,
    });
    if !input_formats.is_empty() {
        obj["inputFormats"] = json!(input_formats);
    }
    if !output_formats.is_empty() {
        obj["outputFormats"] = json!(output_formats);
    }
    Some(obj)
}

fn parse_modalities_catalog(raw: &str) -> Result<HashMap<String, HashMap<String, Value>>, String> {
    let root: Value = serde_json::from_str(raw).map_err(|_| "Некорректный каталог Models.dev")?;
    let mut index = HashMap::new();
    for (provider, _) in PROVIDERS {
        let mut found = HashMap::new();
        if let Some(models) = root[provider]["models"].as_object() {
            if models.len() > 10000 {
                return Err("Каталог моделей слишком большой".into());
            }
            for (id, item) in models {
                if id.is_empty() || id.len() > 256 || item["id"].as_str() != Some(id) {
                    continue;
                }
                if let Some(mut mod_val) = extract_detailed_modalities(item) {
                    if let Some(canonical) = item["canonical_id"].as_str().filter(|s| !s.is_empty()) {
                        mod_val["canonicalId"] = json!(canonical);
                    }
                    found.insert(id.to_owned(), mod_val);
                }
            }
        }
        index.insert(provider.to_owned(), found);
    }
    Ok(index)
}

fn strip_date_or_variant_suffix(id: &str) -> String {
    let mut s = id.trim();
    if let Some((head, _tag)) = s.rsplit_once(':') {
        if !head.is_empty() {
            s = head;
        }
    }
    // Strip -YYYY-MM-DD suffix
    if s.len() > 11 {
        let tail = &s[s.len() - 11..];
        let b = tail.as_bytes();
        if b[0] == b'-'
            && b[1..5].iter().all(u8::is_ascii_digit)
            && b[5] == b'-'
            && b[6..8].iter().all(u8::is_ascii_digit)
            && b[8] == b'-'
            && b[9..11].iter().all(u8::is_ascii_digit)
        {
            s = &s[..s.len() - 11];
        }
    }
    // Strip -YYYYMMDD suffix
    if s.len() > 9 {
        let tail = &s[s.len() - 9..];
        let b = tail.as_bytes();
        if b[0] == b'-' && b[1..9].iter().all(u8::is_ascii_digit) {
            s = &s[..s.len() - 9];
        }
    }
    for suffix in ["-latest", "-preview", "-exp"] {
        if let Some(head) = s.strip_suffix(suffix) {
            if !head.is_empty() {
                s = head;
            }
        }
    }
    s.to_owned()
}

fn lookup_modality_in_map(map: &HashMap<String, Value>, id: &str) -> Option<Value> {
    if let Some(v) = map.get(id) {
        return Some(v.clone());
    }
    let norm = strip_date_or_variant_suffix(id);
    if norm != id {
        if let Some(v) = map.get(&norm) {
            return Some(v.clone());
        }
    }
    if let Some((_, bare)) = id.split_once('/') {
        if let Some(v) = map.get(bare) {
            return Some(v.clone());
        }
        let bare_norm = strip_date_or_variant_suffix(bare);
        if bare_norm != bare {
            if let Some(v) = map.get(&bare_norm) {
                return Some(v.clone());
            }
        }
    }
    None
}

fn resolve_modality_for_id(
    provider: Option<&str>,
    model_id: &str,
    index: &HashMap<String, HashMap<String, Value>>,
    or_fallback: &HashMap<String, Value>,
) -> Option<Value> {
    // 1. Exact/normalized in target provider (models.dev)
    if let Some(p) = provider {
        if let Some(map) = index.get(p) {
            if let Some(v) = lookup_modality_in_map(map, model_id) {
                return Some(v);
            }
        }
    }
    // 2. Cross-provider lookup in models.dev (e.g. openrouter "google/gemini-4-neon" -> google "gemini-4-neon", or Custom URL)
    for (p, map) in index {
        if Some(p.as_str()) == provider {
            continue;
        }
        if let Some(v) = lookup_modality_in_map(map, model_id) {
            return Some(v);
        }
        for val in map.values() {
            if val["canonicalId"].as_str() == Some(model_id) {
                return Some(val.clone());
            }
        }
    }
    // 3. Second source: OpenRouter public catalog
    if let Some(v) = lookup_modality_in_map(or_fallback, model_id) {
        return Some(v);
    }
    if let Some(p) = provider {
        let prefix = match p {
            "xai" => "x-ai",
            other => other,
        };
        let prefixed = format!("{prefix}/{model_id}");
        if let Some(v) = lookup_modality_in_map(or_fallback, &prefixed) {
            return Some(v);
        }
    }
    None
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
                let modalities = extract_detailed_modalities(item).unwrap_or(Value::Null);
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
                if levels.is_empty()
                    && context.is_none()
                    && !toggle
                    && image_input.is_none()
                    && modalities.is_null()
                {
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
                found.insert(id.to_owned(),json!({"mode":if toggle {"toggle"}else if levels.is_empty(){"unknown"}else{"levels"},"values":values,"default":default,"reason":reason,"canToggle":reasoning["supported"]==true && reasoning["toggle"]==true,"contextWindow":context,"outputLimit":output_limit,"imageInput":image_input,"modalities":modalities,"pricing":item.get("cost").filter(|v|v.is_object()).cloned().or_else(||BUNDLED_PRICING.get(provider).and_then(|models|models.get(id)).cloned())}));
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
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS models_dev_cache(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL, checked_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS openrouter_modalities_cache(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL, checked_at INTEGER NOT NULL);",
    )
    .map_err(|e| e.to_string())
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
) -> Result<Option<(HashMap<String, HashMap<String, Value>>, HashMap<String, HashMap<String, Value>>, i64)>, String> {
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
fn load_cached_openrouter(
    db: &rusqlite::Connection,
) -> Result<Option<(HashMap<String, Value>, i64)>, String> {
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
) -> Result<(HashMap<String, HashMap<String, Value>>, HashMap<String, HashMap<String, Value>>), String> {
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
                if let Some(canonical) = item.get("canonical_id").filter(|v| v.is_string()) {
                    entry["canonical_id"] = canonical.clone();
                }
                if let Some(base_url) = item.pointer("/api/chat-completions/base_url").filter(|v| v.is_string()) {
                    entry["api"] = json!({"chat-completions": {"base_url": base_url}});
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

fn parse_openrouter_public_modalities(raw: &str) -> Result<HashMap<String, Value>, String> {
    let root: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let mut map = HashMap::new();
    if let Some(items) = root["data"].as_array() {
        for item in items.iter().take(5000) {
            let Some(id) = item["id"].as_str().filter(|s| !s.is_empty() && s.len() <= 256) else {
                continue;
            };
            if let Some(mods) = extract_detailed_modalities(item) {
                map.insert(id.to_owned(), mods);
            }
        }
    }
    Ok(map)
}

async fn refresh_openrouter_fallback(
    app: &tauri::AppHandle,
    client: &reqwest::Client,
    force: bool,
) {
    if !force {
        let fresh = db(app)
            .ok()
            .and_then(|conn| load_cached_openrouter(&conn).ok().flatten())
            .is_some_and(|(_, checked)| checked <= now() && now() - checked < 24 * 3600);
        if fresh {
            return;
        }
    }
    let Ok(resp) = client
        .get(OPENROUTER_MODELS_URL)
        .header("User-Agent", "CosmoCode/0.2")
        .send()
        .await
    else {
        return;
    };
    if !resp.status().is_success() {
        return;
    }
    let Ok(text) = resp.text().await else {
        return;
    };
    if text.len() > 16 * 1024 * 1024 {
        return;
    }
    let Ok(parsed) = parse_openrouter_public_modalities(&text) else {
        return;
    };
    if parsed.is_empty() {
        return;
    }
    if let Ok(saved) = serde_json::to_string(&parsed) {
        if saved.len() <= 4 * 1024 * 1024 {
            if let Ok(conn) = db(app) {
                let _ = conn.execute(
                    "INSERT INTO openrouter_modalities_cache(id,data,checked_at) VALUES(1,?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data,checked_at=excluded.checked_at",
                    rusqlite::params![saved, now()],
                );
            }
        }
    }
    if let Ok(mut cache) = OPENROUTER_FALLBACK.write() {
        *cache = parsed;
    }
}

pub async fn refresh(app: &tauri::AppHandle, force: bool, cached_only: bool) -> Result<(), String> {
    if cached_only {
        return Ok(());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let mut updated = false;
    let needs_models_dev = force || {
        let conn = db(app)?;
        !matches!(
            load_cached(&conn)?,
            Some((_, _, checked)) if checked <= now() && now() - checked < 24 * 3600
        )
    };
    if needs_models_dev {
        let mut response = client
            .get(URL)
            .header("User-Agent", "CosmoCode/0.2")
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
        let raw = String::from_utf8(bytes)
            .map_err(|_| "Каталог Models.dev содержит некорректный текст")?;
        let (parsed, modalities) = {
            let conn = db(app)?;
            store(&conn, &raw)?
        };
        *MODELS.write().map_err(|e| e.to_string())? = parsed;
        *MODALITIES_INDEX.write().map_err(|e| e.to_string())? = modalities;
        updated = true;
    }
    refresh_openrouter_fallback(app, &client, force).await;
    if updated {
        let _ = app.emit("cosmocode-thinking-registry-updated", ());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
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
        assert_eq!(
            openai["gpt-6.3-astra-2026-12-01"]["input"],
            json!(["text", "image", "audio"])
        );
        assert_eq!(openai["gpt-5.4"]["input"], json!(["text", "image"]));
        // Image generation model (non-chat type!)
        assert_eq!(
            openai["gpt-image-2.5-sunburst"]["output"],
            json!(["image"])
        );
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
        assert_eq!(
            custom["google/gemini-4-neon"]["input"],
            json!(["text", "image", "video", "audio"])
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
