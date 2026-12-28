// Verified image-generation capability extraction from models.dev, OpenRouter /api/v1/images/models,
// and local GGUF diffusion metadata. Never fabricates unsupported model parameters.
use super::modalities::{extract_detailed_modalities, mime_subtype_label};
use serde_json::{json, Value};
use std::collections::HashMap;

pub(crate) const OPENROUTER_IMAGE_MODELS_URL: &str = "https://openrouter.ai/api/v1/images/models";

fn push_unique(list: &mut Vec<String>, val: String) {
    if !val.is_empty() && !list.iter().any(|item| item.eq_ignore_ascii_case(&val)) {
        list.push(val);
    }
}

fn collect_override_values(node: &Value, key: &str, out: &mut Vec<String>) {
    match node {
        Value::Object(map) => {
            if let Some(cond) = map.get(key) {
                if let Some(eq) = cond.get("equals").and_then(Value::as_str) {
                    push_unique(out, eq.trim().to_owned());
                } else if let Some(arr) = cond.get("in").and_then(Value::as_array) {
                    for v in arr {
                        if let Some(s) = v.as_str() {
                            push_unique(out, s.trim().to_owned());
                        }
                    }
                } else if let Some(s) = cond.as_str() {
                    push_unique(out, s.trim().to_owned());
                }
            }
            for v in map.values() {
                collect_override_values(v, key, out);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_override_values(item, key, out);
            }
        }
        _ => {}
    }
}

fn parse_enum_param(param: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let arr = param
        .get("values")
        .and_then(Value::as_array)
        .or_else(|| param.get("enum").and_then(Value::as_array))
        .or_else(|| param.as_array());
    if let Some(items) = arr {
        for v in items {
            if let Some(s) = v
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.len() <= 32)
            {
                push_unique(&mut out, s.to_owned());
            }
        }
    }
    out
}

