//! Downloaded model files are stored independently of execution engines.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::Manager;
use tokio::sync::Notify;

pub(crate) mod companion_sources;
pub(crate) mod components;
mod download;
/// Reuse the same resumable body/SHA verifier for a separately approved audio
/// package. The caller owns the immutable metadata and explicit size consent.
pub(crate) async fn fetch_verified_audio_weight(
    client: &reqwest::Client,
    url: reqwest::Url,
    path: &std::path::Path,
    bytes: u64,
    sha: String,
    progress: impl FnMut(u64),
) -> Result<(), String> {
    let expected = ModelFile {
        path: "model.gguf".into(),
        bytes,
        sha256: Some(sha),
    };
    download::fetch_file(client, url, path, &expected, progress).await
}
pub(crate) mod image_catalog;
mod inventory;
mod manifest;
pub(crate) mod mtp_companions;
mod variants;
mod vision_projectors;
#[cfg(test)]
use download::settle_download;
use download::{execute_download, fetch_file};
#[cfg(test)]
use inventory::resolve_ollama_file;
pub(crate) use inventory::{gguf, ggufs};
use inventory::{ollama_folder, ollama_models_root, scan_library, scan_pending};
#[cfg(test)]
use manifest::is_file_complete;
use manifest::{is_file_complete_async, publish_manifest, resolve_url, valid_file, valid_id};
use variants::pick_gguf_variant_files;
#[cfg(test)]
use variants::shards;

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
    vision_companion: Option<ModelFile>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    vision_companion: Option<ModelFile>,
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

