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
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    sync::{mpsc, Notify},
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
    // sd-cli progress is often ANSI-coloured and updated with CR, not newline.
    let mut plain = String::new();
    let mut escape = false;
    for c in line.chars() {
        if c == '\u{1b}' {
            escape = true;
            continue;
        }
        if escape {
            if c.is_ascii_alphabetic() {
                escape = false;
            }
            continue;
        }
        plain.push(c);
    }
    for part in plain.split(|c: char| c.is_whitespace() || c == '|') {
        let part = part.trim_matches(|c: char| !c.is_ascii_digit() && c != '/');
        if let Some((a, b)) = part.split_once('/') {
            let (Ok(cur), Ok(total)) = (a.parse::<u32>(), b.parse::<u32>()) else {
                continue;
            };
            if total > 0 && cur <= total && total <= 200 {
                return Some(((cur as f64 / total as f64) * 100.0).clamp(0.0, 99.0));
            }
        }
    }
    None
}

// Drain both output pipes concurrently. Bound a single log record and split CR
// updates immediately; AsyncBufReadExt::lines waits until the entire run on CR-only bars.
pub(crate) async fn read_sd_output<R: AsyncRead + Unpin>(
    mut stream: R,
    sender: mpsc::Sender<String>,
) {
    let mut chunk = [0u8; 4096];
    let mut pending = Vec::new();
    let mut overflow = false;
    loop {
        let count = match stream.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        for &byte in &chunk[..count] {
            if byte == b'\r' || byte == b'\n' {
                if !pending.is_empty()
                    && !overflow
                    && sender
                        .send(String::from_utf8_lossy(&pending).into_owned())
                        .await
                        .is_err()
                {
                    return;
                }
                pending.clear();
                overflow = false;
            } else if pending.len() < 16_384 {
                pending.push(byte);
            } else {
                overflow = true;
            }
        }
    }
    if !pending.is_empty() && !overflow {
        let _ = sender
            .send(String::from_utf8_lossy(&pending).into_owned())
            .await;
    }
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

// Resident backends may retain both mapped weights and additional CPU buffers.
// Measured on Qwen Image 2.1 Q4_K_M + matching encoder/VAE: use a
// bounded disk-backed series only for the tested resource envelope. Unknown
// families, resolutions and devices use the existing CLI, never an uncapped
// resident process. The engine's managed caps are not hard OS limits.
fn resident_headroom(
    family: &str,
    weight_bytes: u64,
    diffusion_bytes: u64,
    dimensions: (u32, u32),
    has_components: bool,
    memory: Option<&crate::hardware::AvailableMemory>,
) -> bool {
    const GIB: u64 = 1024 * 1024 * 1024;
    family == "qwen_image21"
        && has_components
        && weight_bytes > 0
        && weight_bytes <= 10 * GIB
        && diffusion_bytes > 0
        && diffusion_bytes <= 9 * GIB / 2
        && dimensions.0 as u64 * dimensions.1 as u64 <= 512 * 512
        && memory.is_some_and(|m| {
            m.ram_gb.is_finite()
                && m.ram_gb >= 5.0
                && m.gpu_gb.is_some_and(|g| g.is_finite() && g >= 6.25)
        })
}

fn variant_seed(base: u64, index: usize) -> i64 {
    ((base + index as u64) % 2_147_483_648) as i64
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
    if !gguf.is_image_generator {
        return Err("IMAGE_MODEL_NOT_FOUND".into());
    }
    let model_file = gguf.primary_file().ok_or("IMAGE_MODEL_NOT_FOUND")?.clone();
    if crate::model_library::image_catalog::generation_recipe(&model_file).is_some()
        && request
            .reference_images
            .as_ref()
            .is_some_and(|images| !images.is_empty())
    {
        return Err("IMAGE_REFERENCE_UNSUPPORTED".into());
    }
    let models_root = crate::storage::root(app)?.join("models");
    let missing = crate::model_library::components::detect_missing_components(
        &gguf.name,
        gguf.meta.arch(),
        &model_file,
        &models_root,
    );
    if !missing.is_empty() {
        return Err(format!(
            "IMAGE_COMPONENTS_REQUIRED: {}",
            missing
                .iter()
                .map(|c| c.filename.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ));
    }

    let count = request.count.unwrap_or(1).clamp(1, 4);
    let profile = crate::model_runtime::profile(app, &request.model)?;
    let seed = profile["seed"].as_u64().unwrap_or_else(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u64
            % 2_147_483_648
    });
    let recipe = crate::model_library::image_catalog::generation_recipe(&model_file);
    let dimensions_hint = if recipe.is_some_and(|r| r.default_size == 512) {
        "sd15"
    } else {
        request.model.as_str()
    };
    let (width, height) = dimensions_for_aspect(
        request.aspect_ratio.as_deref(),
        request.resolution.as_deref(),
        dimensions_hint,
    );
    let model_lower = request.model.to_ascii_lowercase();
    let steps = if let Some(recipe) = recipe.filter(|r| r.preferred_steps > 0) {
        let base = recipe.preferred_steps;
        match request.quality.as_deref() {
            Some("draft" | "low") => (base / 2).max(2),
            Some("high") => base.saturating_mul(3) / 2,
            _ => base,
        }
    } else {
        quality_steps(
            request.quality.as_deref(),
            if recipe.is_some_and(|r| r.fast) {
                "turbo"
            } else if recipe.is_some() {
                "standard"
            } else {
                &model_lower
            },
        )
    };
    let temp_guard = crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmocode-sd-")?;
    let temp_dir = temp_guard.path().to_path_buf();

    let timing_device = crate::model_speed::machine()
        .await
        .ok()
        .and_then(|v| v["device"].as_str().map(str::to_owned));
    let timing_runtime = crate::model_speed::image_runtime_identity(&sd_cli);
    let mut args: Vec<std::ffi::OsString> = Vec::new();
    // Auto-detect companion files (VAE, CLIP, T5, LLM encoder) in the model's folder or shared models/ root.
    let models_root = crate::storage::root(app)
        .map(|r| r.join("models"))
        .unwrap_or_else(|_| model_file.parent().unwrap_or(Path::new(".")).to_path_buf());
    let [vae_file, clip_l_file, clip_g_file, t5_file, llm_file] =
        crate::model_library::components::find_model_companions(
            &models_root,
            &model_file,
            &gguf.meta,
            ["vae", "clip_l", "clip_g", "t5xxl", "llm"],
        );
    let roles =
        crate::model_library::components::required_roles(&gguf.name, gguf.meta.arch(), &model_file);
    let resolved = [
        ("vae", &vae_file),
        ("clip_l", &clip_l_file),
        ("clip_g", &clip_g_file),
        ("t5xxl", &t5_file),
        ("llm", &llm_file),
    ];
    if roles.iter().any(|role| {
        !resolved
            .iter()
            .any(|(name, path)| name == role && path.is_some())
    }) {
        return Err("IMAGE_COMPONENTS_REQUIRED".into());
    }
    let has_companions = vae_file.is_some()
        || clip_l_file.is_some()
        || clip_g_file.is_some()
        || t5_file.is_some()
        || llm_file.is_some();
    let checkpoint = recipe.map_or(!has_companions, |r| r.checkpoint);
    args.push(std::ffi::OsString::from(if checkpoint {
        "-m"
    } else {
        "--diffusion-model"
    }));
    args.push(model_file.as_os_str().to_owned());
    if has_companions {
        if let Some(ref f) = vae_file {
            args.push("--vae".into());
            args.push(f.as_os_str().to_owned());
        }
        if let Some(ref f) = clip_l_file {
            args.push("--clip_l".into());
            args.push(f.as_os_str().to_owned());
        }
        if let Some(ref f) = clip_g_file {
            args.push("--clip_g".into());
            args.push(f.as_os_str().to_owned());
        }
        if let Some(ref f) = t5_file {
            args.push("--t5xxl".into());
            args.push(f.as_os_str().to_owned());
        }
        if let Some(ref f) = llm_file {
            args.push("--llm".into());
            args.push(f.as_os_str().to_owned());
        }
    }
    if let Some(recipe) = recipe {
        if recipe.cfg > 0.0 {
            args.extend([
                "--cfg-scale".into(),
                recipe.cfg.to_string().into(),
                "--sampling-method".into(),
                "euler".into(),
            ]);
        }
        if recipe.flow_shift > 0.0 {
            args.extend(["--flow-shift".into(), recipe.flow_shift.to_string().into()]);
        }
    }
    // Reuse is opt-in until measured on a model/backend. Server is trusted by
    // the same full receipt as CLI, only sibling in that verified directory.
    let server_exe = sd_cli.with_file_name(if cfg!(windows) {
        "sd-server.exe"
    } else {
        "sd-server"
    });
    let mut batch_lease = None;
    let mut session = None;
    if count > 1 && profile["image_reuse"].as_u64() == Some(1) && server_exe.is_file() {
        batch_lease = Some(
            crate::resource_scheduler::acquire(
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
            .await?,
        );
        let weight_bytes = std::iter::once(&model_file)
            .chain(
                [&vae_file, &clip_l_file, &clip_g_file, &t5_file, &llm_file]
                    .into_iter()
                    .filter_map(Option::as_ref),
            )
            .try_fold(0u64, |sum, file| {
                std::fs::metadata(file)
                    .ok()
                    .map(|m| sum.saturating_add(m.len()))
            })
            .unwrap_or(0);
        let memory = crate::hardware::available_memory().await.ok();
        if resident_headroom(
            gguf.meta.arch(),
            weight_bytes,
            std::fs::metadata(&model_file).map_or(0, |m| m.len()),
            (width, height),
            vae_file.is_some() && llm_file.is_some(),
            memory.as_ref(),
        ) {
            match super::sd_session::Session::start(&server_exe, &temp_dir, &args, cancel.as_ref())
                .await
            {
                Ok(s) => session = Some(s),
                Err(e) if e == "IMAGE_CANCELLED" => return Err(e),
                Err(_) => {}
            }
        }
        if session.is_none() {
            batch_lease = None;
        }
    }
    let timing_runtime = timing_runtime.map(|id| {
        if session.is_some() {
            format!("{id}:resident-disk-v1")
        } else {
            id
        }
    });
    let mut records = Vec::new();
    for idx in 0..count {
        let _lease = if batch_lease.is_some() {
            None
        } else {
            Some(
                crate::resource_scheduler::acquire(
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
                .await?,
            )
        };

        let _ = on_event.send(ImageSlotProgress {
            index: idx,
            status: "generating".into(),
            percent: None,
            preview_data_url: None,
            image: None,
            error: None,
        });

        let generation_started = std::time::Instant::now();
        let bytes = if let Some(session) = session.as_mut() {
            match session
                .generate(
                    super::sd_session::ImageJob {
                        prompt: &request.prompt,
                        width,
                        height,
                        steps,
                        seed: variant_seed(seed, idx + request.variant_offset.min(8)),
                        index: idx,
                    },
                    on_event,
                    cancel.as_ref(),
                )
                .await
            {
                Ok(bytes) => bytes,
                Err(error) => {
                    session.stop().await;
                    return Err(error);
                }
            }
        } else {
            let out_file = temp_dir.join(format!("out_{idx}.png"));
            let mut cmd = Command::new(&sd_cli);
            cmd.args(&args);
            cmd.arg("-p")
                .arg(&request.prompt)
                .arg("-W")
                .arg(width.to_string())
                .arg("-H")
                .arg(height.to_string())
                .arg("--steps")
                .arg(steps.to_string())
                .arg("--seed")
                .arg(variant_seed(seed, idx + request.variant_offset.min(8)).to_string())
                .arg("-o")
                .arg(&out_file)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            #[cfg(windows)]
            cmd.creation_flags(CREATE_NO_WINDOW);

            cmd.kill_on_drop(true);
            let mut child = cmd.spawn().map_err(|e| format!("SD_LAUNCH_FAILED: {e}"))?;

            let (sender, mut output) = mpsc::channel(32);
            if let Some(stdout) = child.stdout.take() {
                tokio::spawn(read_sd_output(stdout, sender.clone()));
            }
            if let Some(stderr) = child.stderr.take() {
                tokio::spawn(read_sd_output(stderr, sender.clone()));
            }
            drop(sender);
            let mut last_err_line = String::new();
            let mut last_progress = -1.0_f64;

            loop {
                tokio::select! {
                    _ = cancel.notified() => {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        let _ = std::fs::remove_dir_all(&temp_dir);
                        return Err("IMAGE_CANCELLED".into());
                    }
                    line = output.recv() => {
                        match line {
                            Some(text) => {
                                if !text.trim().is_empty() {
                                    last_err_line = text.chars().take(2048).collect();
                                }
                                if let Some(pct) = parse_sd_step_progress(&text).filter(|pct| *pct > last_progress) {
                                    last_progress = pct;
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
                    format!(
                        "Локальная генерация изображения завершилась с ошибкой: {last_err_line}"
                    )
                });
            }

            std::fs::read(&out_file).map_err(|e| e.to_string())?
        };
        let image_id = super::storage::image_id(idx);
        let (rel_path, mime_type, format_label, dims) = match save_image_bytes(
            media_dir,
            &request.chat_id,
            &image_id,
            &bytes,
            Some("image/png"),
        ) {
            Ok(saved) => saved,
            Err(error) => {
                if let Some(session) = session.as_mut() {
                    session.stop().await;
                }
                return Err(error);
            }
        };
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
        if let (Some(device), Some(runtime)) = (&timing_device, &timing_runtime) {
            let _ = crate::model_speed::save_image(
                app,
                &rec,
                &gguf.digest,
                device,
                runtime,
                (width, height, steps),
                generation_started.elapsed().as_millis() as u64,
            );
        }
        records.push(rec);
        drop(_lease);
        tokio::task::yield_now().await;
    }

    if let Some(session) = session.as_mut() {
        session.stop().await;
    }
    drop(batch_lease);
    let _ = std::fs::remove_dir_all(&temp_dir);
    Ok(records)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resident_series_requires_known_conservative_headroom() {
        let gib = 1024 * 1024 * 1024;
        let adequate = crate::hardware::AvailableMemory {
            ram_gb: 5.0,
            gpu_gb: Some(6.25),
        };
        let eligible =
            |ram| resident_headroom("qwen_image21", 9 * gib, 4 * gib, (512, 512), true, ram);
        assert!(!eligible(None));
        assert!(eligible(Some(&adequate)));
        let low_ram = crate::hardware::AvailableMemory {
            ram_gb: 4.99,
            ..adequate.clone()
        };
        let missing_gpu = crate::hardware::AvailableMemory {
            gpu_gb: None,
            ..adequate.clone()
        };
        let low_gpu = crate::hardware::AvailableMemory {
            gpu_gb: Some(6.0),
            ..adequate.clone()
        };
        assert!(!eligible(Some(&low_ram)));
        assert!(!eligible(Some(&missing_gpu)));
        assert!(!eligible(Some(&low_gpu)));
        assert!(!resident_headroom(
            "unknown",
            9 * gib,
            4 * gib,
            (512, 512),
            true,
            Some(&adequate)
        ));
        assert!(!resident_headroom(
            "qwen_image21",
            9 * gib,
            4 * gib,
            (1024, 1024),
            true,
            Some(&adequate)
        ));
        assert!(!resident_headroom(
            "qwen_image21",
            11 * gib,
            4 * gib,
            (512, 512),
            true,
            Some(&adequate)
        ));
    }

    #[test]
    fn independent_variants_randomize_unless_reproducible_seed_was_selected() {
        assert_eq!(
            (0..3).map(|i| variant_seed(42, i)).collect::<Vec<_>>(),
            vec![42, 43, 44]
        );
        assert_eq!(variant_seed(2_147_483_647, 1), 0);
    }

    #[test]
    fn parses_real_sd_cpp_step_progress() {
        assert_eq!(parse_sd_step_progress("|==>   | 2/4 - 1.2s/it"), Some(50.0));
        assert_eq!(parse_sd_step_progress("[INFO] step 4/4"), Some(99.0));
        assert_eq!(parse_sd_step_progress("loading model weights..."), None);
    }

    #[tokio::test]
    async fn live_cr_updates_arrive_before_newline() {
        use tokio::{
            io::AsyncWriteExt,
            time::{timeout, Duration},
        };
        let (mut writer, reader) = tokio::io::duplex(64);
        let (sender, mut events) = mpsc::channel(8);
        tokio::spawn(read_sd_output(reader, sender));
        writer
            .write_all(b"\x1b[32m|=> | 1/4 - 1s/it\x1b[0m\r")
            .await
            .unwrap();
        let first = timeout(Duration::from_secs(1), events.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(parse_sd_step_progress(&first), Some(25.0));
        writer.write_all(b"|==> | 2/").await.unwrap();
        assert!(timeout(Duration::from_millis(10), events.recv())
            .await
            .is_err());
        writer.write_all(b"4 - 1s/it\r").await.unwrap();
        assert_eq!(
            parse_sd_step_progress(&events.recv().await.unwrap()),
            Some(50.0)
        );
        writer.write_all(b"[INFO] step 3/4").await.unwrap();
        drop(writer);
        assert_eq!(
            parse_sd_step_progress(&events.recv().await.unwrap()),
            Some(75.0)
        );
        assert!(events.recv().await.is_none());
        assert_eq!(
            parse_sd_step_progress("model /invalid/path | 2/4 - 1s/it"),
            Some(50.0)
        );
        assert_eq!(parse_sd_step_progress("2/0"), None);
        assert_eq!(parse_sd_step_progress("5/4"), None);
        assert_eq!(parse_sd_step_progress("0/4"), Some(0.0));
    }

    #[tokio::test]
    async fn oversized_sd_log_record_is_discarded_without_unbounded_memory() {
        let (sender, mut events) = mpsc::channel(8);
        let input = format!("{}\r1/4\r", "x".repeat(20_000));
        tokio::spawn(read_sd_output(
            std::io::Cursor::new(input.into_bytes()),
            sender,
        ));
        assert_eq!(events.recv().await.as_deref(), Some("1/4"));
        assert!(events.recv().await.is_none());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn real_child_stdout_and_stderr_produce_progress_before_process_exit() {
        use tokio::time::{timeout, Duration};
        let mut child = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", "[Console]::Out.Write(\"1/4`r\"); [Console]::Out.Flush(); [Console]::Error.Write(\"2/4`r\"); [Console]::Error.Flush(); Start-Sleep -Milliseconds 300"])
            .creation_flags(CREATE_NO_WINDOW)
            .kill_on_drop(true)
            .stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        let (sender, mut events) = mpsc::channel(8);
        tokio::spawn(read_sd_output(child.stdout.take().unwrap(), sender.clone()));
        tokio::spawn(read_sd_output(child.stderr.take().unwrap(), sender.clone()));
        drop(sender);
        let first = timeout(Duration::from_secs(10), events.recv())
            .await
            .unwrap()
            .unwrap();
        let second = timeout(Duration::from_secs(10), events.recv())
            .await
            .unwrap()
            .unwrap();
        let mut values = [
            parse_sd_step_progress(&first).unwrap() as u32,
            parse_sd_step_progress(&second).unwrap() as u32,
        ];
        values.sort();
        assert_eq!(values, [25, 50]);
        assert!(
            child.try_wait().unwrap().is_none(),
            "progress must arrive while child still runs"
        );
        assert!(child.wait().await.unwrap().success());
        assert!(events.recv().await.is_none());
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
