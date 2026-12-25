use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::OnceLock;

pub const KEY: &str = "cosmocode.model-runtime.v1";
#[derive(Deserialize)]
struct Field {
    key: String,
    min: f64,
    max: f64,
    step: f64,
}
fn fields() -> &'static Vec<Field> {
    static DATA: OnceLock<Vec<Field>> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/lib/modelRuntimeSchema.json"))
            .expect("Bundled runtime fields")
    })
}
pub fn validate_profiles(value: &Value) -> bool {
    value.as_object().is_some_and(|profiles| {
        profiles.len() <= 1000
            && profiles.iter().all(|(model, profile)| {
                !model.is_empty() && model.len() <= 512 && validate(profile)
            })
    })
}
fn validate(value: &Value) -> bool {
    value.as_object().is_some_and(|profile| {
        profile.iter().all(|(key, value)| {
            if key == "stop" {
                return value.as_array().is_some_and(|items| {
                    items.len() <= 8
                        && items.iter().all(|item| {
                            item.as_str()
                                .is_some_and(|s| !s.is_empty() && s.len() <= 256)
                        })
                });
            }
            if key == "device" {
                return value.as_str().is_some_and(|s| {
                    !s.is_empty()
                        && s.len() <= 64
                        && s.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b','))
                });
            }
            fields()
                .iter()
                .find(|field| field.key == *key)
                .is_some_and(|field| {
                    value.as_f64().is_some_and(|n| {
                        n.is_finite()
                            && n >= field.min
                            && n <= field.max
                            && (field.step < 1.0 || n.fract() == 0.0)
                    })
                })
        })
    })
}
pub fn profile(app: &tauri::AppHandle, model: &str) -> Result<Value, String> {
    let profiles = crate::storage::preference(app, KEY)?;
    let value = profiles
        .as_object()
        .and_then(|profiles| {
            profiles
                .iter()
                .find(|(tag, _)| tag.eq_ignore_ascii_case(model))
                .map(|(_, profile)| profile.clone())
        })
        .unwrap_or_else(|| json!({}));
    if !validate(&value) {
        return Err("Недопустимые настройки модели".into());
    }
    Ok(value)
}
pub fn apply(body: &mut Value, profile: &Value, chat: bool) {
    if let Some(seconds) = profile["keep_alive"].as_f64() {
        body["keep_alive"] = json!(seconds as i64);
    }
    if let Some(values) = profile.as_object() {
        for (key, value) in values {
            if matches!(key.as_str(), "keep_alive" | "max_output_tokens") {
                continue;
            }
            let resources = matches!(
                key.as_str(),
                "num_thread"
                    | "num_gpu"
                    | "num_batch"
                    | "device"
                    | "num_ubatch"
                    | "num_slots"
                    | "moe_cache"
                    | "moe_cpu_share"
                    | "kv_precision"
                    | "speculative_mtp"
                    | "speculative_depth"
            );
            if chat || resources {
                body["options"][key] = if key == "num_thread" {
                    json!((value.as_f64().unwrap_or(1.0) as u64).min(
                        std::thread::available_parallelism()
                            .map(|n| n.get() as u64)
                            .unwrap_or(256)
                    ))
                } else if fields()
                    .iter()
                    .any(|field| field.key == *key && field.step == 1.0)
                {
                    json!(value.as_f64().unwrap_or_default() as i64)
                } else {
                    value.clone()
                };
            }
        }
    }
    if chat {
        if let Some(cap) = profile["max_output_tokens"].as_f64() {
            if let Some(current) = body["options"]["num_predict"].as_u64() {
                body["options"]["num_predict"] = json!(current.min(cap as u64));
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_supported_runtime_values_are_persisted() {
        assert!(validate_profiles(
            &json!({"test:model":{"num_thread":4,"num_gpu":0,"temperature":0.6,"stop":["</answer>"]}})
        ));
        for bad in [
            json!({"m":{"flash_attention":true}}),
            json!({"m":{"num_thread":0}}),
            json!({"m":{"temperature":3}}),
            json!({"m":{"num_batch":3}}),
            json!({"m":{"kv_precision":4}}),
            json!({"m":{"stop":[""]}}),
        ] {
            assert!(!validate_profiles(&bad));
        }
    }
    #[test]
    fn options_reach_runtime_without_changing_summary_sampling() {
        let p = json!({"num_thread":2,"num_batch":128,"num_gpu":0,"keep_alive":300,"temperature":0.3,"max_output_tokens":1024,"stop":["END"]});
        let mut body = json!({"options":{"num_predict":4096,"num_ctx":64000,"temperature":0.2}});
        apply(&mut body, &p, true);
        assert_eq!(body["options"]["num_gpu"], 0);
        assert_eq!(body["options"]["num_batch"], 128);
        assert_eq!(body["options"]["temperature"], 0.3);
        assert_eq!(body["options"]["num_predict"], 1024);
        assert_eq!(body["keep_alive"], 300);
        let mut summary = json!({"options":{"num_predict":4096,"temperature":0.2}});
        apply(&mut summary, &p, false);
        assert_eq!(summary["options"]["temperature"], 0.2);
        assert_eq!(summary["options"]["num_predict"], 4096);
        assert!(summary["options"].get("stop").is_none());
        assert_eq!(summary["options"]["num_gpu"], 0);
    }
}
