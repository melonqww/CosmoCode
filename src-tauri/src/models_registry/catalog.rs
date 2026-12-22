// Validates catalog entries before they can replace the active catalog.
use super::canonical_base;
use super::image_params::extract_models_dev_image_caps;
use super::modalities::extract_detailed_modalities;
use super::{BUNDLED_PRICING, PROVIDERS};
use serde_json::{json, Value};
use std::collections::HashMap;

fn matches_provider_endpoint(provider: &str, base: &str, item: &Value) -> bool {
    let matches_url = |url: &str| {
        let clean = canonical_base(url);
        if clean == base {
            return true;
        }
        // Google's images/generate-content endpoints live at /v1beta while OpenAI-compat chat lives at /v1beta/openai.
        if provider == "google" && clean == "https://generativelanguage.googleapis.com/v1beta" {
            return true;
        }
        false
    };
    for key in ["chat-completions", "images", "generate-content"] {
        if item
            .pointer(&format!("/api/{key}/base_url"))
            .and_then(Value::as_str)
            .is_some_and(matches_url)
        {
            return true;
        }
    }
    false
}

pub(super) fn parse(raw: &str) -> Result<HashMap<String, HashMap<String, Value>>, String> {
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
                    || !matches_provider_endpoint(provider, base, item)
                {
                    continue;
                }
                let reasoning = &item["capabilities"]["reasoning"];
                let image_input = crate::model_vision::metadata_image_input(item);
                let modalities = extract_detailed_modalities(item).unwrap_or(Value::Null);
                let image_caps = extract_models_dev_image_caps(item);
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
                    && image_caps.is_none()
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
                found.insert(id.to_owned(),json!({"mode":if toggle {"toggle"}else if levels.is_empty(){"unknown"}else{"levels"},"values":values,"default":default,"reason":reason,"canToggle":reasoning["supported"]==true && reasoning["toggle"]==true,"contextWindow":context,"outputLimit":output_limit,"imageInput":image_input,"modalities":modalities,"imageCaps":image_caps,"canonicalId":item["canonical_id"],"pricing":item.get("cost").filter(|v|v.is_object()).cloned().or_else(||BUNDLED_PRICING.get(provider).and_then(|models|models.get(id)).cloned())}));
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
