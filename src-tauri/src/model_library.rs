//! Downloaded model files are stored independently of execution engines.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{Emitter, Manager};
use tokio::sync::Notify;

const PENDING_MANIFEST: &str = "download.json";

#[derive(Default)]
pub struct LibraryDownloads(Mutex<HashMap<String, Arc<DownloadControl>>>);

#[derive(Default)]
struct DownloadControl {
    stop: Notify,
    paused: AtomicBool,
}
impl DownloadControl {
    async fn notified(&self) {
        self.stop.notified().await;
    }
    fn stopped_error(&self) -> String {
        if self.paused.load(Ordering::SeqCst) {
            "download_paused"
        } else {
            "download_cancelled"
        }
        .into()
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelFile {
    path: String,
    bytes: u64,
    sha256: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    repo: String,
    revision: String,
    task: String,
    family: String,
    billions: f64,
    files: Vec<ModelFile>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledModel {
    id: String,
    repo: String,
    revision: String,
    task: String,
    #[serde(default)]
    family: String,
    #[serde(default)]
    billions: f64,
    bytes: u64,
    installed_at: u64,
    files: Vec<ModelFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alias: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingManifest {
    id: String,
    repo: String,
    revision: String,
    task: String,
    #[serde(default)]
    family: String,
    #[serde(default)]
    billions: f64,
    total_bytes: u64,
    started_at: u64,
    files: Vec<ModelFile>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingLibraryDownload {
    pub id: String,
    pub repo: String,
    pub revision: String,
    pub task: String,
    pub family: String,
    pub billions: f64,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub started_at: u64,
    pub files: Vec<ModelFile>,
}

fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(crate::storage::root(app)?.join("models"))
}

fn repository_cache() -> &'static Mutex<HashMap<String, (std::time::Instant, Repository)>> {
    static CACHE: std::sync::OnceLock<Mutex<HashMap<String, (std::time::Instant, Repository)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 96 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

fn valid_file(path: &str) -> bool {
    !path.is_empty()
        && path.len() < 500
        && !path.contains('\\')
        && !path.contains(':')
        && path.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && !part.ends_with(['.', ' '])
                && !part
                    .chars()
                    .any(|c| c.is_control() || "<>\"|?*".contains(c))
                && !matches!(
                    part.split('.')
                        .next()
                        .unwrap_or("")
                        .to_ascii_uppercase()
                        .as_str(),
                    "CON"
                        | "PRN"
                        | "AUX"
                        | "NUL"
                        | "COM1"
                        | "COM2"
                        | "COM3"
                        | "COM4"
                        | "COM5"
                        | "COM6"
                        | "COM7"
                        | "COM8"
                        | "COM9"
                        | "LPT1"
                        | "LPT2"
                        | "LPT3"
                        | "LPT4"
                        | "LPT5"
                        | "LPT6"
                        | "LPT7"
                        | "LPT8"
                        | "LPT9"
                )
        })
}

fn resolve_url(repo: &str, revision: &str, file: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse("https://huggingface.co").unwrap();
    url.path_segments_mut()
        .map_err(|_| "Invalid model URL")?
        .extend(repo.split('/'))
        .push("resolve")
        .push(revision)
        .extend(file.split('/'));
    Ok(url)
}

fn partial_path(path: &Path) -> Result<PathBuf, String> {
    Ok(path.with_file_name(format!(
        "{}.part",
        path.file_name()
            .ok_or("Некорректный путь")?
            .to_string_lossy()
    )))
}

fn file_sha256(path: &Path) -> Result<String, String> {
    crate::fs_util::file_sha256(path)
}

async fn is_file_complete_async(
    path: PathBuf,
    expected_bytes: u64,
    expected_sha: Option<String>,
) -> bool {
    let Ok(meta) = fs::metadata(&path) else {
        return false;
    };
    if !meta.is_file() || meta.len() != expected_bytes {
        return false;
    }
    if let Some(sha) = expected_sha {
        return crate::fs_util::file_sha256_async(path)
            .await
            .is_ok_and(|actual| actual.eq_ignore_ascii_case(&sha));
    }
    true
}

#[cfg(test)]
fn is_file_complete(path: &Path, expected: &ModelFile) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() != expected.bytes {
        return false;
    }
    if let Some(sha) = expected.sha256.as_ref() {
        return file_sha256(path).is_ok_and(|actual| actual.eq_ignore_ascii_case(sha));
    }
    true
}

fn measure_pending_bytes(folder: &Path, files: &[ModelFile]) -> u64 {
    let mut sum = 0u64;
    for entry in files {
        let path = folder.join(&entry.path);
        if let Ok(meta) = fs::metadata(&path) {
            if meta.is_file() && meta.len() == entry.bytes {
                sum = sum.saturating_add(entry.bytes);
                continue;
            }
        }
        if let Ok(part) = partial_path(&path) {
            if let Ok(meta) = fs::metadata(&part) {
                if meta.is_file() {
                    sum = sum.saturating_add(meta.len().min(entry.bytes));
                }
            }
        }
    }
    sum
}

#[tauri::command]
pub async fn model_repository_files(repo: String) -> Result<Repository, String> {
    if !crate::hugging_face::valid_repo(&repo) {
        return Err("Некорректный репозиторий".into());
    }
    if let Ok(cache) = repository_cache().lock() {
        if let Some((at, source)) = cache.get(&repo) {
            if at.elapsed() < Duration::from_secs(120) {
                return Ok(source.clone());
            }
        }
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(40))
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = client
        .get(format!(
            "https://huggingface.co/api/models/{repo}?blobs=true"
        ))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > 8_000_000 {
            return Err("Слишком большой список файлов".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let data: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if data["gated"] != false && !data["gated"].is_null() {
        return Err("Для скачивания модели требуется доступ Hugging Face".into());
    }
    let revision = data["sha"]
        .as_str()
        .filter(|s| s.len() == 40 && s.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or("Нет версии репозитория")?
        .to_string();
    let files = data["siblings"]
        .as_array()
        .ok_or("Нет списка файлов")?
        .iter()
        .filter_map(|file| {
            let path = file["rfilename"].as_str()?;
            let bytes = file["size"].as_u64()?;
            if !valid_file(path) || path == "installed.json" || path == PENDING_MANIFEST {
                return None;
            }
            Some(ModelFile {
                path: path.into(),
                bytes,
                sha256: file["lfs"]["sha256"].as_str().map(str::to_owned),
            })
        })
        .collect();
    let normalized = crate::hugging_face::normalize(&data);
    let source = Repository {
        repo,
        revision,
        task: data["pipeline_tag"].as_str().unwrap_or("").into(),
        family: normalized
            .as_ref()
            .map(|model| model.family.clone())
            .unwrap_or_else(|| "Другие".into()),
        billions: normalized.map(|model| model.billions).unwrap_or(0.0),
        files,
    };
    if let Ok(mut cache) = repository_cache().lock() {
        if cache.len() >= 8 {
            if let Some(oldest) = cache
                .iter()
                .max_by_key(|(_, value)| value.0.elapsed())
                .map(|(key, _)| key.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(
            source.repo.clone(),
            (std::time::Instant::now(), source.clone()),
        );
    }
    Ok(source)
}

struct Job {
    app: tauri::AppHandle,
    id: String,
}
impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut jobs) = self.app.state::<LibraryDownloads>().0.lock() {
            jobs.remove(&self.id);
        }
    }
}

#[tauri::command]
pub fn cancel_library_download(
    app: tauri::AppHandle,
    id: String,
    pause: Option<bool>,
) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("Некорректный идентификатор загрузки".into());
    }
    let pause = pause.unwrap_or(false);
    let state = app.state::<LibraryDownloads>();
    let jobs = state.0.lock().map_err(|_| "Менеджер загрузок занят")?;
    if let Some(cancel) = jobs.get(&id) {
        if pause && !root(&app)?.join(&id).join(PENDING_MANIFEST).is_file() {
            return Err("Подождите окончания подготовки загрузки".into());
        }
        cancel.paused.store(pause, Ordering::SeqCst);
        cancel.stop.notify_one();
    }
    Ok(())
}

async fn execute_download(
    app: tauri::AppHandle,
    base: PathBuf,
    folder: PathBuf,
    manifest: PendingManifest,
    cancel: Arc<DownloadControl>,
) -> Result<(), String> {
    let id = manifest.id.clone();
    let total = manifest.total_bytes;
    let download = async {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(90))
            .build()
            .map_err(|e| e.to_string())?;
        let mut completed = 0u64;
        let mut last = std::time::Instant::now() - Duration::from_secs(1);
        for entry in &manifest.files {
            let path = folder.join(&entry.path);
            fs::create_dir_all(path.parent().ok_or("Некорректный путь")?)
                .map_err(|e| e.to_string())?;
            if is_file_complete_async(path.clone(), entry.bytes, entry.sha256.clone()).await {
                completed = completed.saturating_add(entry.bytes);
                let _ = app.emit(
                    "model-library-progress",
                    serde_json::json!({
                        "id": id,
                        "downloadedBytes": completed,
                        "totalBytes": total,
                        "file": entry.path,
                    }),
                );
                continue;
            }
            fetch_file(
                &client,
                resolve_url(&manifest.repo, &manifest.revision, &entry.path)?,
                &path,
                entry,
                |count| {
                    if last.elapsed() > Duration::from_millis(150) {
                        let _ = app.emit(
                            "model-library-progress",
                            serde_json::json!({
                                "id": id,
                                "downloadedBytes": completed + count,
                                "totalBytes": total,
                                "file": entry.path,
                            }),
                        );
                        last = std::time::Instant::now();
                    }
                },
            )
            .await?;
            completed = completed.saturating_add(entry.bytes);
        }
        let installed = InstalledModel {
            id: manifest.id.clone(),
            repo: manifest.repo.clone(),
            revision: manifest.revision.clone(),
            task: manifest.task.clone(),
            family: manifest.family.clone(),
            billions: manifest.billions,
            bytes: total,
            files: manifest.files.clone(),
            installed_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            alias: None,
        };
        fs::write(
            folder.join("installed.json"),
            serde_json::to_vec(&installed).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let _ = fs::remove_file(folder.join(PENDING_MANIFEST));
        Ok(())
    };
    let result = tokio::select! {
        _ = cancel.notified() => Err(cancel.stopped_error()),
        value = download => value,
    };
    settle_download(&base, &folder, result)
}

fn settle_download(base: &Path, folder: &Path, result: Result<(), String>) -> Result<(), String> {
    // A stop arriving just as installation commits must not delete a finished model.
    if result
        .as_ref()
        .is_err_and(|error| error == "download_cancelled" || error == "download_paused")
        && folder.join("installed.json").is_file()
    {
        return Ok(());
    }
    // Pause/network errors preserve the manifest and partial files for Range resume.
    if result
        .as_ref()
        .is_err_and(|error| error == "download_cancelled")
        && fs::canonicalize(folder).is_ok_and(|path| path.parent() == Some(base))
    {
        fs::remove_dir_all(folder).map_err(|error| error.to_string())?;
    }
    result
}

#[tauri::command]
pub async fn download_model_repository(
    app: tauri::AppHandle,
    id: String,
    repo: String,
    revision: String,
    paths: Vec<String>,
) -> Result<(), String> {
    if !valid_id(&id) || paths.is_empty() || paths.len() > 500 {
        return Err("Некорректный запрос загрузки".into());
    }
    let cancel = Arc::new(DownloadControl::default());
    {
        let state = app.state::<LibraryDownloads>();
        let mut jobs = state.0.lock().map_err(|_| "Менеджер загрузок занят")?;
        if jobs.len() >= 2 || jobs.contains_key(&id) {
            return Err("Дождитесь завершения текущей загрузки".into());
        }
        jobs.insert(id.clone(), cancel.clone());
    }
    let _job = Job {
        app: app.clone(),
        id: id.clone(),
    };
    let source = tokio::select! {
        _ = cancel.notified() => return Err(cancel.stopped_error()),
        value = model_repository_files(repo.clone()) => value?,
    };
    if source.revision != revision {
        return Err("Модель обновилась. Откройте список файлов заново".into());
    }
    let mut selected = Vec::new();
    for path in paths {
        let file = source
            .files
            .iter()
            .find(|file| file.path == path)
            .ok_or("Файл отсутствует в модели")?;
        if !selected.iter().any(|old: &ModelFile| old.path == path) {
            selected.push(file.clone());
        }
    }
    let total = selected
        .iter()
        .try_fold(0u64, |sum, file| sum.checked_add(file.bytes))
        .ok_or("Слишком большой размер")?;
    let base = root(&app)?;
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let base = fs::canonicalize(base).map_err(|e| e.to_string())?;
    let folder = base.join(&id);
    if folder.exists() {
        return Err("Папка загрузки уже существует".into());
    }
    fs::create_dir(&folder).map_err(|e| e.to_string())?;
    let manifest = PendingManifest {
        id: id.clone(),
        repo: repo.clone(),
        revision,
        task: source.task,
        family: source.family,
        billions: source.billions,
        total_bytes: total,
        started_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        files: selected,
    };
    fs::write(
        folder.join(PENDING_MANIFEST),
        serde_json::to_vec(&manifest).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    execute_download(app, base, folder, manifest, cancel).await
}

#[tauri::command]
pub async fn resume_model_repository(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("Некорректный идентификатор загрузки".into());
    }
    let cancel = Arc::new(DownloadControl::default());
    {
        let state = app.state::<LibraryDownloads>();
        let mut jobs = state.0.lock().map_err(|_| "Менеджер загрузок занят")?;
        if jobs.len() >= 2 || jobs.contains_key(&id) {
            return Err("Дождитесь завершения текущей загрузки".into());
        }
        jobs.insert(id.clone(), cancel.clone());
    }
    let _job = Job {
        app: app.clone(),
        id: id.clone(),
    };
    let base = root(&app)?;
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let base = fs::canonicalize(base).map_err(|e| e.to_string())?;
    let folder = base.join(&id);
    let manifest_path = folder.join(PENDING_MANIFEST);
    if !manifest_path.is_file() || folder.join("installed.json").is_file() {
        return Err("Незавершённая загрузка не найдена".into());
    }
    let bytes = fs::read(&manifest_path).map_err(|e| e.to_string())?;
    if bytes.len() > 512_000 {
        return Err("Повреждённый манифест загрузки".into());
    }
    let manifest: PendingManifest = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if manifest.id != id
        || !crate::hugging_face::valid_repo(&manifest.repo)
        || manifest.revision.len() != 40
        || !manifest.revision.bytes().all(|c| c.is_ascii_hexdigit())
        || manifest.files.is_empty()
        || manifest.files.len() > 500
        || manifest.files.iter().any(|f| {
            !valid_file(&f.path) || f.path == "installed.json" || f.path == PENDING_MANIFEST
        })
    {
        return Err("Повреждённый манифест загрузки".into());
    }
    execute_download(app, base, folder, manifest, cancel).await
}

#[tauri::command]
pub async fn pending_library_downloads(
    app: tauri::AppHandle,
) -> Result<Vec<PendingLibraryDownload>, String> {
    let base = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || scan_pending(&base))
        .await
        .map_err(|error| error.to_string())?
}

