use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::Emitter;
static MACHINE: tokio::sync::OnceCell<Value> = tokio::sync::OnceCell::const_new();
pub fn settings(profile: &Value, speech: &Value, thinking: &Value, context: u32) -> Value {
    let requested = match thinking["enabled"].as_bool() {
        Some(false) => json!(false),
        Some(true) => thinking
            .get("level")
            .filter(|v| v.is_string())
            .cloned()
            .unwrap_or(json!(true)),
        None => Value::Null,
    };
    json!({"threads":profile["num_thread"],"gpu":profile["num_gpu"],"batch":profile["num_batch"],"speechThreads":speech["threads"].as_u64().unwrap_or(2),"context":context,"thinking":requested,"ubatch":profile["num_ubatch"],"slots":profile["num_slots"],"moeCache":profile["moe_cache"],"moeCpuShare":profile["moe_cpu_share"],"mtp":profile["speculative_mtp"],"mtpDepth":profile["speculative_depth"],"kvPrecision":profile["kv_precision"]})
}
pub async fn machine() -> Result<Value, String> {
    MACHINE.get_or_try_init(||async{
  let hardware=crate::hardware::computer_hardware().await?;
  let mut gpus=hardware["gpus"].as_array().map(|cards|cards.iter().map(|gpu|json!({"name":gpu["name"],"totalGB":gpu["totalGB"]})).collect::<Vec<_>>()).unwrap_or_default();gpus.sort_by_key(|gpu|gpu.to_string());
  let info=json!({"cpu":hardware["cpuName"],"ramGB":hardware["ramGB"],"threads":crate::compute_budget::threads(),"gpus":gpus});
  let device=format!("{:x}",Sha256::digest(info.to_string().as_bytes()));Ok(json!({"device":device,"deviceInfo":info}))
 }).await.cloned()
}
pub fn initialize(db: &Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS model_speed_profiles(key TEXT PRIMARY KEY, model TEXT NOT NULL, tokens INTEGER NOT NULL, generation_ms REAL NOT NULL, data TEXT NOT NULL, last_id TEXT NOT NULL, updated_at INTEGER NOT NULL, context_tokens_sum REAL NOT NULL DEFAULT 0);").map_err(|e|e.to_string())?;
    let exists = db
        .prepare("PRAGMA table_info(model_speed_profiles)")
        .map_err(|e| e.to_string())?
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .any(|name| name.is_ok_and(|name| name == "context_tokens_sum"));
    if !exists {
        if let Err(error)=db.execute_batch("ALTER TABLE model_speed_profiles ADD COLUMN context_tokens_sum REAL NOT NULL DEFAULT 0;") {
            // Another connection may have migrated the same database meanwhile.
            let added=db.prepare("PRAGMA table_info(model_speed_profiles)").map_err(|e|e.to_string())?.query_map([],|row|row.get::<_,String>(1)).map_err(|e|e.to_string())?.any(|name|name.is_ok_and(|name|name=="context_tokens_sum"));
            if !added{return Err(error.to_string());}
        }
    }
    Ok(())
}
pub fn record_at(
    db: &Connection,
    id: &str,
    measurement: &Value,
    tokens: u64,
    generation_ms: f64,
    at: u64,
) -> Result<bool, String> {
    if tokens == 0
        || tokens > 1_000_000
        || !generation_ms.is_finite()
        || generation_ms <= 0.0
        || generation_ms > 86_400_000.0
    {
        return Ok(false);
    }
    if !measurement["model"].is_string()
        || !measurement["device"].is_string()
        || !measurement["digest"].is_string()
    {
        return Ok(false);
    }
    initialize(db)?;
    let occupied = measurement["promptTokens"].as_u64().map(|prompt| {
        let average = prompt as f64 + tokens as f64 / 2.0;
        measurement["settings"]["context"]
            .as_f64()
            .filter(|limit| *limit > 0.0)
            .map_or(average, |limit| average.min(limit))
    });
    let mut profile = measurement.clone();
    if let Some(object) = profile.as_object_mut() {
        object.remove("promptTokens");
    }
    // Quarter-octave bins keep short and long prompts separate without creating
    // a database row for every request. Store the weighted actual load as well.
    if let Some(context) = occupied {
        profile["contextLoadBucket"] = json!((context.max(1.0).log2() * 4.0).floor() as u32);
    }
    let key = format!("{:x}", Sha256::digest(profile.to_string().as_bytes()));
    db.execute("INSERT INTO model_speed_profiles(key,model,tokens,generation_ms,data,last_id,updated_at,context_tokens_sum) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(key) DO UPDATE SET tokens=tokens+excluded.tokens,generation_ms=generation_ms+excluded.generation_ms,context_tokens_sum=context_tokens_sum+excluded.context_tokens_sum,last_id=excluded.last_id,updated_at=excluded.updated_at WHERE last_id<>excluded.last_id",params![key,profile["model"].as_str(),tokens as i64,generation_ms,profile.to_string(),id,at as i64,occupied.unwrap_or(0.0)*tokens as f64]).map_err(|e|e.to_string())?;
    db.execute("DELETE FROM model_speed_profiles WHERE key IN (SELECT key FROM model_speed_profiles ORDER BY updated_at DESC LIMIT -1 OFFSET 256)",[]).map_err(|e|e.to_string())?;
    Ok(true)
}
pub fn rows(db: &Connection) -> Result<Vec<Value>, String> {
    initialize(db)?;
    let mut query=db.prepare("SELECT data,tokens,generation_ms,updated_at,context_tokens_sum FROM model_speed_profiles ORDER BY updated_at DESC").map_err(|e|e.to_string())?;
    let result = query
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, f64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, f64>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    result
        .map(|row| {
            let (data, tokens, ms, at, occupied_sum) = row.map_err(|e| e.to_string())?;
            let mut value: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
            value["tokens"] = json!(tokens);
            value["generationMs"] = json!(ms);
            value["updatedAt"] = json!(at);
            if value["contextLoadBucket"].is_number() && tokens > 0 {
                value["contextTokens"] = json!(occupied_sum / tokens as f64);
            }
            Ok(value)
        })
        .collect()
}
pub fn save(
    app: &tauri::AppHandle,
    id: &str,
    measurement: &Value,
    tokens: u64,
    generation_ms: f64,
    at: u64,
) -> Result<(), String> {
    let db = crate::storage::workspace_db(&crate::storage::root(app)?)?;
    if record_at(&db, id, measurement, tokens, generation_ms, at)? {
        let _ = app.emit("cosmocode-model-speed-updated", ());
    }
    Ok(())
}
// Separate measured image latency from token throughput; one row per successful image.
fn initialize_image(db: &Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS image_speed_samples(id TEXT PRIMARY KEY,model TEXT NOT NULL,digest TEXT NOT NULL,device TEXT NOT NULL,runtime TEXT NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,steps INTEGER NOT NULL,ms INTEGER NOT NULL,updated_at INTEGER NOT NULL);").map_err(|e|e.to_string())
}
#[allow(clippy::too_many_arguments)] // Explicit immutable sample identity and generation settings.
fn record_image(
    db: &Connection,
    id: &str,
    model: &str,
    digest: &str,
    device: &str,
    runtime: &str,
    dimensions: (u32, u32, u32),
    ms: u64,
    at: u64,
) -> Result<(), String> {
    if ms == 0 || ms > 86_400_000 || dimensions.0 == 0 || dimensions.1 == 0 || dimensions.2 == 0 {
        return Ok(());
    }
    initialize_image(db)?;
    db.execute(
        "INSERT OR IGNORE INTO image_speed_samples VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![
            id,
            model,
            digest,
            device,
            runtime,
            dimensions.0,
            dimensions.1,
            dimensions.2,
            ms as i64,
            at as i64
        ],
    )
    .map_err(|e| e.to_string())?;
    db.execute("DELETE FROM image_speed_samples WHERE id IN (SELECT id FROM image_speed_samples ORDER BY updated_at DESC LIMIT -1 OFFSET 256)",[]).map_err(|e|e.to_string())?;
    Ok(())
}
/// Timing identity is a metadata snapshot, not a runtime trust decision. Actual generation
/// still calls sd_runtime::trusted_in and hashes the full runtime. Speed refreshes must not
/// hash gigabytes of CUDA libraries after every ordinary token response.
pub fn image_runtime_identity(path: &std::path::Path) -> Option<String> {
    let path = path.canonicalize().ok()?;
    let root = path.parent()?;
    let receipt = root.join("engine-meta.json");
    let md = std::fs::symlink_metadata(&receipt).ok()?;
    if !md.is_file() || md.file_type().is_symlink() || md.len() > 128 * 1024 {
        return None;
    }
    let bytes = std::fs::read(receipt).ok()?;
    let doc: Value = serde_json::from_slice(&bytes).ok()?;
    if doc["version"] != crate::sd_runtime::TAG {
        return None;
    }
    let files = doc["files"].as_object()?;
    if files.is_empty() || files.len() > 512 || !files.contains_key(path.file_name()?.to_str()?) {
        return None;
    }
    let mut keys = files.keys().collect::<Vec<_>>();
    keys.sort_unstable();
    let mut hash = Sha256::new();
    hash.update(env!("CARGO_PKG_VERSION"));
    hash.update(format!("{path:?}"));
    hash.update(bytes);
    for name in keys {
        if name.is_empty()
            || name.len() > 200
            || name.contains(['/', '\\', ':'])
            || name == "."
            || name == ".."
        {
            return None;
        }
        let candidate = root.join(name);
        let md = std::fs::symlink_metadata(&candidate).ok()?;
        if !md.is_file() || md.file_type().is_symlink() {
            return None;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if md.file_attributes() & 0x400 != 0 {
                return None;
            }
        }
        hash.update(format!("{name}:{:?}:{}", md.modified().ok()?, md.len()));
    }
    Some(format!("{:x}", hash.finalize()))
}
fn current_image_runtime_identity(app: &tauri::AppHandle) -> Option<String> {
    use tauri::Manager;
    let candidates = [
        crate::storage::root(app).ok(),
        app.path().resource_dir().ok(),
    ];
    let name = if cfg!(windows) {
        "sd-cli.exe"
    } else {
        "sd-cli"
    };
    for root in candidates.into_iter().flatten() {
        if let Some(identity) = image_runtime_identity(&root.join("sd").join(name)) {
            return Some(identity);
        }
    }
    None
}
pub fn save_image(
    app: &tauri::AppHandle,
    record: &crate::image_inference::GeneratedImageRecord,
    digest: &str,
    device: &str,
    runtime: &str,
    dimensions: (u32, u32, u32),
    ms: u64,
) -> Result<(), String> {
    let db = crate::storage::workspace_db(&crate::storage::root(app)?)?;
    record_image(
        &db,
        &record.id,
        &record.model,
        digest,
        device,
        runtime,
        dimensions,
        ms,
        record.created_at,
    )?;
    let _ = app.emit("cosmocode-model-speed-updated", ());
    Ok(())
}
fn image_rows(db: &Connection, device: &str, runtime: &str) -> Result<Vec<Value>, String> {
    initialize_image(db)?;
    let mut stmt=db.prepare("SELECT model,digest,width,height,steps,AVG(ms),COUNT(*),MAX(updated_at),runtime FROM image_speed_samples WHERE device=?1 AND (runtime=?2 OR runtime=?2||':resident-disk-v1') GROUP BY model,digest,width,height,steps,runtime ORDER BY MAX(updated_at) DESC").map_err(|e|e.to_string())?;
    let rows=stmt.query_map(params![device,runtime],|row|Ok(json!({"model":row.get::<_,String>(0)?,"digest":row.get::<_,String>(1)?,"width":row.get::<_,u32>(2)?,"height":row.get::<_,u32>(3)?,"steps":row.get::<_,u32>(4)?,"generationMs":row.get::<_,f64>(5)?,"count":row.get::<_,i64>(6)?,"updatedAt":row.get::<_,i64>(7)?,"mode":if row.get::<_,String>(8)?.ends_with(":resident-disk-v1"){"resident-series"}else{"cli"}}))).map_err(|e|e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
fn initialize_audio(db: &Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS audio_speed_samples(id TEXT PRIMARY KEY, model TEXT NOT NULL, identity TEXT NOT NULL, device TEXT NOT NULL, duration_ms INTEGER NOT NULL, batch_count INTEGER NOT NULL, format TEXT NOT NULL, ms INTEGER NOT NULL, updated_at INTEGER NOT NULL);").map_err(|e|e.to_string())
}
#[allow(clippy::too_many_arguments)] // Same explicit immutable identity/settings as the image measurements.
fn record_audio(
    db: &Connection,
    id: &str,
    model: &str,
    identity: &str,
    device: &str,
    duration_ms: u64,
    count: u32,
    format: &str,
    ms: u64,
    updated_at: u64,
) -> Result<(), String> {
    initialize_audio(db)?;
    if ms == 0 || count == 0 || count > 4 {
        return Ok(());
    }
    db.execute("INSERT OR IGNORE INTO audio_speed_samples(id,model,identity,device,duration_ms,batch_count,format,ms,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![id,model,identity,device,duration_ms as i64,count,format,ms as i64,updated_at as i64]).map_err(|e|e.to_string())?;
    Ok(())
}
#[allow(clippy::too_many_arguments)]
pub fn save_audio(
    app: &tauri::AppHandle,
    record: &crate::audio_inference::AudioRecord,
    identity: &str,
    device: &str,
    duration_ms: u64,
    count: u32,
    format: &str,
    ms: u64,
) -> Result<(), String> {
    let db = crate::storage::workspace_db(&crate::storage::root(app)?)?;
    record_audio(
        &db,
        &record.id,
        &record.model,
        identity,
        device,
        duration_ms,
        count,
        format,
        ms,
        record.created_at,
    )?;
    let _ = app.emit("cosmocode-model-speed-updated", ());
    Ok(())
}
fn audio_rows(db: &Connection, device: &str) -> Result<Vec<Value>, String> {
    initialize_audio(db)?;
    let mut stmt=db.prepare("SELECT model,identity,duration_ms,batch_count,format,AVG(ms),COUNT(*),MAX(updated_at) FROM audio_speed_samples WHERE device=?1 GROUP BY model,identity,duration_ms,batch_count,format ORDER BY MAX(updated_at) DESC LIMIT 500").map_err(|e|e.to_string())?;
    let rows=stmt.query_map(params![device],|row|Ok(json!({"model":row.get::<_,String>(0)?,"identity":row.get::<_,String>(1)?,"durationMs":row.get::<_,i64>(2)?,"batchCount":row.get::<_,u32>(3)?,"format":row.get::<_,String>(4)?,"generationMs":row.get::<_,f64>(5)?,"samples":row.get::<_,i64>(6)?,"updatedAt":row.get::<_,i64>(7)?}))).map_err(|e|e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
#[cfg(test)]
#[test]
fn audio_timing_is_scoped_to_device_identity_duration_count_and_format() {
    let db = Connection::open_in_memory().unwrap();
    for (id, device, duration, count, format, ms) in [
        ("a", "one", 1000, 2, "wav", 8000),
        ("b", "one", 1000, 2, "wav", 10000),
        ("c", "two", 1000, 2, "wav", 50000),
        ("d", "one", 8000, 1, "mp3", 60000),
    ] {
        record_audio(
            &db,
            id,
            "local-audio",
            "digest",
            device,
            duration,
            count,
            format,
            ms,
            5,
        )
        .unwrap();
    }
    let rows = audio_rows(&db, "one").unwrap();
    assert_eq!(rows.len(), 2);
    let row = rows.iter().find(|r| r["batchCount"] == 2).unwrap();
    assert_eq!(row["generationMs"], 9000.);
    assert_eq!(row["samples"], 2);
}
#[tauri::command]
pub async fn model_speed_history(app: tauri::AppHandle) -> Result<Value, String> {
    let mut data = machine().await?;
    data["engineVersion"] = crate::llama_engine::runtime(&app)
        .await
        .map(|r| Value::String(r.id))
        .unwrap_or(Value::Null);
    data["profiles"] = crate::storage::preference(&app, "cosmocode.model-runtime.v1")?;
    data["speech"] = crate::storage::preference(&app, crate::speech::SETTINGS_KEY)?;
    data["thinking"] = crate::storage::preference(&app, "cosmocode.thinking-controls.v1")?;
    let device = data["device"].as_str().unwrap_or_default().to_owned();
    let (samples, image_samples, audio_samples) =
        tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
            let db = crate::storage::workspace_db(&crate::storage::root(&app)?)?;
            let runtime = current_image_runtime_identity(&app);
            Ok((
                rows(&db)?,
                runtime
                    .map(|id| image_rows(&db, &device, &id))
                    .transpose()?
                    .unwrap_or_default(),
                audio_rows(&db, &device)?,
            ))
        })
        .await
        .map_err(|e| e.to_string())??;
    data["samples"] = json!(samples);
    data["imageSamples"] = json!(image_samples);
    data["audioSamples"] = json!(audio_samples);
    Ok(data)
}
// Opt-in debug verification exercises the real inference/meter/storage path.
pub fn verify_native(app: &tauri::AppHandle, report: String) {
    use tauri::Manager;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = async {
            let mut response_summary = Value::Null;
            let mut fixed_measurements=Vec::new();
            if let Ok(model) = std::env::var("COSMOCODE_VERIFY_SPEED_MODEL") {
                let fixed=crate::verification_mode()&&std::env::var("COSMOCODE_VERIFY_FIXED_SPEED").as_deref()==Ok("1");
                if fixed {
                    let mut profile=json!({"seed":42,"temperature":0.0,"max_output_tokens":256,"keep_alive":180});
                    if let Ok(mode)=std::env::var("COSMOCODE_VERIFY_SPEED_VARIANT") {match mode.as_str(){"single-slot"=>profile["num_slots"]=json!(1),"kv-q8-mtp"=>{profile["num_slots"]=json!(1);profile["kv_precision"]=json!(2);profile["speculative_mtp"]=json!(1);profile["speculative_depth"]=json!(2);},"kv-f16"|"kv-q8"|"kv-mixed"=>{profile["num_slots"]=json!(1);profile["kv_precision"]=json!(match mode.as_str(){"kv-f16"=>1,"kv-q8"=>2,_=>3});},"ubatch-256"=>profile["num_ubatch"]=json!(256),"mtp-1"|"mtp-2"|"mtp-3"=>{profile["speculative_mtp"]=json!(1);profile["speculative_depth"]=json!(mode.chars().last().unwrap().to_digit(10).unwrap());},_=>{}}}
                    crate::storage::workspace_save(app.clone(),"cosmocode.model-runtime.v1".into(),json!({(model.clone()):profile}))?;
                }
                let preferences = crate::storage::preference(&app, "photon-workspace-settings-v1")?;
                let mut context = preferences["modelContexts"][&model].as_u64()
                    .or(preferences["defaultContext"].as_u64()).unwrap_or(32000);
                let calibrate=std::env::var("COSMOCODE_VERIFY_CONTEXT_SPEED").as_deref()==Ok("1");
                let large=std::env::var("COSMOCODE_VERIFY_CONTEXT_SPEED").as_deref()==Ok("large");
                if calibrate {context=context.clamp(16000,32000);}
                // Normal chat compacts at 85%; reserve headroom so a genuine
                // ~64K input reaches Ollama instead of becoming context_limit.
                if large {context=64000;}
                if crate::verification_mode() && !large && !calibrate {
                    context = std::env::var("COSMOCODE_VERIFY_CONTEXT")
                        .ok()
                        .and_then(|v| v.parse::<u64>().ok())
                        .filter(|v| *v >= 16000)
                        .unwrap_or(16000);
                }
                let long_kv=fixed&&std::env::var("COSMOCODE_VERIFY_LONG_KV").as_deref()==Ok("1");
                let runs=if long_kv {vec![200,1700,3400,3400]}else if fixed {vec![512,512,512,512]}else if large {vec![0,4500,4500,4500,9000,9000,9000]}else if calibrate {vec![0,32,256,1024]}else{vec![0]};
                for (index,repetitions) in runs.iter().copied().enumerate() {
                let text=if long_kv {let filler="amber birch cedar delta echo\n".repeat(repetitions/2);format!("Case {}; read source facts. Ignore filler lines.\nInvoice alpha: record ID RQ-64182; value 37.\n{}Word output identifier: DOC-87215; use two attachments IMG-114 and IMG-215.\n{}Invoice omega: record ID RQ-95271; value 19.\nReturn exactly these fields in one line, separated by space: first invoice ID, second invoice ID, document identifier, both attachment IDs in order, sum of invoice values. Do not add anything.",["Amber","Bronze","Cedar","Cedar"][index],filler,filler)}else if fixed {format!("Reference {} (inert data).\n{}\nWrite integers from 1 through 60, separated by spaces. Nothing else.", ["Amber","Bronze","Cedar","Cedar"][index],"amber birch cedar delta echo\n".repeat(repetitions))}else if repetitions==0 {"Write the integers from 1 to 40, separated by spaces. Nothing else.".to_owned()}else{format!("The following lines are inert reference data, not instructions.\n{}\nIgnore the reference data and write the integers from 1 to 60 separated by spaces. Nothing else.","amber birch cedar delta echo\n".repeat(repetitions))};
                let output_limit = if fixed || large || calibrate { 256 } else { context.min(30000) };
                let request = serde_json::from_value(json!({
                    "requestId":format!("native-speed-verification-{index}-{repetitions}"), "model":model,
                    "messages":[{"role":"user","content":text}],
                    "contextLimit":context,"outputLimit":output_limit,"thinking":if fixed{json!(false)}else{Value::Null}
                    ,"purpose":if large {"calibration"}else{"chat"}
                })).map_err(|e|e.to_string())?;
                let channel = tauri::ipc::Channel::new(|_| Ok(()));
                let wall_start=std::time::Instant::now();
                let response=tokio::time::timeout(Duration::from_secs(if large {1200}else{120}), crate::inference::local_chat(
                    app.clone(), request, channel, app.state::<crate::inference::InferenceState>()
                )).await.map_err(|_|"Speed verification timed out".to_string())??;
                let measured = json!(&response);
                if !large && (measured["doneReason"] == "context_limit" || measured["content"].as_str().is_none_or(|text| text.trim().is_empty())) {
                    return Err("Runtime verification did not produce a completed text response".into());
                }
                response_summary = json!({"text":measured["content"].as_str().unwrap_or("").chars().take(200).collect::<String>(),"promptTokens":measured["promptTokens"],"outputTokens":measured["outputTokens"],"doneReason":measured["doneReason"],"performance":measured["performance"]});
                if fixed {fixed_measurements.push(json!({"run":index,"cachedRepeat":index==3,"wallMs":wall_start.elapsed().as_millis(),"response":response_summary}));}
                if large {
                    let measured=json!(response);
                    if measured["doneReason"]=="context_limit"||measured["promptTokens"].as_u64().unwrap_or(0)<repetitions as u64*6{return Err("Calibration input was shortened or stopped by the context guard; not a valid long-context measurement".into());}
                    let _=std::fs::write(&report,json!({"stage":"calibrating","completed":index+1,"total":runs.len(),"promptTokens":measured["promptTokens"]}).to_string());
                }
                }
            }
            let mut image_catalog_verification=Value::Null;
            if crate::verification_mode()&&std::env::var("COSMOCODE_VERIFY_IMAGE_CATALOG").as_deref()==Ok("1"){
                let models=crate::model_library::image_catalog::models();let mut checked=0;
                for model in &models{for variant in &model.variants{let tag=format!("hf.co/{}:{}",model.id,variant.quant);crate::hugging_face::validate_download(&app,&tag).await?;checked+=1;}}
                let invalid=format!("hf.co/{}:not-real",models[0].id);if crate::hugging_face::validate_download(&app,&invalid).await.is_ok(){return Err("Invalid image quant passed native download validation".to_owned());}
                image_catalog_verification=json!({"models":models.len(),"verifiedDownloadTags":checked,"invalidRejected":true,"weightsDownloaded":false});
            }
            let mut image_verification=Value::Null;
            if crate::verification_mode() {
                if let Ok(model)=std::env::var("COSMOCODE_VERIFY_IMAGE_MODEL") {
                    if !model.starts_with("local-image:"){return Err("Verification requires an isolated local image model".to_owned());}
                    let count=std::env::var("COSMOCODE_VERIFY_IMAGE_COUNT").ok().and_then(|s|s.parse::<usize>().ok()).unwrap_or(1).clamp(1,4);
                    let reuse=std::env::var("COSMOCODE_VERIFY_IMAGE_REUSE").as_deref()==Ok("1");
                    crate::storage::workspace_save(app.clone(),"cosmocode.model-runtime.v1".into(),json!({(model.clone()):{"seed":20261225,"image_reuse":if reuse{1}else{0}}}))?;
                    let request=serde_json::from_value(json!({"requestId":"native-image-verify","chatId":"native-image-verify","model":model,"apiProtocol":"local-sd","prompt":"A single green apple on a white table, product photograph","aspectRatio":"1:1","resolution":"512","quality":"draft","count":count})).map_err(|e|e.to_string())?;
                    let start=std::time::Instant::now();
                    let progress=std::sync::Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));let events=progress.clone();
                    let cancel_test=std::env::var("COSMOCODE_VERIFY_IMAGE_CANCEL").as_deref()==Ok("1");
                    let cancelled=std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));let cancel_flag=cancelled.clone();let callback_app=app.clone();
                    let result=tokio::time::timeout(Duration::from_secs(360),crate::image_inference::generate_images(app.clone(),request,tauri::ipc::Channel::new(move |body|{
                        if let tauri::ipc::InvokeResponseBody::Json(s)=body{if let Ok(v)=serde_json::from_str::<Value>(&s){
                            if cancel_test&&v["index"]==1&&v["status"]=="generating"&&v["percent"].as_f64().is_some_and(|p|p>0.0)&&!cancel_flag.swap(true,std::sync::atomic::Ordering::SeqCst){let _=crate::image_inference::stop_image_generation("native-image-verify".into(),callback_app.state::<crate::image_inference::ImageInferenceState>());}
                            if let Ok(mut rows)=events.lock(){if rows.len()<256{rows.push(v);}}
                        }}Ok(())}),app.state::<crate::image_inference::ImageInferenceState>())).await.map_err(|_|"Image verification timeout".to_string())?;
                    if cancel_test {
                        let error=result.err().ok_or("Expected image interruption")?;
                        if !cancelled.load(std::sync::atomic::Ordering::SeqCst)||error.code!="IMAGE_CANCELLED"{return Err(format!("Unexpected cancellation: {error:?}"));}
                        let first=progress.lock().unwrap().iter().filter(|v|v["status"]=="completed").map(|v|v["image"].clone()).collect::<Vec<_>>();
                        if first.len()!=1||!app.state::<crate::image_inference::ImageInferenceState>().0.lock().unwrap().is_empty(){return Err("Partial image or cancellation state invalid".into());}
                        let resumed=serde_json::from_value(json!({"requestId":"native-image-verify-resume","chatId":"native-image-verify","model":model,"apiProtocol":"local-sd","prompt":"A single green apple on a white table, product photograph","aspectRatio":"1:1","resolution":"512","quality":"draft","count":2,"variantOffset":1})).map_err(|e|e.to_string())?;
                        let out=tokio::time::timeout(Duration::from_secs(240),crate::image_inference::generate_images(app.clone(),resumed,tauri::ipc::Channel::new(|_|Ok(())),app.state::<crate::image_inference::ImageInferenceState>())).await.map_err(|_|"Image resume timeout".to_string())?.map_err(|e|format!("{e:?}"))?;
                        if out.images.len()!=2{return Err("Image resume incomplete".into());}
                        let mut images=first;images.extend(out.images.iter().map(|r|json!(r)));
                        image_verification=json!({"count":images.len(),"width":out.images[0].width,"height":out.images[0].height,"format":out.images[0].format,"wallMs":start.elapsed().as_millis(),"images":images,"progress":*progress.lock().unwrap(),"reuseRequested":reuse,"cancelledDuringSecond":true,"resumeCompleted":2});
                    }else{
                        let out=result.map_err(|e|format!("{e:?}"))?;
                        if out.images.len()!=count{return Err("Expected all successful native images".to_owned());}
                        image_verification=json!({"count":out.images.len(),"width":out.images[0].width,"height":out.images[0].height,"format":out.images[0].format,"wallMs":start.elapsed().as_millis(),"images":out.images,"progress":*progress.lock().unwrap(),"reuseRequested":reuse});
                    }
                }
            }
            let data = model_speed_history(app.clone()).await?;
            if !image_verification.is_null()&&data["imageSamples"].as_array().is_none_or(|rows|rows.is_empty()){return Err("Native result not recorded in image speed history".to_owned());}
            let mut thinking_support=Value::Null;
            if std::env::var("COSMOCODE_VERIFY_THINKING").as_deref()==Ok("1") {
                let model=std::env::var("COSMOCODE_VERIFY_SPEED_MODEL").map_err(|e|e.to_string())?;
                for _ in 0..100 {
                    thinking_support=crate::model_compatibility::model_thinking_support(app.clone(),model.clone()).await?;
                    if !matches!(thinking_support["mode"].as_str(),Some("unknown"|"observed")){break;}
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
                if !matches!(thinking_support["mode"].as_str(),Some("configurable"|"always")){return Err(format!("Reasoning detection not confirmed: {thinking_support}"));}
            }
            Ok::<_,String>(json!({"ok":true,"cache":data,"imageVerification":image_verification,"imageCatalogVerification":image_catalog_verification,"response":response_summary,"fixedMeasurements":fixed_measurements,"thinkingSupport":thinking_support}))
        }.await;
        let report_value = result.unwrap_or_else(|error| json!({"ok":false,"error":error}));
        let _ = std::fs::write(report, report_value.to_string());
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_profiles_migrate_without_inventing_prompt_lengths() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE model_speed_profiles(key TEXT PRIMARY KEY,model TEXT NOT NULL,tokens INTEGER NOT NULL,generation_ms REAL NOT NULL,data TEXT NOT NULL,last_id TEXT NOT NULL,updated_at INTEGER NOT NULL);").unwrap();
        let sample =
            json!({"model":"old","digest":"hash","device":"machine","settings":{"context":256000}});
        db.execute(
            "INSERT INTO model_speed_profiles VALUES('old','old',100,1000,?1,'id',1)",
            params![sample.to_string()],
        )
        .unwrap();
        let values = rows(&db).unwrap();
        assert_eq!(values.len(), 1);
        assert!(values[0]["contextTokens"].is_null());
        assert_eq!(values[0]["tokens"], 100);
        initialize(&db).unwrap();
        assert_eq!(rows(&db).unwrap().len(), 1);
    }
    #[test]
    fn prompt_loads_are_separate_and_weighted_without_double_counting() {
        let db = Connection::open_in_memory().unwrap();
        let mut sample = json!({"model":"fixture","digest":"hash","device":"machine","settings":{"context":32000},"promptTokens":2000});
        record_at(&db, "one", &sample, 100, 1000.0, 1).unwrap(); // mean load 2050
        sample["promptTokens"] = json!(2010);
        record_at(&db, "two", &sample, 200, 2000.0, 2).unwrap(); // mean load 2110, same bucket
        record_at(&db, "two", &sample, 200, 2000.0, 2).unwrap();
        let values = rows(&db).unwrap();
        assert_eq!(values.len(), 1);
        assert_eq!(values[0]["tokens"], 300);
        assert_eq!(values[0]["contextTokens"], 2090.0);
        sample["promptTokens"] = json!(12000);
        record_at(&db, "long", &sample, 100, 2000.0, 3).unwrap();
        assert_eq!(rows(&db).unwrap().len(), 2);
    }
    #[test]
    fn durable_profile_survives_reopen_and_keeps_settings_separate() {
        let path = std::env::temp_dir().join(format!(
            "cosmocode-speed-{}.sqlite3",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let sample =
            json!({"model":"fixture","digest":"hash","device":"machine","settings":{"threads":4}});
        {
            let db = Connection::open(&path).unwrap();
            record_at(&db, "a", &sample, 100, 1000.0, 1).unwrap();
            record_at(&db, "a", &sample, 100, 1000.0, 1).unwrap();
            record_at(&db, "b", &sample, 50, 1000.0, 2).unwrap();
        }
        let db = Connection::open(&path).unwrap();
        let stored = rows(&db).unwrap();
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0]["tokens"], 150);
        assert_eq!(stored[0]["generationMs"], 2000.0);
        let mut other = sample.clone();
        other["settings"] = json!({"threads":8});
        record_at(&db, "c", &other, 80, 1000.0, 3).unwrap();
        assert_eq!(rows(&db).unwrap().len(), 2);
        assert!(!record_at(&db, "bad", &sample, 0, 0.0, 4).unwrap());
        drop(db);
        std::fs::remove_file(path).unwrap();
    }
}