#[tauri::command]
pub fn models_folder_path(app: tauri::AppHandle) -> Result<String, String> {
    let dir = root(&app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let clean = crate::fs_util::strip_windows_prefix(&dir);
    Ok(clean.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn open_models_folder(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = root(&app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let clean = crate::fs_util::strip_windows_prefix(&dir);
    app.opener()
        .open_path(clean.to_string_lossy(), None::<&str>)
        .map_err(|e| format!("Не удалось открыть папку моделей: {e}"))
}

fn repository_cache() -> &'static Mutex<HashMap<String, (std::time::Instant, Repository)>> {
    static CACHE: std::sync::OnceLock<Mutex<HashMap<String, (std::time::Instant, Repository)>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[tauri::command]
pub async fn model_repository_files(repo: String) -> Result<Repository, String> {
    if !crate::hugging_face::valid_repo(&repo) {
        return Err("Некорректный репозиторий".into());
    }
    if let Some(source) = image_catalog::repository(&repo) {
        return Ok(source);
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
    let vision_companion = vision_projectors::select_declared_candidate(&source.files, &selected);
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
        vision_companion,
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

#[tauri::command]
pub async fn open_model_folder(
    app: tauri::AppHandle,
    kind: String,
    id: String,
) -> Result<(), String> {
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
        "ollama"
            if id.starts_with("local:")
                || id.starts_with("local-image:")
                || id.starts_with("gguf:") =>
        {
            gguf(&app, &id)
                .await?
                .primary_file()
                .cloned()
                .ok_or("Model file not found")?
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
            vision_companion: None,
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
            vision_companion: None,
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
    pub mtp_companion: Option<mtp_companions::Companion>,
    pub mtp_potential: bool,
    pub digest: String,
    pub meta: Arc<crate::gguf::Metadata>,
    pub is_image_generator: bool,
    pub missing_components: Vec<components::MissingComponent>,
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
        if self.is_image_generator {
            v["capabilities"] = serde_json::json!(["image-generation"]);
            v["inputModalities"] = if self
                .primary_file()
                .and_then(|p| image_catalog::generation_recipe(p))
                .is_some()
            {
                serde_json::json!(["text"])
            } else {
                serde_json::json!(["text", "image"])
            };
            v["outputModalities"] = serde_json::json!(["image"]);
            let has_quant = v
                .pointer("/details/quantization_level")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|s| !s.is_empty());
            if !has_quant {
                if let Some(q) = extract_quant_from_name(&self.name) {
                    if !v["details"].is_object() {
                        v["details"] = serde_json::json!({});
                    }
                    v["details"]["quantization_level"] = serde_json::json!(q);
                }
            }
        }
        if !self.missing_components.is_empty() {
            if self.is_image_generator {
                v["readiness"] = serde_json::json!("missing_components");
            }
            v["missingComponents"] = serde_json::json!(self.missing_components);
        }
        if !self.is_image_generator {
            if self.meta.mtp || self.meta.legacy_mtp {
                v["mtpStatus"] = serde_json::json!("embedded");
            } else if let Some(c) = &self.mtp_companion {
                v["mtpExternalFormat"] =
                    serde_json::json!(mtp_companions::external_format(&self.meta));
                v["mtpStatus"] = serde_json::json!(if c.path.is_some() {
                    "installed"
                } else {
                    "available"
                });
                if c.path.is_none() {
                    v["optionalMtpComponent"] = serde_json::json!(c.pair.component());
                }
            } else if self.mtp_potential {
                v["mtpStatus"] = serde_json::json!("potential");
            }
        }
        v
    }
}

fn extract_quant_from_name(name: &str) -> Option<String> {
    let base = name
        .rsplit_once(':')
        .map(|(_, r)| r)
        .unwrap_or(name)
        .rsplit('/')
        .next()
        .unwrap_or(name);
    let stem = base
        .trim_end_matches(".gguf")
        .trim_end_matches(".safetensors")
        .trim_end_matches(".ckpt");
    for token in stem.split('-').rev() {
        let up = token.to_ascii_uppercase();
        if matches!(up.as_str(), "FP16" | "BF16" | "FP8" | "F16" | "F32")
            || ((up.starts_with('Q') || up.starts_with("IQ"))
                && up.len() >= 2
                && up
                    .as_bytes()
                    .get(if up.starts_with("IQ") { 2 } else { 1 })
                    .is_some_and(|b| b.is_ascii_digit()))
        {
            return Some(up);
        }
    }
    None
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
    if crate::models_registry::image_params::is_local_image_task(&source.task)
        && image_catalog::repository(&source.repo).is_none()
    {
        return Err("hf_no_variant".into());
    }
    let selected = image_catalog::primary_variant(&source.repo, quant)
        .unwrap_or_else(|| pick_gguf_variant_files(&source.files, quant));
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
    let pinned_image = image_catalog::repository(&source.repo).is_some();
    if pinned_image
        && fs::canonicalize(&folder)
            .ok()
            .as_ref()
            .and_then(|p| p.parent())
            != Some(base.as_path())
    {
        return Err("IMAGE_MODEL_PATH_INVALID".into());
    }
    let mut completed = 0u64;
    on_progress("downloading", 0, total);
    let mut last = std::time::Instant::now();
    for entry in &selected {
        let path = if pinned_image {
            image_catalog::prepare_download_path(&folder, &entry.path)?
        } else {
            folder.join(&entry.path)
        };
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if is_file_complete_async(path.clone(), entry.bytes, entry.sha256.clone()).await {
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
    let vision_companion = vision_projectors::select_declared_candidate(&source.files, &selected);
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
        vision_companion,
        alias: Some(tag.to_string()),
    };
    publish_manifest(&folder, &installed)?;
    Ok(())
}

pub(crate) fn delete_gguf_by_tag(app: &tauri::AppHandle, tag: &str) -> Result<(), String> {
    let base = root(app)?;
    if base.is_dir() {
        let canonical_base = fs::canonicalize(&base).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(&canonical_base)
            .map_err(|e| e.to_string())?
            .flatten()
        {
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
            let matches_gguf_id = model
                .files
                .iter()
                .any(|f| format!("gguf:{}/{}", model.id, f.path).eq_ignore_ascii_case(tag));
            if (matches_alias || matches_gguf_id)
                && fs::canonicalize(&folder).is_ok_and(|p| p.parent() == Some(&canonical_base))
            {
                fs::remove_dir_all(&folder).map_err(|e| e.to_string())?;
                return Ok(());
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
fn pick_gguf_variant_files_selects_quant_shards_without_guessing_projector() {
    let files = vec![
        ModelFile {
            path: "model-Q4_K_M-00001-of-00002.gguf".into(),
            bytes: 100,
            sha256: None,
        },
        ModelFile {
            path: "model-Q4_K_M-00002-of-00002.gguf".into(),
            bytes: 200,
            sha256: None,
        },
        ModelFile {
            path: "model-Q8_0.gguf".into(),
            bytes: 400,
            sha256: None,
        },
        ModelFile {
            path: "mmproj-F16.gguf".into(),
            bytes: 50,
            sha256: None,
        },
        ModelFile {
            path: "mmproj-BF16.gguf".into(),
            bytes: 55,
            sha256: None,
        },
    ];
    let picked = pick_gguf_variant_files(&files, "Q4_K_M");
    let names: Vec<&str> = picked.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(
        names,
        vec![
            "model-Q4_K_M-00001-of-00002.gguf",
            "model-Q4_K_M-00002-of-00002.gguf",
        ]
    );
    let q8 = pick_gguf_variant_files(&files, "Q8_0");
    let q8_names: Vec<&str> = q8.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(q8_names, vec!["model-Q8_0.gguf"]);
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
