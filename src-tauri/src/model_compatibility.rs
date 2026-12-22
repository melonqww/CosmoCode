use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::{Emitter, Manager};
pub fn classify(show: &Value, digest: &str, version: &str) -> Value {
    let values = show["thinking"]["values"].as_array();
    let _ = (digest, version); // Observations are keyed by exact weights and runtime below.
    if let Some(values) = values {
        let enabled = values.iter().any(|v| v == true || v.is_string());
        let disabled = values.iter().any(|v| v == false);
        return json!({"mode":if !enabled{"none"}else if disabled{"configurable"}else{"always"},"values":values,"default":show["thinking"]["default"],"reason":if enabled&&!disabled{"model_requires_thinking"}else{"metadata"}});
    }
    json!({"mode":"unknown","values":[],"reason":"missing_metadata"})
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
    db.execute_batch("CREATE TABLE IF NOT EXISTS model_compatibility_checks(identity TEXT NOT NULL,model TEXT NOT NULL,operation TEXT NOT NULL,status TEXT NOT NULL,detail TEXT NOT NULL,context INTEGER NOT NULL,checked_at INTEGER NOT NULL,samples INTEGER NOT NULL DEFAULT 1,PRIMARY KEY(identity,operation));").map_err(|e| e.to_string())?;
    Ok(())
}

fn store_check(
    db: &Connection,
    identity: &str,
    model: &str,
    operation: &str,
    status: &str,
    detail: &str,
    context: u32,
) -> Result<(), String> {
    if !matches!(operation, "text" | "tools" | "images" | "reasoning")
        || !matches!(status, "observed" | "blocked" | "failed")
    {
        return Err("Invalid compatibility observation".into());
    }
    db.execute("INSERT INTO model_compatibility_checks(identity,model,operation,status,detail,context,checked_at) VALUES(?1,?2,?3,?4,?5,?6,unixepoch()) ON CONFLICT(identity,operation) DO UPDATE SET model=excluded.model,status=excluded.status,detail=excluded.detail,context=excluded.context,checked_at=excluded.checked_at,samples=samples+1",params![identity,model,operation,status,detail,context]).map_err(|e|e.to_string())?;
    Ok(())
}

pub(crate) fn record_check(
    app: &tauri::AppHandle,
    model: &str,
    support: &Value,
    operation: &str,
    status: &str,
    detail: &str,
    context: u32,
) {
    let Some(identity) = evidence_key(support) else {
        return;
    };
    if let Ok(db) = evidence_db(app) {
        if store_check(&db, &identity, model, operation, status, detail, context).is_ok() {
            let _ = app.emit("cosmocode-model-compatibility-updated", ());
        }
    }
}

fn checks(db: &Connection, model: &str, current: &str) -> Result<Value, String> {
    let mut query = db.prepare("SELECT identity,operation,status,detail,context,checked_at,samples FROM model_compatibility_checks WHERE model=?1 ORDER BY checked_at DESC,operation LIMIT 64").map_err(|e|e.to_string())?;
    let rows = query.query_map([model], |row| {
        let identity: String = row.get(0)?;
        Ok(json!({"current":identity==current,"identity":identity,"operation":row.get::<_,String>(1)?,"status":row.get::<_,String>(2)?,"detail":row.get::<_,String>(3)?,"context":row.get::<_,u32>(4)?,"checkedAt":row.get::<_,i64>(5)?,"samples":row.get::<_,i64>(6)?}))
    }).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    Ok(json!(rows))
}

