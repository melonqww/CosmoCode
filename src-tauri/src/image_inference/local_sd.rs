// Local image generation via stable-diffusion.cpp (sd-cli) with real step-progress parsing.
use super::{
    storage::save_image_bytes, GeneratedImageRecord, ImageGenerationRequest, ImageSlotProgress,
};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::ipc::Channel;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
    sync::Notify,
};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub(crate) fn find_sd_cli(app: &tauri::AppHandle) -> Option<PathBuf> {
    crate::sd_installer::discover_sd_cli(app).map(|(p, _)| p)
}

pub(crate) fn dimensions_for_aspect(
    aspect: Option<&str>,
    resolution: Option<&str>,
    model_hint: &str,
) -> (u32, u32) {
    let lower_model = model_hint.to_ascii_lowercase();
    let default_base: u32 = if lower_model.contains("sd15")
        || lower_model.contains("v1-5")
        || lower_model.contains("sd1_")
    {
        512
    } else {
        1024
    };
    let base: u32 = match resolution.map(|r| r.to_ascii_lowercase()).as_deref() {
        Some("512") => 512,
        Some("768") => 768,
        Some("2k" | "1536") => 1536,
        Some("1024" | "1k") => 1024,
        _ => default_base,
    };
    let round64 = |v: f64| -> u32 { (((v / 64.0).round() as u32).max(4)) * 64 };
    match aspect.unwrap_or("1:1") {
        "16:9" => (round64(base as f64 * 1.333), round64(base as f64 * 0.75)),
        "9:16" => (round64(base as f64 * 0.75), round64(base as f64 * 1.333)),
        "4:3" => (round64(base as f64 * 1.15), round64(base as f64 * 0.86)),
        "3:4" => (round64(base as f64 * 0.86), round64(base as f64 * 1.15)),
        "3:2" => (round64(base as f64 * 1.22), round64(base as f64 * 0.82)),
        "2:3" => (round64(base as f64 * 0.82), round64(base as f64 * 1.22)),
        _ => (base, base),
    }
}

pub(crate) fn parse_sd_step_progress(line: &str) -> Option<f64> {
    // stable-diffusion.cpp emits lines such as:
    //   |==>             | 2/4 - 1.20s/it
    //   [INFO ] step 3/8
    for part in line.split(|c: char| c.is_whitespace() || c == '|') {
        if let Some((a, b)) = part.split_once('/') {
            let cur: u32 = a.trim().parse().ok()?;
            let total: u32 = b.trim().parse().ok()?;
            if total > 0 && cur <= total && total <= 200 {
                return Some(((cur as f64 / total as f64) * 100.0).clamp(0.0, 99.0));
            }
        }
    }
    None
}

fn quality_steps(quality: Option<&str>, arch: &str) -> u32 {
    let is_turbo = arch.contains("turbo") || arch.contains("schnell") || arch.contains("z_image");
    match (quality.unwrap_or("standard"), is_turbo) {
        ("draft" | "low", true) => 2,
        ("high", true) => 8,
        (_, true) => 4,
        ("draft" | "low", false) => 12,
        ("high", false) => 30,
        (_, false) => 20,
    }
}

