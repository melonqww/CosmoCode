use serde::Serialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{Manager, State};
use tokio::sync::Notify;

#[tauri::command]
pub async fn local_runtime_status(app: tauri::AppHandle) -> Value {
    crate::llama_engine::status(&app).await
}

#[tauri::command]
pub async fn launch_ollama(app: tauri::AppHandle) -> Result<(), String> {
    crate::llama_engine::restart(&app).await
}

const RECOMMENDED_REPOS: [(&str, &str, &str); 4] = [
    ("qwen3.5:4b", "unsloth/Qwen3.5-4B-GGUF", "Q4_K_M"),
    ("qwen3.5:9b", "unsloth/Qwen3.5-9B-GGUF", "Q4_K_M"),
    ("qwen3:14b", "Qwen/Qwen3-14B-GGUF", "Q4_K_M"),
    ("qwen3.5:27b", "unsloth/Qwen3.5-27B-GGUF", "Q4_K_M"),
];
const TAGS: [&str; 4] = ["qwen3.5:4b", "qwen3.5:9b", "qwen3:14b", "qwen3.5:27b"];

fn resolve_download_source(model: &str) -> Option<(String, String)> {
    let lower = model.to_ascii_lowercase();
    if let Some((_, repo, quant)) = RECOMMENDED_REPOS.iter().find(|(tag, _, _)| *tag == lower) {
        return Some(((*repo).to_string(), (*quant).to_string()));
    }
    let rest = model
        .strip_prefix("hf.co/")
        .or_else(|| model.strip_prefix("huggingface.co/"))?;
    let (repo, quant) = rest.rsplit_once(':').unwrap_or((rest, ""));
    if crate::hugging_face::valid_repo(repo) {
        Some((repo.to_string(), quant.to_string()))
    } else {
        None
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    model: String,
    state: String,
    stage: String,
    completed: u64,
    total: u64,
    error: Option<String>,
}
#[derive(Default)]
struct Registry {
    jobs: HashMap<String, Progress>,
    active: HashMap<String, Arc<Notify>>,
    deleting: bool,
}
impl Registry {
    fn register(&mut self, model: String, cancel: Arc<Notify>) -> Result<(), String> {
        if self.active.contains_key(&model) || self.deleting {
            return Err("download_busy".into());
        }
        self.active.insert(model.clone(), cancel);
        self.jobs.insert(
            model.clone(),
            Progress {
                model,
                state: "running".into(),
                stage: "preparing".into(),
                completed: 0,
                total: 0,
                error: None,
            },
        );
        Ok(())
    }
}
#[cfg(test)]
mod download_tests {
    use super::*;

    #[tokio::test]
    async fn parallel_models_keep_separate_cancellation_and_registration() {
        use std::time::Duration;
        let mut registry = Registry::default();
        let first = Arc::new(Notify::new());
        let second = Arc::new(Notify::new());
        registry.register("first".into(), first.clone()).unwrap();
        registry.register("second".into(), second.clone()).unwrap();
        assert!(registry
            .register("first".into(), Arc::new(Notify::new()))
            .is_err());
        assert_eq!(registry.jobs.len(), 2);
        registry.active.get("first").unwrap().notify_one();
        tokio::time::timeout(Duration::from_millis(100), first.notified())
            .await
            .unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(10), second.notified())
                .await
                .is_err()
        );
        registry.active.remove("first");
        assert!(registry.active.contains_key("second"));
        registry
            .register("first".into(), Arc::new(Notify::new()))
            .unwrap();
    }

    #[test]
    fn deleting_still_prevents_download_registration() {
        let mut registry = Registry {
            deleting: true,
            ..Registry::default()
        };
        assert!(registry
            .register("first".into(), Arc::new(Notify::new()))
            .is_err());
        assert!(registry.jobs.is_empty());
    }
}
#[derive(Default)]
pub struct ModelDownloads(Mutex<Registry>);

