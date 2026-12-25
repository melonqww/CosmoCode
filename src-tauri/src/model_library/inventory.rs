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
use super::vision_projectors as vision;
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
    items.sort_by_key(|a| std::cmp::Reverse(a.started_at));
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
                        valid_file(&file.path)
                            && (is_projector_name(&file.path)
                                || super::mtp_companions::is_head_name(&file.path)
                                || entry.path().join(&file.path).is_file())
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

fn is_projector_name(path: &str) -> bool {
    let p = path.to_ascii_lowercase();
    p.ends_with(".gguf") && (p.contains("mmproj") || p.contains("projector"))
}

fn projector_digest(base: String, projector: Option<&PathBuf>) -> String {
    let Some(p) = projector else {
        return base;
    };
    let mut hash = Sha256::new();
    hash.update(base);
    if let Ok(m) = p.metadata() {
        hash.update(format!("{:?}:{:?}:{}", p, m.modified(), m.len()));
    }
    format!("{:x}", hash.finalize())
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
        let is_projector = is_projector_name;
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
        let first_projector = projectors.iter().find_map(|f| resolve(&f.path));
        let single_primary = entry
            .files
            .iter()
            .filter(|f| {
                !is_projector(&f.path)
                    && !super::mtp_companions::is_head_name(&f.path)
                    && shards(&f.path).is_some()
            })
            .count()
            == 1;
        for model in &entry.files {
            if is_projector(&model.path) || super::mtp_companions::is_head_name(&model.path) {
                continue;
            }
            let declared_image = super::image_catalog::declared_primary(&entry, model);
            if super::image_catalog::curated_revision(&entry) && !declared_image {
                continue;
            }
            let parts = if declared_image {
                vec![model.path.clone()]
            } else if let Some(parts) = shards(&model.path) {
                parts
            } else {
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
            let pinned_image = files
                .first()
                .and_then(|f| super::image_catalog::pinned_primary_valid(f));
            if (declared_image && pinned_image != Some(true)) || pinned_image == Some(false) {
                continue;
            }
            let mut hash = Sha256::new();
            hash.update(&entry.revision);
            hash.update(&name);
            for p in files.iter().chain(first_projector.iter()) {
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
            // A repository task alone does not turn a text encoder into diffusion weights.
            let is_image_task = pinned_image == Some(true);
            let meta = if let Some(m) = cached {
                m
            } else {
                let m = if pinned_image == Some(true)
                    && !model.path.to_ascii_lowercase().ends_with(".gguf")
                {
                    crate::gguf::Metadata {
                        bytes: model.bytes,
                        split_count: 1,
                        ..Default::default()
                    }
                } else if let Ok(meta) = crate::gguf::inspect(&files) {
                    meta
                } else {
                    continue;
                };
                let is_diffusion = is_image_task
                    || crate::models_registry::image_params::is_local_diffusion_arch(m.arch());
                if !is_diffusion
                    && (m.number("block_count") == 0
                        || m.kv_bytes().is_none()
                        || m.number("pooling_type") > 0
                        || matches!(m.arch(), "clip" | "mmproj" | "bert" | "gemma4-assistant"))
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
            let is_image_generator = is_image_task
                || crate::models_registry::image_params::is_local_diffusion_arch(meta.arch());
            let declared_source = if !is_image_generator {
                vision::declared(&entry, &meta)
            } else {
                None
            };
            let projector = if is_image_generator {
                None
            } else {
                // The manifest pairs one primary variant with its explicitly downloaded projector.
                let declared = if single_primary {
                    projectors.iter().find_map(|f| {
                        resolve(&f.path).filter(|path| vision::validated(path, Some(f), &meta))
                    })
                } else {
                    None
                };
                declared
                    .or_else(|| {
                        files.first().and_then(|file| {
                            super::companion_sources::paths(root, file, ["vision_projector"], &meta)
                                [0]
                            .clone()
                        })
                    })
                    .or_else(|| {
                        declared_source
                            .as_ref()
                            .and_then(|s| vision::cached_file(root, &s.file, &meta))
                    })
                    .or_else(|| files.first().and_then(|file| vision::manual(file, &meta)))
            };
            let missing_components = if is_image_generator {
                files
                    .first()
                    .map(|f| {
                        super::components::detect_missing_components(&name, meta.arch(), f, root)
                    })
                    .unwrap_or_default()
            } else if projector.is_none() && meta.expects_vision_projector() {
                let found = files
                    .first()
                    .map(|f| {
                        super::companion_sources::missing(root, f, &["vision_projector"], &meta)
                    })
                    .unwrap_or_default();
                if found.iter().any(|c| !c.repo.is_empty()) {
                    found
                } else if let Some(s) = declared_source.as_ref() {
                    vec![s.component()]
                } else {
                    found
                }
            } else {
                Vec::new()
            };
            let mtp_companion = if !is_image_generator && files.len() == 1 {
                super::mtp_companions::lookup(root, &entry, model, &files[0], &meta)
            } else {
                None
            };
            let mtp_potential = !is_image_generator
                && mtp_companion.is_none()
                && files.len() == 1
                && (super::mtp_companions::potential_local(&files[0], &meta)
                    || super::mtp_companions::receipt_for_manifest(root, model));
            let digest = super::mtp_companions::digest(
                projector_digest(digest, projector.as_ref()),
                mtp_companion.as_ref(),
            );
            out.push(LocalGguf {
                name,
                files,
                projector,
                mtp_companion,
                mtp_potential,
                digest,
                meta,
                is_image_generator,
                missing_components,
            });
        }
    }
    scan_dropin_local_models(root, &mut out, wanted, CACHE.get_or_init(Default::default));
    scan_ollama_blob_store(root, &mut out, wanted, CACHE.get_or_init(Default::default));
    Ok(out)
}

fn is_weight_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "gguf" | "safetensors" | "ckpt"
            )
        })
}

