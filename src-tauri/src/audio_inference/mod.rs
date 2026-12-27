//! On-demand audio output. No credentials, model weights, or runtime process live in the UI.
pub mod conversion;
pub mod generative;
pub mod library;
pub mod provider;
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AudioRequest {
    pub request_id: String,
    #[serde(default)]
    pub job_token: Option<String>,
    #[serde(default)]
    pub batch_count: Option<u32>,
    pub chat_id: String,
    pub model: String,
    pub prompt: String,
    pub output_format: Option<String>,
    pub duration: Option<f64>,
    pub lyrics: Option<String>,
}
#[derive(Default)]
struct JobRegistry {
    active: HashMap<String, (String, Arc<Notify>)>,
    early: HashMap<(String, String), std::time::Instant>,
}
fn valid_job_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}
impl JobRegistry {
    fn prune(&mut self) {
        self.early.retain(|_, time| time.elapsed().as_secs() < 120);
    }
    fn begin(&mut self, id: &str, token: &str, limit: usize) -> Result<Arc<Notify>, String> {
        if !valid_job_id(id) || !valid_job_id(token) {
            return Err("audio_request".into());
        }
        self.prune();
        if self.early.remove(&(id.into(), token.into())).is_some() {
            return Err("audio_cancelled".into());
        }
        if self.active.len() >= limit || self.active.contains_key(id) {
            return Err("audio_busy".into());
        }
        let stop = Arc::new(Notify::new());
        self.active.insert(id.into(), (token.into(), stop.clone()));
        Ok(stop)
    }
    fn stop(&mut self, id: &str, token: &str) {
        if !valid_job_id(id) || !valid_job_id(token) {
            return;
        }
        if let Some((active_token, stop)) = self.active.get(id) {
            if active_token == token {
                stop.notify_one();
                return;
            }
        }
        self.prune();
        if self.early.len() >= 512 {
            if let Some(oldest) = self
                .early
                .iter()
                .min_by_key(|(_, time)| **time)
                .map(|(key, _)| key.clone())
            {
                self.early.remove(&oldest);
            }
        }
        self.early
            .insert((id.into(), token.into()), std::time::Instant::now());
    }
}
static JOBS: LazyLock<Mutex<JobRegistry>> = LazyLock::new(|| Mutex::new(JobRegistry::default()));
struct Guard(String);
impl Drop for Guard {
    fn drop(&mut self) {
        if let Ok(mut jobs) = JOBS.lock() {
            jobs.active.remove(&self.0);
        }
    }
}
fn begin_job(id: &str, token: &str, limit: usize) -> Result<(Arc<Notify>, Guard), String> {
    let stop = JOBS
        .lock()
        .map_err(|_| "audio_busy")?
        .begin(id, token, limit)?;
    Ok((stop, Guard(id.into())))
}
#[tauri::command]
pub fn stop_audio_generation(request_id: String, job_token: Option<String>) {
    if let Ok(mut jobs) = JOBS.lock() {
        jobs.stop(&request_id, job_token.as_deref().unwrap_or(&request_id));
    }
}
pub fn cancel_all() {
    if let Ok(jobs) = JOBS.lock() {
        for (_, stop) in jobs.active.values() {
            stop.notify_one();
        }
    }
}
#[tauri::command]
pub fn audio_model_capabilities(app: tauri::AppHandle, model: String) -> Value {
    if model.starts_with("audio-gen:") {
        return generative::capabilities(&app, &model);
    }
    provider::capabilities(&app, &model)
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
    if !library::segment(&request.chat_id)
        || request.request_id.is_empty()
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
    let (stop, _guard) = begin_job(
        &request.request_id,
        request.job_token.as_deref().unwrap_or(&request.request_id),
        2,
    )?;
    let count = request.batch_count.unwrap_or(1);
    if count == 0
        || count
            > if request.model.starts_with("audio-gen:") {
                4
            } else {
                1
            }
    {
        return Err("audio_request".into());
    }
    let started = std::time::Instant::now();
    let (bytes, duration) = if request.model.starts_with("audio-gen:") {
        generative::generate(&app, &request, &stop).await?
    } else if provider::supported(&request.model) {
        let bytes = provider::generate(&app, &request, &stop).await?;
        let duration = provider::mp3_duration(&bytes, 360.);
        (bytes, duration)
    } else {
        return Err("audio_protocol_unsupported".into());
    };
    tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),_=std::future::ready(())=>{}}
    let record = library::save(
        &app,
        &request.chat_id,
        &request.model,
        &request.prompt,
        &bytes,
        generative::attribution(&app, &request.model),
        duration,
    )?;
    let elapsed = started.elapsed().as_millis() as u64;
    let caps = audio_model_capabilities(app.clone(), request.model.clone());
    if let (Some(identity), Ok(machine)) = (
        caps["timingIdentity"].as_str(),
        crate::model_speed::machine().await,
    ) {
        if let Some(device) = machine["device"].as_str() {
            let dur = request
                .duration
                .or_else(|| {
                    caps["defaultDuration"]
                        .as_f64()
                        .filter(|_| caps["duration"] == true)
                })
                .unwrap_or(0.);
            let format =
                request
                    .output_format
                    .as_deref()
                    .unwrap_or(if request.model.starts_with("api:") {
                        "mp3"
                    } else {
                        "wav"
                    });
            let _ = crate::model_speed::save_audio(
                &app,
                &record,
                identity,
                device,
                (dur * 1000.).round() as u64,
                count,
                format,
                elapsed,
            );
        }
    }
    Ok(record)
}

#[cfg(test)]
mod hash_tests {
    use super::*;
    #[tokio::test]
    async fn early_cancel_matches_only_its_attempt() {
        let mut jobs = JobRegistry::default();
        jobs.stop("message", "old-token");
        assert_eq!(
            jobs.begin("message", "old-token", 2).unwrap_err(),
            "audio_cancelled"
        );
        let stop = jobs.begin("message", "new-token", 2).unwrap();
        jobs.stop("message", "old-token");
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(1), stop.notified())
                .await
                .is_err()
        );
        jobs.stop("message", "new-token");
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(50), stop.notified())
                .await
                .is_ok()
        );
    }
    #[tokio::test]
    async fn cancelled_hash_does_not_open_file() {
        let stop = Notify::new();
        stop.notify_one();
        let result = hash_cancellable(std::path::Path::new("never-open-this-file"), &stop).await;
        assert_eq!(result.unwrap_err(), "audio_cancelled");
    }
}
