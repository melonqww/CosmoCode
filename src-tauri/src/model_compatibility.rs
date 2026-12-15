use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
static CACHE: OnceLock<Mutex<HashMap<String, (Instant, Value)>>> = OnceLock::new();
pub fn classify(show: &Value, digest: &str, version: &str) -> Value {
    let values = show["thinking"]["values"].as_array();
    // Verified by direct think:false requests, with and without tools. Exact weights and engine only.
    if digest == "6995872bfe4c521a67b32da386cd21d5c6e819b6e0d62f79f64ec83be99f5763"
        && version == "0.34.4"
    {
        return json!({"mode":"always","values":[true],"default":true,"reason":"engine_ignores_disable"});
    }
    if let Some(values) = values {
        let enabled = values.iter().any(|v| v == true || v.is_string());
        let disabled = values.iter().any(|v| v == false);
        return json!({"mode":if !enabled{"none"}else if disabled{"configurable"}else{"always"},"values":values,"default":show["thinking"]["default"],"reason":if enabled&&!disabled{"model_requires_thinking"}else{"metadata"}});
    }
    json!({"mode":if show["capabilities"].as_array().is_some_and(|items|!items.iter().any(|v|v=="thinking")){"none"}else{"unknown"},"values":[],"reason":"missing_metadata"})
}
async fn fetch_support(model: String) -> Result<Value, String> {
    let cache = CACHE.get_or_init(Default::default);
    if let Some((at, value)) = cache
        .lock()
        .map_err(|_| "Не удалось прочитать совместимость")?
        .get(&model)
    {
        if at.elapsed() < Duration::from_secs(30) {
            return Ok(value.clone());
        }
    }
    let http = crate::http::local_client()?;
    let show = http
        .post("http://127.0.0.1:11434/api/show")
        .timeout(Duration::from_secs(5))
        .json(&json!({"model":model}))
        .send()
        .await
        .map_err(|_| "Ollama недоступна")?
        .error_for_status()
        .map_err(|_| "Не удалось проверить модель")?
        .json::<Value>()
        .await
        .map_err(|e| e.to_string())?;
    let tags = http
        .get("http://127.0.0.1:11434/api/tags")
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json::<Value>()
        .await
        .map_err(|e| e.to_string())?;
    let version = http
        .get("http://127.0.0.1:11434/api/version")
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json::<Value>()
        .await
        .map_err(|e| e.to_string())?;
    let digest = tags["models"]
        .as_array()
        .and_then(|items| {
            items
                .iter()
                .find(|item| item["name"] == model || item["model"] == model)
        })
        .and_then(|item| item["digest"].as_str())
        .unwrap_or("");
    let mut result = classify(&show, digest, version["version"].as_str().unwrap_or(""));
    let tag = tags["models"].as_array().and_then(|items| {
        items
            .iter()
            .find(|item| item["name"] == model || item["model"] == model)
    });
    result["sizeBytes"] = tag.map(|tag| tag["size"].clone()).unwrap_or(Value::Null);
    result["details"] = show["details"].clone();
    result["digest"] = json!(digest);
    result["engineVersion"] = version["version"].clone();
    let mut entries = cache
        .lock()
        .map_err(|_| "Не удалось сохранить совместимость")?;
    if entries.len() >= 64 {
        entries.clear();
    }
    entries.insert(model, (Instant::now(), result.clone()));
    Ok(result)
}

