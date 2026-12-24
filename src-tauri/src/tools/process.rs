//! Bounded adapter IPC, process lifetime and scoped search credentials.
use super::AdapterConfig;
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tauri::Manager;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::Notify,
};

pub(crate) fn runtime(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    // Packaged debug betas need their own resources, just like release builds.
    let bundled = app
        .path()
        .resolve("resources/adapters", tauri::path::BaseDirectory::Resource)
        .map_err(|e| e.to_string())?;
    // Node's Windows entry-point resolver rejects extended-length paths.
    let bundled = crate::fs_util::strip_windows_prefix(&bundled);
    if bundled.is_dir() {
        return Ok(bundled);
    }
    if cfg!(debug_assertions) {
        Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/adapters"))
    } else {
        Ok(bundled)
    }
}
#[cfg(windows)]
pub(crate) struct AdapterJob(windows_sys::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for AdapterJob {}
#[cfg(windows)]
impl Drop for AdapterJob {
    fn drop(&mut self) {
        // SAFETY: owns a valid job handle; closing it kills all member processes.
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
#[cfg(windows)]
pub(crate) fn adapter_job(pid: u32) -> Result<AdapterJob, String> {
    adapter_job_with_limits(pid, false)
}
#[cfg(windows)]
fn adapter_job_with_limits(pid: u32, browser: bool) -> Result<AdapterJob, String> {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::{JobObjects::*, Threading::*},
    };
    // SAFETY: handles are checked before use, the information buffer has its exact ABI size.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let owned = AdapterJob(job);
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if browser {
            limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS
                | JOB_OBJECT_LIMIT_JOB_MEMORY
                | JOB_OBJECT_LIMIT_JOB_TIME;
            limits.BasicLimitInformation.ActiveProcessLimit = 16;
            limits.JobMemoryLimit = 512 * 1024 * 1024;
            limits.BasicLimitInformation.PerJobUserTimeLimit = 200_000_000;
        }
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const _,
            std::mem::size_of_val(&limits) as u32,
        ) == 0
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
        if process.is_null() {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let assigned = AssignProcessToJobObject(job, process);
        let error = std::io::Error::last_os_error();
        CloseHandle(process);
        if assigned == 0 {
            return Err(format!(
                "Не удалось настроить остановку инструментов: {error}"
            ));
        }
        Ok(owned)
    }
}
pub(crate) async fn adapter(
    app: &tauri::AppHandle,
    input: Value,
    cancel: Arc<Notify>,
) -> Result<Value, String> {
    adapter_progress(app, input, cancel, |_| {}).await
}

pub(crate) fn verify_adapter(app: &tauri::AppHandle, path: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let input = if let Ok(root) = std::env::var("COSMOCODE_VERIFY_CATALOG_ROOT") {
            json!({"action":"catalog_refresh","root":root,"force":true,"config":{}})
        } else {
            let roots = std::env::var("COSMOCODE_VERIFY_ADAPTER_ROOT")
                .ok()
                .into_iter()
                .collect::<Vec<_>>();
            json!({"action":"catalog", "config":AdapterConfig::default(), "roots":roots})
        };
        let result = adapter(&app, input, Arc::new(Notify::new())).await;
        let report = match result {
            Ok(value) => {
                json!({"ok":true,"tools":value["tools"].as_array().map_or(0, Vec::len),"hasFileRead":value["tools"].as_array().is_some_and(|items|items.iter().any(|item|item["function"]["name"]=="read_text_file")),"sourceErrors":value["errors"].as_array().map_or(0, Vec::len)})
            }
            Err(error) => json!({"ok":false,"error":error}),
        };
        let mut report = report;
        report["runtime"] = json!(runtime(&app).ok());
        let _ = std::fs::write(path, report.to_string());
    });
}
pub(crate) async fn adapter_progress(
    app: &tauri::AppHandle,
    mut input: Value,
    cancel: Arc<Notify>,
    progress: impl Fn(Value),
) -> Result<Value, String> {
    let mut provider = input["config"]["search_provider"]
        .as_str()
        .unwrap_or("free")
        .to_string();
    let free_enabled = (input["config"]["free_use_searxng"]
        .as_bool()
        .unwrap_or(true)
        && input["config"]["searxng_url"]
            .as_str()
            .is_some_and(|url| !url.trim().is_empty()))
        || input["config"]["free_use_open_apis"]
            .as_bool()
            .unwrap_or(true);
    let key_ready = if provider == "free" {
        false
    } else {
        crate::search_settings::load_key(app, &provider)
            .ok()
            .flatten()
            .is_some()
            && (provider != "brave" || input["config"]["brave_storage_allowed"] == true)
    };
    if provider != "free" && !key_ready && free_enabled {
        provider = "free".into();
        input["config"]["search_provider"] = json!("free");
    }
    let search_call = input["action"] == "execute"
        && matches!(
            input["name"].as_str(),
            Some("web_search" | "news_search" | "image_search")
        );
    if input["action"] == "catalog" {
        let ready = if provider == "free" {
            free_enabled
        } else {
            key_ready
        };
        input["searchReady"] = json!(ready);
    }
    let base = runtime(app)?;
    let mut command = crate::platform::adapter_command(&crate::platform::node_path(&base));
    let worker = if input["action"] == "agent_browser_snapshot" {
        "browser-worker.mjs"
    } else {
        "adapter.mjs"
    };
    command.arg(base.join(worker)).current_dir(&base);
    super::credentials::configure_search_credentials(&mut command, None)?;
    command.env_remove("COSMOCODE_SEARCH_CACHE");
    if input["action"] == "agent_browser_snapshot" {
        let profile = input["profilePath"]
            .as_str()
            .ok_or("Browser profile missing.")?;
        let system = std::env::var_os("SystemRoot").ok_or("Windows system root unavailable.")?;
        command
            .env_clear()
            .env("SystemRoot", &system)
            .env("WINDIR", &system)
            .env("TEMP", profile)
            .env("TMP", profile)
            .env("USERPROFILE", profile)
            .env("LOCALAPPDATA", profile)
            .env("APPDATA", profile);
    }
    if input["action"] == "extract_attachment" {
        // Windows GetTempPath (Rust) prefers TMP; Node's os.tmpdir prefers TEMP.
        // The importer and reader must use the same application-owned staging
        // parent even when a user's TMP and TEMP point to different directories.
        let import_temp = crate::fs_util::strip_windows_prefix(&std::env::temp_dir());
        command.env("TMP", &import_temp).env("TEMP", &import_temp);
    }
    if search_call {
        let cache = crate::storage::root(app)?.join("cache/search-metadata");
        std::fs::create_dir_all(&cache).map_err(|e| e.to_string())?;
        command.env(
            "COSMOCODE_SEARCH_CACHE",
            crate::fs_util::strip_windows_prefix(&cache),
        );
    }
    if search_call && provider != "free" {
        if provider == "brave" && input["config"]["brave_storage_allowed"] != true {
            return Err("Для Brave нужен тариф с правом хранения результатов в истории. Подтвердите его в настройках.".into());
        }
        let key = crate::search_settings::load_key(app, &provider)?
            .ok_or("Поиск не подключён. Сохраните личный API-ключ в настройках.")?;
        super::credentials::configure_search_credentials(&mut command, Some((&provider, &key)))?;
    }
    let mut child = command
        .spawn()
        .map_err(|e| format!("Не удалось запустить адаптер: {e}"))?;
    #[cfg(windows)]
    let _job = adapter_job_with_limits(
        child.id().ok_or("Не удалось определить процесс адаптера")?,
        input["action"] == "agent_browser_snapshot",
    )?;
    let mut stdin = child
        .stdin
        .take()
        .ok_or("Не удалось передать запрос адаптеру")?;
    stdin
        .write_all(input.to_string().as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    stdin.shutdown().await.map_err(|e| e.to_string())?;
    drop(stdin);
    let stdout = child.stdout.take().ok_or("Нет ответа адаптера")?;
    let read = async {
        let mut reader = BufReader::new(stdout);
        let mut output = Vec::new();
        let mut total = 0usize;
        loop {
            let mut line = Vec::new();
            // Bound each frame before allocating an arbitrarily large response.
            loop {
                let buf = reader.fill_buf().await.map_err(|e| e.to_string())?;
                if buf.is_empty() {
                    break;
                }
                let n = buf
                    .iter()
                    .position(|b| *b == b'\n')
                    .map(|i| i + 1)
                    .unwrap_or(buf.len());
                if line.len() + n > 8 * 1024 * 1024 {
                    return Err("Ответ адаптера слишком большой".to_string());
                }
                let ended = buf[n - 1] == b'\n';
                line.extend_from_slice(&buf[..n]);
                reader.consume(n);
                if ended {
                    break;
                }
            }
            if line.is_empty() {
                break;
            }
            total += line.len();
            if total > 64 * 1024 * 1024 {
                return Err("Слишком много событий адаптера".into());
            }
            let frame: Value = serde_json::from_slice(&line)
                .map_err(|_| "Адаптер вернул некорректный ответ".to_string())?;
            if frame.get("progress").is_some() {
                progress(frame["progress"].clone());
            } else {
                output = line;
            }
        }
        let status = child.wait().await.map_err(|e| e.to_string())?;
        if output.is_empty() {
            return Err(format!("Адаптер завершился без ответа (код {}). Проверьте файлы приложения и перезапустите его.",status.code().map_or_else(||"неизвестен".to_string(),|code|code.to_string())));
        }
        Ok::<Vec<u8>, String>(output)
    };
    #[cfg(windows)]
    let measure_browser =
        input["action"] == "agent_browser_snapshot" && crate::runtime_metrics::enabled();
    #[cfg(windows)]
    let mut browser_metrics = crate::runtime_metrics::Metrics::default();
    #[cfg(windows)]
    let measure_handle = _job.0 as usize;
    #[cfg(windows)]
    let read = async {
        if !measure_browser {
            return read.await;
        }
        tokio::pin!(read);
        let mut interval = tokio::time::interval(Duration::from_millis(40));
        loop {
            tokio::select! {result=&mut read=>break result,_=interval.tick()=>browser_metrics.sample(measure_handle as windows_sys::Win32::Foundation::HANDLE)}
        }
    };
    let output = tokio::select! {
        _=cancel.notified()=>None,
        result=tokio::time::timeout(Duration::from_secs(if input["action"]=="mcp_package_install" {1800} else if input["action"]=="extract_attachment" {180} else if input["action"]=="catalog_refresh" {90} else if input["action"]=="mcp_local"&&input["server"]["catalogId"]=="qdrant" {900} else if input["name"]=="convert_document"||input["name"]=="run_command"||input["action"]=="project_git" {180} else {45}),read)=>Some(result.map_err(|_|"Превышено время ожидания адаптера")??)
    };
    let Some(output) = output else {
        // Reap the cancelled installer before a paused operation may restart it.
        let _ = child.kill().await;
        let _ = child.wait().await;
        return Err("Генерация остановлена".into());
    };
    let response: Value =
        serde_json::from_slice(&output).map_err(|_| "Адаптер вернул некорректный ответ")?;
    if response["ok"] != true {
        return Err(response["error"]
            .as_str()
            .unwrap_or("Ошибка адаптера")
            .into());
    }
    let mut result = response["result"].clone();
    #[cfg(windows)]
    if measure_browser {
        result["jobResources"] = browser_metrics.finish(_job.0);
    }
    if result["pendingPdf"] == true {
        return crate::pdf::finalize(app, result, cancel).await;
    }
    Ok(result)
}
// Preparation and permission checks must be stoppable too, especially on tray exit.
pub(super) async fn task_adapter(
    app: &tauri::AppHandle,
    input: Value,
    request_id: &str,
    inference: &crate::inference::InferenceState,
) -> Result<Value, String> {
    let cancel = Arc::new(Notify::new());
    {
        let mut active = inference
            .0
            .lock()
            .map_err(|_| "Недоступно состояние генерации")?;
        if active.contains_key(request_id) {
            return Err("Операция этой задачи уже выполняется".into());
        }
        active.insert(request_id.to_owned(), cancel.clone());
    }
    let result = adapter(app, input, cancel).await;
    inference
        .0
        .lock()
        .map_err(|_| "Недоступно состояние генерации")?
        .remove(request_id);
    result
}
