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
    file_scope: Option<crate::agent_file_scope::AgentFileScope>,
    allowed_documents: Arc<Mutex<std::collections::HashSet<String>>>,
    allowed_images: Vec<String>,
    read_versions: Arc<Mutex<HashMap<String, String>>>,
    test_environment: Option<crate::test_environment::SessionScope>,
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
#[allow(clippy::too_many_arguments)]
pub async fn prepare_agent_tools(
    app: tauri::AppHandle,
    request_id: String,
    roots: Vec<String>,
    mode: String,
    planning: Option<bool>,
    restricted_scope: Option<bool>,
    excluded_paths: Option<Vec<String>>,
    vault_file_boundary: Option<String>,
    material_chat_id: Option<String>,
    allow_existing_materials: Option<bool>,
    allow_attachments: Option<bool>,
    test_environment_owner: Option<crate::test_environment::Owner>,
    state: State<'_, ToolState>,
    inference: State<'_, crate::inference::InferenceState>,
) -> Result<Value, String> {
    if !["confirm", "auto", "full"].contains(&mode.as_str()) {
        return Err("Неизвестный режим доступа".into());
    }
    let mut roots = roots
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
    let mut exclusions = excluded_paths.unwrap_or_default();
    let has_explicit_exclusions = !exclusions.is_empty();
    // When vault access is restricted, only dedicated filtered vault tools may read it.
    // Keep this boundary separate from provenance-based attachment/material restrictions.
    if let Some(vault) = vault_file_boundary {
        exclusions.push(vault);
    }
    let workspace_exclusions = exclusions.clone();
    let file_scope = if restricted_scope.unwrap_or(false) || !exclusions.is_empty() {
        // Agent file access may not bypass application-resident permission categories via internal storage.
        exclusions.push(crate::storage::root(&app)?.to_string_lossy().into_owned());
        let scope = crate::agent_file_scope::AgentFileScope::new(&roots, &exclusions)?;
        roots.retain(|root| scope.check(root).is_ok());
        Some(crate::agent_file_scope::AgentFileScope::new(
            &roots,
            &exclusions,
        )?)
    } else {
        None
    };
    let mut allowed_documents = std::collections::HashSet::new();
    let mut allowed_images = Vec::new();
    if file_scope.is_some() && !has_explicit_exclusions && allow_existing_materials.unwrap_or(false)
    {
        if let Some(chat) = material_chat_id.as_ref() {
            for item in crate::history::scoped_chat_materials(
                &app,
                chat,
                "",
                false,
                allow_attachments.unwrap_or(false),
                true,
            )? {
                if let Some(id) = item["id"].as_str() {
                    if let Some(id) = id.strip_prefix("document:") {
                        allowed_documents.insert(id.to_owned());
                    }
                    if let Some(id) = id.strip_prefix("image:") {
                        allowed_images.push(id.to_owned());
                    }
                }
            }
        }
    }
    let config = config(&app)?;
    let test_environment = if (config.files || (config.web && config.pages))
        && !planning.unwrap_or(false)
    {
        test_environment_owner.map(|owner|crate::test_environment::SessionScope::new(owner,&roots,&workspace_exclusions,&crate::storage::root(&app)?,&json!({"restricted":restricted_scope.unwrap_or(false),"attachments":allow_attachments,"materials":allow_existing_materials}))).transpose()?
    } else {
        None
    };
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
    if file_scope.is_some() {
        result["allowedRoots"] = json!(roots);
        let tools = result["tools"].as_array_mut().ok_or("Missing tools")?;
        tools.retain(|tool| {
            tool["function"]["name"].as_str().is_some_and(|n| {
                matches!(
                    n,
                    "read_text_file"
                        | "read_multiple_files"
                        | "list_directory"
                        | "search_files"
                        | "get_file_info"
                        | "write_file"
                        | "edit_file"
                        | "create_directory"
                        | "read_document"
                        | "create_document"
                        | "create_spreadsheet"
                        | "read_web_page"
                        | "web_search"
                        | "news_search"
                        | "image_search"
                        | "read_word_document"
                        | "edit_document"
                        | "read_spreadsheet"
                        | "edit_spreadsheet"
                        | "place_saved_image"
                )
            })
        });
        tools.retain(|tool| {
            tool["function"]["name"] != "place_saved_image" || !allowed_images.is_empty()
        });
        for tool in tools {
            if tool["function"]["name"] == "search_files" {
                tool["function"]["description"]=json!("Find allowed files and folders by literal case-insensitive name within a connected project. Hidden paths and links are omitted.");
                tool["function"]["parameters"] = json!({"type":"object","properties":{"path":{"type":"string"},"query":{"type":"string","minLength":1,"maxLength":240}},"required":["path","query"],"additionalProperties":false});
            }
        }
    }
    if test_environment.is_some() {
        result["tools"]
            .as_array_mut()
            .ok_or("Missing tools")?
            .extend(
                crate::test_environment::definitions()
                    .into_iter()
                    .filter(|t| match t["function"]["name"].as_str() {
                        Some("test_env_run" | "test_env_run_program" | "test_env_programs") => {
                            config.files && config.code && cfg!(windows)
                        }
                        Some("test_env_fetch") => config.files && config.web && config.pages,
                        _ => config.files,
                    }),
            );
    }
    if test_environment.is_some() && config.web && config.pages {
        if crate::agent_browser::available() {
            result["tools"]
                .as_array_mut()
                .ok_or("Missing tools")?
                .extend(crate::agent_browser::definitions());
        } else if let Some(status) = result["status"].as_array_mut() {
            status.push(json!("No verified compatible machine-installed Chrome, Edge or Brave for agent browser snapshots. Use read_web_page if available; do not claim browser execution."));
        }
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
            file_scope,
            allowed_documents: Arc::new(Mutex::new(allowed_documents)),
            allowed_images,
            read_versions: Arc::new(Mutex::new(HashMap::new())),
            test_environment,
        },
    );
    Ok(result)
}
static TOOL_EXEC_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

