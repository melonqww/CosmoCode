// Detects required companion files (VAE, CLIP, T5, LLM encoder) for local split diffusion models
// and downloads missing files safely from public Hugging Face repositories.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Emitter, State};
use tokio::sync::Notify;

#[derive(Default)]
pub struct ComponentInstallState(pub Mutex<Option<Arc<Notify>>>);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingComponent {
    pub role: String,
    pub label: String,
    pub filename: String,
    pub repo: String,
    pub repo_path: String,
    pub size_bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_candidate: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentInstallProgress {
    pub model: String,
    pub filename: String,
    pub file_index: usize,
    pub total_files: usize,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub stage: String,
}

/// Required native component roles are architecture/recipe properties, not source URLs.
pub(crate) fn required_roles(model_name: &str, arch: &str, model_file: &Path) -> Vec<&'static str> {
    if let Some(roles) = super::image_catalog::requires_roles(model_file) {
        return roles;
    }
    let a = arch.to_ascii_lowercase();
    let name = format!(
        "{model_name} {}",
        model_file
            .file_name()
            .and_then(|v| v.to_str())
            .unwrap_or("")
    )
    .to_ascii_lowercase();
    // Metadata architecture first; filename only suggests which *roles* are needed,
    // never which weights satisfy them. Full checkpoints don't require split assets.
    let id = if a.is_empty() {
        name.as_str()
    } else {
        a.as_str()
    };
    if id.contains("qwen_image")
        || id.contains("qwen-image")
        || id.contains("z_image")
        || id.contains("z-image")
        || id.contains("zimage")
        || id.contains("flux2")
        || id.contains("flux.2")
        || id.contains("flux3")
        || id.contains("flux.3")
        || [
            "anima", "ernie", "ovis", "longcat", "ideogram", "krea2", "boogu",
        ]
        .iter()
        .any(|x| id.contains(x))
    {
        vec!["vae", "llm"]
    } else if id.contains("chroma") || id.contains("pixart") {
        vec!["vae", "t5xxl"]
    } else if id.contains("flux") {
        vec!["vae", "clip_l", "t5xxl"]
    } else if id.contains("sd3") || id.contains("stable-diffusion-3") {
        vec!["clip_l", "clip_g", "t5xxl"]
    } else {
        vec![]
    }
}
fn primary_meta(model_file: &Path, arch: &str) -> crate::gguf::Metadata {
    crate::gguf::inspect(&[model_file.to_path_buf()]).unwrap_or_else(|_| crate::gguf::Metadata {
        info: serde_json::json!({"general.architecture":arch}),
        ..Default::default()
    })
}
pub(crate) fn detect_missing_components(
    model_name: &str,
    arch: &str,
    model_file: &Path,
    models_root: &Path,
) -> Vec<MissingComponent> {
    let roles = required_roles(model_name, arch, model_file);
    if roles.is_empty() {
        return vec![];
    }
    let meta = primary_meta(model_file, arch);
    super::companion_sources::missing(models_root, model_file, &roles, &meta)
}
pub(crate) fn find_model_companions<const N: usize>(
    root: &Path,
    primary: &Path,
    meta: &crate::gguf::Metadata,
    roles: [&str; N],
) -> [Option<PathBuf>; N] {
    super::companion_sources::paths(root, primary, roles, meta)
}