fn scan_pending(base: &Path) -> Result<Vec<PendingLibraryDownload>, String> {
    let mut items = Vec::new();
    if !base.exists() {
        return Ok(items);
    }
    for entry in fs::read_dir(base).map_err(|e| e.to_string())?.flatten() {
        if !entry
            .file_type()
            .is_ok_and(|kind| kind.is_dir() && !kind.is_symlink())
        {
            continue;
        }
        let dir = entry.path();
        if dir.join("installed.json").is_file() {
            continue;
        }
        let Ok(bytes) = fs::read(dir.join(PENDING_MANIFEST)) else {
            continue;
        };
        if bytes.len() > 512_000 {
            continue;
        }
        let Ok(manifest) = serde_json::from_slice::<PendingManifest>(&bytes) else {
            continue;
        };
        if !valid_id(&manifest.id)
            || entry.file_name() != manifest.id.as_str()
            || manifest.files.is_empty()
            || manifest.files.iter().any(|f| !valid_file(&f.path))
        {
            continue;
        }
        let downloaded_bytes = measure_pending_bytes(&dir, &manifest.files);
        items.push(PendingLibraryDownload {
            id: manifest.id,
            repo: manifest.repo,
            revision: manifest.revision,
            task: manifest.task,
            family: manifest.family,
            billions: manifest.billions,
            downloaded_bytes,
            total_bytes: manifest.total_bytes,
            started_at: manifest.started_at,
            files: manifest.files,
        });
    }
    items.sort_by(|a, b| b.started_at.cmp(&a.started_at));
    Ok(items)
}

