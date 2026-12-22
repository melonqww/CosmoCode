use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, State};
use tokio::sync::Notify;
#[cfg(test)]
#[path = "catalog_mini_tests.rs"]
mod mini_tests;
#[path = "skills_github.rs"]
pub mod skills_github;
pub use skills_github::skills_check_github_updates;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillFile {
    pub path: String,
    source: String,
    bytes: u64,
    sha256: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub id: String,
    pub name: String,
    pub description: String,
    pub details: String,
    pub capabilities: Vec<String>,
    pub author: String,
    pub license: String,
    pub repository: String,
    pub revision: String,
    pub folder: String,
    license_source: String,
    pub keywords: String,
    pub files: Vec<SkillFile>,
    #[serde(default = "github_origin")]
    pub origin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retired_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection: Option<skills_github::Collection>,
}
fn github_origin() -> String {
    "github".into()
}
fn builtins() -> Vec<Skill> {
    serde_json::from_str(include_str!("../../tools/builtin-skills.json"))
        .expect("Valid builtin skills")
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledSkill {
    pub id: String,
    pub revision: String,
    pub installed_at: u64,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillProgress {
    phase: &'static str,
    downloaded_bytes: u64,
    total_bytes: u64,
}
#[derive(Default)]
pub struct SkillsState {
    active: Mutex<HashMap<String, Arc<Notify>>>,
    refresh: tokio::sync::Mutex<()>,
}
#[derive(Default, Deserialize, Serialize)]
struct Availability {
    checked_at: u64,
    revisions: HashMap<String, String>,
    available: HashMap<String, bool>,
}
struct Operation<'a> {
    state: &'a SkillsState,
    id: String,
}
impl Drop for Operation<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.state.active.lock() {
            active.remove(&self.id);
        }
    }
}
fn begin<'a>(state: &'a SkillsState, id: &str) -> Result<(Operation<'a>, Arc<Notify>), String> {
    let mut active = state
        .active
        .lock()
        .map_err(|_| "Ошибка менеджера скиллов")?;
    if active.contains_key(id) {
        return Err("Этот скилл уже устанавливается или удаляется".into());
    }
    let cancel = Arc::new(Notify::new());
    active.insert(id.into(), cancel.clone());
    Ok((
        Operation {
            state,
            id: id.into(),
        },
        cancel,
    ))
}
pub fn catalog() -> Vec<Skill> {
    serde_json::from_str(include_str!("../../tools/skill-catalog.json"))
        .expect("Reviewed skill catalog must be valid JSON")
}
fn retired_catalog() -> Vec<Skill> {
    let value: serde_json::Value =
        serde_json::from_str(include_str!("../../tools/retired-catalog.json"))
            .expect("Valid retired catalog");
    serde_json::from_value(value["skills"].clone()).expect("Valid retired skills")
}
fn known_catalog() -> Vec<Skill> {
    let mut entries = catalog();
    entries.extend(retired_catalog());
    entries
}
fn selected(id: &str) -> Result<Skill, String> {
    known_catalog()
        .into_iter()
        .find(|skill| skill.id == id)
        .ok_or_else(|| "Скилл отсутствует в каталоге".into())
}
fn available_catalog(root: &Path) -> Result<Vec<Skill>, String> {
    let file = root
        .parent()
        .ok_or("Нет папки данных")?
        .join("catalog/catalog.json");
    if !file.exists() {
        return Ok(catalog());
    }
    let bytes = fs::read(file).map_err(|e| e.to_string())?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("Каталог слишком большой".into());
    }
    let value: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let cached: Vec<Skill> =
        serde_json::from_value(value["skills"].clone()).map_err(|e| e.to_string())?;
    Ok(catalog()
        .into_iter()
        .map(|source| {
            cached
                .iter()
                .find(|s| {
                    s.id == source.id
                        && s.repository == source.repository
                        && (s.folder == source.folder
                            || s.folder.split('/').next_back()
                                == source.folder.split('/').next_back())
                        && (s.folder == "."
                            || !s
                                .folder
                                .split('/')
                                .any(|part| part.is_empty() || part == ".." || part == "."))
                })
                .cloned()
                .unwrap_or(source)
        })
        .collect())
}
fn installed_source(root: &Path, skill: Skill) -> Result<Skill, String> {
    let file = package_path(root, &skill.id)?.join("source.json");
    if !file.exists() {
        return Ok(skill);
    }
    let metadata = fs::symlink_metadata(&file).map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 256 * 1024 {
        return Err("Некорректная запись скилла".into());
    }
    let bytes = fs::read(file).map_err(|e| e.to_string())?;
    let stored: Skill = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if stored.id != skill.id {
        return Err("Некорректная запись скилла".into());
    }
    Ok(stored)
}
#[tauri::command]
pub async fn catalog_refresh(
    app: tauri::AppHandle,
    state: State<'_, SkillsState>,
    force: bool,
    cached_only: Option<bool>,
) -> Result<serde_json::Value, String> {
    let _refresh = state.refresh.lock().await;
    let directory = crate::storage::resolved_root(&app)?.join("catalog");
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let (adapter, models) = tokio::join!(
        crate::tools::adapter(
            &app,
            serde_json::json!({"action":"catalog_refresh","root":directory,"force":force,"cachedOnly":cached_only.unwrap_or(false),"config":{}}),
            Arc::new(Notify::new())
        ),
        crate::models_registry::refresh(&app, force, cached_only.unwrap_or(false))
    );
    adapter?;
    let bytes = fs::read(directory.join("catalog.json")).map_err(|e| e.to_string())?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("Каталог слишком большой".into());
    }
    let mut result: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if let Err(error) = models {
        if let Some(errors) = result["errors"].as_array_mut() {
            errors.push(serde_json::json!({"id":"models.dev","error":error}));
        }
    }
    if !cached_only.unwrap_or(false) {
        let _ = skills_check_github_updates(app.clone()).await;
    }
    Ok(result)
}
fn relative_path(path: &str) -> Result<PathBuf, String> {
    if path.is_empty()
        || path.contains('\\')
        || path.contains(':')
        || path.contains('\0')
        || path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err("Некорректный путь ресурса скилла".into());
    }
    let result = PathBuf::from(path);
    if result
        .components()
        .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err("Ресурс находится вне скилла".into());
    }
    Ok(result)
}
fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let path = crate::storage::root(app)?.join("skills");
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    path.canonicalize().map_err(|e| e.to_string())
}
fn package_path(root: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || id.len() > 48
        || !id.as_bytes()[0].is_ascii_lowercase()
        || !id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err("Некорректная команда скилла".into());
    }
    let path = root.join(id);
    if let Ok(metadata) = fs::symlink_metadata(&path) {
        #[cfg(windows)]
        let reparse = {
            use std::os::windows::fs::MetadataExt;
            metadata.file_attributes() & 0x400 != 0
        };
        #[cfg(not(windows))]
        let reparse = false;
        // The ID is exactly one safe path component and the child must be a
        // regular directory, never a symlink/junction/reparse point. Windows app
        // virtualization can translate a normal child into LocalCache while
        // canonicalizing its logical parent elsewhere, so comparing parent
        // strings rejects valid installations. Resolve the validated child once.
        if metadata.file_type().is_symlink() || !metadata.is_dir() || reparse {
            return Err("Некорректная папка установленного скилла".into());
        }
        return path.canonicalize().map_err(|e| e.to_string());
    }
    Ok(path)
}
fn skill_cache(root: &Path, file: &SkillFile) -> Option<std::path::PathBuf> {
    if file.sha256.len() != 64 || !file.sha256.bytes().all(|value| value.is_ascii_hexdigit()) {
        return None;
    }
    let cache = root.join(".download-cache");
    if cache.canonicalize().ok()? != root.canonicalize().ok()?.join(".download-cache") {
        return None;
    }
    Some(cache.join(&file.sha256))
}
fn cached_skill_bytes(root: &Path, file: &SkillFile) -> Option<Vec<u8>> {
    use std::io::Read;
    let path = skill_cache(root, file)?;
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(file.bytes + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    checked_bytes(&bytes, file).ok()?;
    Some(bytes)
}
fn cache_skill_bytes(root: &Path, file: &SkillFile, bytes: &[u8]) {
    use std::io::Write;
    let _ = fs::create_dir_all(root.join(".download-cache"));
    if let Some(path) = skill_cache(root, file) {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|time| time.as_nanos())
            .unwrap_or(0);
        let pending = path.with_extension(format!("pending-{nonce}"));
        if let Ok(mut output) = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&pending)
        {
            if output.write_all(bytes).is_ok() {
                drop(output);
                let _ = fs::rename(&pending, &path);
            }
            let _ = fs::remove_file(pending);
        }
    }
}
fn checked_bytes(bytes: &[u8], file: &SkillFile) -> Result<(), String> {
    if bytes.len() as u64 != file.bytes || format!("{:x}", Sha256::digest(bytes)) != file.sha256 {
        return Err(format!(
            "Файл {} не совпадает с проверенной версией",
            file.path
        ));
    }
    std::str::from_utf8(bytes).map_err(|_| "Ресурс скилла должен быть текстом UTF-8")?;
    Ok(())
}
fn resource(package: &Path, file: &SkillFile) -> Result<String, String> {
    let path = package.join(relative_path(&file.path)?);
    let metadata = fs::symlink_metadata(&path)
        .map_err(|_| "Файл скилла не найден. Установите скилл заново")?;
    if !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.len() != file.bytes
        || !path
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(package.canonicalize().map_err(|e| e.to_string())?)
    {
        return Err("Ресурс скилла изменён или находится вне пакета".into());
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    checked_bytes(&bytes, file)?;
    String::from_utf8(bytes).map_err(|e| e.to_string())
}
fn receipt(root: &Path, skill: &Skill) -> Result<InstalledSkill, String> {
    let package = package_path(root, &skill.id)?;
    let marker = package.join("installed.json");
    let metadata = fs::symlink_metadata(&marker).map_err(|_| "Скилл не установлен")?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 4096 {
        return Err("Некорректная запись установки".into());
    }
    let installed: InstalledSkill =
        serde_json::from_slice(&fs::read(marker).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    if installed.id != skill.id || installed.revision != skill.revision {
        return Err("Версия установленного скилла не совпадает с каталогом".into());
    }
    for file in &skill.files {
        resource(&package, file)?;
    }
    Ok(installed)
}

async fn install_files(
    client: &reqwest::Client,
    root: &Path,
    skill: &Skill,
    base: &str,
    progress: impl Fn(SkillProgress),
) -> Result<InstalledSkill, String> {
    let destination = package_path(root, &skill.id)?;
    if destination.exists() {
        let previous =
            installed_source(root, selected(&skill.id).unwrap_or_else(|_| skill.clone()))?;
        let installed = receipt(root, &previous)?;
        if installed.revision == skill.revision {
            return Ok(installed);
        }
    }
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let stage = root.join(format!(".install-{}-{nonce}", skill.id));
    fs::create_dir(&stage).map_err(|e| e.to_string())?;
    let result = async {
        let total = skill.files.iter().map(|file| file.bytes).sum();
        let mut downloaded = 0;
        progress(SkillProgress {
            phase: "downloading",
            downloaded_bytes: 0,
            total_bytes: total,
        });
        if skill.files.is_empty() || total > 2 * 1024 * 1024 {
            return Err("Некорректный размер пакета скилла".into());
        }
        for file in &skill.files {
            let target = stage.join(relative_path(&file.path)?);
            if let Some(bytes) = cached_skill_bytes(root, file) {
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                fs::write(&target, bytes).map_err(|e| e.to_string())?;
                downloaded += file.bytes;
                progress(SkillProgress {
                    phase: "downloading",
                    downloaded_bytes: downloaded,
                    total_bytes: total,
                });
                continue;
            }
            let url = format!(
                "{base}/{}/{}/{}",
                skill.repository, skill.revision, file.source
            );
            let mut response = client
                .get(url)
                .send()
                .await
                .map_err(|e| format!("Не удалось скачать скилл с GitHub: {e}"))?;
            if !response.status().is_success() {
                return Err(format!(
                    "GitHub вернул HTTP {} при загрузке {}",
                    response.status().as_u16(),
                    file.path
                ));
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
                if bytes.len() as u64 + chunk.len() as u64 > file.bytes {
                    return Err("Размер загрузки превышает проверенный размер".into());
                }
                bytes.extend_from_slice(&chunk);
                progress(SkillProgress {
                    phase: "downloading",
                    downloaded_bytes: downloaded + bytes.len() as u64,
                    total_bytes: total,
                });
            }
            checked_bytes(&bytes, file)?;
            cache_skill_bytes(root, file, &bytes);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::write(&target, bytes).map_err(|e| e.to_string())?;
            downloaded += file.bytes;
        }
        progress(SkillProgress {
            phase: "installing",
            downloaded_bytes: total,
            total_bytes: total,
        });
        let installed = InstalledSkill {
            id: skill.id.clone(),
            revision: skill.revision.clone(),
            installed_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|e| e.to_string())?
                .as_secs(),
        };
        fs::write(
            stage.join("installed.json"),
            serde_json::to_vec(&installed).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        fs::write(
            stage.join("source.json"),
            serde_json::to_vec(skill).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        let previous = root.join(format!(".previous-{}-{nonce}", skill.id));
        if destination.exists() {
            fs::rename(&destination, &previous).map_err(|e| e.to_string())?;
        }
        if let Err(error) = fs::rename(&stage, &destination) {
            if previous.exists() {
                let _ = fs::rename(&previous, &destination);
            }
            return Err(error.to_string());
        }
        progress(SkillProgress {
            phase: "done",
            downloaded_bytes: total,
            total_bytes: total,
        });
        Ok(installed)
    }
    .await;
    // Only this operation's staging directory may be removed, never a committed install.
    if stage.exists() {
        let _ = fs::remove_dir_all(&stage);
    }
    result
}
#[tauri::command]
pub fn skills_list(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let root = root(&app)?;
    let available = available_catalog(&root)?;
    let mut catalog = available
        .iter()
        .cloned()
        .map(|skill| installed_source(&root, skill))
        .collect::<Result<Vec<_>, _>>()?;
    for mut legacy in retired_catalog()
        .into_iter()
        .filter(|s| root.join(&s.id).exists())
    {
        let reason = legacy.retired_reason.clone();
        legacy = installed_source(&root, legacy)?;
        legacy.retired_reason = reason;
        catalog.push(legacy);
    }
    let custom = custom_catalog(&root)?;
    catalog.extend(custom.clone());
    let mut installed = Vec::new();
    let mut damaged = Vec::new();
    for skill in &catalog {
        match receipt(&root, skill) {
            Ok(item) => installed.push(item),
            Err(error) if root.join(&skill.id).exists() => {
                damaged.push(serde_json::json!({"id":skill.id,"error":error}))
            }
            Err(_) => {}
        }
    }
    for skill in builtins() {
        installed.push(InstalledSkill {
            id: skill.id,
            revision: skill.revision,
            installed_at: 0,
        });
    }
    let mut updates: Vec<String> = available
        .iter()
        .filter(|s| {
            installed
                .iter()
                .any(|i| i.id == s.id && i.revision != s.revision)
        })
        .map(|s| s.id.clone())
        .collect();
    for gh_update in skills_github::cached_github_updates(&root) {
        if installed
            .iter()
            .any(|i| i.id == gh_update.id && i.revision != gh_update.latest_revision)
            && !updates.contains(&gh_update.id)
        {
            updates.push(gh_update.id);
        }
    }
    Ok(
        serde_json::json!({"installed":installed,"damaged":damaged,"custom":custom,"catalog":catalog.into_iter().filter(|s|s.origin!="user").collect::<Vec<_>>(),"updates":updates}),
    )
}
#[tauri::command]
pub async fn skills_availability(
    app: tauri::AppHandle,
    state: State<'_, SkillsState>,
) -> Result<HashMap<String, bool>, String> {
    let _refresh = state.refresh.lock().await;
    let root = root(&app)?;
    let cache_path = root.join("availability.json");
    let mut cache: Availability = fs::read(&cache_path)
        .ok()
        .filter(|bytes| bytes.len() < 16384)
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_secs();
    let entries = available_catalog(&root)?;
    if now.saturating_sub(cache.checked_at) < 86400
        && entries
            .iter()
            .all(|skill| cache.revisions.get(&skill.id) == Some(&skill.revision))
    {
        return Ok(cache.available);
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    for skill in &entries {
        // A temporary network failure retains the last known availability. A deleted source hides the library card.
        let mut missing = false;
        let mut complete = true;
        for file in &skill.files {
            match client
                .head(format!(
                    "https://raw.githubusercontent.com/{}/{}/{}",
                    skill.repository, skill.revision, file.source
                ))
                .send()
                .await
            {
                Ok(response) if [404, 410].contains(&response.status().as_u16()) => {
                    missing = true;
                    break;
                }
                Ok(response) if response.status().is_success() => {}
                _ => {
                    complete = false;
                    break;
                }
            }
        }
        if missing {
            cache.available.insert(skill.id.clone(), false);
        } else if complete {
            cache.available.insert(skill.id.clone(), true);
        }
        cache
            .revisions
            .insert(skill.id.clone(), skill.revision.clone());
    }
    cache.checked_at = now;
    let temporary = root.join("availability.tmp");
    fs::write(
        &temporary,
        serde_json::to_vec(&cache).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    // Windows cannot rename over an existing file; the cache is optional and never the install record.
    if cache_path.exists() {
        fs::remove_file(&cache_path).map_err(|e| e.to_string())?;
    }
    fs::rename(temporary, cache_path).map_err(|e| e.to_string())?;
    Ok(cache.available)
}
#[tauri::command]
pub async fn skills_install(
    app: tauri::AppHandle,
    state: State<'_, SkillsState>,
    id: String,
    on_event: Channel<SkillProgress>,
) -> Result<InstalledSkill, String> {
    let (_operation, cancel) = begin(&state, &id)?;
    let root = root(&app)?;
    let skill = available_catalog(&root)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or("Скилл отсутствует в каталоге")?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())?;
    // Cancellation drops the HTTP future. Remove only this ID's temporary installation directories.
    let result = tokio::select! {
        result = tokio::time::timeout(Duration::from_secs(120), install_files(&client, &root, &skill, "https://raw.githubusercontent.com", |event| { let _ = on_event.send(event); })) => result.map_err(|_| "Истекло время загрузки скилла".to_string()).and_then(|result| result),
        _ = cancel.notified() => Err("Установка отменена".into()),
    };
    if let Ok(entries) = fs::read_dir(&root) {
        let prefix = format!(".install-{id}-");
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().starts_with(&prefix)
                && entry
                    .file_type()
                    .is_ok_and(|kind| kind.is_dir() && !kind.is_symlink())
            {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
    result
}
#[tauri::command]
pub fn skills_cancel(state: State<SkillsState>, id: String) -> Result<(), String> {
    if id.is_empty() || id.len() > 48 {
        return Err("Некорректная команда скилла".into());
    }
    if let Some(cancel) = state
        .active
        .lock()
        .map_err(|_| "Ошибка менеджера скиллов")?
        .get(&id)
    {
        cancel.notify_one();
    }
    Ok(())
}
#[tauri::command]
pub fn skills_remove(
    app: tauri::AppHandle,
    state: State<SkillsState>,
    id: String,
) -> Result<(), String> {
    if builtins().iter().any(|skill| skill.id == id) {
        return Err("Встроенный навык нельзя удалить".into());
    }
    let (_operation, _) = begin(&state, &id)?;
    let root = root(&app)?;
    remove_package(&root, &id)
}
fn remove_package(root: &Path, id: &str) -> Result<(), String> {
    let path = package_path(root, id)?;
    if path.exists() {
        fs::remove_dir_all(path).map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[tauri::command]
pub fn skills_read(
    app: tauri::AppHandle,
    id: String,
    path: String,
) -> Result<serde_json::Value, String> {
    if builtins().iter().any(|skill| skill.id == id) {
        if path != "SKILL.md" {
            return Err("Ресурс встроенного скилла не найден".into());
        }
        return Ok(
            serde_json::json!({"id":id,"path":path,"content":include_str!("../../tools/builtin-skills/create-skill/SKILL.md"),"resources":["SKILL.md"],"source":"builtin:create-skill"}),
        );
    }
    let root = root(&app)?;
    let skill = available_catalog(&root)?
        .into_iter()
        .chain(retired_catalog())
        .find(|s| s.id == id)
        .map(|skill| installed_source(&root, skill))
        .transpose()?
        .or_else(|| {
            custom_catalog(&root)
                .ok()?
                .into_iter()
                .find(|skill| skill.id == id)
        })
        .ok_or("Скилл не установлен")?;
    receipt(&root, &skill)?;
    let file = skill
        .files
        .iter()
        .find(|file| file.path == path)
        .ok_or("Ресурс отсутствует в установленном скилле")?;
    Ok(
        serde_json::json!({"id":id,"path":path,"content":resource(&package_path(&root,&id)?,file)?,"resources":skills_github::visible_resources(&skill, &path),"source":if skill.origin=="user" {format!("personal:{}",skill.id)}else{format!("https://github.com/{}/tree/{}/{}",skill.repository,skill.revision,skill.folder)}}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    #[test]
    fn package_paths_accept_normal_directories_and_reject_unsafe_children() {
        let base = std::env::temp_dir().join(format!(
            "cosmocode-package-path-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let root = base.join("skills");
        fs::create_dir_all(root.join("valid-skill")).unwrap();
        fs::write(root.join("not-a-directory"), "x").unwrap();
        assert_eq!(
            package_path(&root, "valid-skill").unwrap(),
            root.join("valid-skill").canonicalize().unwrap()
        );
        assert!(package_path(&root, "not-a-directory").is_err());
        for id in ["../escape", "a/b", "a\\b", "C:escape", "", ".hidden"] {
            assert!(package_path(&root, id).is_err());
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let outside = base.join("outside");
            fs::create_dir(&outside).unwrap();
            let link = root.join("linked-skill");
            let output = std::process::Command::new("cmd.exe")
                .args(["/C", "mklink", "/J"])
                .arg(&link)
                .arg(&outside)
                .creation_flags(0x08000000)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(package_path(&root, "linked-skill").is_err());
            fs::remove_dir(&link).unwrap();
            assert!(outside.is_dir());
        }
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    #[ignore = "Read-only verification of an explicitly supplied existing skill root"]
    fn installed_profile_skill_paths_are_readable() {
        let supplied = std::env::var_os("COSMOCODE_SKILL_VERIFY_ROOT")
            .expect("Explicit read-only skills root required");
        let root = PathBuf::from(supplied).canonicalize().unwrap();
        let mut verified = 0;
        for skill in available_catalog(&root)
            .unwrap()
            .into_iter()
            .chain(retired_catalog())
        {
            if !root.join(&skill.id).exists() {
                continue;
            }
            let stored = installed_source(&root, skill).unwrap();
            receipt(&root, &stored).unwrap();
            println!("Verified installed skill {}", stored.id);
            verified += 1;
        }
        for skill in custom_catalog(&root).unwrap() {
            receipt(&root, &skill).unwrap();
            println!("Verified personal skill {}", skill.id);
            verified += 1;
        }
        assert!(verified > 0, "No installed skills in supplied profile");
    }
    #[test]
    fn retired_skills_stay_known_and_stale_cache_cannot_restore_library_entries() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-retired-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let skills = root.join("skills");
        fs::create_dir_all(root.join("catalog")).unwrap();
        fs::create_dir_all(&skills).unwrap();
        let skills = skills.canonicalize().unwrap();
        fs::write(
            root.join("catalog/catalog.json"),
            serde_json::to_vec(&serde_json::json!({"skills":known_catalog()})).unwrap(),
        )
        .unwrap();
        let active = available_catalog(&skills).unwrap();
        assert_eq!(active.len(), catalog().len());
        for legacy in retired_catalog() {
            assert!(legacy.retired_reason.is_some());
            assert!(selected(&legacy.id).is_ok());
            assert!(!active.iter().any(|s| s.id == legacy.id));
            let folder = skills.join(&legacy.id);
            fs::create_dir_all(&folder).unwrap();
            let mut stored = legacy.clone();
            stored.revision = "a".repeat(40);
            stored.details = "Previously installed source".into();
            fs::write(
                folder.join("source.json"),
                serde_json::to_vec(&stored).unwrap(),
            )
            .unwrap();
            let loaded = installed_source(&skills, legacy).unwrap();
            assert_eq!(loaded.revision, stored.revision);
            assert_eq!(loaded.details, stored.details);
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    #[ignore = "requires pinned skill fixture files; run prepare-skill-fixtures then --ignored explicitly"]
    fn pinned_catalog_and_resources_are_complete() {
        let entries = catalog();
        assert!(!entries.is_empty());
        assert_eq!(
            entries
                .iter()
                .map(|entry| &entry.id)
                .collect::<std::collections::HashSet<_>>()
                .len(),
            entries.len()
        );
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/.skills-fixtures");
        for skill in entries {
            assert_eq!(skill.revision.len(), 40);
            assert!(skill.files.iter().any(|file| file.path == "SKILL.md"));
            assert!(skill
                .files
                .iter()
                .any(|file| file.path == "LICENSE" || file.path == "LICENSE.txt"));
            for file in &skill.files {
                let bytes = fs::read(fixtures.join(&skill.id).join(&file.path)).unwrap();
                checked_bytes(&bytes, file).unwrap();
            }
        }
    }
    #[test]
    fn rejects_traversal_and_changed_downloads() {
        for path in [
            "../SKILL.md",
            "/SKILL.md",
            "a/../../x",
            "C:/x",
            "a\\x",
            "a//x",
            "./x",
        ] {
            assert!(relative_path(path).is_err(), "{path}");
        }
        assert!(relative_path("references/PROPERTIES.md").is_ok());
        let file = catalog()[0].files[0].clone();
        assert!(checked_bytes(b"tampered", &file).is_err());
    }
    #[tokio::test(flavor = "current_thread")]
    #[ignore = "requires pinned skill fixture files; run prepare-skill-fixtures then --ignored explicitly"]
    async fn installs_complete_package_and_rejects_corrupt_download_atomically() {
        for skill in catalog() {
            for corrupt in [false, true] {
                let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("../tests/.skills-fixtures")
                    .join(&skill.id);
                let mut responses: Vec<Vec<u8>> = skill
                    .files
                    .iter()
                    .map(|file| fs::read(fixture.join(&file.path)).unwrap())
                    .collect();
                if corrupt {
                    responses.last_mut().unwrap()[0] ^= 1;
                }
                let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
                let base = format!("http://{}", listener.local_addr().unwrap());
                listener.set_nonblocking(true).unwrap();
                let server = std::thread::spawn(move || {
                    for bytes in responses {
                        let deadline = std::time::Instant::now() + Duration::from_secs(5);
                        let (mut stream, _) = loop {
                            match listener.accept() {
                                Ok(value) => break value,
                                Err(error)
                                    if error.kind() == std::io::ErrorKind::WouldBlock
                                        && std::time::Instant::now() < deadline =>
                                {
                                    std::thread::sleep(Duration::from_millis(5))
                                }
                                Err(error) => panic!("Fixture HTTP request not received: {error}"),
                            }
                        };
                        stream.set_nonblocking(false).unwrap();
                        stream
                            .set_read_timeout(Some(Duration::from_secs(5)))
                            .unwrap();
                        {
                            let mut reader = BufReader::new(&mut stream);
                            loop {
                                let mut line = String::new();
                                if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                                    break;
                                }
                            }
                        }
                        write!(
                            stream,
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            bytes.len()
                        )
                        .unwrap();
                        stream.write_all(&bytes).unwrap();
                    }
                });
                let root = std::env::temp_dir().join(format!(
                    "cosmocode-skills-test-{}",
                    SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .unwrap()
                        .as_nanos()
                ));
                fs::create_dir(&root).unwrap();
                let root = root.canonicalize().unwrap();
                let client = reqwest::Client::builder()
                    .no_proxy()
                    .timeout(Duration::from_secs(5))
                    .build()
                    .unwrap();
                let result = install_files(&client, &root, &skill, &base, |_| {}).await;
                server.join().unwrap();
                if corrupt {
                    assert!(result.is_err());
                    assert!(!root.join(&skill.id).exists());
                    // Only fully verified download-cache files may survive a failed install.
                    for entry in fs::read_dir(&root).unwrap().flatten() {
                        assert_eq!(entry.file_name(), ".download-cache");
                        for cached in fs::read_dir(entry.path()).unwrap().flatten() {
                            let name = cached.file_name().to_string_lossy().into_owned();
                            let file = skill.files.iter().find(|file| file.sha256 == name).unwrap();
                            checked_bytes(&fs::read(cached.path()).unwrap(), file).unwrap();
                        }
                    }
                } else {
                    assert!(result.is_ok());
                    assert_eq!(receipt(&root, &skill).unwrap().revision, skill.revision);
                    // A second install keeps the existing verified package without another download.
                    assert!(
                        install_files(&client, &root, &skill, "http://127.0.0.1:1", |_| {})
                            .await
                            .is_ok()
                    );
                    remove_package(&root, &skill.id).unwrap();
                    assert!(!root.join(&skill.id).exists());
                    assert!(
                        install_files(&client, &root, &skill, "http://127.0.0.1:1", |_| {})
                            .await
                            .is_ok(),
                        "Verified files must reinstall without network after interruption/removal"
                    );
                    remove_package(&root, &skill.id).unwrap();
                }
                fs::remove_dir_all(root).unwrap();
            }
        }
    }
}
fn custom_catalog(root: &Path) -> Result<Vec<Skill>, String> {
    let mut skills = Vec::new();
    for entry in fs::read_dir(root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_type().map_err(|e| e.to_string())?.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        if known_catalog()
            .iter()
            .chain(builtins().iter())
            .any(|skill| skill.id == id)
        {
            continue;
        }
        let Ok(package) = package_path(root, &id) else {
            continue;
        };
        let manifest = package.join("personal.json");
        let Ok(meta) = fs::symlink_metadata(&manifest) else {
            continue;
        };
        if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > 128 * 1024 {
            continue;
        }
        let Ok(skill) =
            serde_json::from_slice::<Skill>(&fs::read(manifest).map_err(|e| e.to_string())?)
        else {
            continue;
        };
        let file_limit = if skill.collection.is_some() { 257 } else { 33 };
        if skill.id == id
            && skill.origin == "user"
            && skill.files.len() <= file_limit
            && skill
                .files
                .iter()
                .all(|file| file.bytes <= 1024 * 1024 && relative_path(&file.path).is_ok())
        {
            skills.push(skill);
        }
    }
    Ok(skills)
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PersonalResource {
    path: String,
    content: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PersonalSkill {
    id: String,
    name: String,
    description: String,
    instructions: String,
    #[serde(default)]
    resources: Vec<PersonalResource>,
}
fn create_personal(root: &Path, input: PersonalSkill) -> Result<Skill, String> {
    let destination = package_path(root, &input.id)?;
    if destination.exists()
        || known_catalog()
            .iter()
            .chain(builtins().iter())
            .any(|skill| skill.id == input.id)
    {
        return Err("Эта команда уже занята другим скиллом".into());
    }
    if input.name.trim().is_empty()
        || input.name.len() > 240
        || input.description.trim().is_empty()
        || input.description.len() > 2000
        || input.instructions.trim().len() < 20
        || input.instructions.len() > 256 * 1024
        || input.resources.len() > 32
    {
        return Err("Заполните название, описание и инструкции скилла".into());
    }
    let content = format!(
        "---\nname: {}\ndescription: {}\n---\n\n{}\n",
        input.id,
        serde_json::to_string(&input.description).map_err(|e| e.to_string())?,
        input.instructions.trim()
    );
    let mut resources = vec![PersonalResource {
        path: "SKILL.md".into(),
        content,
    }];
    resources.extend(input.resources);
    let mut seen = std::collections::HashSet::new();
    let mut total = 0;
    for file in &resources {
        relative_path(&file.path)?;
        if !seen.insert(file.path.to_ascii_lowercase())
            || !file.path.ends_with(".md")
                && !file.path.ends_with(".txt")
                && !file.path.ends_with(".json")
            || file.content.len() > 1024 * 1024
            || file.path.len() > 180
            || file.path.split('/').any(|part| {
                part.ends_with('.')
                    || part.ends_with(' ')
                    || ["con", "prn", "aux", "nul", "com1", "lpt1"].contains(
                        &part
                            .split('.')
                            .next()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .as_str(),
                    )
            })
        {
            return Err("Некорректный ресурс скилла".into());
        }
        total += file.content.len();
    }
    if total > 2 * 1024 * 1024 {
        return Err("Скилл превышает 2 МБ".into());
    }
    let files = resources
        .iter()
        .map(|file| SkillFile {
            path: file.path.clone(),
            source: String::new(),
            bytes: file.content.len() as u64,
            sha256: format!("{:x}", Sha256::digest(file.content.as_bytes())),
        })
        .collect::<Vec<_>>();
    let revision = files
        .iter()
        .map(|file| file.sha256.as_str())
        .collect::<Vec<_>>()
        .join("");
    let skill = Skill {
        id: input.id,
        name: input.name,
        description: input.description.clone(),
        details: input.description,
        capabilities: vec![],
        author: "Вы".into(),
        license: "Личный навык".into(),
        repository: String::new(),
        revision: format!("{:x}", Sha256::digest(revision.as_bytes())),
        folder: String::new(),
        license_source: String::new(),
        keywords: String::new(),
        files,
        origin: "user".into(),
        retired_reason: None,
        collection: None,
    };
    let stage = root.join(format!(
        ".create-{}-{}",
        skill.id,
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos()
    ));
    fs::create_dir(&stage).map_err(|e| e.to_string())?;
    let result = (|| {
        for file in &resources {
            let target = stage.join(&file.path);
            fs::create_dir_all(target.parent().ok_or("Нет папки ресурса")?)
                .map_err(|e| e.to_string())?;
            fs::write(target, &file.content).map_err(|e| e.to_string())?;
        }
        fs::write(
            stage.join("personal.json"),
            serde_json::to_vec(&skill).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        fs::write(
            stage.join("installed.json"),
            serde_json::to_vec(&InstalledSkill {
                id: skill.id.clone(),
                revision: skill.revision.clone(),
                installed_at: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_err(|e| e.to_string())?
                    .as_secs(),
            })
            .map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        fs::rename(&stage, &destination).map_err(|e| e.to_string())?;
        receipt(root, &skill)?;
        Ok(skill)
    })();
    if stage.exists() {
        let _ = fs::remove_dir_all(stage);
    }
    result
}
#[tauri::command]
pub fn skills_create(
    app: tauri::AppHandle,
    state: State<SkillsState>,
    tools: State<crate::tools::ToolState>,
    request_id: String,
    input: PersonalSkill,
    approved: bool,
) -> Result<serde_json::Value, String> {
    if crate::tools::allow_managed_write(&tools, &request_id)? && !approved {
        return Err("Создание скилла требует подтверждения".into());
    }
    let (_operation, _) = begin(&state, "personal-create")?;
    let root = root(&app)?;
    // Aliases share the same slash namespace with new skill IDs.
    let preferences = crate::storage::preference(&app, "cosmocode.skill-commands.v1")?;
    if preferences.as_object().is_some_and(|aliases| {
        aliases
            .values()
            .any(|value| value.as_str() == Some(&input.id))
    }) {
        return Err("Эта команда уже занята другим скиллом".into());
    }
    let skill = create_personal(&root, input)?;
    Ok(
        serde_json::json!({"id":skill.id,"command":format!("/{}",skill.id),"created":true,"verification":{"status":"verified"},"skill":skill}),
    )
}

#[tauri::command]
pub fn skills_create_policy(
    tools: State<crate::tools::ToolState>,
    request_id: String,
) -> Result<serde_json::Value, String> {
    Ok(
        serde_json::json!({"requiresApproval":crate::tools::allow_managed_write(&tools,&request_id)?}),
    )
}
#[cfg(test)]
mod personal_tests {
    use super::*;
    fn input(id: &str) -> PersonalSkill {
        PersonalSkill{id:id.into(),name:"Сводка заметок".into(),description:"Краткая сводка по заметкам пользователя".into(),instructions:"Прочитай предоставленные заметки и составь сводку с решениями и открытыми вопросами.".into(),resources:vec![PersonalResource{path:"references/format.md".into(),content:"Решения, задачи, вопросы.".into()}]}
    }
    #[test]
    fn personal_skill_roundtrip_preserves_references_and_cannot_overwrite() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-personal-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let skill = create_personal(&root, input("meeting-summary")).unwrap();
        let listed = custom_catalog(&root).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, skill.id);
        receipt(&root, &skill).unwrap();
        assert!(resource(&root.join(&skill.id), &skill.files[0])
            .unwrap()
            .contains("name: meeting-summary"));
        assert_eq!(
            resource(&root.join(&skill.id), &skill.files[1]).unwrap(),
            "Решения, задачи, вопросы."
        );
        assert!(create_personal(&root, input("meeting-summary")).is_err());
        assert!(create_personal(&root, input("create-skill")).is_err());
        for invalid in ["../escape", "Имя", "/invalid", "two words", "1bad"] {
            assert!(create_personal(&root, input(invalid)).is_err());
        }
        let mut bad = input("bad-path");
        bad.resources[0].path = "../outside.md".into();
        assert!(create_personal(&root, bad).is_err());
        assert!(!root.join("bad-path").exists());
        let mut bad = input("duplicates");
        bad.resources.push(PersonalResource {
            path: "skill.MD".into(),
            content: "duplicate".into(),
        });
        assert!(create_personal(&root, bad).is_err());
        remove_package(&root, &skill.id).unwrap();
        assert!(custom_catalog(&root).unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod offline_catalog_tests {
    #[test]
    fn catalog_metadata_has_pins_and_required_files() {
        let entries = super::catalog();
        assert!(!entries.is_empty());
        let mut ids = std::collections::HashSet::new();
        for e in entries {
            assert!(ids.insert(e.id.clone()));
            assert_eq!(e.revision.len(), 40);
            assert!(e.files.iter().any(|f| f.path == "SKILL.md"));
            assert!(e
                .files
                .iter()
                .any(|f| f.path == "LICENSE" || f.path == "LICENSE.txt"));
        }
    }
}