#[tauri::command]
pub async fn install_model_components(
    app: tauri::AppHandle,
    model: String,
    component_role: Option<String>,
    state: State<'_, ComponentInstallState>,
) -> Result<Vec<String>, String> {
    let cancel = Arc::new(Notify::new());
    {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "Component installer state unavailable")?;
        if guard.is_some() {
            return Err("Установка дополнительных файлов уже выполняется.".into());
        }
        *guard = Some(cancel.clone());
    }
    struct Guard<'a>(&'a ComponentInstallState);
    impl Drop for Guard<'_> {
        fn drop(&mut self) {
            if let Ok(mut g) = self.0 .0.lock() {
                *g = None;
            }
        }
    }
    let _guard = Guard(&state);

    let gguf = crate::model_library::gguf(&app, &model).await?;
    let primary = gguf.primary_file().ok_or("Файл модели не найден")?.clone();
    let models_root = crate::storage::root(&app)?.join("models");
    let missing = if component_role.as_deref() == Some("mtp_head") {
        let companion = gguf
            .mtp_companion
            .as_ref()
            .ok_or("MTP_COMPANION_UNVERIFIED")?;
        if !crate::llama_engine::runtime(&app)
            .await?
            .supports_external_mtp(&gguf.meta)
        {
            return Err("MTP_RUNTIME_UNSUPPORTED".into());
        }
        if companion.path.is_some() {
            return Ok(Vec::new());
        }
        let pin = companion.pair.clone();
        let base = primary.clone();
        if !tauri::async_runtime::spawn_blocking(move || pin.target_verified(&base))
            .await
            .map_err(|e| e.to_string())?
        {
            return Err("MTP_TARGET_UNVERIFIED".into());
        }
        vec![companion.pair.component()]
    } else if component_role.is_some() {
        return Err("COMPONENT_ROLE_INVALID".into());
    } else if gguf.is_image_generator {
        detect_missing_components(&gguf.name, gguf.meta.arch(), &primary, &models_root)
    } else {
        gguf.missing_components.clone()
    };
    if missing.is_empty() {
        return Ok(Vec::new());
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let missing: Vec<_> = missing
        .into_iter()
        .filter(|c| !c.repo.is_empty() && c.size_bytes > 0)
        .collect();
    if missing.is_empty() {
        return Err("COMPANION_SOURCE_UNVERIFIED".into());
    }
    let total_files = missing.len();
    let total_all: u64 = missing.iter().map(|c| c.size_bytes).sum();
    let mut completed_before = 0u64;
    let mut installed_names = Vec::new();

    for (idx, comp) in missing.iter().enumerate() {
        let is_vision = comp.role == "vision_projector";
        let is_mtp = comp.role == "mtp_head";
        let (dest, expected, url) = if is_mtp {
            let pin = gguf
                .mtp_companion
                .as_ref()
                .ok_or("MTP_COMPANION_UNVERIFIED")?
                .pair
                .clone();
            if pin.component() != *comp {
                return Err("MTP_COMPANION_UNVERIFIED".into());
            }
            let file = pin.file();
            let url = super::manifest::resolve_url(&pin.repo, &pin.revision, &file.path)?;
            let dest = super::mtp_companions::ensure_cache(&models_root, &pin)?;
            (dest, file, url)
        } else if is_vision {
            if let Some(value) =
                super::companion_sources::resolve_download(&models_root, &primary, comp)
            {
                value
            } else {
                let source =
                    super::vision_projectors::declared_for_model(&models_root, &gguf, comp)
                        .ok_or("VISION_PROJECTOR_UNVERIFIED")?;
                let url = super::manifest::resolve_url(
                    &source.repo,
                    &source.revision,
                    &source.file.path,
                )?;
                let dest = super::vision_projectors::ensure_cache_file(&models_root, &source.file)?;
                (dest, source.file, url)
            }
        } else if gguf.is_image_generator {
            super::companion_sources::resolve_download(&models_root, &primary, comp)
                .ok_or("IMAGE_COMPONENT_UNVERIFIED")?
        } else {
            return Err("COMPONENT_SOURCE_UNVERIFIED".into());
        };
        if super::manifest::is_file_complete_async(
            dest.clone(),
            expected.bytes,
            expected.sha256.clone(),
        )
        .await
        {
            if is_vision && !super::vision_projectors::validated(&dest, Some(&expected), &gguf.meta)
            {
                return Err("VISION_PROJECTOR_INCOMPATIBLE".into());
            }
            if is_mtp
                && !gguf
                    .mtp_companion
                    .as_ref()
                    .is_some_and(|c| c.pair.head_verified(&dest, &gguf.meta))
            {
                return Err("MTP_HEAD_INCOMPATIBLE".into());
            }
            if gguf.is_image_generator
                && !super::companion_sources::check_download(&dest, &comp.role, &gguf.meta)
            {
                return Err("IMAGE_COMPONENT_INCOMPATIBLE".into());
            }
            completed_before = completed_before.saturating_add(expected.bytes);
            installed_names.push(comp.filename.clone());
            continue;
        }
        if dest.exists() {
            if is_vision || is_mtp {
                // Preserve a corrupt app-cache file instead of overwriting user weights.
                let stamp = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_err(|e| e.to_string())?
                    .as_nanos();
                fs::rename(&dest, dest.with_extension(format!("gguf.corrupt-{stamp}")))
                    .map_err(|e| e.to_string())?;
            } else {
                return Err(format!("COMPONENT_FILE_CONFLICT: {}", comp.filename));
            }
        }
        let _ = app.emit(
            "model-components-progress",
            ComponentInstallProgress {
                model: model.clone(),
                filename: comp.filename.clone(),
                file_index: idx + 1,
                total_files,
                downloaded_bytes: completed_before,
                total_bytes: total_all,
                stage: "downloading".into(),
            },
        );
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        tokio::select! {
            _ = cancel.notified() => return Err("Installation cancelled".into()),
            result = super::download::fetch_file(&client, url, &dest, &expected, |count| {
                if last_emit.elapsed() > Duration::from_millis(180) {
                    last_emit = Instant::now();
                    let _ = app.emit("model-components-progress", ComponentInstallProgress {
                        model: model.clone(), filename: comp.filename.clone(),
                        file_index: idx + 1, total_files,
                        downloaded_bytes: completed_before.saturating_add(count),
                        total_bytes: total_all.max(completed_before.saturating_add(expected.bytes)),
                        stage: "downloading".into(),
                    });
                }
            }) => result.map_err(|e| format!("Failed to download {}: {e}", comp.filename))?,
        }
        if is_vision && !super::vision_projectors::validated(&dest, Some(&expected), &gguf.meta) {
            return Err("VISION_PROJECTOR_INCOMPATIBLE".into());
        }
        if is_mtp
            && !gguf
                .mtp_companion
                .as_ref()
                .is_some_and(|c| c.pair.head_verified(&dest, &gguf.meta))
        {
            return Err("MTP_HEAD_INCOMPATIBLE".into());
        }
        if gguf.is_image_generator
            && !super::companion_sources::check_download(&dest, &comp.role, &gguf.meta)
        {
            return Err("IMAGE_COMPONENT_INCOMPATIBLE".into());
        }
        completed_before = completed_before.saturating_add(expected.bytes);
        installed_names.push(comp.filename.clone());
    }

    let _ = app.emit(
        "model-components-progress",
        ComponentInstallProgress {
            model: model.clone(),
            filename: String::new(),
            file_index: total_files,
            total_files,
            downloaded_bytes: completed_before,
            total_bytes: completed_before,
            stage: "completed".into(),
        },
    );
    Ok(installed_names)
}