#[tauri::command]
pub fn discard_library_download(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if !valid_id(&id) {
        return Err("Некорректный идентификатор загрузки".into());
    }
    {
        let state = app.state::<LibraryDownloads>();
        let jobs = state.0.lock().map_err(|_| "Менеджер загрузок занят")?;
        if jobs.contains_key(&id) {
            return Err("Сначала отмените активную загрузку".into());
        }
    }
    let base = root(&app)?;
    if !base.exists() {
        return Ok(());
    }
    let base = fs::canonicalize(base).map_err(|e| e.to_string())?;
    let folder = base.join(&id);
    if !folder.exists() {
        return Ok(());
    }
    if folder.join("installed.json").is_file() {
        return Err("Модель уже установлена".into());
    }
    if fs::canonicalize(&folder).is_ok_and(|path| path.parent() == Some(base.as_path())) {
        fs::remove_dir_all(&folder).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn library_models(app: tauri::AppHandle) -> Result<Vec<InstalledModel>, String> {
    let base = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || scan_library(&base))
        .await
        .map_err(|error| error.to_string())?
}

fn scan_library(base: &Path) -> Result<Vec<InstalledModel>, String> {
    let mut models = Vec::new();
    if !base.exists() {
        return Ok(models);
    }
    for entry in fs::read_dir(base).map_err(|e| e.to_string())?.flatten() {
        if !entry
            .file_type()
            .is_ok_and(|kind| kind.is_dir() && !kind.is_symlink())
        {
            continue;
        }
        if let Ok(bytes) = fs::read(entry.path().join("installed.json")) {
            if bytes.len() > 512_000 {
                continue;
            }
            if let Ok(model) = serde_json::from_slice::<InstalledModel>(&bytes) {
                if valid_id(&model.id)
                    && entry.file_name() == model.id.as_str()
                    && model.files.iter().all(|file| {
                        valid_file(&file.path) && entry.path().join(&file.path).is_file()
                    })
                {
                    models.push(model);
                }
            }
        }
    }
    Ok(models)
}

#[tauri::command]
pub fn open_model_folder(app: tauri::AppHandle, kind: String, id: String) -> Result<(), String> {
    let path = match kind.as_str() {
        "library" => {
            if !valid_id(&id) {
                return Err("Модель не найдена".into());
            }
            let folder = root(&app)?.join(&id);
            if !folder.join("installed.json").is_file() {
                return Err("Модель не найдена".into());
            }
            folder
        }
        "speech" => {
            if !valid_id(&id) {
                return Err("Модель не найдена".into());
            }
            let folder = crate::storage::root(&app)?.join("speech");
            if !folder.join(format!("ggml-{id}.bin")).is_file() {
                return Err("Модель не найдена".into());
            }
            folder
        }
        "skill" => {
            if !valid_id(&id) {
                return Err("Скилл не найден".into());
            }
            let folder = crate::storage::root(&app)?.join("skills").join(&id);
            if !folder.is_dir() {
                return Err("Папка скилла не найдена".into());
            }
            folder
        }
        "mcp" => {
            if !valid_id(&id) {
                return Err("MCP не найден".into());
            }
            let packages = crate::storage::root(&app)?.join("mcp").join("packages");
            let folder = packages.join(&id);
            if folder.is_dir() {
                folder
            } else if packages.is_dir() {
                packages
            } else {
                return Err("Папка MCP не найдена".into());
            }
        }
        "ollama" => ollama_folder(&id)?,
        _ => return Err("Неизвестное хранилище".into()),
    };
    let path = crate::storage::shell_path(&path)?;
    if path.is_file() {
        tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
    } else {
        crate::storage::open_directory(&app, &path)
    }
}

fn ollama_folder(model: &str) -> Result<PathBuf, String> {
    let base = std::env::var_os("OLLAMA_MODELS")
        .map(PathBuf::from)
        .or_else(|| {
            #[cfg(windows)]
            {
                use winreg::{enums::HKEY_CURRENT_USER, RegKey};
                RegKey::predef(HKEY_CURRENT_USER)
                    .open_subkey("Environment")
                    .ok()
                    .and_then(|key| key.get_value::<String, _>("OLLAMA_MODELS").ok())
                    .map(PathBuf::from)
            }
            #[cfg(not(windows))]
            {
                None
            }
        })
        .or_else(|| {
            std::env::var_os("USERPROFILE").map(|home| PathBuf::from(home).join(".ollama/models"))
        })
        .ok_or("Не удалось определить папку Ollama")?;
    resolve_ollama_file(&base, model)
}

fn resolve_ollama_file(base: &Path, model: &str) -> Result<PathBuf, String> {
    let (name, tag) = model.rsplit_once(':').unwrap_or((model, "latest"));
    let parts: Vec<_> = name.split('/').collect();
    let (registry, namespace, repository) = match parts.as_slice() {
        [repo] => ("registry.ollama.ai", "library", *repo),
        [namespace, repo] => ("registry.ollama.ai", *namespace, *repo),
        [registry, namespace, repo] => (*registry, *namespace, *repo),
        _ => return Err("Неизвестный тег Ollama".into()),
    };
    if [registry, namespace, repository, tag]
        .iter()
        .any(|part| !valid_file(part) || part.contains('/'))
    {
        return Err("Неизвестный тег Ollama".into());
    }
    let manifest = base
        .join("manifests")
        .join(registry)
        .join(namespace)
        .join(repository)
        .join(tag);
    if !manifest.is_file() {
        return Err("Файлы модели не найдены в папке Ollama".into());
    }
    if let Ok(bytes) = fs::read(manifest) {
        if let Ok(data) = serde_json::from_slice::<serde_json::Value>(&bytes) {
            if let Some(layer) = data["layers"].as_array().and_then(|layers| {
                layers
                    .iter()
                    .filter(|layer| layer["mediaType"] == "application/vnd.ollama.image.model")
                    .max_by_key(|layer| layer["size"].as_u64().unwrap_or(0))
            }) {
                if let Some(hash) = layer["digest"]
                    .as_str()
                    .and_then(|digest| digest.strip_prefix("sha256:"))
                    .filter(|hash| hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()))
                {
                    let file = base.join("blobs").join(format!("sha256-{hash}"));
                    if file.is_file() {
                        return Ok(file);
                    }
                }
            }
        }
    }
    Ok(base.to_path_buf())
}