fn register_scoped_artifact(session: &Session, result: &Result<Value, String>) {
    if session.file_scope.is_none() {
        return;
    }
    if let Ok(value) = result {
        if value["isError"] != true && value["error"].is_null() {
            if let Some(id) = value["artifact"]["id"].as_str() {
                if let Ok(mut items) = session.allowed_documents.lock() {
                    items.insert(id.to_owned());
                }
            }
        }
    }
}
fn restricted_tool_args(session: &Session, name: &str, args: Value) -> Result<Value, String> {
    if crate::test_environment::is_tool(name) || crate::agent_browser::is_tool(name) {
        return Ok(args);
    }
    let Some(scope) = &session.file_scope else {
        return Ok(args);
    };
    let allowed = |id: &str| {
        session
            .allowed_documents
            .lock()
            .is_ok_and(|items| items.contains(id))
    };
    if matches!(
        name,
        "read_word_document" | "edit_document" | "read_spreadsheet" | "edit_spreadsheet"
    ) {
        if let Some(id) = args["documentId"].as_str() {
            if args["path"].is_string() || !allowed(id) {
                return Err("Document not found.".into());
            }
            return Ok(args);
        }
    }
    if name == "place_saved_image" {
        if args["targetKind"] != "document"
            || !args["targetId"].as_str().is_some_and(allowed)
            || !args["imageId"]
                .as_str()
                .is_some_and(|id| session.allowed_images.iter().any(|value| value == id))
        {
            return Err("Material not found.".into());
        }
        return Ok(args);
    }
    scope.guard_args(name, args)
}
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
    let args = restricted_tool_args(&session, &name, args)?;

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
        if crate::agent_browser::is_tool(&name){let scope=session.test_environment.as_ref().ok_or("Browser unavailable.")?;let browser_policy=crate::agent_browser::policy(scope,&session.mode,&name,&args)?;if browser_policy["requiresApproval"]==true&&!approved{return Err("User approval required.".into());}let mut paths=browser_policy["paths"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();if approved{policy::ensure_approved_paths(&approved_paths,&mut paths,"The approved browser URL changed; review it again.")?;}return crate::agent_browser::execute(&app,scope,&name,&args,cancel.clone()).await;}
        if crate::test_environment::is_tool(&name){
            let scope=session.test_environment.clone().ok_or("Test environment unavailable.")?;
            let policy=crate::test_environment::policy(&scope,&session.mode,&name,&args)?;
            if policy["requiresApproval"]==true&&!approved{return Err("User approval required.".into());}
            let mut paths=policy["paths"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();
            if approved{policy::ensure_approved_paths(&approved_paths,&mut paths,"The approved source changed; review it again.")?;}
            let root=crate::storage::root(&app)?;
            if name=="test_env_fetch" {return Ok(crate::test_environment::fetch(&root,&scope,&args,cancel.clone()).await.unwrap_or_else(|message|json!({"isError":true,"executed":false,"error":{"message":message},"verification":{"status":"failed","kind":"preflight"}})));}
            if matches!(name.as_str(),"test_env_run"|"test_env_run_program") {
                #[cfg(windows)] {
                    let node=crate::platform::node_path(&process::runtime(&app)?);
                    let stopped=Arc::new(std::sync::atomic::AtomicBool::new(false));let signal=stopped.clone();
                    let mut task=tauri::async_runtime::spawn_blocking(move||crate::test_environment::run_script(&root,&scope,&args,&node,signal));
                    return tokio::select!{biased; _=cancel.notified()=>{stopped.store(true,std::sync::atomic::Ordering::Release);task.await.map_err(|e|e.to_string())?},result=&mut task=>result.map_err(|e|e.to_string())?};
                }
                #[cfg(not(windows))] {return Err("Isolated Windows execution unavailable. No unconfined fallback.".into());}
            }
            return tauri::async_runtime::spawn_blocking(move||crate::test_environment::execute(&root,&scope,&name,&args)).await.map_err(|e|e.to_string())?;
        }
        if let Some(scope)=&session.file_scope{
            if name=="list_directory"{return scope.list_directory(args["path"].as_str().unwrap_or("."));}
            if name=="search_files"{return scope.search_files(args["path"].as_str().unwrap_or("."),args["query"].as_str().unwrap_or(""));}
        }
        if name=="list_image_materials" {return crate::image_inference::materials::list(&app);}
        if name=="place_saved_image" {let result=crate::image_inference::materials::apply(&app,args.clone(),session.config.clone(),&request_id,cancel.clone()).await;register_scoped_artifact(&session,&result);return result;}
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
            test_environment_boundary(&app,&name,&policy)?;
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
        let input=json!({"action":"execute","config":session.config,"roots":session.roots,"name":name,"args":args,"mode":session.mode,"approved":approved,"approvedPaths":approved_paths,"documentDir":crate::documents::document_dir(&app)?,"imageDir":crate::image_inference::storage::media_root(&app)?,"libraryUploadDir":crate::storage::root(&app)?.join("library-uploads"),"checkpointDir":checkpoint_dir(&app)?,"requestId":request_id,"expectedVersions":expected_versions,"toolSchema":session.schemas.get(&name),"restrictedScope":session.file_scope.is_some(),"allowedImageIds":session.allowed_images});
        let result=if managed{state.development.request(&app,input,cancel).await}else{adapter(&app,input,cancel).await};
        register_scoped_artifact(&session,&result);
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
    let args = restricted_tool_args(&session, &name, args)?;
    if crate::agent_browser::is_tool(&name) {
        return crate::agent_browser::policy(
            session
                .test_environment
                .as_ref()
                .ok_or("Browser unavailable.")?,
            &session.mode,
            &name,
            &args,
        );
    }
    if crate::test_environment::is_tool(&name) {
        return crate::test_environment::policy(
            session
                .test_environment
                .as_ref()
                .ok_or("Test environment unavailable.")?,
            &session.mode,
            &name,
            &args,
        );
    }
    if session.file_scope.is_some() && matches!(name.as_str(), "list_directory" | "search_files") {
        return Ok(
            json!({"requiresApproval":session.mode=="confirm","reason":"Restricted project file listing","paths":[args["path"]],"outsidePaths":[],"unconfinedCommand":false}),
        );
    }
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
    test_environment_boundary(&app, &name, &policy)?;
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

// The test directory is never an ordinary agent project root or approved file path.
fn test_environment_boundary(
    app: &tauri::AppHandle,
    name: &str,
    policy: &Value,
) -> Result<(), String> {
    let root = crate::storage::root(app)?;
    let boundaries = [
        crate::test_environment::storage_boundary(&root),
        crate::agent_browser::storage_boundary(&root),
    ];
    let normalize = |path: &std::path::Path| {
        crate::fs_util::strip_windows_prefix(path)
            .to_string_lossy()
            .replace('\\', "/")
            .trim_end_matches('/')
            .to_lowercase()
    };
    for boundary in boundaries {
        let canonical = boundary.canonicalize().unwrap_or(boundary);
        let base = normalize(&canonical);
        for path in policy["paths"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            let candidate = normalize(std::path::Path::new(path));
            if candidate == base
                || candidate.starts_with(&(base.clone() + "/"))
                || (matches!(name, "search_files" | "code_search" | "delete_path")
                    && base.starts_with(&(candidate + "/")))
            {
                return Err(
                    "File or folder not found. Use dedicated test environment tools.".into(),
                );
            }
        }
    }
    Ok(())
}
pub(crate) fn allow_mcp(state: &ToolState, request_id: &str) -> Result<bool, String> {
    let sessions = state
        .sessions
        .lock()
        .map_err(|_| "Недоступно состояние инструментов")?;
    let session = sessions.get(request_id).ok_or("Задача не подготовлена")?;
    if session.file_scope.is_some() {
        return Err("Unconfined MCP is unavailable in a restricted scope.".into());
    }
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

#[cfg(test)]
mod restricted_scope_tests {
    use super::*;
    #[test]
    fn restricted_tool_scope_rejects_guessed_material_ids_and_unconfined_tools() {
        let session = Session {
            planning: false,
            roots: Vec::new(),
            mode: "auto".into(),
            config: AdapterConfig::default(),
            names: vec!["read_word_document".into(), "place_saved_image".into()],
            schemas: Default::default(),
            file_scope: Some(crate::agent_file_scope::AgentFileScope::new(&[], &[]).unwrap()),
            allowed_documents: Arc::new(Mutex::new(
                ["doc-allowed".to_owned()].into_iter().collect(),
            )),
            allowed_images: vec!["allowed/image.png".into()],
            read_versions: Default::default(),
            test_environment: None,
        };
        assert!(restricted_tool_args(
            &session,
            "read_word_document",
            json!({"documentId":"doc-allowed"})
        )
        .is_ok());
        assert!(restricted_tool_args(
            &session,
            "read_word_document",
            json!({"documentId":"doc-foreign"})
        )
        .is_err());
        assert!(restricted_tool_args(
            &session,
            "read_word_document",
            json!({"documentId":"doc-allowed","path":"outside"})
        )
        .is_err());
        assert!(restricted_tool_args(
            &session,
            "place_saved_image",
            json!({"targetKind":"document","targetId":"doc-allowed","imageId":"allowed/image.png"})
        )
        .is_ok());
        assert!(restricted_tool_args(
            &session,
            "place_saved_image",
            json!({"targetKind":"document","targetId":"doc-allowed","imageId":"foreign/image.png"})
        )
        .is_err());
        assert!(restricted_tool_args(
            &session,
            "place_saved_image",
            json!({"targetKind":"note","targetId":"doc-allowed","imageId":"allowed/image.png"})
        )
        .is_err());
        for name in [
            "run_command",
            "process_session",
            "code_intelligence",
            "code_search",
            "list_image_materials",
            "delete_path",
        ] {
            assert!(policy::ensure_tool(&session, name).is_err());
        }
        register_scoped_artifact(&session, &Ok(json!({"artifact":{"id":"new-doc"}})));
        assert!(restricted_tool_args(
            &session,
            "read_word_document",
            json!({"documentId":"new-doc"})
        )
        .is_ok());
        register_scoped_artifact(
            &session,
            &Ok(json!({"isError":true,"artifact":{"id":"unverified-doc"}})),
        );
        assert!(restricted_tool_args(
            &session,
            "read_word_document",
            json!({"documentId":"unverified-doc"})
        )
        .is_err());
    }
}
