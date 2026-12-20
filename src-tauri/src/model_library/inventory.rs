use sha2::{Digest, Sha256};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_manifest_identity_and_traversal_are_not_library_entries() {
        let base = std::env::temp_dir().join(format!(
            "cosmocode-library-boundary-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(base.join("entry")).unwrap();
        fs::write(base.join("outside.bin"), b"preserve").unwrap();
        fs::write(base.join("entry/weights.bin"), b"model").unwrap();
        let mut manifest = serde_json::json!({
            "id":"other", "repo":"test/model", "revision":"fixed", "task":"text-generation",
            "bytes":5, "installedAt":1,
            "files":[{"path":"weights.bin", "bytes":5}]
        });
        let path = base.join("entry/installed.json");
        fs::write(&path, manifest.to_string()).unwrap();
        assert!(scan_library(&base).unwrap().is_empty());
        manifest["id"] = serde_json::json!("entry");
        manifest["files"][0]["path"] = serde_json::json!("../outside.bin");
        fs::write(&path, manifest.to_string()).unwrap();
        assert!(scan_library(&base).unwrap().is_empty());
        assert_eq!(fs::read(base.join("outside.bin")).unwrap(), b"preserve");
        assert!(path.exists());
        fs::remove_dir_all(&base).unwrap();
    }
}
// Reads completed manifests and existing Ollama stores; never downloads or activates weights.
use super::manifest::{measure_pending_bytes, valid_file, valid_id};
use super::variants::shards;
use super::{
    root, InstalledModel, LocalGguf, PendingLibraryDownload, PendingManifest, PENDING_MANIFEST,
};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

pub(super) fn scan_pending(base: &Path) -> Result<Vec<PendingLibraryDownload>, String> {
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

pub(super) fn scan_library(base: &Path) -> Result<Vec<InstalledModel>, String> {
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

pub(super) fn ollama_folder(model: &str) -> Result<PathBuf, String> {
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

pub(super) fn resolve_ollama_file(base: &Path, model: &str) -> Result<PathBuf, String> {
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

pub(super) fn installed_ggufs(root: &Path, wanted: Option<&str>) -> Result<Vec<LocalGguf>, String> {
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
            .filter(|f| is_projector(&f.path) && f.path.to_ascii_lowercase().ends_with(".gguf"))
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
pub(super) fn ollama_models_root() -> Option<PathBuf> {
    std::env::var_os("OLLAMA_MODELS")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .map(|home| PathBuf::from(home).join(".ollama/models"))
        })
        .filter(|dir| dir.is_dir())
}
pub(super) fn scan_ollama_blob_store(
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
pub(super) fn missing_shard_diagnostic(root: &Path, wanted: &str) -> Option<String> {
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
