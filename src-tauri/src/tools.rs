use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tauri::State;
use tokio::sync::Notify;

mod credentials;
mod files;
mod policy;
mod process;
use files::{file_lease, file_lease_mode, file_version, tool_paths, FileCoordinator};
use process::task_adapter;
pub(crate) use process::{adapter, adapter_progress, runtime, verify_adapter};
#[cfg(windows)]
pub(crate) use process::{adapter_job, AdapterJob};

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
    result["tools"]
        .as_array_mut()
        .ok_or("Missing tools")?
        .extend(crate::image_inference::materials::definitions());
    if planning.unwrap_or(false) {
        result["tools"]
            .as_array_mut()
            .ok_or("Нет списка инструментов")?
            .retain(|tool| {
                tool["function"]["name"]
                    .as_str()
                    .is_some_and(policy::is_read_only)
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
// Preserve the established IPC/runtime argument contract; callers are regression-tested.
#[allow(clippy::too_many_arguments)]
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
    policy::ensure_tool(&session, &name)?;

    policy::ensure_confirmation(&session.mode, approved)?;
    let is_read_only = policy::is_read_only(&name);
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
        if name=="list_image_materials" {return crate::image_inference::materials::list(&app);}
        if name=="place_saved_image" {return crate::image_inference::materials::apply(&app,args.clone(),session.config.clone(),&request_id,cancel.clone()).await;}
        if crate::personal_notes::agent::is_tool(&name) {
            if !session.config.files&&args["attachments"].as_array().is_some_and(|items|items.iter().any(|item|item["path"].is_string())){return Err("Доступ к файлам отключён".into());}
            let policy=crate::personal_notes::agent::policy(&app,&name,&args,&session.roots,&session.mode)?;
            if policy["requiresApproval"]==true&&!approved{return Err("Нужно подтверждение пользователя".into());}
            let mut current=policy["paths"].as_array().ok_or("Нет путей вложений")?.iter().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();
            if approved {policy::ensure_approved_paths(&approved_paths, &mut current, "Пути вложений изменились после подтверждения")?;}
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
                let mut current=current;
                policy::ensure_approved_paths(&approved_paths, &mut current, "Пути изменились после подтверждения. Запросите разрешение заново.")?;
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
        let input=json!({"action":"execute","config":session.config,"roots":session.roots,"name":name,"args":args,"mode":session.mode,"approved":approved,"approvedPaths":approved_paths,"documentDir":crate::documents::document_dir(&app)?,"imageDir":crate::image_inference::storage::media_root(&app)?,"libraryUploadDir":crate::storage::root(&app)?.join("library-uploads"),"checkpointDir":checkpoint_dir(&app)?,"requestId":request_id,"expectedVersions":expected_versions,"toolSchema":session.schemas.get(&name)});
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
    policy::ensure_tool(&session, &name)?;
    if name == "list_image_materials" || name == "place_saved_image" {
        return Ok(
            json!({"requiresApproval":session.mode=="confirm","reason":"Insert a saved image into the selected material","paths":[],"outsidePaths":[],"unconfinedCommand":false}),
        );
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
static PROJECT_GIT_LEASE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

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

pub(crate) fn current_config(app: &tauri::AppHandle) -> Result<AdapterConfig, String> {
    config(app)
}
