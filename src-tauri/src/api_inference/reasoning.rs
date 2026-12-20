//! Provider reasoning dialects and visible reasoning extraction.
use serde_json::{json, Value};

pub(super) fn include_google_thoughts(
    payload: &mut Value,
    base: &str,
    model: &str,
    support: &Value,
    level: Option<&str>,
    enabled: Option<bool>,
) {
    if reqwest::Url::parse(base)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .is_some_and(|host| host.eq_ignore_ascii_case("generativelanguage.googleapis.com"))
        && model.starts_with("gemini-")
        && enabled != Some(false)
        && level != Some("none")
        && support["mode"] != "unknown"
        && support["mode"] != "none"
    {
        // Google rejects reasoning_effort together with a custom thinking_config,
        // including a config containing only include_thoughts. Use one dialect.
        if let Some(effort) = payload
            .as_object_mut()
            .and_then(|object| object.remove("reasoning_effort"))
        {
            if let Some(effort) = effort.as_str() {
                if model.starts_with("gemini-2.5") {
                    let budget = match effort {
                        "none" => 0,
                        "minimal" | "low" => 1024,
                        "medium" => 8192,
                        "high" => 24576,
                        _ => -1,
                    };
                    payload["extra_body"]["google"]["thinking_config"]["thinking_budget"] =
                        json!(budget);
                } else {
                    let level = if effort == "minimal" && model.starts_with("gemini-4") {
                        "low"
                    } else {
                        effort
                    };
                    payload["extra_body"]["google"]["thinking_config"]["thinking_level"] =
                        json!(level);
                }
            }
        }
        payload["extra_body"]["google"]["thinking_config"]["include_thoughts"] = json!(true);
    }
}
pub(super) fn api_reasoning_text(delta: &Value) -> String {
    for key in ["reasoning_content", "reasoning", "thought", "thinking"] {
        if let Some(text) = delta[key].as_str().filter(|text| !text.is_empty()) {
            return text.to_owned();
        }
    }
    delta["reasoning_details"]
        .as_array()
        .map(|details| {
            details
                .iter()
                .filter_map(|detail| match detail["type"].as_str() {
                    Some("reasoning.text") => detail["text"].as_str(),
                    Some("reasoning.summary") => detail["summary"].as_str(),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default()
}
pub(super) fn strip_thought_tags(raw: &str) -> String {
    raw.replace("<thought>", "")
        .replace("</thought>", "")
        .replace("<think>", "")
        .replace("</think>", "")
}

pub(super) fn documented_api_thinking(base: &str, model: &str) -> Value {
    let is_google = reqwest::Url::parse(base)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .is_some_and(|host| host.eq_ignore_ascii_case("generativelanguage.googleapis.com"));
    let model = model.trim().trim_start_matches("models/");
    if is_google {
        if let Some(mut support) = crate::thinking_registry::lookup(model) {
            // The official effort table and Models.dev carry complementary information.
            if model == "gemini-2.5-flash"
                && crate::models_registry::lookup(base, model)
                    .is_some_and(|m| m["canToggle"] == true)
            {
                if let Some(values) = support["values"].as_array_mut() {
                    values.insert(0, json!("none"));
                }
            }
            return support;
        }
    }
    if let Some(support) = crate::models_registry::lookup(base, model) {
        return support;
    }
    json!({"mode":"unknown","values":[],"reason":"unconfirmed_api_capability"})
}
pub(super) fn openrouter_thinking(data: &Value, model: &str) -> Value {
    let unknown = json!({"mode":"unknown","values":[],"reason":"unconfirmed_api_capability"});
    let Some(item) = data["data"]
        .as_array()
        .and_then(|items| items.iter().find(|item| item["id"].as_str() == Some(model)))
    else {
        return unknown;
    };
    let Some(efforts) = item["reasoning"]["supported_efforts"].as_array() else {
        return unknown;
    };
    let values: Vec<&str> = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .filter(|value| efforts.iter().any(|item| item.as_str() == Some(value)))
        .collect();
    if values.is_empty() {
        return unknown;
    }
    let default = item["reasoning"]["default_effort"]
        .as_str()
        .filter(|value| values.contains(value));
    json!({"mode":"levels","values":values,"default":default,"reason":"openrouter_metadata"})
}
pub(super) fn apply_api_thinking(
    payload: &mut Value,
    support: &Value,
    level: Option<&str>,
    enabled: Option<bool>,
) {
    if support["reason"] == "google_gemma_toggle" {
        if let Some(enabled) = enabled {
            payload["extra_body"] = json!({"google":{"thinking_config":{"thinking_level":if enabled {"high"} else {"minimal"}}}});
        }
    } else if support["reason"] == "openrouter_toggle" {
        if let Some(enabled) = enabled {
            payload["reasoning"] = json!({"enabled":enabled});
            payload["provider"] = json!({"require_parameters":true});
        }
    } else if support["reason"] == "google_registry" {
        let chosen = level
            .filter(|value| {
                support["values"]
                    .as_array()
                    .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(value)))
            })
            .or_else(|| support["default"].as_str());
        if let Some(chosen) = chosen {
            payload["reasoning_effort"] = json!(chosen);
        }
    } else if support["reason"] == "openrouter_metadata" {
        if let Some(chosen) = level.filter(|value| {
            support["values"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(value)))
        }) {
            payload["reasoning"] = json!({"effort":chosen});
            payload["provider"] = json!({"require_parameters":true});
        }
    } else if support["reason"] == "models_dev_metadata" {
        if let Some(chosen) = level.filter(|value| {
            support["values"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(value)))
        }) {
            payload["reasoning_effort"] = json!(chosen);
        }
    }
}