async fn fetch_file(
    client: &reqwest::Client,
    url: reqwest::Url,
    path: &Path,
    expected: &ModelFile,
    mut progress: impl FnMut(u64),
) -> Result<(), String> {
    let partial = partial_path(path)?;
    let mut existing = fs::metadata(&partial)
        .ok()
        .filter(|meta| meta.is_file())
        .map(|meta| meta.len())
        .unwrap_or(0);

    if existing > expected.bytes {
        let _ = fs::remove_file(&partial);
        existing = 0;
    }

    // If the .part file already holds all expected bytes, verify and promote it without hitting the network.
    if existing == expected.bytes && expected.bytes > 0 {
        let valid = expected.sha256.as_ref().map_or(true, |sha| {
            file_sha256(&partial).is_ok_and(|actual| actual.eq_ignore_ascii_case(sha))
        });
        if valid {
            progress(expected.bytes);
            fs::rename(&partial, path).map_err(|e| e.to_string())?;
            return Ok(());
        }
        let _ = fs::remove_file(&partial);
        existing = 0;
    }

    let mut request = client.get(url.clone());
    if existing > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={existing}-"));
    }
    let mut response = request.send().await.map_err(|e| e.to_string())?;

    // Handle 416 Range Not Satisfiable by restarting from byte 0.
    if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing > 0 {
        let _ = fs::remove_file(&partial);
        existing = 0;
        response = client.get(url).send().await.map_err(|e| e.to_string())?;
    }
    let mut response = response.error_for_status().map_err(|e| e.to_string())?;

    let resuming = existing > 0
        && response.status() == reqwest::StatusCode::PARTIAL_CONTENT
        && response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|cr| cr.starts_with(&format!("bytes {existing}-")));

    let (mut file, mut count) = if resuming {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .open(&partial)
            .map_err(|e| e.to_string())?;
        f.seek(SeekFrom::End(0)).map_err(|e| e.to_string())?;
        progress(existing);
        (f, existing)
    } else {
        let f = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&partial)
            .map_err(|e| e.to_string())?;
        (f, 0u64)
    };

    let mut hash = if !resuming { Some(Sha256::new()) } else { None };
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        count += chunk.len() as u64;
        if count > expected.bytes {
            drop(file);
            let _ = fs::remove_file(&partial);
            return Err("Размер файла изменился".into());
        }
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        if let Some(h) = hash.as_mut() {
            h.update(&chunk);
        }
        progress(count);
    }

    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);

    if count != expected.bytes {
        // Keep partial file on unexpected truncation so next resume can continue if shorter.
        if count > expected.bytes {
            let _ = fs::remove_file(&partial);
        }
        return Err("Проверка целостности модели не пройдена".into());
    }

    if let Some(sha) = expected.sha256.as_ref() {
        let actual = match hash {
            Some(h) => format!("{:x}", h.finalize()),
            None => crate::fs_util::file_sha256_async(partial.clone()).await?,
        };
        if !sha.eq_ignore_ascii_case(&actual) {
            let _ = fs::remove_file(&partial);
            return Err("Проверка целостности модели не пройдена".into());
        }
    }

    fs::rename(&partial, path).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pause_preserves_partial_files_cancel_removes_only_unfinished_download() {
        let base = std::env::temp_dir().join(format!(
            "cosmocode-pause-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&base).unwrap();
        let base = fs::canonicalize(base).unwrap();
        let folder = base.join("job");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join(PENDING_MANIFEST), b"manifest").unwrap();
        fs::write(folder.join("weights.part"), b"partial").unwrap();
        assert_eq!(
            settle_download(&base, &folder, Err("download_paused".into())).unwrap_err(),
            "download_paused"
        );
        assert_eq!(fs::read(folder.join("weights.part")).unwrap(), b"partial");
        assert!(folder.join(PENDING_MANIFEST).is_file());
        assert!(settle_download(&base, &folder, Err("download_cancelled".into())).is_err());
        assert!(!folder.exists());
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("installed.json"), b"installed").unwrap();
        assert!(settle_download(&base, &folder, Err("download_cancelled".into())).is_ok());
        assert!(folder.join("installed.json").is_file());
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn repository_files_stay_inside_model_directory() {
        for bad in [
            "../x",
            "/x",
            "a/../../x",
            "a\\x",
            "C:x",
            "a/CON.txt",
            "a/x.",
        ] {
            assert!(!valid_file(bad), "{bad}");
        }
        assert!(valid_id(&format!("hf-{}", "a".repeat(64))));
        assert!(valid_file(
            "transformer/diffusion_pytorch_model-00001-of-00002.safetensors"
        ));
        let url = resolve_url("test/model", "123", "weights/a b.safetensors").unwrap();
        assert!(url.as_str().contains("a%20b.safetensors"));
    }
}