#[tauri::command]
pub async fn model_compatibility_history(
    app: tauri::AppHandle,
    model: String,
) -> Result<Value, String> {
    let support = model_thinking_support(app.clone(), model.clone()).await?;
    let current = evidence_key(&support).unwrap_or_default();
    checks(&evidence_db(&app)?, &model, &current)
}
fn with_evidence(
    mut support: Value,
    seen: bool,
    disabled: bool,
    ignored_disable: bool,
    no_thinking: bool,
) -> Value {
    if no_thinking {
        support["probeChecked"] = json!(true);
    }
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
    let m = crate::model_library::gguf(&app, &model).await?;
    let engine = crate::llama_engine::runtime(&app)
        .await
        .map_or_else(|_| "llama.cpp".to_string(), |r| r.id);
    let show = m.details();
    let mut support = classify(&show, &m.digest, &engine);
    for k in [
        "digest",
        "sizeBytes",
        "details",
        "readiness",
        "inputModalities",
        "outputModalities",
        "hasProjector",
        "needsProjector",
        "shards",
        "engine",
    ] {
        support[k] = show[k].clone();
    }
    support["engineVersion"] = json!(engine);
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
// Preserve the established IPC/runtime argument contract; callers are regression-tested.
#[allow(clippy::too_many_arguments)]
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
        && support["mode"].as_str() == Some("unknown")
        && support["probeChecked"] != true;
    if !seen && !disabled && !unknown_default_answer {
        return;
    }
    if (seen || disabled)
        && save_observation(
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
        // Native llama.cpp probe: no cloud calls, no tools, never reload a cold model if busy.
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
            let engine_state = app.state::<crate::llama_engine::Engine>();
            let Some(ep) = engine_state.endpoint(&model) else {
                return Err("not_resident".to_owned());
            };
            let cancel = tokio::sync::Notify::new();
            let total = crate::compute_budget::threads();
            let threads = (runtime["num_thread"].as_u64().unwrap_or(1) as u32).clamp(1, total);
            let id = format!(
                "thinking-check-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            );
            let lease = crate::resource_scheduler::acquire(
                &app,
                crate::resource_scheduler::AcquireRequest {
                    id: &id,
                    model: &model,
                    maximum: context.min(ep.context.max(4096)),
                    input: 32,
                    output: 64,
                    cpu_only: runtime["num_gpu"].as_f64() == Some(0.0),
                    has_images: false,
                    image_count: 0,
                    priority: "background",
                    source: "probe",
                },
                &cancel,
            )
            .await?;
            let _cpu = crate::compute_budget::acquire(threads).await?;
            // Match chat admission order: resource lease -> CPU -> engine gate.
            let Ok(_permit) = engine_state.gate.try_lock() else {
                return Err("engine_busy".to_owned());
            };
            if !app
                .state::<crate::inference::InferenceState>()
                .0
                .lock()
                .map_err(|_| "state")?
                .is_empty()
            {
                return Err("busy".to_owned());
            }
            let Some(current) = engine_state.endpoint(&model) else {
                return Err("not_resident".to_owned());
            };
            if !ep.same_instance(&current) {
                return Err("resident_changed".to_owned());
            }
            let ep = current;
            let mut body = json!({
                "model": model,
                "messages": [{"role": "user", "content": "Reply with exactly OK."}],
                "think": probe_value,
                "stream": true,
                "options": {
                    "num_ctx": ep.context,
                    "num_predict": 64,
                    "num_thread": threads,
                    "temperature": 0.0
                }
            });
            crate::model_runtime::apply(&mut body, &runtime, false);
            for enabled in if probe_value {
                vec![true, false]
            } else {
                vec![false]
            } {
                body["think"] = json!(enabled);
                let payload = crate::llama_engine::payload(&body)?;
                let mut stream = crate::llama_engine::Stream::start(&ep, &payload).await?;
                lease.confirm();
                let mut probe_thinking = String::new();
                let mut probe_content = String::new();
                let probe_reason;
                loop {
                    let ev = stream.next().await?;
                    probe_thinking.push_str(ev["message"]["thinking"].as_str().unwrap_or(""));
                    probe_content.push_str(ev["message"]["content"].as_str().unwrap_or(""));
                    if ev["done"] == true {
                        probe_reason = ev["done_reason"].as_str().unwrap_or("").to_owned();
                        break;
                    }
                }
                let probe_seen = !probe_thinking.trim().is_empty();
                let probe_done = probe_reason == "stop" && !probe_content.trim().is_empty();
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
                } else if probe_done {
                    // A clean answer without reasoning is an observation, not proof of no support.
                    // Do not repeat the same background probe until weights/runtime change.
                    save_observation(&app, &support, false, false, false, true)?;
                } else {
                    break;
                }
            }
            Ok::<(), String>(())
        };
        let _ = tokio::time::timeout(Duration::from_secs(20), check).await;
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
    fn compatibility_history_preserves_versions_and_separates_unverified_from_unsupported() {
        let path = std::env::temp_dir().join(format!(
            "cosmocode-evidence-{}.db",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        {
            let db = Connection::open(&path).unwrap();
            initialize_evidence(&db).unwrap();
            db.execute_batch("CREATE TABLE preferences(key TEXT PRIMARY KEY,value TEXT);INSERT INTO preferences VALUES('runtime','custom-settings')").unwrap();
            store_check(
                &db,
                "weights-v1:runtime-v1",
                "unknown-alias",
                "text",
                "observed",
                "completed_response",
                8192,
            )
            .unwrap();
            store_check(
                &db,
                "weights-v1:runtime-v1",
                "unknown-alias",
                "tools",
                "blocked",
                "template_tools_unsupported",
                8192,
            )
            .unwrap();
            assert_eq!(
                checks(&db, "another-model", "weights-v1:runtime-v1").unwrap(),
                json!([])
            );
        }
        let db = Connection::open(&path).unwrap();
        initialize_evidence(&db).unwrap();
        let before = checks(&db, "unknown-alias", "weights-v2:runtime-v1").unwrap();
        assert!(before
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["current"] == false));
        store_check(
            &db,
            "weights-v2:runtime-v1",
            "unknown-alias",
            "text",
            "observed",
            "completed_response",
            4096,
        )
        .unwrap();
        store_check(
            &db,
            "weights-v2:runtime-v1",
            "unknown-alias",
            "text",
            "observed",
            "completed_response",
            8192,
        )
        .unwrap();
        let rows = checks(&db, "unknown-alias", "weights-v2:runtime-v1").unwrap();
        let current = rows
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["current"] == true)
            .unwrap();
        assert_eq!(current["samples"], 2);
        assert_eq!(current["context"], 8192);
        assert!(checks(&db, "unknown-alias", "weights-v2:runtime-v2")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["current"] == false));
        assert!(checks(&db, "unknown-alias", "weights-v1:runtime-v1")
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["current"] == true
                && r["operation"] == "tools"
                && r["status"] == "blocked"));
        let preference: String = db
            .query_row(
                "SELECT value FROM preferences WHERE key='runtime'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(preference, "custom-settings");
        assert!(store_check(&db, "id", "model", "unsupported-kind", "observed", "", 8192).is_err());
        let negative = with_evidence(
            json!({"mode":"unknown","values":[]}),
            false,
            false,
            false,
            true,
        );
        assert_eq!(negative["mode"], "unknown");
        assert_eq!(negative["probeChecked"], true);
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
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
        assert_eq!(
            classify(
                &json!({"capabilities":["completion"]}),
                "new-weights",
                "new-engine"
            )["mode"],
            "unknown"
        );
    }
    #[test]
    fn native_levels_are_validated() {
        let support = json!({"mode":"always","values":["low","high"],"default":"low"});
        assert_eq!(requested_thinking(json!(false), &support), "low");
        assert_eq!(requested_thinking(json!("high"), &support), "high");
    }
    #[test]
    fn evidence_store_persists_without_ollama() {
        let db = Connection::open_in_memory().unwrap();
        initialize_evidence(&db).unwrap();
        assert!(store_evidence(&db, "sha:llama.cpp:b5200", true, false, true, false).unwrap());
        assert!(!store_evidence(&db, "sha:llama.cpp:b5200", true, false, true, false).unwrap());
        let (seen, disabled, ignored, no_thinking): (bool, bool, bool, bool) = db
            .query_row(
                "SELECT seen,disabled,ignored_disable,no_thinking FROM model_thinking_evidence WHERE identity=?1",
                ["sha:llama.cpp:b5200"],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .unwrap();
        let support = with_evidence(
            json!({"mode":"unknown","values":[]}),
            seen,
            disabled,
            ignored,
            no_thinking,
        );
        assert_eq!(support["mode"], "always");
        assert_eq!(support["reason"], "engine_ignores_disable");
        assert_eq!(requested_thinking(json!(false), &support), true);
    }
}