fn is_companion_weight_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("mmproj")
        || super::mtp_companions::is_head_name(name)
        || lower.contains("vae")
        || lower == "ae.safetensors"
        || lower.starts_with("ae_")
        || lower.starts_with("ae-")
        || lower.contains("taesd")
        || lower.contains("clip_l")
        || lower.contains("clip_g")
        || lower.contains("t5xxl")
        || lower.contains("t5_xxl")
        || lower.contains("t5-v1_1-xxl")
        || lower.contains("umt5")
        || lower.contains("text_encoder")
        || lower.contains("text-encoder")
        || lower.starts_with("qwen_3_4b")
        || lower.starts_with("qwen_2.5_vl")
}

fn is_diffusion_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("flux")
        || lower.contains("z-image")
        || lower.contains("z_image")
        || lower.contains("zimage")
        || lower.contains("sdxl")
        || lower.contains("sd_xl")
        || lower.contains("sd3")
        || lower.contains("sd-turbo")
        || lower.contains("sd15")
        || lower.contains("stable-diffusion")
        || lower.contains("chroma")
        || lower.contains("qwen-image")
        || lower.contains("qwen_image")
}

fn register_dropin_file(
    root: &Path,
    dir: &Path,
    folder_label: Option<&str>,
    path: PathBuf,
    out: &mut Vec<LocalGguf>,
    wanted: Option<&str>,
    cache: &Mutex<HashMap<String, Arc<crate::gguf::Metadata>>>,
) {
    let fname = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_owned();
    if fname.is_empty() || is_companion_weight_name(&fname) {
        return;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or(&fname);
    let label = match folder_label {
        Some(f) if !f.eq_ignore_ascii_case("images") && !f.is_empty() => format!("{f}/{stem}"),
        _ => stem.to_owned(),
    };
    let bytes = path.metadata().map(|m| m.len()).unwrap_or(0);
    if bytes == 0 {
        return;
    }

    if ext == "gguf" {
        let Some(parts) = shards(&fname) else {
            return;
        };
        let files: Vec<PathBuf> = parts.iter().map(|p| dir.join(p)).collect();
        if files.iter().any(|p| !p.is_file()) {
            return;
        }
        let mut hasher = Sha256::new();
        hasher.update(b"dropin-gguf:");
        for p in &files {
            if let Ok(md) = p.metadata() {
                hasher.update(format!("{:?}:{:?}:{}", p, md.modified(), md.len()).as_bytes());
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
            let Ok(m) = crate::gguf::inspect(&files) else {
                return;
            };
            let m = Arc::new(m);
            let mut g = cache.lock().unwrap_or_else(|e| e.into_inner());
            if g.len() >= 128 {
                g.clear();
            }
            g.insert(digest.clone(), m.clone());
            m
        };
        let is_diffusion =
            crate::models_registry::image_params::is_local_diffusion_arch(meta.arch())
                || is_diffusion_filename(&fname);
        if is_diffusion {
            let id = format!("local-image:{label}");
            if wanted.is_some_and(|w| w != id) || out.iter().any(|e| e.name == id) {
                return;
            }
            let missing_components =
                super::components::detect_missing_components(&id, meta.arch(), &files[0], root);
            out.push(LocalGguf {
                name: id,
                files,
                projector: None,
                mtp_companion: None,
                mtp_potential: false,
                digest,
                meta,
                is_image_generator: true,
                missing_components,
            });
            return;
        }
        // Standard drop-in LLM GGUF!
        if meta.number("block_count") == 0
            || meta.kv_bytes().is_none()
            || meta.number("pooling_type") > 0
            || matches!(meta.arch(), "clip" | "mmproj" | "bert" | "gemma4-assistant")
        {
            return;
        }
        let id = format!("local:{label}");
        if wanted.is_some_and(|w| w != id) || out.iter().any(|e| e.name == id) {
            return;
        }
        let projector = files.first().and_then(|file| {
            vision::manual(file, &meta).or_else(|| {
                super::companion_sources::paths(root, file, ["vision_projector"], &meta)[0].clone()
            })
        });
        let missing_components = if projector.is_none() && meta.expects_vision_projector() {
            super::companion_sources::missing(root, &files[0], &["vision_projector"], &meta)
        } else {
            vec![]
        };
        let mtp_companion = if files.len() == 1 {
            super::mtp_companions::lookup_local(root, &files[0], &meta)
        } else {
            None
        };
        let mtp_potential = mtp_companion.is_none()
            && files.len() == 1
            && (super::mtp_companions::potential_local(&files[0], &meta)
                || super::mtp_companions::receipt_for_local(root, &files[0]));
        let digest = super::mtp_companions::digest(
            projector_digest(digest, projector.as_ref()),
            mtp_companion.as_ref(),
        );
        out.push(LocalGguf {
            name: id,
            files,
            projector,
            mtp_companion,
            mtp_potential,
            digest,
            meta,
            is_image_generator: false,
            missing_components,
        });
        return;
    }

    // .safetensors / .ckpt -> local diffusion image checkpoint
    let id = format!("local-image:{label}");
    if wanted.is_some_and(|w| w != id) || out.iter().any(|e| e.name == id) {
        return;
    }
    let mut hasher = Sha256::new();
    hasher.update(b"local-image:");
    hasher.update(id.as_bytes());
    if let Ok(md) = path.metadata() {
        hasher.update(format!("{:?}:{}", md.modified(), md.len()).as_bytes());
    }
    let digest = format!("{:x}", hasher.finalize());
    let meta = crate::gguf::Metadata {
        bytes,
        split_count: 1,
        ..Default::default()
    };
    let missing_components = super::components::detect_missing_components(&id, "", &path, root);
    out.push(LocalGguf {
        name: id,
        files: vec![path],
        projector: None,
        mtp_companion: None,
        mtp_potential: false,
        digest,
        meta: Arc::new(meta),
        is_image_generator: true,
        missing_components,
    });
}

/// Scans the universal UserData/models folder (and any subfolders without installed.json)
/// so users can simply drop any LLM (.gguf) or image model (.gguf/.safetensors/.ckpt) file in.
pub(super) fn scan_dropin_local_models(
    root: &Path,
    out: &mut Vec<LocalGguf>,
    wanted: Option<&str>,
    cache: &Mutex<HashMap<String, Arc<crate::gguf::Metadata>>>,
) {
    let _ = fs::create_dir_all(root);
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if entry.file_type().is_ok_and(|t| t.is_symlink()) {
            continue;
        }
        if path.is_file() && is_weight_file(&path) {
            register_dropin_file(root, root, None, path, out, wanted, cache);
        } else if path.is_dir() {
            // Skip library-managed folders (already scanned via installed.json) and pending downloads
            if path.join("installed.json").is_file() || path.join(PENDING_MANIFEST).is_file() {
                continue;
            }
            let folder = entry.file_name().to_string_lossy().into_owned();
            if matches!(
                folder.as_str(),
                ".mtp-heads" | ".companion-cache" | ".companion-sources" | ".vision-projectors"
            ) {
                continue;
            }
            if let Ok(sub) = fs::read_dir(&path) {
                for item in sub.flatten() {
                    let p = item.path();
                    if item.file_type().is_ok_and(|t| t.is_symlink()) {
                        continue;
                    }
                    if p.is_file() && is_weight_file(&p) {
                        register_dropin_file(root, &path, Some(&folder), p, out, wanted, cache);
                    } else if p.is_dir() && !p.join("installed.json").is_file() {
                        // Support 2nd level (e.g. models/images/my-flux/flux.gguf)
                        let sub_folder = item.file_name().to_string_lossy().into_owned();
                        if let Ok(deep) = fs::read_dir(&p) {
                            for leaf in deep.flatten() {
                                let lp = leaf.path();
                                if lp.is_file() && is_weight_file(&lp) {
                                    register_dropin_file(
                                        root,
                                        &p,
                                        Some(&sub_folder),
                                        lp,
                                        out,
                                        wanted,
                                        cache,
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }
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
    root: &Path,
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
            let mut projector_expected: Option<super::ModelFile> = None;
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
                    projector_expected = layer["size"].as_u64().map(|bytes| super::ModelFile {
                        path: "projector.gguf".into(),
                        bytes,
                        sha256: Some(hash.to_owned()),
                    });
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
                    || matches!(m.arch(), "clip" | "mmproj" | "bert" | "gemma4-assistant")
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
            let projector = projector_blob
                .filter(|p| {
                    projector_expected
                        .as_ref()
                        .is_some_and(|expected| vision::validated(p, Some(expected), &meta))
                })
                .or_else(|| {
                    super::companion_sources::paths(root, &model_file, ["vision_projector"], &meta)
                        [0]
                    .clone()
                });
            let missing_components = if projector.is_none() && meta.expects_vision_projector() {
                super::companion_sources::missing(root, &model_file, &["vision_projector"], &meta)
            } else {
                Vec::new()
            };
            let mtp_companion = super::mtp_companions::lookup_local(root, &model_file, &meta);
            let digest = super::mtp_companions::digest(
                projector_digest(digest, projector.as_ref()),
                mtp_companion.as_ref(),
            );
            out.push(LocalGguf {
                name,
                files: vec![model_file],
                projector,
                mtp_companion,
                mtp_potential: false,
                digest,
                meta,
                is_image_generator: false,
                missing_components,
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
            if is_projector_name(&model.path) || super::mtp_companions::is_head_name(&model.path) {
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
