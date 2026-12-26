//! On-demand audio output. No credentials, model weights, or runtime process live in the UI.
pub mod conversion;
pub mod generative;
pub mod library;
pub mod verify;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
};
use tokio::sync::Notify;
pub(super) fn is_reparse(path: &std::path::Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|m| crate::agent_file_scope::is_reparse(&m))
        .unwrap_or(false)
}
// Hash in bounded, cancellable reads. Dropping the future closes the file;
// no detached multi-GB blocking hash remains after cancellation.
pub(super) async fn hash_cancellable(
    path: &std::path::Path,
    stop: &Notify,
) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use tokio::io::AsyncReadExt;
    let mut file = tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),f=tokio::fs::File::open(path)=>f.map_err(|_|"audio_model_missing")?};
    let mut digest = Sha256::new();
    let mut bytes = vec![0u8; 256 * 1024];
    loop {
        let n = tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),n=file.read(&mut bytes)=>n.map_err(|_|"audio_model_integrity")?};
        if n == 0 {
            break;
        }
        digest.update(&bytes[..n]);
    }
    Ok(format!("{:x}", digest.finalize()))
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioRecord {
    pub id: String,
    pub path: String,
    pub mime_type: String,
    pub format: String,
    pub bytes: u64,
    pub model: String,
    pub prompt: String,
    pub created_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attribution: Option<String>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AudioRequest {
    pub request_id: String,
    pub chat_id: String,
    pub model: String,
    pub prompt: String,
    pub output_format: Option<String>,
    pub duration: Option<f64>,
    pub lyrics: Option<String>,
}
static JOBS: LazyLock<Mutex<HashMap<String, Arc<Notify>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
struct Guard(String);
impl Drop for Guard {
    fn drop(&mut self) {
        if let Ok(mut jobs) = JOBS.lock() {
            jobs.remove(&self.0);
        }
    }
}
#[tauri::command]
pub fn stop_audio_generation(request_id: String) {
    if let Ok(jobs) = JOBS.lock() {
        if let Some(stop) = jobs.get(&request_id) {
            stop.notify_one();
        }
    }
}
pub fn cancel_all() {
    if let Ok(jobs) = JOBS.lock() {
        for stop in jobs.values() {
            stop.notify_one();
        }
    }
}
#[tauri::command]
pub fn audio_model_capabilities(app: tauri::AppHandle, model: String) -> Value {
    if model.starts_with("audio-gen:") {
        return generative::capabilities(&app, &model);
    }
    json!({"generator":false,"kind":"none"})
}
#[tauri::command]
pub fn local_audio_models(app: tauri::AppHandle) -> Vec<Value> {
    generative::list(&app)
}
#[tauri::command]
pub fn delete_audio_model(app: tauri::AppHandle, id: String) -> Result<(), String> {
    generative::delete(&app, &id)?;
    use tauri::Emitter;
    let _ = app.emit("cosmocode-audio-models-changed", ());
    Ok(())
}
#[tauri::command]
pub async fn generate_audio(
    app: tauri::AppHandle,
    request: AudioRequest,
) -> Result<AudioRecord, String> {
    if request.request_id.is_empty()
        || request.request_id.len() > 64
        || !request
            .request_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        || request.prompt.trim().is_empty()
        || request.prompt.len() > 12000
    {
        return Err("audio_request".into());
    }
    let stop = Arc::new(Notify::new());
    {
        let mut jobs = JOBS.lock().map_err(|_| "audio_busy")?;
        if jobs.len() >= 2 || jobs.contains_key(&request.request_id) {
            return Err("audio_busy".into());
        }
        jobs.insert(request.request_id.clone(), stop.clone());
    }
    let _guard = Guard(request.request_id.clone());
    if !request.model.starts_with("audio-gen:") {
        return Err("audio_protocol_unsupported".into());
    }
    let bytes = generative::generate(&app, &request, &stop).await?;
    tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),_=std::future::ready(())=>{}}
    library::save(
        &app,
        &request.chat_id,
        &request.model,
        &request.prompt,
        &bytes,
        generative::attribution(&app, &request.model),
    )
}

#[cfg(test)]
mod hash_tests {
    use super::*;
    #[tokio::test]
    async fn cancelled_hash_does_not_open_file() {
        let stop = Notify::new();
        stop.notify_one();
        let result = hash_cancellable(std::path::Path::new("never-open-this-file"), &stop).await;
        assert_eq!(result.unwrap_err(), "audio_cancelled");
    }
}