pub(crate) async fn run_local_sd_generation(
    app: &tauri::AppHandle,
    request: &ImageGenerationRequest,
    media_dir: &Path,
    on_event: &Channel<ImageSlotProgress>,
    cancel: Arc<Notify>,
) -> Result<Vec<GeneratedImageRecord>, String> {
    let sd_cli = find_sd_cli(app).ok_or_else(|| "SD_RUNTIME_REQUIRED".to_owned())?;
    let gguf = crate::model_library::gguf(app, &request.model).await?;
    let model_file = gguf.primary_file().ok_or("IMAGE_MODEL_NOT_FOUND")?.clone();

    let count = request.count.unwrap_or(1).clamp(1, 4);
    let (width, height) = dimensions_for_aspect(
        request.aspect_ratio.as_deref(),
        request.resolution.as_deref(),
        &request.model,
    );
    let steps = quality_steps(
        request.quality.as_deref(),
        &request.model.to_ascii_lowercase(),
    );
    let temp_guard = crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmocode-sd-")?;
    let temp_dir = temp_guard.path().to_path_buf();

    let mut records = Vec::new();
    for idx in 0..count {
        let _lease = crate::resource_scheduler::acquire(
            app,
            crate::resource_scheduler::AcquireRequest {
                id: &request.request_id,
                model: &request.model,
                maximum: 1,
                input: 0,
                output: 0,
                cpu_only: false,
                has_images: true,
                image_count: 1,
                priority: "normal",
                source: "chat",
            },
            cancel.as_ref(),
        )
        .await?;

        let _ = on_event.send(ImageSlotProgress {
            index: idx,
            status: "generating".into(),
            percent: Some(0.0),
            preview_data_url: None,
            image: None,
            error: None,
        });

        let out_file = temp_dir.join(format!("out_{idx}.png"));
        let mut cmd = Command::new(&sd_cli);
        // Auto-detect companion files (VAE, CLIP, T5, LLM encoder) in the model's folder or shared models/ root.
        let models_root = crate::storage::root(app)
            .map(|r| r.join("models"))
            .unwrap_or_else(|_| model_file.parent().unwrap_or(Path::new(".")).to_path_buf());
        let search_dirs =
            crate::model_library::components::companion_search_dirs(&model_file, &models_root);
        let companion_name = format!("{} {}", request.model, gguf.meta.arch());
        let find = |role: &str| {
            crate::model_library::components::find_model_companion(
                &search_dirs,
                &model_file,
                &companion_name,
                role,
            )
        };
        let vae_file = find("vae");
        let clip_l_file = find("clip_l");
        let clip_g_file = find("clip_g");
        let t5_file = find("t5xxl");
        let llm_file = find("llm");
        let has_companions = vae_file.is_some()
            || clip_l_file.is_some()
            || clip_g_file.is_some()
            || t5_file.is_some()
            || llm_file.is_some();
        if has_companions {
            cmd.arg("--diffusion-model").arg(&model_file);
            if let Some(ref f) = vae_file {
                cmd.arg("--vae").arg(f);
            }
            if let Some(ref f) = clip_l_file {
                cmd.arg("--clip_l").arg(f);
            }
            if let Some(ref f) = clip_g_file {
                cmd.arg("--clip_g").arg(f);
            }
            if let Some(ref f) = t5_file {
                cmd.arg("--t5xxl").arg(f);
            }
            if let Some(ref f) = llm_file {
                cmd.arg("--llm").arg(f);
            }
        } else {
            cmd.arg("-m").arg(&model_file);
        }
        cmd.arg("-p")
            .arg(&request.prompt)
            .arg("-W")
            .arg(width.to_string())
            .arg("-H")
            .arg(height.to_string())
            .arg("--steps")
            .arg(steps.to_string())
            .arg("-o")
            .arg(&out_file)
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);

        cmd.kill_on_drop(true);
        let mut child = cmd.spawn().map_err(|e| format!("SD_LAUNCH_FAILED: {e}"))?;

        let stderr = child.stderr.take();
        let mut stderr_lines = stderr.map(|s| BufReader::new(s).lines());
        let mut last_err_line = String::new();

        loop {
            tokio::select! {
                _ = cancel.notified() => {
                    let _ = child.kill().await;
                    let _ = child.wait().await;
                    let _ = std::fs::remove_dir_all(&temp_dir);
                    return Err("IMAGE_CANCELLED".into());
                }
                line = async {
                    match stderr_lines.as_mut() {
                        Some(lines) => lines.next_line().await.ok().flatten(),
                        None => None,
                    }
                } => {
                    match line {
                        Some(text) => {
                            if !text.trim().is_empty() {
                                last_err_line = text.clone();
                            }
                            if let Some(pct) = parse_sd_step_progress(&text) {
                                let _ = on_event.send(ImageSlotProgress {
                                    index: idx,
                                    status: "generating".into(),
                                    percent: Some(pct),
                                    preview_data_url: None,
                                    image: None,
                                    error: None,
                                });
                            }
                        }
                        None => break,
                    }
                }
            }
        }

        let status = tokio::select! {
            _ = cancel.notified() => { let _ = child.kill().await; let _ = child.wait().await; let _ = std::fs::remove_dir_all(&temp_dir); return Err("IMAGE_CANCELLED".into()); }
            status = child.wait() => status.map_err(|e| e.to_string())?,
        };
        if !status.success() || !out_file.is_file() {
            let _ = std::fs::remove_dir_all(&temp_dir);
            return Err(if last_err_line.is_empty() {
                "Локальная генерация изображения завершилась с ошибкой.".into()
            } else {
                format!("Локальная генерация изображения завершилась с ошибкой: {last_err_line}")
            });
        }

        let bytes = std::fs::read(&out_file).map_err(|e| e.to_string())?;
        let image_id = format!(
            "img-{}-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis(),
            idx
        );
        let (rel_path, mime_type, format_label, dims) = save_image_bytes(
            media_dir,
            &request.chat_id,
            &image_id,
            &bytes,
            Some("image/png"),
        )?;
        let rec = GeneratedImageRecord {
            id: image_id,
            path: rel_path,
            mime_type,
            format: format_label,
            width: dims.map(|d| d.0).or(Some(width)),
            height: dims.map(|d| d.1).or(Some(height)),
            aspect_ratio: request.aspect_ratio.clone(),
            quality: request.quality.clone(),
            resolution: request.resolution.clone(),
            size: request.size.clone(),
            model: request.model.clone(),
            prompt: request.prompt.clone(),
            created_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
        };
        let _ = on_event.send(ImageSlotProgress {
            index: idx,
            status: "completed".into(),
            percent: Some(100.0),
            preview_data_url: None,
            image: Some(rec.clone()),
            error: None,
        });
        records.push(rec);
        drop(_lease);
        tokio::task::yield_now().await;
    }

    let _ = std::fs::remove_dir_all(&temp_dir);
    Ok(records)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_real_sd_cpp_step_progress() {
        assert_eq!(parse_sd_step_progress("|==>   | 2/4 - 1.2s/it"), Some(50.0));
        assert_eq!(parse_sd_step_progress("[INFO] step 4/4"), Some(99.0));
        assert_eq!(parse_sd_step_progress("loading model weights..."), None);
    }

    #[test]
    fn computes_orientation_matching_dimensions() {
        let (w16, h16) = dimensions_for_aspect(Some("16:9"), None, "local-image:qwen-image-2.1");
        assert!(w16 > h16 && w16 % 64 == 0 && h16 % 64 == 0);
        let (w9, h9) = dimensions_for_aspect(Some("9:16"), None, "local-image:qwen-image-2.1");
        assert!(h9 > w9 && w9 % 64 == 0 && h9 % 64 == 0);
        assert_eq!(
            dimensions_for_aspect(Some("1:1"), None, "local-image:sd15"),
            (512, 512)
        );
        assert_eq!(
            dimensions_for_aspect(Some("1:1"), None, "local-image:qwen-image-2.1"),
            (1024, 1024)
        );
    }
}