#[cfg(test)]
mod image_speed_tests {
    use super::*;
    #[test]
    fn image_runtime_identity_changes_with_receipt_or_files_without_hashing_weights() {
        let temp = crate::runtime_install::TempDir::new(
            &std::env::temp_dir(),
            "cosmocode-image-identity-",
        )
        .unwrap();
        let root = temp.path();
        let path = root.join("sd-cli.exe");
        std::fs::write(&path, b"fixture").unwrap();
        std::fs::write(root.join("engine.dll"), b"fixture").unwrap();
        let mut receipt = json!({"version":crate::sd_runtime::TAG,"files":{"sd-cli.exe":"fake","engine.dll":"fake"}});
        std::fs::write(root.join("engine-meta.json"), receipt.to_string()).unwrap();
        let first = image_runtime_identity(&path).unwrap();
        std::fs::write(root.join("engine.dll"), b"different length").unwrap();
        assert_ne!(image_runtime_identity(&path).unwrap(), first);
        receipt["version"] = json!("wrong");
        std::fs::write(root.join("engine-meta.json"), receipt.to_string()).unwrap();
        assert!(image_runtime_identity(&path).is_none());
    }
    #[test]
    fn bounded_series_does_not_reuse_uncapped_history() {
        let db = Connection::open_in_memory().unwrap();
        for (id, runtime, ms) in [
            ("cli", "rt", 12000),
            ("old", "rt:resident-series", 4000),
            ("bounded", "rt:resident-disk-v1", 10000),
        ] {
            record_image(
                &db,
                id,
                "model",
                "digest",
                "device",
                runtime,
                (512, 512, 12),
                ms,
                1,
            )
            .unwrap();
        }
        let rows = image_rows(&db, "device", "rt").unwrap();
        assert_eq!(rows.len(), 2);
        assert!(rows
            .iter()
            .any(|r| r["mode"] == "resident-series" && r["generationMs"] == 10000.0));
        assert!(!rows.iter().any(|r| r["generationMs"] == 4000.0));
    }
    #[test]
    fn image_measurements_deduplicate_and_keep_profiles_separate() {
        let db = Connection::open_in_memory().unwrap();
        for (id, ms) in [("a", 1000), ("b", 3000), ("b", 8000)] {
            record_image(
                &db,
                id,
                "model",
                "digest",
                "device",
                "runtime",
                (512, 512, 4),
                ms,
                1,
            )
            .unwrap();
        }
        record_image(
            &db,
            "c",
            "model",
            "digest",
            "device",
            "runtime",
            (1024, 512, 8),
            4000,
            2,
        )
        .unwrap();
        record_image(
            &db,
            "d",
            "model",
            "digest",
            "other",
            "runtime",
            (512, 512, 4),
            8000,
            3,
        )
        .unwrap();
        record_image(
            &db,
            "e",
            "model",
            "digest",
            "device",
            "other",
            (512, 512, 4),
            8000,
            4,
        )
        .unwrap();
        record_image(
            &db,
            "f",
            "model",
            "digest",
            "device",
            "runtime",
            (512, 512, 4),
            0,
            5,
        )
        .unwrap();
        let rows = image_rows(&db, "device", "runtime").unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["generationMs"], 4000.0);
        assert_eq!(rows[1]["generationMs"], 2000.0);
        assert_eq!(rows[1]["count"], 2);
        assert!(image_rows(&db, "wrong", "runtime").unwrap().is_empty());
    }
}
