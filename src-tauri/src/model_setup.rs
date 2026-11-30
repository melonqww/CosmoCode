use serde::Serialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, State};
use tokio::sync::Notify;

fn ollama_executable() -> Option<(PathBuf, bool)> {
    let mut folders = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        folders.push(PathBuf::from(local).join("Programs/Ollama"));
    }
    if let Some(user) = std::env::var_os("USERPROFILE") {
        folders.push(PathBuf::from(user).join("AppData/Local/Programs/Ollama"));
    }
    if let Some(programs) = std::env::var_os("ProgramFiles") {
        folders.push(PathBuf::from(programs).join("Ollama"));
    }
    for folder in &folders {
        let app = folder.join("ollama app.exe");
        if app.is_file() {
            return Some((app, false));
        }
    }
    if let Some(paths) = std::env::var_os("PATH") {
        folders.extend(
            std::env::split_paths(&paths).filter(|folder| {
                folder.is_absolute() && !folder.to_string_lossy().starts_with(r"\\")
            }),
        );
    }
    folders
        .into_iter()
        .map(|folder| folder.join("ollama.exe"))
        .find(|file| file.is_file())
        .map(|file| (file, true))
}

async fn ollama_connected() -> bool {
    ollama_connected_at("http://127.0.0.1:11434/api/version").await
}

async fn ollama_connected_at(url: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_millis(350))
        .timeout(Duration::from_millis(900))
        .build()
    else {
        return false;
    };
    let Ok(response) = client.get(url).send().await else {
        return false;
    };
    if !response.status().is_success() {
        return false;
    }
    response
        .json::<Value>()
        .await
        .ok()
        .and_then(|data| data["version"].as_str().map(|version| !version.is_empty()))
        .unwrap_or(false)
}

#[tauri::command]
pub async fn local_runtime_status() -> Value {
    let connected = ollama_connected().await;
    json!({"connected":connected,"installed":connected || ollama_executable().is_some()})
}

#[tauri::command]
pub async fn launch_ollama() -> Result<(), String> {
    if ollama_connected().await {
        return Ok(());
    }
    let (file, serve) =
        ollama_executable().ok_or("Ollama не установлена. Установите её с официального сайта.")?;
    let mut command = std::process::Command::new(file);
    if serve {
        command.arg("serve");
    }
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
        .spawn()
        .map_err(|error| format!("Не удалось запустить Ollama: {error}"))?;
    Ok(())
}

#[cfg(test)]
mod runtime_tests {
    #[tokio::test]
    async fn runtime_health_checks_version_without_inference() {
        use std::io::{Read, Write};
        for (body, expected) in [
            (r#"{"version":"test-version"}"#, true),
            (r#"{"ready":true}"#, false),
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = [0; 1024];
                let count = stream.read(&mut request).unwrap();
                assert!(String::from_utf8_lossy(&request[..count]).starts_with("GET /api/version "));
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
            });
            assert_eq!(
                super::ollama_connected_at(&format!("http://{address}/api/version")).await,
                expected
            );
            server.join().unwrap();
        }
    }
}

const TAGS: [&str; 4] = ["qwen3.5:4b", "qwen3.5:9b", "qwen3:14b", "qwen3.5:27b"];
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
fn accept_line(
    app: &tauri::AppHandle,
    model: &str,
    line: &[u8],
    layers: &mut HashMap<String, (u64, u64)>,
) -> Result<bool, String> {
    if line.iter().all(u8::is_ascii_whitespace) {
        return Ok(false);
    }
    let data: Value = serde_json::from_slice(line).map_err(|_| "invalid_response")?;
    if let Some(error) = data["error"].as_str() {
        return Err(error.to_owned());
    }
    let status = data["status"].as_str().unwrap_or("");
    if let (Some(digest), Some(total)) = (data["digest"].as_str(), data["total"].as_u64()) {
        layers.insert(
            digest.to_owned(),
            (data["completed"].as_u64().unwrap_or(0).min(total), total),
        );
    }
    let state = app.state::<ModelDownloads>();
    let mut registry = state.0.lock().map_err(|_| "download_state")?;
    if let Some(job) = registry.jobs.get_mut(model) {
        job.stage = if status.contains("verifying") {
            "verifying"
        } else if status.contains("writing") || status.contains("removing") {
            "installing"
        } else if data["digest"].is_string() {
            "downloading"
        } else {
            "preparing"
        }
        .into();
        job.completed = layers.values().map(|(done, _)| *done).sum();
        job.total = layers.values().map(|(_, total)| *total).sum();
    }
    Ok(status == "success")
}
async fn pull(app: &tauri::AppHandle, model: &str, cancel: Arc<Notify>) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .read_timeout(Duration::from_secs(120))
        .build()
        .map_err(|error| error.to_string())?;
    let mut response = tokio::select! {
        _ = cancel.notified() => return Err("cancelled".into()),
        result = client.post("http://127.0.0.1:11434/api/pull").json(&json!({"model":model,"stream":true})).send() => result.map_err(|_| "connection")?,
    };
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    let mut buffer = Vec::new();
    let mut layers = HashMap::new();
    let mut success = false;
    loop {
        let chunk = tokio::select! {
            _ = cancel.notified() => return Err("cancelled".into()),
            result = response.chunk() => result.map_err(|error| error.to_string())?,
        };
        let Some(chunk) = chunk else {
            break;
        };
        buffer.extend_from_slice(&chunk);
        while let Some(end) = buffer.iter().position(|byte| *byte == b'\n') {
            success |= accept_line(app, model, &buffer[..end], &mut layers)?;
            buffer.drain(..=end);
        }
        if buffer.len() > 1024 * 1024 {
            return Err("invalid_response".into());
        }
    }
    if !buffer.is_empty() {
        success |= accept_line(app, model, &buffer, &mut layers)?;
    }
    if !success {
        return Err("incomplete".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn busy_models(
    state: State<'_, crate::inference::ModelResidencyState>,
) -> Result<Vec<String>, String> {
    Ok(state.0.lock().await.values().cloned().collect())
}
#[tauri::command]
pub async fn delete_local_model(
    model: String,
    downloads: State<'_, ModelDownloads>,
    tasks: State<'_, crate::inference::ModelResidencyState>,
) -> Result<(), String> {
    let name = model.to_lowercase();
    if !crate::hugging_face::valid_hf_tag(&model)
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
    let result = async {
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(|_| "connection")?;
        let resident: Value = client
            .get("http://127.0.0.1:11434/api/ps")
            .send()
            .await
            .map_err(|_| "connection")?
            .error_for_status()
            .map_err(|_| "connection")?
            .json()
            .await
            .map_err(|_| "invalid_response")?;
        let running = resident
            .get("models")
            .and_then(Value::as_array)
            .ok_or("invalid_response")?;
        if running.iter().any(|item| {
            ["name", "model"].iter().any(|key| {
                item[*key]
                    .as_str()
                    .is_some_and(|tag| tag.eq_ignore_ascii_case(&model))
            })
        }) {
            return Err("model_busy".to_string());
        }
        let response = client
            .delete("http://127.0.0.1:11434/api/delete")
            .json(&json!({"model":model}))
            .send()
            .await
            .map_err(|_| "connection")?;
        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status()));
        }
        Ok(())
    }
    .await;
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