#[tauri::command]
pub fn model_downloads(state: State<'_, ModelDownloads>) -> Result<Vec<Progress>, String> {
    Ok(state
        .0
        .lock()
        .map_err(|_| "download_state")?
        .jobs
        .values()
        .cloned()
        .collect())
}
#[tauri::command]
pub fn cancel_model_download(
    model: String,
    pause: Option<bool>,
    state: State<'_, ModelDownloads>,
) -> Result<(), String> {
    let mut registry = state.0.lock().map_err(|_| "download_state")?;
    if let Some(cancel) = registry.active.get(&model) {
        cancel.notify_one();
        if let Some(job) = registry.jobs.get_mut(&model) {
            job.state = if pause.unwrap_or(false) {
                "pausing"
            } else {
                "cancelling"
            }
            .into();
        }
    } else if let Some(job) = registry.jobs.get_mut(&model) {
        if job.state == "paused" && !pause.unwrap_or(false) {
            job.state = "cancelled".into();
        }
    }
    Ok(())
}
pub fn cancel_all(app: &tauri::AppHandle) {
    if let Ok(registry) = app.state::<ModelDownloads>().0.lock() {
        for cancel in registry.active.values() {
            cancel.notify_one();
        }
    }
}
#[tauri::command]
pub async fn start_model_download(
    app: tauri::AppHandle,
    model: String,
    state: State<'_, ModelDownloads>,
) -> Result<(), String> {
    if crate::hugging_face::valid_hf_tag(&model) {
        crate::hugging_face::validate_download(&app, &model).await?;
    } else if !TAGS.contains(&model.as_str()) {
        return Err("unknown_model".into());
    }
    let cancel = Arc::new(Notify::new());
    {
        let mut registry = state.0.lock().map_err(|_| "download_state")?;
        registry.register(model.clone(), cancel.clone())?;
    }
    tauri::async_runtime::spawn(async move {
        let result = pull(&app, &model, cancel).await;
        if let Ok(mut registry) = app.state::<ModelDownloads>().0.lock() {
            if let Some(job) = registry.jobs.get_mut(&model) {
                match result {
                    Ok(()) => {
                        job.state = "completed".into();
                        job.stage = "complete".into();
                    }
                    Err(error) if error == "cancelled" => {
                        job.state = if job.state == "pausing" {
                            "paused"
                        } else {
                            "cancelled"
                        }
                        .into();
                    }
                    Err(error) => {
                        job.state = "failed".into();
                        job.error = Some(error);
                    }
                }
            }
            registry.active.remove(&model);
        }
    });
    Ok(())
}
async fn pull(app: &tauri::AppHandle, model: &str, cancel: Arc<Notify>) -> Result<(), String> {
    let (repo, quant) = resolve_download_source(model).ok_or_else(|| "unknown_model".to_string())?;
    let app_for_progress = app.clone();
    let model_name = model.to_string();
    crate::model_library::download_gguf_tag(
        app,
        model,
        &repo,
        &quant,
        cancel,
        move |stage, completed, total| {
            if let Ok(mut registry) = app_for_progress.state::<ModelDownloads>().0.lock() {
                if let Some(job) = registry.jobs.get_mut(&model_name) {
                    job.stage = stage.to_string();
                    job.completed = completed;
                    job.total = total;
                }
            }
        },
    )
    .await
}

#[tauri::command]
pub async fn busy_models(
    state: State<'_, crate::inference::ModelResidencyState>,
) -> Result<Vec<String>, String> {
    Ok(state.0.lock().await.values().cloned().collect())
}
#[tauri::command]
pub async fn delete_local_model(
    app: tauri::AppHandle,
    model: String,
    downloads: State<'_, ModelDownloads>,
    tasks: State<'_, crate::inference::ModelResidencyState>,
) -> Result<(), String> {
    let name = model.to_lowercase();
    if !name.starts_with("gguf:")
        && !crate::hugging_face::valid_hf_tag(&model)
        && !TAGS.iter().any(|tag| {
            name == *tag
                || (name.starts_with(&format!("{tag}-"))
                    && !name.contains("cloud")
                    && !name.contains("mlx"))
        })
    {
        return Err("unknown_model".into());
    }
    // Keep registration serialized with deletion, including gaps between tool calls.
    let tasks_guard = tasks.0.lock().await;
    if tasks_guard
        .values()
        .any(|running| running.eq_ignore_ascii_case(&model))
    {
        return Err("model_busy".into());
    }
    {
        let mut registry = downloads.0.lock().map_err(|_| "download_state")?;
        if registry.deleting || !registry.active.is_empty() {
            return Err("download_busy".into());
        }
        registry.deleting = true;
    }
    // Release any idle llama-server handle before deleting model files on Windows.
    app.state::<crate::llama_engine::Engine>().shutdown();
    let result = crate::model_library::delete_gguf_by_tag(&app, &model);
    {
        let mut registry = downloads.0.lock().map_err(|_| "download_state")?;
        registry.deleting = false;
        if result.is_ok() {
            registry
                .jobs
                .retain(|tag, _| !(name == *tag || name.starts_with(&format!("{tag}-"))));
        }
    }
    drop(tasks_guard);
    result
}
