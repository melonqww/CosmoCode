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

pub(crate) fn companion_search_dirs(model_file: &Path, models_root: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(parent) = model_file.parent() {
        dirs.push(parent.to_path_buf());
    }
    for sub in ["", "images", "vae", "text_encoders", "clip"] {
        let candidate = if sub.is_empty() {
            models_root.to_path_buf()
        } else {
            models_root.join(sub)
        };
        if !dirs.contains(&candidate) && candidate.is_dir() {
            dirs.push(candidate);
        }
    }
    dirs
}

pub(crate) fn find_companion_in_dirs(
    dirs: &[PathBuf],
    exclude: &Path,
    matcher: impl Fn(&str) -> bool,
) -> Option<PathBuf> {
    for dir in dirs {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let p = entry.path();
            if p == exclude || !p.is_file() || !p.metadata().is_ok_and(|m| m.len() > 0) {
                continue;
            }
            let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if !(lower.ends_with(".gguf")
                || lower.ends_with(".safetensors")
                || lower.ends_with(".ckpt"))
            {
                continue;
            }
            if matcher(&lower) {
                return Some(p);
            }
        }
    }
    None
}

// Resolve by model family, never by the first vaguely named file in shared storage.
pub(crate) fn find_model_companion(
    dirs: &[PathBuf],
    exclude: &Path,
    model: &str,
    role: &str,
) -> Option<PathBuf> {
    let name = model.to_ascii_lowercase();
    find_companion_in_dirs(dirs, exclude, |file| {
        model_companion_matches(&name, role, file)
    })
}
fn model_companion_matches(name: &str, role: &str, file: &str) -> bool {
    let qwen = name.contains("qwen-image") || name.contains("qwen_image");
    let qwen21 = qwen && (name.contains("2.1") || name.contains("2_1"));
    let z = name.contains("z-image") || name.contains("z_image") || name.contains("zimage");
    let flux = name.contains("flux");
    let sd3 = name.contains("sd3") || name.contains("stable-diffusion-3");
    match role {
        "vae" if qwen21 => {
            file.starts_with("qwen_image_2.1_vae") || file.starts_with("qwen_image_2_1_vae")
        }
        "vae" if qwen => file.starts_with("qwen_image_vae"),
        "vae" if flux || z => file == "ae.safetensors",
        "llm" if qwen21 => file.contains("qwen3-vl-8b") || file.contains("qwen3_vl_8b"),
        "llm" if qwen => file.contains("qwen_2.5_vl_7b") || file.contains("qwen2.5-vl-7b"),
        "llm" if z => file.contains("qwen_3_4b") || file.contains("qwen3-4b"),
        "clip_l" if flux || sd3 => matches_clip_l(file),
        "clip_g" if sd3 => matches_clip_g(file),
        "t5xxl" if flux || sd3 => matches_t5(file),
        _ => false,
    }
}

/// Preserve directory precedence and filename sorting while looking for several roles in one scan.
pub(crate) fn find_model_companions<const N: usize>(
    dirs: &[PathBuf],
    exclude: &Path,
    model: &str,
    roles: [&str; N],
) -> [Option<PathBuf>; N] {
    if let Some(pinned) = super::image_catalog::companions(exclude, roles) {
        return pinned;
    }
    let name = model.to_ascii_lowercase();
    let mut found: [Option<PathBuf>; N] = std::array::from_fn(|_| None);
    for dir in dirs {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let p = entry.path();
            if p == exclude || !p.is_file() || !p.metadata().is_ok_and(|m| m.len() > 0) {
                continue;
            }
            let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if !(lower.ends_with(".gguf")
                || lower.ends_with(".safetensors")
                || lower.ends_with(".ckpt"))
            {
                continue;
            }
            for (i, role) in roles.iter().enumerate() {
                if found[i].is_none() && model_companion_matches(&name, role, &lower) {
                    found[i] = Some(p.clone());
                }
            }
            if found.iter().all(Option::is_some) {
                return found;
            }
        }
    }
    found
}