#[cfg(test)]
mod stream_tests {
    use super::*;
    #[tokio::test]
    async fn downloads_streamed_files_and_never_publishes_corrupt_weights() {
        use std::io::{Read, Write};
        for corrupt in [false, true] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = [0u8; 1024];
                socket.read(&mut request).unwrap();
                socket
                    .write_all(
                        b"HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nmodel",
                    )
                    .unwrap();
            });
            let folder = std::env::temp_dir().join(format!(
                "cosmocode-model-stream-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&folder).unwrap();
            let target = folder.join("weights.safetensors");
            let expected = ModelFile {
                path: "weights.safetensors".into(),
                bytes: 5,
                sha256: Some(if corrupt {
                    "0".repeat(64)
                } else {
                    format!("{:x}", Sha256::digest(b"model"))
                }),
            };
            let mut count = 0;
            let result = fetch_file(
                &reqwest::Client::new(),
                reqwest::Url::parse(&url).unwrap(),
                &target,
                &expected,
                |done| count = done,
            )
            .await;
            server.join().unwrap();
            assert_eq!(result.is_ok(), !corrupt);
            assert_eq!(target.exists(), !corrupt);
            assert!(!folder.join("weights.safetensors.part").exists());
            assert_eq!(count, 5);
            fs::remove_dir_all(folder).unwrap();
        }
    }

    #[tokio::test]
    async fn resumes_partial_file_using_http_range() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = [0u8; 2048];
            let n = socket.read(&mut request).unwrap();
            let req_str = String::from_utf8_lossy(&request[..n]).to_ascii_lowercase();
            assert!(
                req_str.contains("range: bytes=2-"),
                "expected Range header, got: {req_str}"
            );
            socket
                .write_all(
                    b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 2-4/5\r\nContent-Length: 3\r\nConnection: close\r\n\r\ndel",
                )
                .unwrap();
        });
        let folder = std::env::temp_dir().join(format!(
            "cosmocode-model-resume-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&folder).unwrap();
        let target = folder.join("weights.safetensors");
        fs::write(folder.join("weights.safetensors.part"), b"mo").unwrap();
        let expected = ModelFile {
            path: "weights.safetensors".into(),
            bytes: 5,
            sha256: Some(format!("{:x}", Sha256::digest(b"model"))),
        };
        let mut count = 0;
        let result = fetch_file(
            &reqwest::Client::new(),
            reqwest::Url::parse(&url).unwrap(),
            &target,
            &expected,
            |done| count = done,
        )
        .await;
        server.join().unwrap();
        assert!(result.is_ok(), "resume failed: {:?}", result);
        assert_eq!(fs::read(&target).unwrap(), b"model");
        assert!(!folder.join("weights.safetensors.part").exists());
        assert_eq!(count, 5);
        fs::remove_dir_all(folder).unwrap();
    }
}

#[cfg(test)]
mod ollama_location_tests {
    use super::*;
    #[test]
    fn finds_the_model_blob_from_local_and_hf_manifests() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-ollama-location-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let digest = "a".repeat(64);
        fs::create_dir_all(root.join("blobs")).unwrap();
        let blob = root.join("blobs").join(format!("sha256-{digest}"));
        fs::write(&blob, b"model").unwrap();
        for (model, path) in [
            ("qwen3.5:4b", "registry.ollama.ai/library/qwen3.5/4b"),
            ("hf.co/test/model:Q4_K_M", "hf.co/test/model/Q4_K_M"),
        ] {
            let manifest = root.join("manifests").join(path);
            fs::create_dir_all(manifest.parent().unwrap()).unwrap();
            fs::write(
                manifest,
                serde_json::to_vec(&serde_json::json!({
                    "layers": [{
                        "mediaType": "application/vnd.ollama.image.model",
                        "digest": format!("sha256:{digest}"),
                        "size": 5
                    }]
                }))
                .unwrap(),
            )
            .unwrap();
            assert_eq!(resolve_ollama_file(&root, model).unwrap(), blob);
        }
        assert!(resolve_ollama_file(&root, "../../escape:latest").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod library_scan_tests {
    use super::*;
    #[test]
    fn incomplete_downloads_are_not_installed_models() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-library-scan-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(root.join("complete")).unwrap();
        fs::create_dir_all(root.join("pending")).unwrap();
        fs::write(root.join("pending/weights.part"), b"partial").unwrap();
        fs::write(root.join("complete/weights.safetensors"), b"model").unwrap();
        let model = InstalledModel {
            id: "complete".into(),
            repo: "test/model".into(),
            revision: "a".repeat(40),
            task: "text-to-image".into(),
            family: "Другие".into(),
            billions: 0.0,
            bytes: 5,
            installed_at: 1234,
            files: vec![ModelFile {
                path: "weights.safetensors".into(),
                bytes: 5,
                sha256: None,
            }],
            alias: None,
        };
        fs::write(
            root.join("complete/installed.json"),
            serde_json::to_vec(&model).unwrap(),
        )
        .unwrap();
        let listed = scan_library(&root).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "complete");
        fs::remove_file(root.join("complete/weights.safetensors")).unwrap();
        assert!(scan_library(&root).unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn scans_pending_downloads_and_measures_partial_progress() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-library-pending-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let dir = root.join("job-1");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("config.json"), b"{}").unwrap();
        fs::write(dir.join("weights.bin.part"), b"1234").unwrap();
        let manifest = PendingManifest {
            id: "job-1".into(),
            repo: "org/model".into(),
            revision: "b".repeat(40),
            task: "text-generation".into(),
            family: "Qwen".into(),
            billions: 4.0,
            total_bytes: 12,
            started_at: 9999,
            files: vec![
                ModelFile {
                    path: "config.json".into(),
                    bytes: 2,
                    sha256: None,
                },
                ModelFile {
                    path: "weights.bin".into(),
                    bytes: 10,
                    sha256: None,
                },
            ],
        };
        fs::write(
            dir.join(PENDING_MANIFEST),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        assert!(scan_library(&root).unwrap().is_empty());
        let pending = scan_pending(&root).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].id, "job-1");
        assert_eq!(pending[0].downloaded_bytes, 6);
        assert_eq!(pending[0].total_bytes, 12);
        assert!(is_file_complete(
            &dir.join("config.json"),
            &manifest.files[0]
        ));
        assert!(!is_file_complete(
            &dir.join("weights.bin"),
            &manifest.files[1]
        ));
        fs::remove_dir_all(root).unwrap();
    }
}

