// Validates chat catalog entries before they can replace the active catalog.
use super::canonical_base;
use super::modalities::extract_detailed_modalities;
use super::{BUNDLED_PRICING, PROVIDERS};
use serde_json::{json, Value};
use std::collections::HashMap;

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