pub(crate) fn matches_clip_l(lower: &str) -> bool {
    lower.contains("clip_l") || lower.contains("clip-l")
}

pub(crate) fn matches_clip_g(lower: &str) -> bool {
    lower.contains("clip_g") || lower.contains("clip-g")
}

pub(crate) fn matches_t5(lower: &str) -> bool {
    lower.contains("t5xxl") || lower.contains("t5_xxl") || lower.contains("t5-v1_1-xxl")
}

pub(crate) fn is_standalone_checkpoint(
    name_lower: &str,
    arch_lower: &str,
    ext_lower: &str,
) -> bool {
    // Full all-in-one SD1/SD2/SDXL/SDXL-Turbo checkpoints embed UNet + VAE + CLIP inside one file.
    if (name_lower.contains("sdxl")
        || name_lower.contains("sd_xl")
        || name_lower.contains("sd-turbo")
        || name_lower.contains("v1-5")
        || name_lower.contains("sd15"))
        && !name_lower.contains("unet")
        && !name_lower.contains("dit")
    {
        return true;
    }
    if matches!(arch_lower, "sd1" | "sd2" | "sdxl" | "stable-diffusion") && ext_lower != "gguf" {
        return true;
    }
    false
}

pub(crate) fn detect_missing_components(
    model_name: &str,
    arch: &str,
    model_file: &Path,
    models_root: &Path,
) -> Vec<MissingComponent> {
    if let Some(pinned) = super::image_catalog::missing(model_file) {
        return pinned;
    }
    let fname_lower = model_file
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(model_name)
        .to_ascii_lowercase();
    let name_lower = format!("{} {}", model_name.to_ascii_lowercase(), fname_lower);
    let arch_lower = arch.trim().to_ascii_lowercase();
    let ext_lower = model_file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    if is_standalone_checkpoint(&name_lower, &arch_lower, &ext_lower) {
        return Vec::new();
    }

    let dirs = companion_search_dirs(model_file, models_root);
    let companion_name = format!("{name_lower} {arch_lower}");
    let mut missing = Vec::new();

    let is_z_image = arch_lower.contains("z_image")
        || arch_lower.contains("z-image")
        || name_lower.contains("z-image")
        || name_lower.contains("z_image")
        || name_lower.contains("zimage");
    let is_qwen_image = arch_lower.contains("qwen_image")
        || arch_lower.contains("qwen-image")
        || name_lower.contains("qwen-image")
        || name_lower.contains("qwen_image");
    let is_qwen_image_21 =
        is_qwen_image && (name_lower.contains("2.1") || name_lower.contains("2_1"));
    let is_flux = arch_lower.starts_with("flux") || name_lower.contains("flux");
    let is_sd3 = arch_lower.starts_with("sd3")
        || name_lower.contains("sd3.5")
        || name_lower.contains("sd3_5")
        || name_lower.contains("stable-diffusion-3");

    if is_qwen_image_21 {
        if find_model_companion(&dirs, model_file, &companion_name, "vae").is_none() {
            missing.push(MissingComponent {
                role: "vae".into(),
                label: "VAE (qwen_image_2.1_vae_bf16.safetensors)".into(),
                filename: "qwen_image_2.1_vae_bf16.safetensors".into(),
                repo: "Comfy-Org/Qwen-Image-2.1".into(),
                repo_path: "vae/qwen_image_2.1_vae_bf16.safetensors".into(),
                size_bytes: 708_837_376,
            });
        }
        if find_model_companion(&dirs, model_file, &companion_name, "llm").is_none() {
            missing.push(MissingComponent {
                role: "llm".into(),
                label: "Text Encoder (Qwen3-VL-8B-Instruct-Q4_K_M.gguf)".into(),
                filename: "Qwen3-VL-8B-Instruct-Q4_K_M.gguf".into(),
                repo: "unsloth/Qwen3-VL-8B-Instruct-GGUF".into(),
                repo_path: "Qwen3-VL-8B-Instruct-Q4_K_M.gguf".into(),
                size_bytes: 5_027_784_800,
            });
        }
    } else if is_qwen_image {
        if find_model_companion(&dirs, model_file, &companion_name, "vae").is_none() {
            missing.push(MissingComponent {
                role: "vae".into(),
                label: "VAE (qwen_image_vae.safetensors)".into(),
                filename: "qwen_image_vae.safetensors".into(),
                repo: "Comfy-Org/Qwen-Image".into(),
                repo_path: "split_files/vae/qwen_image_vae.safetensors".into(),
                size_bytes: 254_000_000,
            });
        }
        if find_model_companion(&dirs, model_file, &companion_name, "llm").is_none() {
            missing.push(MissingComponent {
                role: "llm".into(),
                label: "Text Encoder (qwen_2.5_vl_7b_fp8_scaled.safetensors)".into(),
                filename: "qwen_2.5_vl_7b_fp8_scaled.safetensors".into(),
                repo: "Comfy-Org/Qwen-Image".into(),
                repo_path: "split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors".into(),
                size_bytes: 9_380_000_000,
            });
        }
    } else if is_z_image {
        if find_model_companion(&dirs, model_file, &companion_name, "vae").is_none() {
            missing.push(MissingComponent {
                role: "vae".into(),
                label: "VAE (ae.safetensors)".into(),
                filename: "ae.safetensors".into(),
                repo: "Comfy-Org/z_image_turbo".into(),
                repo_path: "split_files/vae/ae.safetensors".into(),
                size_bytes: 335_304_388,
            });
        }
        if find_model_companion(&dirs, model_file, &companion_name, "llm").is_none() {
            missing.push(MissingComponent {
                role: "llm".into(),
                label: "Text Encoder (qwen_3_4b.safetensors)".into(),
                filename: "qwen_3_4b.safetensors".into(),
                repo: "Comfy-Org/z_image_turbo".into(),
                repo_path: "split_files/text_encoders/qwen_3_4b.safetensors".into(),
                size_bytes: 8_044_521_216,
            });
        }
    } else if is_flux {
        if find_model_companion(&dirs, model_file, &companion_name, "vae").is_none() {
            missing.push(MissingComponent {
                role: "vae".into(),
                label: "VAE (ae.safetensors)".into(),
                filename: "ae.safetensors".into(),
                repo: "Comfy-Org/z_image_turbo".into(),
                repo_path: "split_files/vae/ae.safetensors".into(),
                size_bytes: 335_304_388,
            });
        }
        if find_model_companion(&dirs, model_file, &companion_name, "clip_l").is_none() {
            missing.push(MissingComponent {
                role: "clip_l".into(),
                label: "CLIP-L (clip_l.safetensors)".into(),
                filename: "clip_l.safetensors".into(),
                repo: "comfyanonymous/flux_text_encoders".into(),
                repo_path: "clip_l.safetensors".into(),
                size_bytes: 246_144_152,
            });
        }
        if find_model_companion(&dirs, model_file, &companion_name, "t5xxl").is_none() {
            missing.push(MissingComponent {
                role: "t5xxl".into(),
                label: "T5-XXL Encoder (t5-v1_1-xxl-encoder-Q4_K_M.gguf)".into(),
                filename: "t5-v1_1-xxl-encoder-Q4_K_M.gguf".into(),
                repo: "city96/t5-v1_1-xxl-encoder-gguf".into(),
                repo_path: "t5-v1_1-xxl-encoder-Q4_K_M.gguf".into(),
                size_bytes: 2_900_623_360,
            });
        }
    } else if is_sd3 && ext_lower == "gguf" {
        if find_model_companion(&dirs, model_file, &companion_name, "clip_l").is_none() {
            missing.push(MissingComponent {
                role: "clip_l".into(),
                label: "CLIP-L (clip_l.safetensors)".into(),
                filename: "clip_l.safetensors".into(),
                repo: "comfyanonymous/flux_text_encoders".into(),
                repo_path: "clip_l.safetensors".into(),
                size_bytes: 246_144_152,
            });
        }
        if find_model_companion(&dirs, model_file, &companion_name, "t5xxl").is_none() {
            missing.push(MissingComponent {
                role: "t5xxl".into(),
                label: "T5-XXL Encoder (t5-v1_1-xxl-encoder-Q4_K_M.gguf)".into(),
                filename: "t5-v1_1-xxl-encoder-Q4_K_M.gguf".into(),
                repo: "city96/t5-v1_1-xxl-encoder-gguf".into(),
                repo_path: "t5-v1_1-xxl-encoder-Q4_K_M.gguf".into(),
                size_bytes: 2_900_623_360,
            });
        }
    }

    missing
}

