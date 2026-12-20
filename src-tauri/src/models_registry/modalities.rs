// Pure modality parsing and model-identity resolution; no networking or credentials.
use super::PROVIDERS;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

pub(super) fn mime_subtype_label(category: &str, subtype: &str) -> String {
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

pub(crate) fn parse_modality_tokens(
    val: Option<&Value>,
) -> (Vec<String>, BTreeMap<String, Vec<String>>) {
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
        let (cat, fmt): (&'static str, Option<String>) =
            if lower == "text" || lower.starts_with("text/") {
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

pub(super) fn parse_modalities_catalog(
    raw: &str,
) -> Result<HashMap<String, HashMap<String, Value>>, String> {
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
                    if let Some(canonical) = item["canonical_id"].as_str().filter(|s| !s.is_empty())
                    {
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

pub(super) fn strip_date_or_variant_suffix(id: &str) -> String {
    let mut s = id.trim();
    if let Some((head, _tag)) = s.rsplit_once(':') {
        if !head.is_empty() {
            s = head;
        }
    }
    // Strip -YYYY-MM-DD suffix
    if let Some(tail) = s
        .len()
        .checked_sub(11)
        .filter(|start| *start > 0)
        .and_then(|start| s.get(start..))
    {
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
    if let Some(tail) = s
        .len()
        .checked_sub(9)
        .filter(|start| *start > 0)
        .and_then(|start| s.get(start..))
    {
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

#[cfg(test)]
mod unicode_tests {
    use super::*;
    #[test]
    fn unicode_identifiers_keep_char_boundaries_and_ascii_suffix_rules() {
        for name in ["model-😀12345678", "abc-😀123456", "模型", "😀😀😀😀"] {
            assert_eq!(strip_date_or_variant_suffix(name), name);
        }
        for name in [
            "模型-2026-12-20",
            "模型-20261220",
            "模型-latest",
            "模型-preview",
            "模型-exp",
            "模型:tag",
        ] {
            assert_eq!(strip_date_or_variant_suffix(name), "模型");
        }
        assert_eq!(
            strip_date_or_variant_suffix("ordinary-model"),
            "ordinary-model"
        );
    }
}

pub(super) fn lookup_modality_in_map(map: &HashMap<String, Value>, id: &str) -> Option<Value> {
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

pub(super) fn resolve_modality_for_id(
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

pub(super) fn parse_openrouter_public_modalities(
    raw: &str,
) -> Result<HashMap<String, Value>, String> {
    let root: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let mut map = HashMap::new();
    if let Some(items) = root["data"].as_array() {
        for item in items.iter().take(5000) {
            let Some(id) = item["id"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 256)
            else {
                continue;
            };
            if let Some(mods) = extract_detailed_modalities(item) {
                map.insert(id.to_owned(), mods);
            }
        }
    }
    Ok(map)
}
