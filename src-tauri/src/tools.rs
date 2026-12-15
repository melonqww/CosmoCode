use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{Manager, State};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::Notify,
};

#[derive(Clone, Deserialize, Serialize)]
#[serde(default)]
pub struct AdapterConfig {
    pub search_provider: String,
    pub brave_storage_allowed: bool,
    pub searxng_url: String,
    pub free_use_searxng: bool,
    pub free_use_open_apis: bool,
    pub files: bool,
    pub code: bool,
    pub web: bool,
    pub pages: bool,
    pub pdf: bool,
    pub docx: bool,
    pub pptx: bool,
    pub xlsx: bool,
}
impl Default for AdapterConfig {
    fn default() -> Self {
        Self {
            search_provider: "free".into(),
            brave_storage_allowed: false,
            searxng_url: String::new(),
            free_use_searxng: true,
            free_use_open_apis: true,
            files: true,
            code: true,
            web: true,
            pages: true,
            pdf: true,
            docx: true,
            pptx: true,
            xlsx: true,
        }
    }
}
#[derive(Clone)]
struct Session {
    planning: bool,
    roots: Vec<String>,
    mode: String,
    config: AdapterConfig,
    names: Vec<String>,
    schemas: HashMap<String, Value>,
    read_versions: Arc<Mutex<HashMap<String, String>>>,
}
#[derive(Default)]
pub struct ToolState {
    sessions: Mutex<HashMap<String, Session>>,
    files: Arc<FileCoordinator>,
    development: crate::managed_tools::DevelopmentRuntime,
}
struct ActiveLease {
    paths: Vec<String>,
    shared: bool,
}
#[derive(Default)]
struct FileCoordinator {
    active: Mutex<HashMap<String, ActiveLease>>,
    changed: Notify,
}
struct FileLease {
    owner: String,
    coordinator: Arc<FileCoordinator>,
}
impl Drop for FileLease {
    fn drop(&mut self) {
        if let Ok(mut active) = self.coordinator.active.lock() {
            active.remove(&self.owner);
        }
        self.coordinator.changed.notify_waiters();
    }
}
fn overlaps(left: &[String], right: &[String]) -> bool {
    left.is_empty()
        || right.is_empty()
        || left.iter().any(|a| {
            right.iter().any(|b| {
                a == b || a.starts_with(&(b.clone() + "/")) || b.starts_with(&(a.clone() + "/"))
            })
        })
}
async fn file_lease(
    coordinator: Arc<FileCoordinator>,
    owner: String,
    paths: Vec<String>,
    cancel: Arc<Notify>,
) -> Result<FileLease, String> {
    file_lease_mode(coordinator, owner, paths, false, cancel).await
}
async fn file_lease_mode(
    coordinator: Arc<FileCoordinator>,
    owner: String,
    paths: Vec<String>,
    shared: bool,
    cancel: Arc<Notify>,
) -> Result<FileLease, String> {
    let paths = paths
        .into_iter()
        .map(|p| {
            let normalized = p.replace('\\', "/");
            let stripped = normalized
                .strip_prefix("//?/UNC/")
                .map(|rest| format!("//{rest}"))
                .or_else(|| normalized.strip_prefix("//?/").map(str::to_owned))
                .unwrap_or(normalized);
            stripped.trim_end_matches('/').to_lowercase()
        })
        .collect::<Vec<_>>();
    loop {
        let changed = coordinator.changed.notified();
        tokio::pin!(changed);
        changed.as_mut().enable();
        {
            let mut active = coordinator
                .active
                .lock()
                .map_err(|_| "Недоступна защита файлов")?;
            if !active
                .values()
                .any(|other| (!shared || !other.shared) && overlaps(&paths, &other.paths))
            {
                active.insert(owner.clone(), ActiveLease { paths, shared });
                return Ok(FileLease {
                    owner,
                    coordinator: coordinator.clone(),
                });
            }
        }
        tokio::select! {_=&mut changed=>{},_=cancel.notified()=>return Err("Ожидание файлов остановлено".into())}
    }
}
fn file_version(path: &str) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    crate::fs_util::file_sha256(std::path::Path::new(path)).ok()
}
// Keep the target canonical when it disappeared after being read.
fn canonical_target(path: PathBuf) -> Option<String> {
    let mut ancestor = path.as_path();
    let mut suffix = Vec::new();
    let mut resolved = loop {
        if let Ok(existing) = std::fs::canonicalize(ancestor) {
            break existing;
        }
        suffix.push(ancestor.file_name()?.to_os_string());
        ancestor = ancestor.parent()?;
    };
    for part in suffix.into_iter().rev() {
        resolved.push(part);
    }
    Some(
        crate::fs_util::strip_windows_prefix(&resolved)
            .to_string_lossy()
            .replace('\\', "/")
            .to_lowercase(),
    )
}
fn tool_paths(session: &Session, args: &Value) -> Vec<String> {
    let values = if let Some(paths) = args["paths"].as_array() {
        paths.iter().filter_map(Value::as_str).collect::<Vec<_>>()
    } else {
        args["path"].as_str().into_iter().collect()
    };
    values
        .into_iter()
        .filter_map(|value| {
            let mut path = PathBuf::from(value);
            if !path.is_absolute() {
                path = PathBuf::from(session.roots.first()?).join(path);
            }
            canonical_target(path)
        })
        .collect()
}
fn config_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    crate::storage::config(app, "adapters.json")
}
fn config(app: &tauri::AppHandle) -> Result<AdapterConfig, String> {
    let path = config_path(app)?;
    match std::fs::read(path) {
        Ok(bytes) => {
            let raw: Value =
                serde_json::from_slice(&bytes).map_err(|_| "Повреждены настройки адаптеров")?;
            let mut settings: AdapterConfig = serde_json::from_value(raw.clone())
                .map_err(|_| "Повреждены настройки адаптеров")?;
            if !["free", "tavily", "brave"].contains(&settings.search_provider.as_str()) {
                settings.search_provider = "free".into();
            }
            Ok(settings)
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(AdapterConfig::default()),
        Err(e) => Err(e.to_string()),
    }
}
pub(crate) fn runtime(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    // Packaged debug betas need their own resources, just like release builds.
    let bundled = app.path()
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
        && input["config"]["searxng_url"].as_str().is_some_and(|url| !url.trim().is_empty()))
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
    let mut command = Command::new(base.join("node.exe"));
    command
        .arg(base.join("adapter.mjs"))
        .current_dir(&base)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    command
        .env_remove("COSMOCODE_TAVILY_KEY")
        .env_remove("COSMOCODE_BRAVE_KEY");
    command.env_remove("COSMOCODE_SEARCH_CACHE");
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
        command.env("COSMOCODE_SEARCH_CACHE", crate::fs_util::strip_windows_prefix(&cache));
    }
    if search_call && provider != "free" {
        if provider == "brave" && input["config"]["brave_storage_allowed"] != true {
            return Err("Для Brave нужен тариф с правом хранения результатов в истории. Подтвердите его в настройках.".into());
        }
        let key = crate::search_settings::load_key(app, &provider)?
            .ok_or("Поиск не подключён. Сохраните личный API-ключ в настройках.")?;
        command.env(
            if provider == "brave" {
                "COSMOCODE_BRAVE_KEY"
            } else {
                "COSMOCODE_TAVILY_KEY"
            },
            key,
        );
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .spawn()
        .map_err(|e| format!("Не удалось запустить адаптер: {e}"))?;
    #[cfg(windows)]
    let _job = adapter_job(child.id().ok_or("Не удалось определить процесс адаптера")?)?;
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
    let output = tokio::select! {
        _=cancel.notified()=>None,
        result=tokio::time::timeout(Duration::from_secs(if input["action"]=="mcp_package_install" {1800} else if input["action"]=="extract_attachment" {180} else if input["action"]=="catalog_refresh" {90} else if input["action"]=="mcp_local"&&input["server"]["catalogId"]=="qdrant" {900} else if input["name"]=="convert_document"||input["name"]=="run_command"||input["action"]=="project_git" {180} else {45}),read)=>Some(result.map_err(|_|"Превышено время ожидания адаптера")??)
    };
    let Some(output)=output else {
        // Reap the cancelled installer before a paused operation may restart it.
        let _=child.kill().await;
        let _=child.wait().await;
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
    let result = response["result"].clone();
    if result["pendingPdf"] == true {
        return crate::pdf::finalize(app, result, cancel).await;
    }
    Ok(result)
}
// Preparation and permission checks must be stoppable too, especially on tray exit.
async fn task_adapter(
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
#[tauri::command]
pub async fn adapter_settings(app: tauri::AppHandle) -> Result<Value, String> {
    let current = config(&app)?;
    let base = runtime(&app)?;
    Ok(
        json!({"config":current,"tavilyConfigured":crate::search_settings::load_key(&app, "tavily").ok().flatten().is_some(),"braveConfigured":crate::search_settings::load_key(&app, "brave").ok().flatten().is_some(),"ready":base.join("node.exe").is_file()&&base.join("rg.exe").is_file()&&base.join("filesystem.mjs").is_file()&&base.join("adapter.mjs").is_file()&&cfg!(windows),
      "components":[{"name":"Filesystem MCP","purpose":"Чтение и правки файлов проекта","license":"Apache-2.0 / MIT"},
      {"name":"ripgrep","purpose":"Поиск внутри кода","license":"MIT / Unlicense"},
      {"name":"Tavily / Brave Search API","purpose":"Источники поиска в зависимости от режима","license":"Условия веб-сервисов"},
      {"name":"ExcelJS / fast-formula-parser","purpose":"Чтение, создание Excel и вычисление формул","license":"MIT"},
      {"name":"Mozilla Readability","purpose":"Извлечение текста страниц","license":"Apache-2.0"},{"name":"WebView2 / docx / PptxGenJS / Marked","purpose":"PDF, Word и презентации локально","license":"Системный компонент / MIT"}]}),
    )
}
#[tauri::command]
pub fn save_adapter_settings(
    app: tauri::AppHandle,
    mut settings: AdapterConfig,
) -> Result<(), String> {
    if !["free", "tavily", "brave"].contains(&settings.search_provider.as_str()) {
        return Err("Неизвестный поставщик поиска".into());
    }
    settings.searxng_url = settings
        .searxng_url
        .trim()
        .trim_end_matches('/')
        .to_string();
    if !settings.searxng_url.is_empty() {
        let parsed = reqwest::Url::parse(&settings.searxng_url)
            .map_err(|_| "Укажите корректный URL SearXNG (http:// или https://)")?;
        if !matches!(parsed.scheme(), "http" | "https") || settings.searxng_url.len() > 512 {
            return Err("Укажите корректный URL SearXNG (http:// или https://)".into());
        }
    }
    let path = config_path(&app)?;
    std::fs::create_dir_all(path.parent().ok_or("Нет папки настроек")?)
        .map_err(|e| e.to_string())?;
    std::fs::write(
        path,
        serde_json::to_vec_pretty(&settings).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn prepare_agent_tools(
    app: tauri::AppHandle,
    request_id: String,
    roots: Vec<String>,
    mode: String,
    planning: Option<bool>,
    state: State<'_, ToolState>,
    inference: State<'_, crate::inference::InferenceState>,
) -> Result<Value, String> {
    if !["confirm", "auto", "full"].contains(&mode.as_str()) {
        return Err("Неизвестный режим доступа".into());
    }
    let roots = roots
        .into_iter()
        .map(|p| {
            std::fs::canonicalize(p)
                .and_then(|p| {
                    if p.is_dir() {
                        Ok(p)
                    } else {
                        Err(std::io::Error::other("Путь не является папкой"))
                    }
                })
                .map(|p| {
                    crate::fs_util::strip_windows_prefix(&p)
                        .to_string_lossy()
                        .into_owned()
                })
                .map_err(|e| e.to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let config = config(&app)?;
    let mut result = task_adapter(
        &app,
        json!({"action":"catalog","config":config,"roots":roots}),
        &request_id,
        &inference,
    )
    .await?;
    result["tools"]
        .as_array_mut()
        .ok_or("Нет списка инструментов")?
        .extend(crate::personal_notes::agent::definitions());
    if planning.unwrap_or(false) {
        const READ_ONLY: &[&str] = &[
            "read_text_file",
            "read_multiple_files",
            "list_directory",
            "search_files",
            "get_file_info",
            "code_search",
            "code_intelligence",
            "read_document",
            "read_word_document",
            "read_spreadsheet",
            "read_web_page",
            "web_search",
            "news_search",
            "image_search",
        ];
        result["tools"]
            .as_array_mut()
            .ok_or("Нет списка инструментов")?
            .retain(|tool| {
                tool["function"]["name"]
                    .as_str()
                    .is_some_and(|name| READ_ONLY.contains(&name))
            });
    }
    let names = result["tools"]
        .as_array()
        .ok_or("Нет списка инструментов")?
        .iter()
        .filter_map(|t| t["function"]["name"].as_str().map(str::to_owned))
        .collect();
    let schemas = result["tools"]
        .as_array()
        .ok_or("Нет списка инструментов")?
        .iter()
        .filter_map(|tool| {
            Some((
                tool["function"]["name"].as_str()?.to_owned(),
                tool["function"]["parameters"].clone(),
            ))
        })
        .collect::<HashMap<String, Value>>();
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|_| "Недоступно состояние инструментов")?;
    if sessions.contains_key(&request_id) {
        return Err("Сессия этой задачи уже существует".into());
    }
    sessions.insert(
        request_id,
        Session {
            planning: planning.unwrap_or(false),
            roots,
            mode,
            config,
            names,
            schemas,
            read_versions: Arc::new(Mutex::new(HashMap::new())),
        },
    );
    Ok(result)
}
static TOOL_EXEC_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

#[tauri::command]
pub async fn execute_agent_tool(
    app: tauri::AppHandle,
    request_id: String,
    name: String,
    args: Value,
    approved: bool,
    approved_paths: Vec<String>,
    note_draft: Option<Value>,
    state: State<'_, ToolState>,
    inference: State<'_, crate::inference::InferenceState>,
) -> Result<Value, String> {
    let session = state
        .sessions
        .lock()
        .map_err(|_| "Недоступно состояние инструментов")?
        .get(&request_id)
        .cloned()
        .ok_or("Сессия инструментов завершена")?;
    if !session.names.contains(&name) {
        return Err("Инструмент не разрешён в этой сессии".into());
    }

    if session.mode == "confirm" && !approved {
        return Err("Нужно подтверждение пользователя".into());
    }
    let is_read_only = matches!(
        name.as_str(),
        "read_text_file"
            | "read_multiple_files"
            | "list_directory"
            | "search_files"
            | "get_file_info"
            | "code_search"
            | "code_intelligence"
            | "read_document"
            | "read_word_document"
            | "read_spreadsheet"
            | "list_note_folders"
            | "read_web_page"
            | "web_search"
            | "news_search"
            | "image_search"
    );
    let exec_key = if is_read_only {
        format!(
            "{request_id}:tool:{}",
            TOOL_EXEC_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        )
    } else {
        request_id.clone()
    };
    let cancel = Arc::new(Notify::new());
    {
        let mut active = inference
            .0
            .lock()
            .map_err(|_| "Недоступно состояние генерации")?;
        if active.contains_key(&exec_key) {
            return Err("Операция этой задачи уже выполняется".into());
        }
        active.insert(exec_key.clone(), cancel.clone());
    }
    let result=async {
        if crate::personal_notes::agent::is_tool(&name) {
            if !session.config.files&&args["attachments"].as_array().is_some_and(|items|items.iter().any(|item|item["path"].is_string())){return Err("Доступ к файлам отключён".into());}
            let policy=crate::personal_notes::agent::policy(&app,&name,&args,&session.roots,&session.mode)?;
            if policy["requiresApproval"]==true&&!approved{return Err("Нужно подтверждение пользователя".into());}
            let mut current=policy["paths"].as_array().ok_or("Нет путей вложений")?.iter().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();
            if approved {let mut expected=approved_paths.clone();expected.sort();current.sort();if expected!=current{return Err("Пути вложений изменились после подтверждения".into());}}
            let _lease=if name=="create_personal_note"&&!current.is_empty(){Some(file_lease(state.files.clone(),exec_key.clone(),current.clone(),cancel.clone()).await?)}else{None};
            return crate::personal_notes::agent::execute(app.clone(),name.clone(),args.clone(),note_draft,current,cancel.clone()).await;
        }
        let managed=matches!(name.as_str(),"process_session"|"code_intelligence");
        let file_tool=(matches!(name.as_str(),"read_word_document"|"edit_document"|"read_spreadsheet"|"edit_spreadsheet"|"convert_document") && args["path"].is_string()) || matches!(name.as_str(),"read_document"|"read_text_file"|"read_multiple_files"|"list_directory"|"search_files"|"get_file_info"|"code_search"|"code_intelligence"|"apply_patch"|"write_file"|"edit_file"|"create_directory"|"delete_path"|"run_command");
        let mut paths=session.roots.clone();paths.extend(approved_paths.clone());
        // Shell scripts cannot be confined to cwd, so they take an exclusive file lease.
        if name=="run_command"{paths.clear();}
        let _lease=if file_tool{Some(file_lease_mode(state.files.clone(),exec_key.clone(),paths,is_read_only,cancel.clone()).await?)}else{None};
        let mut targets:Vec<String>=Vec::new();
        if file_tool||managed {
            let input=json!({"action":"policy","config":session.config,"roots":session.roots,"mode":session.mode,"name":name,"args":args,"toolSchema":session.schemas.get(&name)});
            let policy=if managed{state.development.request(&app,input,cancel.clone()).await?}else{adapter(&app,input,cancel.clone()).await?};
            targets=tool_paths(&session,&policy["args"]);
            if policy["requiresApproval"]==true {
                if !approved{return Err("Нужно подтверждение пользователя".into());}
                let current=policy["paths"].as_array().ok_or("Нет разрешённых путей")?.iter().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();
                let mut expected=approved_paths.clone();expected.sort();let mut current=current;current.sort();
                if expected!=current{return Err("Пути изменились после подтверждения. Запросите разрешение заново.".into());}
            }
        }

        if matches!(name.as_str(),"write_file"|"edit_file"|"delete_path"|"apply_patch"){
            let expected=session.read_versions.lock().map_err(|_|"Недоступны версии файлов")?.clone();
            for(path,version)in expected{
                if targets.iter().any(|target|path==*target||path.starts_with(&(target.clone()+"/")))&&file_version(&path).as_ref()!=Some(&version){
                    return Err(format!("Файл изменён другой задачей после чтения: {path}. Перечитайте файл перед новой правкой."));
                }
            }
        }
        let reads=if matches!(name.as_str(),"read_document"|"read_text_file"|"read_multiple_files"){targets.iter().filter_map(|path|file_version(path).map(|version|(path.clone(),version))).collect::<Vec<_>>()}else{Vec::new()};
        let expected_versions=session.read_versions.lock().map_err(|_|"Недоступны версии файлов")?.clone();
        let input=json!({"action":"execute","config":session.config,"roots":session.roots,"name":name,"args":args,"mode":session.mode,"approved":approved,"approvedPaths":approved_paths,"documentDir":crate::documents::document_dir(&app)?,"checkpointDir":checkpoint_dir(&app)?,"requestId":request_id,"expectedVersions":expected_versions,"toolSchema":session.schemas.get(&name)});
        let result=if managed{state.development.request(&app,input,cancel).await}else{adapter(&app,input,cancel).await};
        if result.as_ref().is_ok_and(|value|value["isError"]!=true&&value["error"].is_null()){
            let mut versions=session.read_versions.lock().map_err(|_|"Недоступны версии файлов")?;
            for(path,version)in reads{versions.insert(path,version);}
            if matches!(name.as_str(),"write_file"|"edit_file"|"delete_path"|"apply_patch")&&args["dryRun"]!=true{
                for path in targets{if let Some(version)=file_version(&path){versions.insert(path,version);}else{versions.remove(&path);}}
            }
        }
        result
    }.await;
    inference
        .0
        .lock()
        .map_err(|_| "Недоступно состояние генерации")?
        .remove(&exec_key);
    result
}
#[tauri::command]
pub async fn agent_tool_policy(
    app: tauri::AppHandle,
    request_id: String,
    name: String,
    args: Value,
    state: State<'_, ToolState>,
    inference: State<'_, crate::inference::InferenceState>,
) -> Result<Value, String> {
    let session = state
        .sessions
        .lock()
        .map_err(|_| "Недоступно состояние инструментов")?
        .get(&request_id)
        .cloned()
        .ok_or("Сессия инструментов завершена")?;
    if !session.names.contains(&name) {
        return Err("Инструмент не разрешён в этой сессии".into());
    }
    if crate::personal_notes::agent::is_tool(&name) {
        if !session.config.files
            && args["attachments"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item["path"].is_string()))
        {
            return Err("Доступ к файлам отключён".into());
        }
        return crate::personal_notes::agent::policy(
            &app,
            &name,
            &args,
            &session.roots,
            &session.mode,
        );
    }
    let input = json!({"action":"policy","config":session.config,"roots":session.roots,"mode":session.mode,"name":name,"args":args,"toolSchema":session.schemas.get(&name)});
    let policy = if matches!(name.as_str(), "process_session" | "code_intelligence") {
        state
            .development
            .request(&app, input, Arc::new(Notify::new()))
            .await?
    } else {
        let policy_key = format!(
            "{request_id}:policy:{}",
            TOOL_EXEC_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        );
        task_adapter(&app, input, &policy_key, &inference).await?
    };
    Ok(
        json!({"requiresApproval":policy["requiresApproval"],"reason":policy["reason"],"paths":policy["paths"],"outsidePaths":policy["outsidePaths"],"unconfinedCommand":policy["unconfinedCommand"]}),
    )
}
#[tauri::command]
pub fn finish_agent_tools(request_id: String, state: State<'_, ToolState>) -> Result<(), String> {
    state
        .sessions
        .lock()
        .map_err(|_| "Недоступно состояние инструментов")?
        .remove(&request_id);
    Ok(())
}

fn checkpoint_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(crate::storage::root(app)?.join("file-checkpoints"))
}
async fn change_action(
    app: tauri::AppHandle,
    request_id: String,
    action: &str,
    path: Option<String>,
    state: State<'_, ToolState>,
    inference: State<'_, crate::inference::InferenceState>,
) -> Result<Value, String> {
    if request_id.is_empty()
        || request_id.len() > 128
        || !request_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("Некорректный идентификатор снимка".into());
    }
    let operation = format!("changes-{request_id}");
    let cancel = Arc::new(Notify::new());
    {
        let mut active = inference
            .0
            .lock()
            .map_err(|_| "Недоступно состояние генерации")?;
        if active.contains_key(&request_id) || active.contains_key(&operation) {
            return Err(
                "Дождитесь завершения операции этой задачи перед просмотром или откатом".into(),
            );
        }
        active.insert(operation.clone(), cancel.clone());
    }
    let result=async{
        let _lease=file_lease(state.files.clone(),operation.clone(),Vec::new(),cancel.clone()).await?;
        adapter(&app,json!({"action":action,"requestId":request_id,"checkpointDir":checkpoint_dir(&app)?,"path":path}),cancel).await
    }.await;
    inference
        .0
        .lock()
        .map_err(|_| "Недоступно состояние генерации")?
        .remove(&operation);
    result
}
#[tauri::command]
pub async fn list_file_changes(
    app: tauri::AppHandle,
    request_id: String,
    state: State<'_, ToolState>,
    inference: State<'_, crate::inference::InferenceState>,
) -> Result<Value, String> {
    change_action(app, request_id, "changes_list", None, state, inference).await
}
#[tauri::command]
pub async fn file_change_diff(
    app: tauri::AppHandle,
    request_id: String,
    path: String,
    state: State<'_, ToolState>,
    inference: State<'_, crate::inference::InferenceState>,
) -> Result<Value, String> {
    change_action(
        app,
        request_id,
        "changes_diff",
        Some(path),
        state,
        inference,
    )
    .await
}
#[tauri::command]
pub async fn restore_file_change(
    app: tauri::AppHandle,
    request_id: String,
    path: String,
    state: State<'_, ToolState>,
    inference: State<'_, crate::inference::InferenceState>,
) -> Result<Value, String> {
    change_action(
        app,
        request_id,
        "changes_restore",
        Some(path),
        state,
        inference,
    )
    .await
}

#[cfg(test)]
mod audit_tests {
    use super::*;
    #[test]
    fn missing_file_retains_the_read_target() {
        let root =
            std::env::temp_dir().join(format!("cosmocode-path-audit-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("read.txt");
        std::fs::write(&file, "original").unwrap();
        let before = canonical_target(file.clone()).unwrap();
        let version = file_version(&before).unwrap();
        std::fs::remove_file(&file).unwrap();
        assert_eq!(canonical_target(file), Some(before.clone()));
        assert_ne!(file_version(&before), Some(version));
        std::fs::remove_dir(&root).unwrap();
    }
    #[test]
    fn locks_respect_directory_boundaries() {
        let paths = |p: &str| vec![p.to_owned()];
        assert!(overlaps(&paths("d:/project"), &paths("d:/project/src")));
        assert!(!overlaps(&paths("d:/project"), &paths("d:/project-other")));
        assert!(overlaps(&[], &paths("d:/other")));
    }
    #[tokio::test]
    async fn canceled_waiter_does_not_take_a_file_lock() {
        let coordinator = Arc::new(FileCoordinator::default());
        let first = file_lease(
            coordinator.clone(),
            "first".into(),
            vec!["d:/project".into()],
            Arc::new(Notify::new()),
        )
        .await
        .unwrap();
        let cancel = Arc::new(Notify::new());
        let waiting = cancel.clone();
        let shared = coordinator.clone();
        let second = tokio::spawn(async move {
            file_lease(shared, "second".into(), vec!["d:/project".into()], waiting).await
        });
        tokio::task::yield_now().await;
        cancel.notify_one();
        assert!(second.await.unwrap().is_err());
        drop(first);
        assert!(coordinator.active.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn shared_read_leases_run_in_parallel_and_block_exclusive_writes() {
        let coordinator = Arc::new(FileCoordinator::default());
        let r1 = file_lease_mode(
            coordinator.clone(),
            "read-1".into(),
            vec!["d:/project".into()],
            true,
            Arc::new(Notify::new()),
        )
        .await
        .unwrap();
        let r2 = file_lease_mode(
            coordinator.clone(),
            "read-2".into(),
            vec!["d:/project/src".into()],
            true,
            Arc::new(Notify::new()),
        )
        .await
        .unwrap();
        assert_eq!(coordinator.active.lock().unwrap().len(), 2);
        let cancel = Arc::new(Notify::new());
        let waiting = cancel.clone();
        let coord = coordinator.clone();
        let write = tokio::spawn(async move {
            file_lease(coord, "write-1".into(), vec!["d:/project".into()], waiting).await
        });
        tokio::task::yield_now().await;
        assert!(!write.is_finished());
        drop(r1);
        tokio::task::yield_now().await;
        assert!(!write.is_finished());
        drop(r2);
        let lease = write.await.unwrap().unwrap();
        assert_eq!(coordinator.active.lock().unwrap().len(), 1);
        drop(lease);
        assert!(coordinator.active.lock().unwrap().is_empty());
    }
}

pub(crate) fn allow_mcp(state: &ToolState, request_id: &str) -> Result<bool, String> {
    let sessions = state
        .sessions
        .lock()
        .map_err(|_| "Недоступно состояние инструментов")?;
    let session = sessions.get(request_id).ok_or("Задача не подготовлена")?;
    if session.planning {
        return Err("Сторонние MCP недоступны в режиме планирования".into());
    }
    Ok(session.mode != "full")
}
pub(crate) fn allow_managed_write(state: &ToolState, request_id: &str) -> Result<bool, String> {
    let sessions = state
        .sessions
        .lock()
        .map_err(|_| "Недоступно состояние инструментов")?;
    let session = sessions.get(request_id).ok_or("Задача не подготовлена")?;
    if session.planning {
        return Err("Создание скиллов недоступно в режиме планирования".into());
    }
    Ok(session.mode != "full")
}

fn project_git_payload(mut request: Value) -> Result<Value, String> {
    if !request.is_object() {
        return Err("Некорректный запрос Git".into());
    }
    let root = std::fs::canonicalize(request["root"].as_str().ok_or("Нет папки проекта")?)
        .map(|p| crate::fs_util::strip_windows_prefix(&p))
        .map_err(|e| e.to_string())?;
    request["root"] = json!(root);
    request["action"] = json!("project_git");
    Ok(request)
}
static PROJECT_GIT_LEASE_SEQ: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(1);

#[tauri::command]
pub async fn project_git(
    app: tauri::AppHandle,
    state: State<'_, ToolState>,
    request: Value,
) -> Result<Value, String> {
    let request = project_git_payload(request)?;
    let root = request["root"]
        .as_str()
        .ok_or("Нет папки проекта")?
        .to_owned();
    let cancel = Arc::new(Notify::new());
    let id = format!(
        "project-git-{}",
        PROJECT_GIT_LEASE_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    );
    let _lease = file_lease(state.files.clone(), id, vec![root], cancel.clone()).await?;
    adapter(&app, request, cancel).await
}
#[cfg(test)]
mod project_git_tests {
    use super::*;
    #[test]
    fn forwards_reviewed_fingerprint_and_destination_without_losing_fields() {
        let request=project_git_payload(json!({"root":env!("CARGO_MANIFEST_DIR"),"operation":"commit","previewId":"preview","fingerprint":"reviewed-fingerprint","message":"message","url":"https://github.com/example/repository","action":"execute"})).unwrap();
        assert_eq!(request["fingerprint"], "reviewed-fingerprint");
        assert_eq!(request["previewId"], "preview");
        assert_eq!(request["url"], "https://github.com/example/repository");
        assert_eq!(request["action"], "project_git");
        assert_eq!(request["operation"], "commit");
    }
}