fn evidence_key(support: &Value) -> Option<String> {
    let digest = support["digest"]
        .as_str()
        .filter(|value| !value.is_empty())?;
    let version = support["engineVersion"]
        .as_str()
        .filter(|value| !value.is_empty())?;
    Some(format!("{digest}:{version}"))
}
fn evidence_db(app: &tauri::AppHandle) -> Result<Connection, String> {
    let db = crate::storage::workspace_db(&crate::storage::root(app)?)?;
    initialize_evidence(&db)?;
    Ok(db)
}
fn initialize_evidence(db: &Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS model_thinking_evidence(identity TEXT PRIMARY KEY, seen INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0, ignored_disable INTEGER NOT NULL DEFAULT 0, no_thinking INTEGER NOT NULL DEFAULT 0)").map_err(|e| e.to_string())?;
    let _ = db.execute(
        "ALTER TABLE model_thinking_evidence ADD COLUMN no_thinking INTEGER NOT NULL DEFAULT 0",
        [],
    );
    Ok(())
}
fn with_evidence(
    mut support: Value,
    seen: bool,
    disabled: bool,
    ignored_disable: bool,
    _no_thinking: bool,
) -> Value {
    if ignored_disable {
        let levels = support["values"]
            .as_array()
            .map(|values| {
                values
                    .iter()
                    .filter(|value| value.is_string() && value.as_str() != Some("none"))
                    .cloned()
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        support["mode"] = json!("always");
        support["default"] = levels
            .iter()
            .find(|value| **value == support["default"])
            .cloned()
            .or_else(|| levels.first().cloned())
            .unwrap_or(json!(true));
        support["values"] = if levels.is_empty() {
            json!([true])
        } else {
            json!(levels)
        };
        support["reason"] = json!("engine_ignores_disable");
    } else if seen
        && matches!(
            support["mode"].as_str(),
            Some("unknown" | "none" | "observed")
        )
    {
        support["mode"] = json!(if disabled { "configurable" } else { "observed" });
        support["values"] = if disabled {
            json!([false, true])
        } else {
            json!([])
        };
        support["default"] = json!(true);
        support["reason"] = json!("observed_response");
    }
    support
}
#[tauri::command]
pub async fn model_thinking_support(app: tauri::AppHandle, model: String) -> Result<Value, String> {
    let support = if crate::inference::LocalBackend::for_model(&model)
        == crate::inference::LocalBackend::Llama
    {
        let m = crate::model_library::gguf(&app, &model).await?;
        let engine = crate::llama_engine::runtime(&app)
            .await
            .map_or_else(|_| "llama.cpp".to_string(), |r| r.id);
        let show = m.details();
        let mut value = classify(&show, &m.digest, &engine);
        for k in ["digest", "sizeBytes", "details"] {
            value[k] = show[k].clone();
        }
        value["engineVersion"] = json!(engine);
        value
    } else {
        fetch_support(model).await?
    };
    let Some(key) = evidence_key(&support) else {
        return Ok(support);
    };
    let db = evidence_db(&app)?;
    let evidence: Option<(bool,bool,bool,bool)> = db.query_row("SELECT seen,disabled,ignored_disable,no_thinking FROM model_thinking_evidence WHERE identity=?1", [key], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).optional().map_err(|e|e.to_string())?;
    Ok(
        if let Some((seen, disabled, ignored, no_thinking)) = evidence {
            with_evidence(support, seen, disabled, ignored, no_thinking)
        } else {
            support
        },
    )
}
fn save_observation(
    app: &tauri::AppHandle,
    support: &Value,
    seen: bool,
    disabled: bool,
    ignored: bool,
    no_thinking: bool,
) -> Result<(), String> {
    let Some(key) = evidence_key(support) else {
        return Ok(());
    };
    if store_evidence(
        &evidence_db(app)?,
        &key,
        seen,
        disabled,
        ignored,
        no_thinking,
    )? {
        let _ = app.emit("cosmocode-local-thinking-updated", ());
    }
    Ok(())
}
fn store_evidence(
    db: &Connection,
    key: &str,
    seen: bool,
    disabled: bool,
    ignored: bool,
    no_thinking: bool,
) -> Result<bool, String> {
    db.execute("INSERT INTO model_thinking_evidence(identity,seen,disabled,ignored_disable,no_thinking) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(identity) DO UPDATE SET seen=MAX(seen,excluded.seen),disabled=MAX(disabled,excluded.disabled),ignored_disable=MAX(ignored_disable,excluded.ignored_disable),no_thinking=MAX(no_thinking,excluded.no_thinking) WHERE seen<excluded.seen OR disabled<excluded.disabled OR ignored_disable<excluded.ignored_disable OR no_thinking<excluded.no_thinking",params![key,seen,disabled,ignored,no_thinking]).map(|changed|changed>0).map_err(|e|e.to_string())
}

/// Learn from actual structured reasoning, never from phrases in the answer.
pub(crate) fn observe_response(
    app: &tauri::AppHandle,
    model: &str,
    support: &Value,
    requested: &Value,
    thinking: &str,
    content: &str,
    reason: &str,
    context: u32,
    runtime: &Value,
) {
    let seen = !thinking.trim().is_empty();
    let disabled = requested == false && !seen && !content.trim().is_empty() && reason == "stop";
    let unknown_default_answer = !seen
        && requested.is_null()
        && !content.trim().is_empty()
        && reason == "stop"
        && support["mode"].as_str() == Some("unknown");
    if !seen && !disabled && !unknown_default_answer {
        return;
    }
    if seen || disabled {
        if save_observation(
            app,
            support,
            seen,
            disabled,
            requested == false && seen,
            false,
        )
        .is_err()
        {
            return;
        }
    }
    if crate::inference::LocalBackend::for_model(model) == crate::inference::LocalBackend::Llama {
        return;
    }
    let probe_think = if seen
        && requested != false
        && matches!(
            support["mode"].as_str(),
            Some("unknown" | "none" | "observed")
        ) {
        Some(false)
    } else if unknown_default_answer {
        Some(true)
    } else {
        None
    };
    let Some(probe_value) = probe_think else {
        return;
    };
    let Some(key) = evidence_key(support) else {
        return;
    };
    static CHECKING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let Ok(mut checking) = CHECKING.get_or_init(Default::default).lock() else {
        return;
    };
    if !checking.insert(key.clone()) {
        return;
    }
    drop(checking);
    let app = app.clone();
    let model = model.to_owned();
    let support = support.clone();
    let runtime = runtime.clone();
    tauri::async_runtime::spawn(async move {
        // No cloud calls or tools. Bound the entire check, including scheduler waits.
        let check = async {
            if !app
                .state::<crate::inference::InferenceState>()
                .0
                .lock()
                .map_err(|_| "state")?
                .is_empty()
            {
                return Err("busy".to_owned());
            }
            let cancel = tokio::sync::Notify::new();
            let total = crate::compute_budget::threads();
            let threads = (runtime["num_thread"].as_u64().unwrap_or(1) as u32).clamp(1, total);
            let _cpu = crate::compute_budget::acquire(threads).await?;
            let id = format!(
                "thinking-check-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            );
            let lease = crate::resource_scheduler::acquire(
                &app,
                &id,
                &model,
                context,
                32,
                128,
                &cancel,
                runtime["num_gpu"].as_f64() == Some(0.0),
            )
            .await?;
            let mut body = json!({"model":model,"messages":[{"role":"user","content":"Reply with exactly OK."}],"think":probe_value,"stream":false,"keep_alive":"60s","options":{"num_ctx":lease.context,"num_predict":128,"num_thread":threads}});
            crate::model_runtime::apply(&mut body, &runtime, false);
            for enabled in if probe_value {vec![true,false]} else {vec![false]} {
            body["think"]=json!(enabled);
            let http_resp = crate::http::local_client()?
                .post("http://127.0.0.1:11434/api/chat")
                .timeout(Duration::from_secs(20))
                .json(&body)
                .send()
                .await
                .map_err(|e| e.to_string())?;
            let response = http_resp
                .error_for_status()
                .map_err(|e| e.to_string())?
                .json::<Value>()
                .await
                .map_err(|e| e.to_string())?;
            lease.confirm();
            let probe_seen = response["message"]["thinking"]
                .as_str()
                .is_some_and(|value| !value.trim().is_empty());
            let probe_done = response["done"] == true
                && response["done_reason"] == "stop"
                && response["message"]["content"]
                    .as_str()
                    .is_some_and(|value| !value.trim().is_empty());
            if !enabled {
                let probe_disabled = !probe_seen && probe_done;
                save_observation(
                    &app,
                    &support,
                    probe_seen,
                    probe_disabled,
                    probe_seen,
                    false,
                )?;
            } else if probe_seen {
                save_observation(&app, &support, true, false, false, false)?;
            } else {
                break;
            }
            }
            Ok::<(),String>(())
        };
        let _ = tokio::time::timeout(Duration::from_secs(25), check).await;
        if let Ok(mut checking) = CHECKING.get_or_init(Default::default).lock() {
            checking.remove(&key);
        }
    });
}
pub fn requested_thinking(preference: Value, support: &Value) -> Value {
    let values = support["values"].as_array();
    match support["mode"].as_str() {
        Some("none") => json!(false),
        Some("always") => {
            if preference.is_string() && values.is_some_and(|items| items.contains(&preference)) {
                preference
            } else {
                support
                    .get("default")
                    .filter(|v| v.as_bool() == Some(true) || v.is_string())
                    .cloned()
                    .unwrap_or(json!(true))
            }
        }
        Some("configurable") => {
            if values.is_some_and(|items| items.contains(&preference)) {
                preference
            } else {
                Value::Null
            }
        }
        _ => Value::Null,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn actual_responses_confirm_presence_and_controls_without_inventing_levels() {
        let unknown = json!({"mode":"unknown","values":[]});
        assert_eq!(
            with_evidence(unknown.clone(), true, false, false, false)["mode"],
            "observed"
        );
        let toggle = with_evidence(unknown.clone(), true, true, false, false);
        assert_eq!(toggle["mode"], "configurable");
        assert_eq!(requested_thinking(json!(false), &toggle), false);
        assert_eq!(
            with_evidence(unknown.clone(), false, true, false, false)["mode"],
            "unknown"
        );
        assert_eq!(
            with_evidence(unknown.clone(), false, false, false, true)["mode"],
            "unknown"
        );
        assert_eq!(
            with_evidence(unknown, true, false, true, false)["mode"],
            "always"
        );
        let levels = with_evidence(
            json!({"mode":"configurable","values":[false,"low","high"],"default":"high"}),
            true,
            false,
            true,
            false,
        );
        assert_eq!(levels["values"], json!(["low", "high"]));
        assert_eq!(levels["default"], "high");
        assert_eq!(classify(&json!({}), "", "")["mode"], "unknown");
    }
    #[test]
    fn evidence_is_durable_and_scoped_to_weights_and_engine() {
        let path = std::env::temp_dir().join(format!(
            "cosmocode-thinking-{}.sqlite3",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let key = evidence_key(&json!({"digest":"weights-a","engineVersion":"1"})).unwrap();
        {
            let db = Connection::open(&path).unwrap();
            initialize_evidence(&db).unwrap();
            assert!(store_evidence(&db, &key, true, false, false, false).unwrap());
            assert!(!store_evidence(&db, &key, true, false, false, false).unwrap());
            assert!(store_evidence(&db, &key, false, true, false, false).unwrap());
        }
        let db = Connection::open(&path).unwrap();
        let found: (bool, bool) = db
            .query_row(
                "SELECT seen,disabled FROM model_thinking_evidence WHERE identity=?1",
                [&key],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(found, (true, true));
        for other in [
            json!({"digest":"weights-b","engineVersion":"1"}),
            json!({"digest":"weights-a","engineVersion":"2"}),
        ] {
            let count: i64 = db
                .query_row(
                    "SELECT count(*) FROM model_thinking_evidence WHERE identity=?1",
                    [evidence_key(&other).unwrap()],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(count, 0);
        }
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn modes_follow_metadata_and_exact_verified_engine() {
        let show = json!({"thinking":{"values":[false,true],"default":true}});
        assert_eq!(classify(&show, "", "1")["mode"], "configurable");
        let required = classify(&json!({"thinking":{"values":[true]}}), "", "1");
        assert_eq!(required["mode"], "always");
        assert_eq!(requested_thinking(json!(false), &required), true);
        assert_eq!(
            classify(&json!({"capabilities":["thinking"]}), "", "1")["mode"],
            "unknown"
        );
        assert_eq!(
            classify(&json!({"thinking":{"values":[false]}}), "", "1")["mode"],
            "none"
        );
        let digest = "6995872bfe4c521a67b32da386cd21d5c6e819b6e0d62f79f64ec83be99f5763";
        assert_eq!(classify(&json!({}), digest, "0.34.4")["mode"], "always");
        assert_ne!(classify(&json!({}), digest, "0.35")["mode"], "always");
    }
    #[test]
    fn native_levels_are_validated() {
        let support = json!({"mode":"always","values":["low","high"],"default":"low"});
        assert_eq!(requested_thinking(json!(false), &support), "low");
        assert_eq!(requested_thinking(json!("high"), &support), "high");
    }
    #[tokio::test]
    #[ignore]
    async fn installed_deepseek_compatibility() {
        let support = fetch_support("deepseek-r1:8b".into()).await.unwrap();
        assert_eq!(support["engineVersion"], "0.34.4");
        assert_eq!(support["mode"], "always");
        assert_eq!(support["reason"], "engine_ignores_disable");
        assert_eq!(requested_thinking(json!(false), &support), true);
    }
}