#[tauri::command]
pub async fn install_model_components(
    app: tauri::AppHandle,
    model: String,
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
    let missing = if gguf.is_image_generator {
        detect_missing_components(&gguf.name, gguf.meta.arch(), &primary, &models_root)
    } else {
        gguf.missing_components.clone()
    };
    if missing.is_empty() {
        return Ok(Vec::new());
    }
    let target_dir = primary
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| models_root.clone());
    if gguf.is_image_generator {
        fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;

    let total_files = missing.len();
    let total_all: u64 = missing.iter().map(|c| c.size_bytes).sum();
    let mut completed_before = 0u64;
    let mut installed_names = Vec::new();

    for (idx, comp) in missing.iter().enumerate() {
        let is_vision = comp.role == "vision_projector";
        let (dest, expected, url) = if is_vision {
            let (repo, revision, file) =
                if let Some(pin) = super::vision_projectors::from_component(comp, &gguf.meta) {
                    (pin.repo.to_owned(), pin.revision.to_owned(), pin.file())
                } else {
                    let source =
                        super::vision_projectors::declared_for_model(&models_root, &gguf, comp)
                            .ok_or("VISION_PROJECTOR_UNVERIFIED")?;
                    (source.repo, source.revision, source.file)
                };
            let url = super::manifest::resolve_url(&repo, &revision, &file.path)?;
            let dest = super::vision_projectors::ensure_cache_file(&models_root, &file)?;
            (dest, file, url)
        } else if super::image_catalog::is_pinned(&primary) {
            super::image_catalog::resolve_companion(&primary, comp)
                .ok_or("IMAGE_COMPONENT_UNVERIFIED")?
        } else {
            let dest = target_dir.join(&comp.filename);
            let source = tokio::select! {
                _=cancel.notified()=>return Err("RUNTIME_CANCELLED".into()),
                result=super::model_repository_files(comp.repo.clone())=>result?,
            };
            let expected = component_manifest(&source, comp)?;
            let url =
                super::manifest::resolve_url(&source.repo, &source.revision, &comp.repo_path)?;
            (dest, expected, url)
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
            completed_before = completed_before.saturating_add(expected.bytes);
            installed_names.push(comp.filename.clone());
            continue;
        }
        if dest.exists() {
            if is_vision {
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
    fn detects_missing_and_present_companions_for_flux_and_z_image_and_standalone_sdxl() {
        let tmp = std::env::temp_dir().join(format!("cosmocode-comp-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        // 1. Standalone SDXL-Turbo checkpoint requires no extra files
        let sdxl = tmp.join("sd_xl_turbo_1.0_fp16.safetensors");
        fs::write(&sdxl, b"ok").unwrap();
        assert!(
            detect_missing_components("local-image:sd_xl_turbo_1.0_fp16", "", &sdxl, &tmp)
                .is_empty()
        );

        // 2. Z-Image-Turbo GGUF without companions flags VAE + Qwen encoder
        let zdir = tmp.join("zimage");
        fs::create_dir_all(&zdir).unwrap();
        let zfile = zdir.join("z-image-turbo-Q4_K_M.gguf");
        fs::write(&zfile, b"ok").unwrap();
        let missing =
            detect_missing_components("local-image:z-image-turbo", "z_image", &zfile, &tmp);
        assert_eq!(missing.len(), 2);
        assert!(missing.iter().any(|c| c.role == "vae"));
        assert!(missing.iter().any(|c| c.role == "llm"));

        // Adding companions clears missing list
        fs::write(zdir.join("ae.safetensors"), b"vae").unwrap();
        fs::write(zdir.join("qwen_3_4b.safetensors"), b"enc").unwrap();
        assert!(
            detect_missing_components("local-image:z-image-turbo", "z_image", &zfile, &tmp)
                .is_empty()
        );

        let _ = fs::remove_dir_all(&tmp);
    }
    #[test]
    fn qwen_image_generations_do_not_share_incompatible_companions() {
        let tmp =
            std::env::temp_dir().join(format!("cosmocode-comp-family-{}", std::process::id()));
        fs::create_dir_all(&tmp).unwrap();
        let model = tmp.join("qwen-image-2.1-Q4_K_M.gguf");
        fs::write(&model, b"fixture").unwrap();
        fs::write(tmp.join("qwen_image_vae.safetensors"), b"old vae").unwrap();
        fs::write(
            tmp.join("qwen_2.5_vl_7b_fp8_scaled.safetensors"),
            b"old encoder",
        )
        .unwrap();
        fs::write(tmp.join("ae.safetensors"), b"other family").unwrap();
        assert_eq!(
            detect_missing_components("local-image:qwen-image-2.1", "qwen_image", &model, &tmp)
                .len(),
            2
        );
        fs::write(tmp.join("qwen_image_2.1_vae_bf16.safetensors"), b"new vae").unwrap();
        fs::write(
            tmp.join("Qwen3-VL-8B-Instruct-Q4_K_M.gguf.part"),
            b"partial encoder",
        )
        .unwrap();
        assert_eq!(
            detect_missing_components("local-image:qwen-image-2.1", "qwen_image", &model, &tmp)
                .len(),
            1
        );
        fs::write(tmp.join("Qwen3-VL-8B-Instruct-Q4_K_M.gguf"), b"new encoder").unwrap();
        assert!(detect_missing_components(
            "local-image:qwen-image-2.1",
            "qwen_image",
            &model,
            &tmp
        )
        .is_empty());
        assert!(find_model_companion(&[tmp.clone()], &model, "sd_xl_turbo_1.0", "vae").is_none());
        fs::remove_dir_all(tmp).unwrap();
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

#[cfg(test)]
#[test]
fn combined_companion_scan_preserves_precedence_and_matches_single_roles() {
    use std::time::Instant;
    let temp =
        crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmocode-companion-scan-")
            .unwrap();
    let root = temp.path();
    let nested = root.join("preferred");
    fs::create_dir_all(&nested).unwrap();
    let model = root.join("qwen-image-2.1.gguf");
    fs::write(&model, b"fixture").unwrap();
    for i in 0..500 {
        fs::write(root.join(format!("unrelated-{i:04}.gguf")), b"fixture").unwrap();
    }
    for name in [
        "qwen_image_2.1_vae.safetensors",
        "Qwen3-VL-8B-Instruct-Q4_K_M.gguf",
    ] {
        fs::write(root.join(name), b"fixture").unwrap();
        fs::write(nested.join(name), b"fixture").unwrap();
    }
    let dirs = [nested, root.to_path_buf()];
    let roles = ["vae", "clip_l", "clip_g", "t5xxl", "llm"];
    let start = Instant::now();
    let previous = roles.map(|role| find_model_companion(&dirs, &model, "qwen-image-2.1", role));
    let before = start.elapsed();
    let start = Instant::now();
    let combined = find_model_companions(&dirs, &model, "qwen-image-2.1", roles);
    let after = start.elapsed();
    assert_eq!(combined, previous);
    assert!(combined[0].as_ref().unwrap().starts_with(&dirs[0]));
    assert!(combined[4].as_ref().unwrap().starts_with(&dirs[0]));
    println!("COMPANION_SCAN five passes {before:?}; combined {after:?}");
}