pub(crate) fn extract_models_dev_image_caps(item: &Value) -> Option<Value> {
    let detailed = extract_detailed_modalities(item);
    let output_mods: Vec<String> = detailed
        .as_ref()
        .and_then(|d| d["output"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let input_mods: Vec<String> = detailed
        .as_ref()
        .and_then(|d| d["input"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();

    let model_type = item["type"].as_str().unwrap_or("");
    let has_image_output = model_type == "image" || output_mods.iter().any(|m| m == "image");
    if !has_image_output {
        return None;
    }

    let has_text_output = output_mods.iter().any(|m| m == "text");
    let supports_image_input = input_mods.iter().any(|m| m == "image");
    let mut output_formats: Vec<String> = detailed
        .as_ref()
        .and_then(|d| d.pointer("/outputFormats/image"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    if output_formats.is_empty() {
        if let Some(raw_out) = item.pointer("/modalities/output").and_then(Value::as_array) {
            for tok in raw_out {
                if let Some(sub) = tok.as_str().and_then(|s| {
                    s.trim()
                        .to_ascii_lowercase()
                        .strip_prefix("image/")
                        .map(str::to_owned)
                }) {
                    push_unique(&mut output_formats, mime_subtype_label("image", &sub));
                }
            }
        }
    }

    let mut qualities = Vec::new();
    let mut resolutions = Vec::new();
    let mut sizes = Vec::new();
    if let Some(overrides) = item.pointer("/cost/image/output/overrides") {
        collect_override_values(overrides, "quality", &mut qualities);
        collect_override_values(overrides, "resolution", &mut resolutions);
        collect_override_values(overrides, "size", &mut sizes);
    }

    let mut apis = Vec::new();
    let mut image_base_url: Option<String> = None;
    if let Some(api_obj) = item.get("api").and_then(Value::as_object) {
        for key in [
            "images",
            "generate-content",
            "chat-completions",
            "interactions",
        ] {
            if let Some(entry) = api_obj.get(key) {
                apis.push(key.to_owned());
                if image_base_url.is_none() && (key == "images" || key == "generate-content") {
                    image_base_url = entry
                        .get("base_url")
                        .and_then(Value::as_str)
                        .map(|s| s.trim_end_matches('/').to_owned());
                }
            }
        }
    }

    let context_window = item["limit"]["context"]
        .as_u64()
        .filter(|v| *v > 0 && *v <= 100_000_000);

    Some(json!({
        "isImageGenerator": true,
        "isPureImageModel": model_type == "image" && !has_text_output,
        "supportsContext": context_window.is_some(),
        "contextWindow": context_window,
        "supportsImageInput": supports_image_input,
        "apis": apis,
        "imageBaseUrl": image_base_url,
        "outputFormats": output_formats,
        "qualities": qualities,
        "resolutions": resolutions,
        "sizes": sizes,
    }))
}

pub(crate) fn parse_openrouter_image_models(raw: &str) -> Result<HashMap<String, Value>, String> {
    let root: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
    let items = root
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| root.as_array())
        .ok_or("Invalid OpenRouter images catalog")?;
    let mut map = HashMap::new();
    for item in items.iter().take(2000) {
        let Some(id) = item["id"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 256)
        else {
            continue;
        };
        let typed = item["output_modalities"]
            .as_array()
            .and_then(|a| a.iter().find(|v| v["type"] == "image"));
        let params = typed
            .and_then(|v| v.get("supported_parameters"))
            .or_else(|| item.get("supported_parameters"))
            .unwrap_or(&Value::Null);
        let input = item["input_modalities"].as_array().map(|a| {
            a.iter()
                .filter_map(|v| v["type"].as_str())
                .collect::<Vec<_>>()
        });
        if input.as_ref().is_some_and(|v| !v.contains(&"text")) {
            continue;
        }
        if item.get("output_modalities").is_some() && typed.is_none() {
            continue;
        }
        let image_input = input.as_ref().is_some_and(|a| a.contains(&"image"));
        let references = item["input_modalities"]
            .as_array()
            .and_then(|a| a.iter().find(|v| v["type"] == "image"))
            .and_then(|v| v.pointer("/supported_inputs/references"));
        let min_refs = references.and_then(|v| v["min"].as_u64()).unwrap_or(0);
        let max_refs = references
            .and_then(|v| v["max"].as_u64())
            .unwrap_or(0)
            .min(10);
        if min_refs > 0 {
            continue;
        } // First release exposes text-to-image with optional references, not edit-only.
        let aspect_ratios = parse_enum_param(&params["aspect_ratio"]);
        let resolutions = parse_enum_param(&params["resolution"]);
        let sizes = parse_enum_param(&params["size"]);
        let qualities = parse_enum_param(&params["quality"]);
        let mut output_formats = Vec::new();
        for raw_fmt in parse_enum_param(&params["output_format"]) {
            let clean = raw_fmt.trim_start_matches("image/").to_ascii_lowercase();
            push_unique(&mut output_formats, mime_subtype_label("image", &clean));
        }
        let max_count = params
            .pointer("/n/max")
            .and_then(Value::as_u64)
            .or_else(|| params.pointer("/count/max").and_then(Value::as_u64))
            .filter(|v| *v >= 1 && *v <= 16);
        let supports_streaming = item
            .get("supports_streaming")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        map.insert(
            id.to_owned(),
            json!({
                "imageInput":image_input,
                "maxReferences":max_refs,
                "aspectRatios": aspect_ratios,
                "resolutions": resolutions,
                "sizes": sizes,
                "qualities": qualities,
                "outputFormats": output_formats,
                "maxCount": max_count,
                "supportsStreaming": supports_streaming,
            }),
        );
    }
    Ok(map)
}

pub(crate) fn lookup_openrouter_image_params(
    map: &HashMap<String, Value>,
    provider: Option<&str>,
    model_id: &str,
    canonical_id: Option<&str>,
) -> Option<Value> {
    let p = provider?;
    if p != "openrouter" {
        return None;
    }
    if let Some(v) = map.get(model_id) {
        return Some(v.clone());
    }
    if let Some(cid) = canonical_id {
        if let Some(v) = map.get(cid) {
            return Some(v.clone());
        }
    }
    None
}

fn merge_string_list(dst: &mut Vec<String>, src: Option<&Value>) {
    if let Some(arr) = src.and_then(Value::as_array) {
        for v in arr {
            if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                push_unique(dst, s.to_owned());
            }
        }
    }
}

pub(crate) fn choose_api_protocol(
    provider: Option<&str>,
    apis: &[String],
    is_pure_image: bool,
) -> &'static str {
    if provider == Some("openrouter") {
        if apis.iter().any(|a| a == "chat-completions") {
            return "chat-completions";
        }
        if apis.iter().any(|a| a == "images") {
            return "images";
        }
        return "chat-completions";
    }
    if provider == Some("google") && apis.iter().any(|a| a == "generate-content") {
        return "generate-content";
    }
    if apis.iter().any(|a| a == "images") && (is_pure_image || provider != Some("google")) {
        return "images";
    }
    if apis.iter().any(|a| a == "generate-content") {
        return "generate-content";
    }
    if apis.iter().any(|a| a == "chat-completions") {
        return "chat-completions";
    }
    "images"
}

pub(crate) fn merge_image_capabilities(
    provider: Option<&str>,
    model_id: &str,
    models_dev_entry: Option<&Value>,
    models_dev_modalities: Option<&Value>,
    or_image_params: Option<&Value>,
) -> Value {
    let mut sources: Vec<String> = Vec::new();
    let img_caps = models_dev_entry
        .and_then(|e| e.get("imageCaps"))
        .filter(|v| v.is_object());

    let out_mods: Vec<String> = models_dev_modalities
        .and_then(|m| m["output"].as_array())
        .or_else(|| {
            models_dev_entry
                .and_then(|e| e.pointer("/modalities/output"))
                .and_then(Value::as_array)
        })
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();

    let in_mods: Vec<String> = models_dev_modalities
        .and_then(|m| m["input"].as_array())
        .or_else(|| {
            models_dev_entry
                .and_then(|e| e.pointer("/modalities/input"))
                .and_then(Value::as_array)
        })
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();

    let is_image_generator = img_caps
        .and_then(|c| c["isImageGenerator"].as_bool())
        .unwrap_or(false)
        || out_mods.iter().any(|m| m == "image")
        || or_image_params.is_some();

    if !is_image_generator {
        return json!({
            "isImageGenerator": false,
            "isPureImageModel": false,
            "supportsContext": true,
            "supportsReasoning": false,
            "supportsImageInput": in_mods.iter().any(|m| m == "image"),
            "apiProtocol": "unknown",
            "aspectRatios": [],
            "resolutions": [],
            "sizes": [],
            "qualities": [],
            "outputFormats": [],
            "supportsStreamingProgress": false,
            "sources": sources,
        });
    }

    if models_dev_entry.is_some() || models_dev_modalities.is_some() {
        push_unique(&mut sources, "models.dev".into());
    }
    if or_image_params.is_some() {
        push_unique(&mut sources, "openrouter-images-api".into());
    }

    let has_text_output = out_mods.iter().any(|m| m == "text");
    let is_pure_image = img_caps
        .and_then(|c| c["isPureImageModel"].as_bool())
        .unwrap_or(!has_text_output);

    let context_window = models_dev_entry
        .and_then(|e| e["contextWindow"].as_u64())
        .or_else(|| img_caps.and_then(|c| c["contextWindow"].as_u64()))
        .filter(|v| *v > 0);
    // Stateless image generators (limit.context == 0, e.g. gpt-image-2) do not support conversation context.
    let supports_context = context_window.is_some() && !is_pure_image;

    let reasoning_mode = models_dev_entry
        .and_then(|e| e["mode"].as_str())
        .unwrap_or("unknown");
    let reasoning_levels: Vec<String> = models_dev_entry
        .and_then(|e| e["values"].as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let supports_reasoning = matches!(reasoning_mode, "levels" | "toggle" | "always")
        && (!reasoning_levels.is_empty() || reasoning_mode == "toggle");

    let supports_image_input = img_caps
        .and_then(|c| c["supportsImageInput"].as_bool())
        .unwrap_or_else(|| in_mods.iter().any(|m| m == "image"))
        || or_image_params.is_some_and(|v| v["imageInput"] == true);

    let mut apis: Vec<String> = Vec::new();
    merge_string_list(&mut apis, img_caps.and_then(|c| c.get("apis")));
    let api_protocol = if provider == Some("openrouter")
        && or_image_params.is_some()
        && !apis.iter().any(|a| a == "chat-completions")
    {
        "images"
    } else {
        choose_api_protocol(provider, &apis, is_pure_image)
    };

    let supports_context = supports_context && api_protocol != "images";
    let mut aspect_ratios: Vec<String> = Vec::new();
    let mut resolutions: Vec<String> = Vec::new();
    let mut sizes: Vec<String> = Vec::new();
    let mut qualities: Vec<String> = Vec::new();
    let mut output_formats: Vec<String> = Vec::new();

    // 1. Verified parameters from models.dev (modalities.output + cost.image.output.overrides)
    merge_string_list(
        &mut output_formats,
        img_caps.and_then(|c| c.get("outputFormats")),
    );
    merge_string_list(
        &mut output_formats,
        models_dev_modalities.and_then(|m| m.pointer("/outputFormats/image")),
    );
    merge_string_list(&mut qualities, img_caps.and_then(|c| c.get("qualities")));
    merge_string_list(
        &mut resolutions,
        img_caps.and_then(|c| c.get("resolutions")),
    );
    merge_string_list(&mut sizes, img_caps.and_then(|c| c.get("sizes")));

    // 2. Verified parameters from OpenRouter public /api/v1/images/models schema
    if let Some(or) = or_image_params {
        merge_string_list(&mut aspect_ratios, or.get("aspectRatios"));
        merge_string_list(&mut resolutions, or.get("resolutions"));
        merge_string_list(&mut sizes, or.get("sizes"));
        merge_string_list(&mut qualities, or.get("qualities"));
        merge_string_list(&mut output_formats, or.get("outputFormats"));
    }

    let max_count = or_image_params
        .and_then(|or| or["maxCount"].as_u64())
        .or_else(|| {
            // Standard OpenAI/xAI /images/generations protocol accepts `n` (1..=4 for interactive UI).
            if api_protocol == "images" && matches!(provider, Some("openai" | "xai")) {
                Some(4)
            } else {
                None
            }
        });

    let supports_streaming = or_image_params
        .and_then(|or| or["supportsStreaming"].as_bool())
        .unwrap_or(false)
        || (provider == Some("openai") && model_id.starts_with("gpt-image-"));

    let image_base_url = img_caps
        .and_then(|c| c["imageBaseUrl"].as_str())
        .map(str::to_owned);

    json!({
        "isImageGenerator": true,
        "isPureImageModel": is_pure_image,
        "supportsContext": supports_context,
        "contextWindow": context_window,
        "supportsReasoning": supports_reasoning,
        "reasoningMode": if supports_reasoning { reasoning_mode } else { "none" },
        "reasoningLevels": reasoning_levels,
        "supportsImageInput": supports_image_input,
        "apiProtocol": api_protocol,
        "imageBaseUrl": image_base_url,
        "aspectRatios": aspect_ratios,
        "resolutions": resolutions,
        "sizes": sizes,
        "qualities": qualities,
        "outputFormats": output_formats,
        "maxCount": max_count,
        "supportsStreamingProgress": supports_streaming,
        "sources": sources,
    })
}

pub(crate) fn is_local_diffusion_arch(arch: &str) -> bool {
    let lower = arch.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "flux"
            | "flux2"
            | "sdxl"
            | "sd3"
            | "sd3.5"
            | "sd1"
            | "sd2"
            | "stable-diffusion"
            | "z_image"
            | "z-image"
            | "chroma"
            | "qwen_image"
            | "qwen_image21" // exact general.architecture from Qwen Image 2.1 GGUF
            | "qwen-image"
            | "lumina"
            | "auraflow"
            | "omnigen"
    )
}

pub(crate) fn is_local_image_task(task: &str) -> bool {
    let lower = task.trim().to_ascii_lowercase();
    matches!(lower.as_str(), "text-to-image" | "image-to-image")
}

pub(crate) fn local_sd_image_capabilities(supports_img2img: bool) -> Value {
    // Only expose genuine parameters supported natively by stable-diffusion.cpp (-W/-H aspect ratio and count).
    // Never fabricate unsupported resolution tiers or quality presets ("draft/standard/high").
    json!({
        "isImageGenerator": true,
        "isPureImageModel": true,
        "supportsContext": false,
        "contextWindow": null,
        "supportsReasoning": false,
        "reasoningMode": "none",
        "reasoningLevels": [],
        "supportsImageInput": supports_img2img,
        "apiProtocol": "local-sd",
        "aspectRatios": ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"],
        "resolutions": [],
        "sizes": [],
        "qualities": [],
        "outputFormats": ["PNG"],
        "maxCount": 4,
        "supportsStreamingProgress": true,
        "sources": ["local-sd-cpp"],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn qwen_image_21_native_arch_is_not_hidden_or_treated_as_a_text_model() {
        assert!(is_local_diffusion_arch("qwen_image21"));
        assert!(!is_local_diffusion_arch("qwen3vl"));
        assert!(!is_local_diffusion_arch("qwen_image_future_unverified"));
    }

    #[test]
    fn parses_openrouter_images_catalog_supported_parameters() {
        let raw = json!({
            "data": [{
                "id": "openai/gpt-image-2",
                "supports_streaming": true,
                "supported_parameters": {
                    "aspect_ratio": { "type": "enum", "values": ["1:1", "16:9", "9:16"] },
                    "quality": { "type": "enum", "values": ["low", "medium", "high"] },
                    "output_format": { "type": "enum", "values": ["png", "jpeg", "webp"] },
                    "n": { "type": "range", "min": 1, "max": 4 }
                }
            }]
        })
        .to_string();
        let map = parse_openrouter_image_models(&raw).unwrap();
        let entry = &map["openai/gpt-image-2"];
        assert_eq!(entry["aspectRatios"], json!(["1:1", "16:9", "9:16"]));
        assert_eq!(entry["qualities"], json!(["low", "medium", "high"]));
        assert_eq!(entry["outputFormats"], json!(["PNG", "JPEG", "WebP"]));
        assert_eq!(entry["maxCount"], json!(4));
        assert_eq!(entry["supportsStreaming"], json!(true));
    }

    #[test]
    fn merges_models_dev_overrides_without_inventing_missing_fields() {
        let item = json!({
            "id": "grok-imagine-image-2.0",
            "type": "image",
            "api": { "images": { "base_url": "https://api.x.ai/v1" } },
            "modalities": { "input": ["text"], "output": ["image/jpeg", "image/png"] },
            "limit": { "context": 64000, "output": 0 },
            "cost": {
                "image": {
                    "output": {
                        "overrides": [
                            { "when": { "all": [{ "quality": { "equals": "low" } }, { "resolution": { "equals": "1.5k" } }] }, "price": 0.05 },
                            { "when": { "all": [{ "quality": { "equals": "medium" } }, { "resolution": { "equals": "2k" } }] }, "price": 0.08 }
                        ]
                    }
                }
            }
        });
        let caps = extract_models_dev_image_caps(&item).unwrap();
        let entry =
            json!({ "imageCaps": caps, "mode": "unknown", "values": [], "contextWindow": 64000 });
        let merged = merge_image_capabilities(
            Some("xai"),
            "grok-imagine-image-2.0",
            Some(&entry),
            None,
            None,
        );
        assert_eq!(merged["isImageGenerator"], json!(true));
        assert_eq!(merged["isPureImageModel"], json!(true));
        assert_eq!(merged["supportsContext"], json!(false));
        assert_eq!(merged["supportsReasoning"], json!(false));
        assert_eq!(merged["qualities"], json!(["low", "medium"]));
        assert_eq!(merged["resolutions"], json!(["1.5k", "2k"]));
        assert_eq!(merged["outputFormats"], json!(["JPEG", "PNG"]));
        // No aspect ratios fabricated when neither models.dev nor OpenRouter provides them!
        assert_eq!(merged["aspectRatios"], json!([]));
    }
}

#[cfg(test)]
mod future_image_route_tests {
    use super::*;
    #[test]
    fn dedicated_new_image_id_does_not_repurpose_existing_conversational_model() {
        let raw=json!({"data":[{"id":"new-publisher/new-model","input_modalities":[{"type":"text"},{"type":"image","supported_inputs":{"references":{"min":0,"max":2}}}],"output_modalities":[{"type":"image","supported_parameters":{"resolution":{"type":"enum","values":["1K"]},"n":{"type":"integer","max":2}}}]}]}).to_string();
        let rows = parse_openrouter_image_models(&raw).unwrap();
        let row = &rows["new-publisher/new-model"];
        assert_eq!(row["resolutions"], json!(["1K"]));
        assert_eq!(row["maxReferences"], 2);
        let new_caps = merge_image_capabilities(
            Some("openrouter"),
            "new-publisher/new-model",
            None,
            None,
            Some(row),
        );
        assert_eq!(new_caps["apiProtocol"], "images");
        assert_eq!(new_caps["supportsContext"], false);
        let known = json!({"contextWindow":32000,"imageCaps":{"isImageGenerator":true,"isPureImageModel":false,"apis":["chat-completions"],"supportsImageInput":true}});
        let mods = json!({"input":["text","image"],"output":["text","image"]});
        let old = merge_image_capabilities(
            Some("openrouter"),
            "existing/conversation",
            Some(&known),
            Some(&mods),
            Some(row),
        );
        assert_eq!(old["apiProtocol"], "chat-completions");
        assert_eq!(old["supportsContext"], true);
    }
}
