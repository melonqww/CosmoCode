use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{Manager, State};
use tokio::sync::Notify;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalMcp {
    #[serde(default)]
    pub catalog_id: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: Option<String>,
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub allowed_tools: Vec<String>,
}
#[derive(Default)]
pub struct McpState {
    active: Mutex<HashMap<String, Arc<Notify>>>,
    workers: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Option<crate::mcp_worker::McpWorker>>>>>,
}
fn database(app: &tauri::AppHandle) -> Result<rusqlite::Connection, String> {
    let root = crate::storage::root(app)?;
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let db = rusqlite::Connection::open(crate::storage::database(app, "mcp.sqlite3")?)
        .map_err(|e| e.to_string())?;
    db.busy_timeout(std::time::Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY, config TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS catalogs(id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE, data TEXT NOT NULL);
    PRAGMA foreign_keys=ON;").map_err(|e|e.to_string())?;
    Ok(db)
}
fn validate(config: &LocalMcp) -> Result<(), String> {
    if config.id.is_empty()
        || config.id.len() > 80
        || !config
            .id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Некорректный ID MCP".into());
    }
    if config.name.trim().is_empty()
        || config.name.len() > 240
        || config.description.len() > 2000
        || config.args.len() > 128
        || config
            .args
            .iter()
            .any(|a| a.len() > 4096 || a.contains('\0'))
        || config.allowed_tools.len() > 256
        || config
            .allowed_tools
            .iter()
            .any(|s| s.is_empty() || s.len() > 128)
    {
        return Err("Некорректная конфигурация MCP".into());
    }
    if !Path::new(&config.command).is_absolute() || !Path::new(&config.command).is_file() {
        return Err("Укажите полный путь к локальной программе MCP".into());
    }
    if let Some(cwd) = &config.cwd {
        if !Path::new(cwd).is_absolute() || !Path::new(cwd).is_dir() {
            return Err("Рабочая папка MCP не найдена".into());
        }
    }
    Ok(())
}
fn load(app: &tauri::AppHandle, id: &str) -> Result<LocalMcp, String> {
    let db = database(app)?;
    let text: String = db
        .query_row("SELECT config FROM connections WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .map_err(|_| "Подключение MCP не найдено")?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}
#[tauri::command]
pub fn mcp_list(app: tauri::AppHandle) -> Result<Value, String> {
    let db = database(&app)?;
    let mut stmt=db.prepare("SELECT c.config,k.data FROM connections c LEFT JOIN catalogs k ON k.id=c.id ORDER BY c.id").map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .map_err(|e| e.to_string())?;
    let mut results = Vec::new();
    for row in rows {
        let (config, catalog) = row.map_err(|e| e.to_string())?;
        let config: Value = serde_json::from_str(&config).map_err(|e| e.to_string())?;
        let needs_install = config["catalogId"].is_string()
            && config["command"]
                .as_str()
                .is_none_or(|s| !Path::new(s).is_file());
        results.push(json!({"config":config,"catalog":catalog.and_then(|v|serde_json::from_str::<Value>(&v).ok()),"needsInstall":needs_install}));
    }
    Ok(json!({"version":1,"connections":results}))
}
#[tauri::command]
pub fn mcp_save(
    app: tauri::AppHandle,
    state: State<McpState>,
    config: LocalMcp,
    catalog: Option<Value>,
) -> Result<(), String> {
    save_connection(app, &state, config, catalog, false)
}
fn save_connection(
    app: tauri::AppHandle,
    state: &McpState,
    config: LocalMcp,
    catalog: Option<Value>,
    installing: bool,
) -> Result<(), String> {
    validate(&config)?;
    if let Some(catalog) = &catalog {
        let tools = catalog["tools"]
            .as_array()
            .ok_or("Некорректный каталог MCP")?;
        if tools.len() > 256
            || catalog.to_string().len() > 1024 * 1024
            || !tools.iter().all(|tool| {
                tool["name"]
                    .as_str()
                    .is_some_and(|name| !name.is_empty() && name.len() <= 128)
                    && tool["inputSchema"].is_object()
            })
        {
            return Err("Некорректный каталог MCP".into());
        }
    }
    let active = state.active.lock().map_err(|_| "Ошибка менеджера MCP")?;
    if active.contains_key(&config.id)
        || (!installing && active.keys().any(|key| key.starts_with("install-")))
    {
        return Err("Дождитесь завершения операции MCP перед изменением подключения".into());
    }
    let changed = load(&app, &config.id)
        .map(|old| {
            old.command != config.command || old.args != config.args || old.cwd != config.cwd
        })
        .unwrap_or(true);
    let mut db = database(&app)?;
    let tx = db.transaction().map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO connections(id,config) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET config=excluded.config",rusqlite::params![config.id,serde_json::to_string(&config).map_err(|e|e.to_string())?]).map_err(|e|e.to_string())?;
    if changed {
        tx.execute("DELETE FROM catalogs WHERE id=?1", [&config.id])
            .map_err(|e| e.to_string())?;
    }
    if let Some(catalog) = catalog {
        tx.execute("INSERT INTO catalogs(id,data) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",rusqlite::params![config.id,catalog.to_string()]).map_err(|e|e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    state
        .workers
        .lock()
        .map_err(|_| "Ошибка соединений MCP")?
        .remove(&config.id);
    Ok(())
}
#[tauri::command]
pub fn mcp_remove(app: tauri::AppHandle, state: State<McpState>, id: String) -> Result<(), String> {
    let active = state.active.lock().map_err(|_| "Ошибка менеджера MCP")?;
    if active.contains_key(&id) || active.keys().any(|key| key.starts_with("install-")) {
        return Err("Остановите MCP перед удалением".into());
    }
    database(&app)?
        .execute("DELETE FROM connections WHERE id=?1", [&id])
        .map_err(|e| e.to_string())?;
    state
        .workers
        .lock()
        .map_err(|_| "Ошибка соединений MCP")?
        .remove(&id);
    Ok(())
}
struct Running<'a> {
    state: &'a McpState,
    id: String,
}
impl Drop for Running<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.state.active.lock() {
            map.remove(&self.id);
        }
    }
}
async fn request(
    app: &tauri::AppHandle,
    state: &McpState,
    id: &str,
    operation: &str,
    name: Option<String>,
    args: Value,
    on_event: Option<tauri::ipc::Channel<Value>>,
) -> Result<Value, String> {
    if app
        .state::<crate::lifecycle::ShutdownState>()
        .0
        .load(std::sync::atomic::Ordering::SeqCst)
    {
        return Err("Приложение завершает работу".into());
    }
    let config;
    let cancel = Arc::new(Notify::new());
    {
        let mut active = state.active.lock().map_err(|_| "Ошибка менеджера MCP")?;
        if active.contains_key(id) || active.keys().any(|key| key.starts_with("install-")) {
            return Err(
                "Этот MCP занят или обновляется. Повторите после завершения операции".into(),
            );
        }
        config = load(app, id)?;
        validate(&config)?;
        if !config.enabled {
            return Err("MCP выключен".into());
        }
        if operation == "call"
            && !name
                .as_ref()
                .is_some_and(|n| config.allowed_tools.contains(n))
        {
            return Err("Инструмент MCP не разрешён в настройках подключения".into());
        }
        active.insert(id.into(), cancel.clone());
    }
    let _running = Running {
        state,
        id: id.into(),
    };
    let result=managed_request(app,state,id,json!({"action":"mcp_local","operation":operation,"server":server_value(app,&config)?,"name":name,"args":args,"config":{}}),cancel,on_event).await?;
    if operation == "list" {
        database(app)?.execute("INSERT INTO catalogs(id,data) VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",rusqlite::params![id,result.to_string()]).map_err(|e|e.to_string())?;
    }
    Ok(result)
}
#[tauri::command]
pub async fn mcp_inspect(
    app: tauri::AppHandle,
    state: State<'_, McpState>,
    id: String,
) -> Result<Value, String> {
    request(&app, &state, &id, "list", None, json!({}), None).await
}
#[tauri::command]
pub async fn mcp_call(
    app: tauri::AppHandle,
    state: State<'_, McpState>,
    id: String,
    name: String,
    args: Value,
) -> Result<Value, String> {
    if !args.is_object() || args.to_string().len() > 256 * 1024 {
        return Err("Некорректные аргументы MCP".into());
    }
    request(&app, &state, &id, "call", Some(name), args, None).await
}
#[tauri::command]
pub fn mcp_stop(state: State<McpState>, id: Option<String>) -> Result<(), String> {
    let active = state.active.lock().map_err(|_| "Ошибка менеджера MCP")?;
    for (key, cancel) in active.iter() {
        if id.as_ref().is_none_or(|id| id == key) {
            cancel.notify_one();
        }
    }
    let mut workers = state.workers.lock().map_err(|_| "Ошибка соединений MCP")?;
    if let Some(id) = id {
        workers.remove(&id);
    } else {
        workers.clear();
    }
    Ok(())
}

#[tauri::command]
pub fn mcp_runtime(app: tauri::AppHandle) -> Result<Value, String> {
    let root = crate::tools::runtime(&app)?;
    Ok(
        json!({"node":crate::platform::node_path(&root).to_string_lossy(),"filesystem":root.join("filesystem.mjs").to_string_lossy()}),
    )
}
#[tauri::command]
pub async fn mcp_probe(
    app: tauri::AppHandle,
    state: State<'_, McpState>,
    mut config: LocalMcp,
) -> Result<Value, String> {
    validate(&config)?;
    config.enabled = true;
    let cancel = Arc::new(Notify::new());
    {
        let mut active = state.active.lock().map_err(|_| "Ошибка менеджера MCP")?;
        if active.contains_key(&config.id) || active.keys().any(|key| key.starts_with("install-")) {
            return Err("Этот MCP занят или обновляется".into());
        }
        state
            .workers
            .lock()
            .map_err(|_| "Ошибка соединений MCP")?
            .remove(&config.id);
        active.insert(config.id.clone(), cancel.clone());
    }
    let _running = Running {
        state: &state,
        id: config.id.clone(),
    };
    crate::tools::adapter(&app,json!({"action":"mcp_local","operation":"list","verifyConnection":true,"server":server_value(&app,&config)?,"config":{}}),cancel).await
}
#[tauri::command]
// Preserve the established IPC/runtime argument contract; callers are regression-tested.
#[allow(clippy::too_many_arguments)]
pub async fn mcp_agent_call(
    app: tauri::AppHandle,
    state: State<'_, McpState>,
    tools: State<'_, crate::tools::ToolState>,
    inference: State<'_, crate::inference::InferenceState>,
    request_id: String,
    id: String,
    name: String,
    args: Value,
    approved: bool,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    let requires_approval = crate::tools::allow_mcp(&tools, &request_id)?;
    if requires_approval && !approved {
        return Err("Для стороннего MCP требуется подтверждение действия".into());
    }
    if !args.is_object() || args.to_string().len() > 256 * 1024 {
        return Err("Некорректные аргументы MCP".into());
    }
    let cancel = Arc::new(Notify::new());
    {
        let mut active = inference.0.lock().map_err(|_| "Ошибка состояния задачи")?;
        if active.contains_key(&request_id) {
            return Err("Задача уже выполняет операцию".into());
        }
        active.insert(request_id.clone(), cancel.clone());
    }
    let result = tokio::select! {
        _=cancel.notified()=>Err("Генерация остановлена".into()),
        result=request(&app,&state,&id,"call",Some(name),args,Some(on_event))=>result
    };
    inference
        .0
        .lock()
        .map_err(|_| "Ошибка состояния задачи")?
        .remove(&request_id);
    result
}

#[tauri::command]
pub fn mcp_agent_policy(
    tools: State<crate::tools::ToolState>,
    request_id: String,
) -> Result<Value, String> {
    Ok(json!({"requiresApproval":crate::tools::allow_mcp(&tools,&request_id)?}))
}

#[tauri::command]
pub fn mcp_index(app: tauri::AppHandle) -> Result<Value, String> {
    let data = mcp_list(app)?;
    let connections = data["connections"].as_array().ok_or("Нет каталога MCP")?;
    let mut entries = Vec::new();
    for connection in connections {
        let config: LocalMcp =
            serde_json::from_value(connection["config"].clone()).map_err(|e| e.to_string())?;
        if !config.enabled {
            continue;
        }
        if let Some(tools) = connection["catalog"]["tools"].as_array() {
            for tool in tools {
                if let Some(name) = tool["name"].as_str() {
                    if config.allowed_tools.iter().any(|allowed| allowed == name) {
                        entries.push(json!({"serverId":config.id,"serverName":config.name,"serverDescription":config.description,"name":name,"description":tool["description"].as_str().unwrap_or("")}));
                    }
                }
            }
        }
    }
    Ok(json!(entries))
}
#[tauri::command]
pub fn mcp_catalog(app: tauri::AppHandle, id: String) -> Result<Value, String> {
    let config = load(&app, &id)?;
    if !config.enabled {
        return Err("MCP выключен".into());
    }
    let text: String = database(&app)?
        .query_row("SELECT data FROM catalogs WHERE id=?1", [id], |r| r.get(0))
        .map_err(|_| "Сначала проверьте подключение MCP")?;
    let mut data: Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    if let Some(tools) = data["tools"].as_array_mut() {
        tools.retain(|tool| {
            tool["name"]
                .as_str()
                .is_some_and(|name| config.allowed_tools.iter().any(|allowed| allowed == name))
        });
    }
    Ok(data)
}

struct WorkerLease<'a> {
    state: &'a McpState,
    id: String,
    keep: bool,
}
impl Drop for WorkerLease<'_> {
    fn drop(&mut self) {
        if !self.keep {
            if let Ok(mut workers) = self.state.workers.lock() {
                workers.remove(&self.id);
            }
        }
    }
}
async fn managed_request(
    app: &tauri::AppHandle,
    state: &McpState,
    id: &str,
    input: Value,
    cancel: Arc<Notify>,
    on_event: Option<tauri::ipc::Channel<Value>>,
) -> Result<Value, String> {
    let worker = {
        let mut workers = state.workers.lock().map_err(|_| "Ошибка соединений MCP")?;
        workers
            .entry(id.into())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(None)))
            .clone()
    };
    let mut lease = WorkerLease {
        state,
        id: id.into(),
        keep: false,
    };
    let mut slot = worker.lock().await;
    let ended = match slot.as_mut() {
        Some(worker) => worker.ended()?,
        None => true,
    };
    if ended {
        *slot = None;
        *slot = Some(crate::mcp_worker::McpWorker::start(app)?);
    }
    let result = tokio::select! {
        _=cancel.notified()=>Err("Работа MCP остановлена".into()),
        result=tokio::time::timeout(std::time::Duration::from_secs(if input["server"]["catalogId"]=="qdrant" {900}else{45}),slot.as_mut().ok_or("Нет соединения MCP")?.request(input,|event|{if let Some(channel)=&on_event{let _=channel.send(event);}}))=>result.map_err(|_|"Превышено время ожидания MCP; состояние действия нужно проверить перед повтором".to_string())?
    };
    if result.is_ok() {
        lease.keep = true;
    } else {
        *slot = None;
    }
    result
}
fn reviewed(id: &str) -> Result<Value, String> {
    let mut entries: Vec<Value> =
        serde_json::from_str(include_str!("../../tools/mcp-catalog.json"))
            .map_err(|e| e.to_string())?;
    let retired: Value = serde_json::from_str(include_str!("../../tools/retired-catalog.json"))
        .map_err(|e| e.to_string())?;
    entries.extend(
        retired["mcps"]
            .as_array()
            .ok_or("Некорректный архив MCP")?
            .iter()
            .cloned(),
    );
    entries
        .into_iter()
        .find(|row| row["id"] == id)
        .ok_or("MCP отсутствует в каталоге".into())
}
fn server_value(app: &tauri::AppHandle, config: &LocalMcp) -> Result<Value, String> {
    let mut value = serde_json::to_value(config).map_err(|e| e.to_string())?;
    let root = crate::storage::resolved_root(app)?.join("mcp");
    let mut env = serde_json::Map::new();
    env.insert("PYTHONUTF8".into(), json!("1"));
    if let Some(id) = &config.catalog_id {
        reviewed(id)?;
        for (key, relative) in [
            ("PLAYWRIGHT_BROWSERS_PATH", "runtimes/browsers"),
            ("HF_HOME", "cache/huggingface"),
            ("FASTEMBED_CACHE_PATH", "cache/fastembed"),
        ] {
            env.insert(key.into(), json!(root.join(relative).to_string_lossy()));
        }
        if id == "memory" {
            env.insert(
                "MEMORY_FILE_PATH".into(),
                json!(root.join("data/memory.jsonl").to_string_lossy()),
            );
        }
        if id == "blender" {
            for (key, value) in [
                ("BLENDER_HOST", "127.0.0.1"),
                ("BLENDER_PORT", "9876"),
                ("DISABLE_TELEMETRY", "true"),
                ("BLENDER_MCP_SAFE_MODE", "1"),
            ] {
                env.insert(key.into(), json!(value));
            }
        }
        if id == "qdrant" {
            env.insert(
                "QDRANT_LOCAL_PATH".into(),
                json!(root.join("data/qdrant").to_string_lossy()),
            );
            env.insert("COLLECTION_NAME".into(), json!("cosmocode"));
        }
        let secret_path = crate::storage::config(app, &format!("mcp-{id}.dpapi"))?;
        if secret_path.exists() {
            let bytes = std::fs::read(secret_path).map_err(|e| e.to_string())?;
            if bytes.len() > 32768 {
                return Err("Повреждено хранилище ключей MCP".into());
            }
            let secret = String::from_utf8(crate::search_settings::protect(&bytes, true)?)
                .map_err(|e| e.to_string())?;
            env.insert(
                if id == "github" {
                    "GITHUB_PERSONAL_ACCESS_TOKEN"
                } else {
                    "CONTEXT7_API_KEY"
                }
                .into(),
                json!(secret),
            );
        } else if id == "github" {
            return Err("Сохраните личный GitHub-токен перед подключением".into());
        }
    }
    value["env"] = Value::Object(env);
    Ok(value)
}
#[tauri::command]
pub fn mcp_set_secret(app: tauri::AppHandle, id: String, secret: String) -> Result<(), String> {
    if !["github", "context7"].contains(&id.as_str()) {
        return Err("Для этого MCP ключ не требуется".into());
    }
    if secret.len() > 16000 || secret.contains('\0') {
        return Err("Некорректный ключ MCP".into());
    }
    let target = crate::storage::config(&app, &format!("mcp-{id}.dpapi"))?;
    if secret.trim().is_empty() {
        if target.exists() {
            std::fs::remove_file(target).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let bytes = crate::search_settings::protect(secret.trim().as_bytes(), false)?;
    let temp = target.with_extension("dpapi.pending");
    std::fs::write(&temp, bytes).map_err(|e| e.to_string())?;
    // SQLite backup/migration also preserves this managed config directory.
    if target.exists() {
        std::fs::remove_file(&target).map_err(|e| e.to_string())?;
    }
    std::fs::rename(temp, target).map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn mcp_install_package(
    app: tauri::AppHandle,
    state: State<'_, McpState>,
    id: String,
    #[allow(unused)] update: Option<bool>,
    on_event: tauri::ipc::Channel<Value>,
) -> Result<Value, String> {
    let entry = reviewed(&id)?;
    let cancel = Arc::new(Notify::new());
    {
        let mut active = state.active.lock().map_err(|_| "Ошибка менеджера MCP")?;
        if !active.is_empty() {
            return Err("Дождитесь завершения текущей операции MCP".into());
        }
        active.insert(format!("install-{id}"), cancel.clone());
    }
    let _running = Running {
        state: &state,
        id: format!("install-{id}"),
    };
    let root = crate::storage::resolved_root(&app)?.join("mcp");
    std::fs::create_dir_all(root.join("data")).map_err(|e| e.to_string())?;
    let package=crate::tools::adapter_progress(&app,json!({"action":"mcp_package_install","id":id,"update":update.unwrap_or(false),"root":root,"config":{}}),cancel.clone(),|mut event|{if event["phase"]=="done"{event["phase"]=json!("verifying");event["downloadedBytes"]=json!(0);event["totalBytes"]=json!(0);}let _=on_event.send(event);}).await?;
    let mut config = LocalMcp {
        id: format!("catalog-{id}"),
        catalog_id: Some(id.clone()),
        version: package["version"].as_str().map(str::to_owned),
        name: entry["name"].as_str().unwrap_or("").into(),
        description: entry["description"].as_str().unwrap_or("").into(),
        command: package["command"]
            .as_str()
            .ok_or("Нет программы MCP")?
            .into(),
        args: serde_json::from_value(package["args"].clone()).map_err(|e| e.to_string())?,
        cwd: None,
        enabled: false,
        allowed_tools: vec![],
    };
    validate(&config)?;
    let mut found = None;
    if let Ok(previous) = load(&app, &config.id) {
        if previous.command == config.command
            && previous.args.first() == config.args.first()
            && previous.version == config.version
        {
            return serde_json::to_value(previous).map_err(|e| e.to_string());
        }
        config.cwd = previous.cwd.clone();
        config.enabled = previous.enabled;
        config.allowed_tools = previous.allowed_tools.clone();
        if id == "filesystem" {
            config.args.extend(previous.args.iter().skip(1).cloned());
        } else if id == "git" {
            config.args = previous.args.clone();
        }
        if previous.enabled || !previous.allowed_tools.is_empty() {
            state
                .workers
                .lock()
                .map_err(|_| "Ошибка соединений MCP")?
                .remove(&config.id);
            let tools=crate::tools::adapter(&app,json!({"action":"mcp_local","operation":"list","verifyConnection":true,"server":server_value(&app,&config)?,"config":{}}),cancel).await?;
            let names = tools["tools"]
                .as_array()
                .ok_or("Нет инструментов обновлённого MCP")?;
            config
                .allowed_tools
                .retain(|name| names.iter().any(|t| t["name"] == name.as_str()));
            if config.allowed_tools.is_empty() {
                config.enabled = false;
            }
            found = Some(tools);
        }
    }
    // Publication is last; a failed handshake leaves the old SQLite configuration intact.
    save_connection(app.clone(), &state, config.clone(), found, true)?;
    let _ = on_event.send(json!({"phase":"done","downloadedBytes":1,"totalBytes":1}));
    load(&app, &config.id)
        .and_then(|config| serde_json::to_value(config).map_err(|e| e.to_string()))
}
#[tauri::command]
pub async fn mcp_uninstall_package(
    app: tauri::AppHandle,
    state: State<'_, McpState>,
    id: String,
) -> Result<(), String> {
    reviewed(&id)?;
    let connection_id = format!("catalog-{id}");
    mcp_stop(state.clone(), Some(connection_id.clone()))?;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let still_stopping = {
            let active = state.active.lock().map_err(|_| "Ошибка менеджера MCP")?;
            active.contains_key(&connection_id)
        };
        if !still_stopping || tokio::time::Instant::now() >= deadline {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    {
        let active = state.active.lock().map_err(|_| "Ошибка менеджера MCP")?;
        if !active.is_empty() {
            return Err("Дождитесь завершения текущей операции MCP".into());
        }
    }
    mcp_remove(app.clone(), state.clone(), connection_id)?;
    crate::tools::adapter(&app,json!({"action":"mcp_package_remove","id":id,"root":crate::storage::resolved_root(&app)?.join("mcp"),"config":{}}),Arc::new(Notify::new())).await?;
    if ["github", "context7"].contains(&id.as_str()) {
        mcp_set_secret(app, id, String::new())?;
    }
    Ok(())
}
#[tauri::command]
pub fn mcp_open_blender_addon(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let config = load(&app, "catalog-blender")?;
    let package = Path::new(&config.command)
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .ok_or("Нет папки MCP")?;
    let folder = package
        .join("blender-addon")
        .canonicalize()
        .map_err(|_| "Переустановите Blender MCP, чтобы скачать дополнение")?;
    let managed = crate::storage::resolved_root(&app)?
        .join("mcp/packages/blender")
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !folder.starts_with(managed) || !folder.join("addon.py").is_file() {
        return Err("Некорректная папка дополнения Blender".into());
    }
    let folder = crate::fs_util::strip_windows_prefix(&folder)
        .to_string_lossy()
        .into_owned();
    app.opener()
        .open_path(folder, None::<&str>)
        .map_err(|e| e.to_string())
}