#[cfg(test)]
fn component_manifest(
    source: &super::Repository,
    comp: &MissingComponent,
) -> Result<super::ModelFile, String> {
    if source.repo != comp.repo
        || source.revision.len() != 40
        || !source.revision.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("COMPONENT_MANIFEST_INVALID".into());
    }
    let mut file = source
        .files
        .iter()
        .find(|file| file.path == comp.repo_path)
        .cloned()
        .ok_or("COMPONENT_NOT_FOUND")?;
    if file.bytes == 0
        || file
            .sha256
            .as_ref()
            .is_none_or(|sha| sha.len() != 64 || !sha.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("COMPONENT_MANIFEST_INVALID".into());
    }
    file.path = comp.filename.clone();
    Ok(file)
}

#[tauri::command]
pub async fn retry_model_companion_sources(
    app: tauri::AppHandle,
    model: String,
) -> Result<(), String> {
    let models = vec![crate::model_library::gguf(&app, &model).await?];
    let root = crate::storage::root(&app)?.join("models");
    super::mtp_companions::queue_discovery(&app, root.clone(), &models, true);
    super::companion_sources::queue(&app, root, &models, true);
    Ok(())
}
/// UI-only explicit file selection. An adjacent candidate is never used silently.
#[tauri::command]
pub async fn select_local_model_component(
    app: tauri::AppHandle,
    model: String,
    role: String,
    path: Option<String>,
) -> Result<(), String> {
    let gguf = crate::model_library::gguf(&app, &model).await?;
    let primary = gguf.primary_file().ok_or("MODEL_NOT_FOUND")?.clone();
    let allowed = if gguf.is_image_generator {
        required_roles(&gguf.name, gguf.meta.arch(), &primary).contains(&role.as_str())
    } else {
        role == "vision_projector" && gguf.meta.expects_vision_projector()
    };
    if !allowed {
        return Err("COMPONENT_ROLE_INVALID".into());
    }
    let root = crate::storage::root(&app)?.join("models");
    let chosen = path.map(PathBuf::from);
    let meta = gguf.meta.clone();
    tauri::async_runtime::spawn_blocking(move || {
        super::companion_sources::bind_local(&root, &primary, &role, chosen, &meta)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(())
}

#[tauri::command]
pub fn cancel_model_components(state: State<'_, ComponentInstallState>) -> Result<(), String> {
    if let Ok(guard) = state.0.lock() {
        if let Some(notify) = guard.as_ref() {
            notify.notify_one();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dynamic_required_roles_reject_fake_adjacent_weights() {
        let temp = crate::runtime_install::TempDir::new(
            &std::env::temp_dir(),
            "cosmocode-dynamic-required-",
        )
        .unwrap();
        let root = temp.path();
        let model = root.join("future-model.gguf");
        fs::write(&model, b"dummy").unwrap();
        fs::write(root.join("ae.safetensors"), b"fake").unwrap();
        fs::write(root.join("encoder.gguf"), b"fake").unwrap();
        let m = detect_missing_components("future", "z_image", &model, root);
        assert_eq!(m.len(), 2);
        assert!(m.iter().all(|c| c.repo.is_empty()));
        assert!(find_model_companions(
            root,
            &model,
            &crate::gguf::Metadata::default(),
            ["vae", "llm"]
        )
        .iter()
        .all(Option::is_none));
        assert!(required_roles("sdxl", "sdxl", &model).is_empty());
    }
}
#[cfg(test)]
mod manifest_tests {
    use super::*;
    #[test]
    fn component_manifest_requires_fixed_revision_exact_path_and_digest() {
        let comp = MissingComponent {
            role: "vae".into(),
            label: "VAE".into(),
            filename: "vae.safetensors".into(),
            repo: "test/fixture".into(),
            repo_path: "nested/vae.safetensors".into(),
            size_bytes: 1,
            local_candidate: None,
        };
        let mut source:super::super::Repository=serde_json::from_value(serde_json::json!({"repo":"test/fixture","revision":"a".repeat(40),"task":"image","family":"fixture","billions":0.0,"files":[{"path":"nested/vae.safetensors","bytes":3,"sha256":"b".repeat(64)}]})).unwrap();
        let file = component_manifest(&source, &comp).unwrap();
        assert_eq!(file.path, "vae.safetensors");
        assert_eq!(file.bytes, 3);
        source.revision = "main".into();
        assert!(component_manifest(&source, &comp).is_err());
        source.revision = "a".repeat(40);
        source.files[0].sha256 = None;
        assert!(component_manifest(&source, &comp).is_err());
    }
}