// A chat ID is looked up in completed library manifests, never interpreted as a path.
#[derive(Clone, Debug)]
pub(crate) struct LocalGguf {
    pub name: String,
    pub files: Vec<PathBuf>,
    pub projector: Option<PathBuf>,
    pub digest: String,
    pub meta: Arc<crate::gguf::Metadata>,
}
impl LocalGguf {
    pub fn primary_file(&self) -> Option<&PathBuf> {
        self.files.first()
    }
    pub fn details(&self) -> serde_json::Value {
        let mut v = self.meta.show(self.projector.is_some());
        v["name"] = serde_json::json!(self.name);
        v["model"] = v["name"].clone();
        v["size"] = v["sizeBytes"].clone();
        v["digest"] = serde_json::json!(self.digest);
        v["shards"] = serde_json::json!({
            "found": self.files.len(),
            "expected": self.meta.split_count.max(self.files.len() as u64)
        });
        v
    }
}
fn shards(path: &str) -> Option<Vec<String>> {
    let base = path.strip_suffix(".gguf")?;
    if let Some((head, n)) = base.rsplit_once("-of-") {
        if n.len() == 5 && n.bytes().all(|b| b.is_ascii_digit()) {
            let prefix = head.strip_suffix("-00001")?;
            let count = n.parse::<usize>().ok().filter(|v| (1..=512).contains(v))?;
            return Some(
                (1..=count)
                    .map(|i| format!("{prefix}-{i:05}-of-{n}.gguf"))
                    .collect(),
            );
        }
    }
    Some(vec![path.to_owned()])
}
fn installed_ggufs(root: &Path, wanted: Option<&str>) -> Result<Vec<LocalGguf>, String> {
    static CACHE: std::sync::OnceLock<Mutex<HashMap<String, Arc<crate::gguf::Metadata>>>> =
        std::sync::OnceLock::new();
    let mut out = Vec::new();
    for entry in scan_library(root)? {
        let base = root.join(&entry.id);
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if fs::symlink_metadata(&base).map_or(true, |m| m.file_attributes() & 0x400 != 0) {
                continue;
            }
        }
        let resolve = |name: &str| -> Option<PathBuf> {
            let expected = entry.files.iter().find(|f| f.path == name)?;
            let mut file = base.clone();
            for component in name.split('/') {
                file.push(component);
                let md = fs::symlink_metadata(&file).ok()?;
                if md.is_symlink() {
                    return None;
                }
                #[cfg(windows)]
                {
                    use std::os::windows::fs::MetadataExt;
                    if md.file_attributes() & 0x400 != 0 {
                        return None;
                    }
                }
            }
            let meta = file.metadata().ok()?;
            (meta.is_file() && meta.len() == expected.bytes).then_some(file)
        };
        let is_projector = |p: &str| p.to_ascii_lowercase().contains("mmproj");
        let mut projectors = entry
            .files
            .iter()
            .filter(|f| is_projector(&f.path) && f.path.ends_with(".gguf"))
            .collect::<Vec<_>>();
        projectors.sort_by_key(|f| {
            let lower = f.path.to_ascii_lowercase();
            if lower.contains("bf16") {
                0
            } else if lower.contains("f16") {
                1
            } else {
                2
            }
        });
        let projector = projectors.iter().find_map(|f| resolve(&f.path));
        for model in &entry.files {
            if is_projector(&model.path) {
                continue;
            }
            let Some(parts) = shards(&model.path) else {
                continue;
            };
            let name = entry
                .alias
                .clone()
                .filter(|a| {
                    !a.is_empty() && !out.iter().any(|existing: &LocalGguf| existing.name == *a)
                })
                .unwrap_or_else(|| format!("gguf:{}/{}", entry.id, model.path));
            if name.len() > 512 || wanted.is_some_and(|id| id != name) {
                continue;
            }
            let Some(files) = parts.iter().map(|p| resolve(p)).collect::<Option<Vec<_>>>() else {
                continue;
            };
            let mut hash = Sha256::new();
            hash.update(&entry.revision);
            hash.update(&name);
            for p in files.iter().chain(projector.iter()) {
                let m = p.metadata().map_err(|e| e.to_string())?;
                hash.update(format!("{:?}:{:?}:{}", p, m.modified(), m.len()));
            }
            let digest = format!("{:x}", hash.finalize());
            let cache = CACHE.get_or_init(Default::default);
            let cached = cache
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&digest)
                .cloned();
            let meta = if let Some(m) = cached {
                m
            } else {
                let Ok(m) = crate::gguf::inspect(&files) else {
                    continue;
                };
                if m.number("block_count") == 0
                    || m.kv_bytes().is_none()
                    || m.number("pooling_type") > 0
                    || matches!(m.arch(), "clip" | "mmproj" | "bert")
                {
                    continue;
                }
                let m = Arc::new(m);
                let mut cache = cache.lock().unwrap_or_else(|e| e.into_inner());
                if cache.len() >= 128 {
                    cache.clear()
                }
                cache.insert(digest.clone(), m.clone());
                m
            };
            out.push(LocalGguf {
                name,
                files,
                projector: projector.clone(),
                digest,
                meta,
            });
        }
    }
    scan_ollama_blob_store(&mut out, wanted, CACHE.get_or_init(Default::default));
    Ok(out)
}
fn ollama_models_root() -> Option<PathBuf> {
    std::env::var_os("OLLAMA_MODELS")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .map(|home| PathBuf::from(home).join(".ollama/models"))
        })
        .filter(|dir| dir.is_dir())
}
fn scan_ollama_blob_store(
    out: &mut Vec<LocalGguf>,
    wanted: Option<&str>,
    cache: &Mutex<HashMap<String, Arc<crate::gguf::Metadata>>>,
) {
    let Some(base) = ollama_models_root() else {
        return;
    };
    let manifests_root = base.join("manifests");
    if !manifests_root.is_dir() {
        return;
    }
    let blobs_root = base.join("blobs");
    let mut stack = vec![(manifests_root.clone(), Vec::<String>::new())];
    while let Some((dir, parts)) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(md) = fs::symlink_metadata(&path) else {
                continue;
            };
            if md.is_symlink() {
                continue;
            }
            let Some(seg) = entry.file_name().to_str().map(str::to_owned) else {
                continue;
            };
            let mut next_parts = parts.clone();
            next_parts.push(seg);
            if md.is_dir() {
                if next_parts.len() < 4 {
                    stack.push((path, next_parts));
                }
                continue;
            }
            if !md.is_file() || next_parts.len() != 4 {
                continue;
            }
            let (registry, ns, repo, tag) = (
                &next_parts[0],
                &next_parts[1],
                &next_parts[2],
                &next_parts[3],
            );
            let name = if registry == "registry.ollama.ai" && ns == "library" {
                format!("{repo}:{tag}")
            } else if registry == "registry.ollama.ai" {
                format!("{ns}/{repo}:{tag}")
            } else {
                format!("{registry}/{ns}/{repo}:{tag}")
            };
            if wanted.is_some_and(|w| w != name) || out.iter().any(|existing| existing.name == name)
            {
                continue;
            }
            let Ok(bytes) = fs::read(&path) else {
                continue;
            };
            let Ok(manifest) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
                continue;
            };
            let Some(layers) = manifest["layers"].as_array() else {
                continue;
            };
            let mut model_blob: Option<PathBuf> = None;
            let mut projector_blob: Option<PathBuf> = None;
            for layer in layers {
                let Some(media) = layer["mediaType"].as_str() else {
                    continue;
                };
                let Some(hash) = layer["digest"]
                    .as_str()
                    .and_then(|d| d.strip_prefix("sha256:"))
                    .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
                else {
                    continue;
                };
                let file = blobs_root.join(format!("sha256-{hash}"));
                if !file.is_file() {
                    continue;
                }
                if media == "application/vnd.ollama.image.model" && model_blob.is_none() {
                    model_blob = Some(file);
                } else if media == "application/vnd.ollama.image.projector"
                    && projector_blob.is_none()
                {
                    projector_blob = Some(file);
                }
            }
            let Some(model_file) = model_blob else {
                continue;
            };
            let mut hasher = Sha256::new();
            hasher.update(b"ollama-blob:");
            hasher.update(&name);
            for p in std::iter::once(&model_file).chain(projector_blob.iter()) {
                if let Ok(m) = p.metadata() {
                    hasher.update(format!("{:?}:{:?}:{}", p, m.modified(), m.len()));
                }
            }
            let digest = format!("{:x}", hasher.finalize());
            let cached = cache
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(&digest)
                .cloned();
            let meta = if let Some(m) = cached {
                m
            } else {
                let Ok(m) = crate::gguf::inspect(std::slice::from_ref(&model_file)) else {
                    continue;
                };
                if m.number("block_count") == 0
                    || m.kv_bytes().is_none()
                    || m.number("pooling_type") > 0
                    || matches!(m.arch(), "clip" | "mmproj" | "bert")
                {
                    continue;
                }
                let m = Arc::new(m);
                let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
                if guard.len() >= 128 {
                    guard.clear();
                }
                guard.insert(digest.clone(), m.clone());
                m
            };
            out.push(LocalGguf {
                name,
                files: vec![model_file],
                projector: projector_blob,
                digest,
                meta,
            });
        }
    }
}
pub(crate) async fn ggufs(
    app: &tauri::AppHandle,
    model: Option<String>,
) -> Result<Vec<LocalGguf>, String> {
    let base = root(app)?;
    tauri::async_runtime::spawn_blocking(move || installed_ggufs(&base, model.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}
fn missing_shard_diagnostic(root: &Path, wanted: &str) -> Option<String> {
    let entries = scan_library(root).ok()?;
    for entry in entries {
        let base = root.join(&entry.id);
        for model in &entry.files {
            if model.path.to_ascii_lowercase().contains("mmproj") {
                continue;
            }
            let Some(parts) = shards(&model.path) else {
                continue;
            };
            let alias_match = entry
                .alias
                .as_deref()
                .is_some_and(|a| !a.is_empty() && a == wanted);
            let id_match = format!("gguf:{}/{}", entry.id, model.path) == wanted;
            if !alias_match && !id_match {
                continue;
            }
            let found = parts
                .iter()
                .filter(|p| {
                    entry
                        .files
                        .iter()
                        .find(|f| &f.path == *p)
                        .is_some_and(|expected| {
                            base.join(p)
                                .metadata()
                                .is_ok_and(|m| m.is_file() && m.len() == expected.bytes)
                        })
                })
                .count();
            if found < parts.len() {
                return Some(format!(
                    "Неполный набор файлов GGUF для «{wanted}»: найдено {found} из {} частей",
                    parts.len()
                ));
            }
        }
    }
    None
}
pub(crate) async fn gguf(app: &tauri::AppHandle, model: &str) -> Result<LocalGguf, String> {
    if let Some(found) = ggufs(app, Some(model.to_owned())).await?.pop() {
        return Ok(found);
    }
    if let Ok(base) = root(app) {
        let target = model.to_owned();
        if let Ok(Some(diag)) =
            tauri::async_runtime::spawn_blocking(move || missing_shard_diagnostic(&base, &target))
                .await
        {
            return Err(diag);
        }
    }
    Err("Модель GGUF недоступна или отсутствуют части модели".into())
}

fn pick_gguf_variant_files(files: &[ModelFile], quant: &str) -> Vec<ModelFile> {
    let is_proj = |p: &str| p.to_ascii_lowercase().contains("mmproj");
    let ggufs: Vec<&ModelFile> = files
        .iter()
        .filter(|f| f.path.to_ascii_lowercase().ends_with(".gguf") && !is_proj(&f.path))
        .collect();
    if ggufs.is_empty() {
        return Vec::new();
    }
    let matches_quant = |path: &str, q: &str| -> bool {
        let lower = path.to_ascii_lowercase();
        let needle = q.to_ascii_lowercase();
        if needle.is_empty() {
            return false;
        }
        // Match quant surrounded by non-alphanumeric delimiters (e.g. -Q4_K_M.gguf or .q4_k_m-00001-of-00002.gguf)
        for (idx, _) in lower.match_indices(&needle) {
            let before_ok = idx == 0
                || !lower.as_bytes()[idx - 1].is_ascii_alphanumeric();
            let after_idx = idx + needle.len();
            let after_ok = after_idx >= lower.len()
                || !lower.as_bytes()[after_idx].is_ascii_alphanumeric();
            if before_ok && after_ok {
                return true;
            }
        }
        false
    };
    let mut selected_primary: Option<&ModelFile> = None;
    let candidates: Vec<&ModelFile> = if !quant.is_empty() {
        ggufs
            .iter()
            .copied()
            .filter(|f| matches_quant(&f.path, quant))
            .collect()
    } else {
        Vec::new()
    };
    let pool = if !candidates.is_empty() {
        candidates
    } else {
        let mut fallback = Vec::new();
        for pref in ["q4_k_m", "q4_k_s", "q4_0", "q5_k_m", "q8_0"] {
            let found: Vec<&ModelFile> = ggufs
                .iter()
                .copied()
                .filter(|f| matches_quant(&f.path, pref))
                .collect();
            if !found.is_empty() {
                fallback = found;
                break;
            }
        }
        if fallback.is_empty() {
            ggufs.clone()
        } else {
            fallback
        }
    };
    for f in &pool {
        if shards(&f.path).is_some() {
            selected_primary = Some(*f);
            break;
        }
    }
    let Some(primary) = selected_primary else {
        return Vec::new();
    };
    let shard_paths = shards(&primary.path).unwrap_or_default();
    let mut result = Vec::new();
    for sp in &shard_paths {
        if let Some(f) = files.iter().find(|f| f.path == *sp) {
            result.push(f.clone());
        } else {
            return Vec::new();
        }
    }
    // Include best vision projector (mmproj) if present in the repo.
    let mut projectors: Vec<&ModelFile> = files
        .iter()
        .filter(|f| is_proj(&f.path) && f.path.to_ascii_lowercase().ends_with(".gguf"))
        .collect();
    projectors.sort_by_key(|f| {
        let lower = f.path.to_ascii_lowercase();
        if lower.contains("bf16") {
            0
        } else if lower.contains("f16") {
            1
        } else {
            2
        }
    });
    if let Some(proj) = projectors.first() {
        result.push((*proj).clone());
    }
    result
}

pub(crate) async fn download_gguf_tag(
    app: &tauri::AppHandle,
    tag: &str,
    repo: &str,
    quant: &str,
    cancel: Arc<Notify>,
    mut on_progress: impl FnMut(&str, u64, u64),
) -> Result<(), String> {
    on_progress("preparing", 0, 0);
    let source = tokio::select! {
        _ = cancel.notified() => return Err("cancelled".into()),
        value = model_repository_files(repo.to_string()) => value.map_err(|_| "hf_network".to_string())?,
    };
    let selected = pick_gguf_variant_files(&source.files, quant);
    if selected.is_empty() {
        return Err("hf_no_variant".into());
    }
    let total = selected
        .iter()
        .try_fold(0u64, |sum, f| sum.checked_add(f.bytes))
        .ok_or("hf_response")?;
    let mut hasher = Sha256::new();
    hasher.update(b"tag:");
    hasher.update(tag.to_ascii_lowercase().as_bytes());
    let id = format!("gguf-{}", &format!("{:x}", hasher.finalize())[..16]);
    let base = root(app)?;
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let base = fs::canonicalize(base).map_err(|e| e.to_string())?;
    let folder = base.join(&id);
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let mut completed = 0u64;
    on_progress("downloading", 0, total);
    let mut last = std::time::Instant::now();
    for entry in &selected {
        let path = folder.join(&entry.path);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if path.is_file()
            && fs::metadata(&path).ok().map(|m| m.len()) == Some(entry.bytes)
        {
            completed = completed.saturating_add(entry.bytes);
            on_progress("downloading", completed, total);
            continue;
        }
        let url = resolve_url(&source.repo, &source.revision, &entry.path)?;
        let fut = fetch_file(&client, url, &path, entry, |count| {
            if last.elapsed() > Duration::from_millis(150) {
                on_progress("downloading", completed.saturating_add(count), total);
                last = std::time::Instant::now();
            }
        });
        tokio::select! {
            _ = cancel.notified() => return Err("cancelled".into()),
            res = fut => res?,
        };
        completed = completed.saturating_add(entry.bytes);
        on_progress("downloading", completed, total);
    }
    on_progress("installing", total, total);
    let installed = InstalledModel {
        id,
        repo: source.repo,
        revision: source.revision,
        task: source.task,
        family: source.family,
        billions: source.billions,
        bytes: total,
        installed_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64,
        files: selected,
        alias: Some(tag.to_string()),
    };
    fs::write(
        folder.join("installed.json"),
        serde_json::to_vec(&installed).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(crate) fn delete_gguf_by_tag(app: &tauri::AppHandle, tag: &str) -> Result<(), String> {
    let base = root(app)?;
    if base.is_dir() {
        let canonical_base = fs::canonicalize(&base).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(&canonical_base).map_err(|e| e.to_string())?.flatten() {
            let folder = entry.path();
            if !folder.is_dir() {
                continue;
            }
            let Ok(bytes) = fs::read(folder.join("installed.json")) else {
                continue;
            };
            let Ok(model) = serde_json::from_slice::<InstalledModel>(&bytes) else {
                continue;
            };
            let matches_alias = model
                .alias
                .as_deref()
                .is_some_and(|a| a.eq_ignore_ascii_case(tag));
            let matches_gguf_id = model.files.iter().any(|f| {
                format!("gguf:{}/{}", model.id, f.path).eq_ignore_ascii_case(tag)
            });
            if matches_alias || matches_gguf_id {
                if fs::canonicalize(&folder).is_ok_and(|p| p.parent() == Some(&canonical_base)) {
                    fs::remove_dir_all(&folder).map_err(|e| e.to_string())?;
                    return Ok(());
                }
            }
        }
    }
    // Fallback: remove legacy Ollama manifest file if the model was discovered from ~/.ollama/models.
    if let Some(ollama_base) = ollama_models_root() {
        let (name, mtag) = tag.rsplit_once(':').unwrap_or((tag, "latest"));
        let parts: Vec<_> = name.split('/').collect();
        let (registry, namespace, repository) = match parts.as_slice() {
            [repo] => ("registry.ollama.ai", "library", *repo),
            [namespace, repo] => ("registry.ollama.ai", *namespace, *repo),
            [registry, namespace, repo] => (*registry, *namespace, *repo),
            _ => return Err("unknown_model".into()),
        };
        if ![registry, namespace, repository, mtag]
            .iter()
            .any(|part| !valid_file(part) || part.contains('/'))
        {
            let manifest = ollama_base
                .join("manifests")
                .join(registry)
                .join(namespace)
                .join(repository)
                .join(mtag);
            if manifest.is_file() {
                fs::remove_file(&manifest).map_err(|e| e.to_string())?;
                return Ok(());
            }
        }
    }
    Err("unknown_model".into())
}
#[test]
fn only_first_shard_is_selectable() {
    assert_eq!(
        shards("a/model-00001-of-00002.gguf").unwrap()[1],
        "a/model-00002-of-00002.gguf"
    );
    assert!(shards("model-00002-of-00002.gguf").is_none());
    assert!(shards("model-00001-of-99999.gguf").is_none());
}

#[test]
fn pick_gguf_variant_files_selects_quant_shards_and_projector() {
    let files = vec![
        ModelFile { path: "model-Q4_K_M-00001-of-00002.gguf".into(), bytes: 100, sha256: None },
        ModelFile { path: "model-Q4_K_M-00002-of-00002.gguf".into(), bytes: 200, sha256: None },
        ModelFile { path: "model-Q8_0.gguf".into(), bytes: 400, sha256: None },
        ModelFile { path: "mmproj-F16.gguf".into(), bytes: 50, sha256: None },
        ModelFile { path: "mmproj-BF16.gguf".into(), bytes: 55, sha256: None },
    ];
    let picked = pick_gguf_variant_files(&files, "Q4_K_M");
    let names: Vec<&str> = picked.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(
        names,
        vec![
            "model-Q4_K_M-00001-of-00002.gguf",
            "model-Q4_K_M-00002-of-00002.gguf",
            "mmproj-BF16.gguf",
        ]
    );
    let q8 = pick_gguf_variant_files(&files, "Q8_0");
    let q8_names: Vec<&str> = q8.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(q8_names, vec!["model-Q8_0.gguf", "mmproj-BF16.gguf"]);
}

#[tokio::test]
#[ignore = "downloads a tiny GGUF from Hugging Face over the network"]
async fn live_hf_tiny_gguf_download() {
    let repo = "ggml-org/tinygemma3-GGUF";
    let source = model_repository_files(repo.to_string()).await.unwrap();
    let picked = pick_gguf_variant_files(&source.files, "Q8_0");
    assert!(!picked.is_empty(), "expected Q8_0 GGUF in {repo}");
    let primary = picked
        .iter()
        .find(|f| !f.path.to_ascii_lowercase().contains("mmproj"))
        .unwrap();
    eprintln!(
        "repo={} revision={} picked={} bytes={}",
        source.repo, source.revision, primary.path, primary.bytes
    );
    let folder = std::env::temp_dir().join(format!(
        "cosmocode-hf-tiny-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir_all(&folder).unwrap();
    let target = folder.join(&primary.path);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .build()
        .unwrap();
    let mut last_progress = 0u64;
    let url = resolve_url(&source.repo, &source.revision, &primary.path).unwrap();
    fetch_file(&client, url, &target, primary, |done| last_progress = done)
        .await
        .unwrap();
    assert_eq!(last_progress, primary.bytes);
    let meta = crate::gguf::inspect(std::slice::from_ref(&target)).unwrap();
    eprintln!(
        "downloaded & inspected GGUF: arch={} params={} ctx={} kv={:?}",
        meta.arch(),
        meta.parameters,
        meta.number("context_length"),
        meta.kv_bytes()
    );
    assert!(meta.number("block_count") > 0);
    let _ = fs::remove_dir_all(&folder);
}
