//! Runtime discovery, executable identity, capability probes and cached validation.
use super::Engine;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tauri::Manager;
use tokio::process::Command;

pub const MIN_LLAMA_BUILD: u32 = 4800;
pub const MIN_LLAMA_VERSION: &str = "b4800";

#[allow(dead_code)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Modality {
    Text,
    Image,
    Audio,
    Video,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineCapabilities {
    pub backend: &'static str,
    pub input_modalities: Vec<Modality>,
    pub output_modalities: Vec<Modality>,
    pub streaming: bool,
    pub tool_calling: bool,
    pub structured_output: bool,
    pub thinking_control: bool,
    pub vision_projector: bool,
    pub native_tokenization: bool,
}

#[derive(Clone)]
pub(crate) struct Runtime {
    pub(super) exe: PathBuf,
    pub id: String,
    pub version: String,
    pub(super) lazy: bool,
    pub(super) split: bool,
    pub(super) kv: bool,
    pub(super) kv_q4: bool,
    pub(super) moe_mmap_mode: bool,
    pub(super) fit_target: bool,
    pub(super) cache_ram: bool,
    pub(super) no_webui: bool,
    pub(super) ngl_auto: bool,
    pub(super) device_flag: bool,
    pub(super) mmproj: bool,
    pub(crate) video: bool,
    pub(super) ubatch: bool,
    pub(super) moe_cache: bool,
    pub(super) moe_cpu_share: bool,
    pub(super) mtp: bool,
    pub(crate) external_mtp: bool,
    pub(super) legacy_mtp_compat: bool,
}

impl Runtime {
    pub(crate) fn supports_external_mtp(&self, meta: &crate::gguf::Metadata) -> bool {
        self.external_mtp
            && self.kv
            && match crate::model_library::mtp_companions::external_format(meta) {
                Some("assistant") => true,
                Some("nextn") => self.version == crate::llama_pins::TAG,
                _ => false,
            }
    }
    pub fn capabilities(&self) -> EngineCapabilities {
        let mut input_modalities = vec![Modality::Text];
        if self.mmproj {
            input_modalities.push(Modality::Image);
        }
        if self.video && video_ffmpeg_dir().is_some() {
            input_modalities.push(Modality::Video);
        }
        EngineCapabilities {
            backend: "llama.cpp",
            input_modalities,
            output_modalities: vec![Modality::Text],
            streaming: true,
            tool_calling: true,
            structured_output: true,
            thinking_control: true,
            vision_projector: self.mmproj,
            native_tokenization: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlamaDevice {
    pub id: String,
    pub name: String,
    pub total_mib: Option<u64>,
    pub free_mib: Option<u64>,
}

pub(super) fn parse_llama_devices(text: &str) -> Vec<LlamaDevice> {
    let mut devices = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        let Some((id_part, rest)) = trimmed.split_once(':') else {
            continue;
        };
        let id = id_part.trim();
        if id.is_empty()
            || id.eq_ignore_ascii_case("available devices")
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            continue;
        }
        let rest = rest.trim();
        if rest.is_empty() {
            continue;
        }
        let mut name = rest.to_string();
        let mut total_mib = None;
        let mut free_mib = None;
        if let Some(open) = rest.rfind('(') {
            if let Some(close) = rest[open..].rfind(')') {
                let paren = &rest[open + 1..open + close];
                if paren.contains("MiB") {
                    name = rest[..open].trim().to_string();
                    for part in paren.split(',') {
                        let p = part.trim();
                        if let Some(num) = p
                            .split_whitespace()
                            .next()
                            .and_then(|n| n.parse::<u64>().ok())
                        {
                            if p.to_ascii_lowercase().contains("free") {
                                free_mib = Some(num);
                            } else if total_mib.is_none() {
                                total_mib = Some(num);
                            }
                        }
                    }
                }
            }
        }
        if !devices.iter().any(|d: &LlamaDevice| d.id == id) {
            devices.push(LlamaDevice {
                id: id.to_string(),
                name,
                total_mib,
                free_mib,
            });
        }
    }
    devices
}

pub(super) async fn list_llama_devices(app: tauri::AppHandle) -> Result<Vec<LlamaDevice>, String> {
    let r = runtime(&app).await?;
    query_devices(&r).await
}
pub(super) async fn query_devices(r: &Runtime) -> Result<Vec<LlamaDevice>, String> {
    let out = tokio::time::timeout(
        Duration::from_secs(6),
        command(&r.exe).arg("--list-devices").output(),
    )
    .await
    .map_err(|_| "Таймаут опроса устройств llama-server".to_string())?
    .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err("llama-server device probe failed".into());
    }
    let text = String::from_utf8_lossy(&out.stdout).to_string()
        + "\n"
        + &String::from_utf8_lossy(&out.stderr);
    Ok(parse_llama_devices(&text))
}

#[derive(Clone, Debug)]
pub(super) enum RuntimeIssue {
    Missing,
    Outdated {
        path: PathBuf,
        detected: Option<String>,
        detail: String,
    },
    Invalid {
        path: PathBuf,
        detail: String,
    },
}

impl RuntimeIssue {
    pub(super) fn state(&self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Outdated { .. } => "outdated",
            Self::Invalid { .. } => "invalid",
        }
    }
    pub(super) fn path(&self) -> Option<&Path> {
        match self {
            Self::Missing => None,
            Self::Outdated { path, .. } | Self::Invalid { path, .. } => Some(path.as_path()),
        }
    }
    pub(super) fn version(&self) -> Option<&str> {
        match self {
            Self::Outdated { detected, .. } => detected.as_deref(),
            _ => None,
        }
    }
    pub(super) fn message(&self) -> String {
        match self {
            Self::Missing => format!(
                "llama-server не найден. Установите llama-server версии {MIN_LLAMA_VERSION} или новее."
            ),
            Self::Outdated {
                detected, detail, ..
            } => {
                if let Some(ver) = detected {
                    format!(
                        "Найден устаревший llama-server ({ver}). Требуется версия {MIN_LLAMA_VERSION} или новее ({detail})."
                    )
                } else {
                    format!(
                        "Найден устаревший или несовместимый llama-server. Требуется версия {MIN_LLAMA_VERSION} или новее ({detail})."
                    )
                }
            }
            Self::Invalid { detail, .. } => {
                format!("Найден llama-server, но не удалось его запустить: {detail}")
            }
        }
    }
}

fn push_candidate(out: &mut Vec<PathBuf>, candidate: PathBuf) {
    if candidate.is_file() {
        let normalized = crate::fs_util::strip_windows_prefix(&candidate);
        if !out.iter().any(|p| {
            p.to_string_lossy()
                .eq_ignore_ascii_case(&normalized.to_string_lossy())
        }) {
            out.push(normalized);
        }
    }
}

fn push_dir_and_children(out: &mut Vec<PathBuf>, dir: &Path) {
    if !dir.is_dir() {
        return;
    }
    push_candidate(out, dir.join("llama-server.exe"));
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                push_candidate(out, p.join("llama-server.exe"));
            }
        }
    }
}

fn locate_candidates(app: &tauri::AppHandle) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(custom) = std::env::var_os("COSMOCODE_LLAMA_SERVER") {
        push_candidate(&mut out, PathBuf::from(custom));
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        push_dir_and_children(&mut out, &res_dir.join("resources/llama"));
    }
    #[cfg(debug_assertions)]
    {
        push_dir_and_children(
            &mut out,
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/llama"),
        );
    }
    if let Ok(root) = crate::storage::root(app) {
        push_dir_and_children(&mut out, &root.join("runtime/llama"));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        push_dir_and_children(&mut out, &local.join("Programs/llama.cpp"));
        push_dir_and_children(&mut out, &local.join("llama.cpp"));
        if std::env::var_os("COSMOCODE_DISABLE_OLLAMA_RUNTIME").is_none() {
            push_candidate(
                &mut out,
                local.join("Programs/Ollama/lib/ollama/llama-server.exe"),
            );
        }
    }
    if let Some(programs) = std::env::var_os("ProgramFiles") {
        push_dir_and_children(&mut out, &PathBuf::from(programs).join("llama.cpp"));
    }
    if let Some(user) = std::env::var_os("USERPROFILE") {
        push_dir_and_children(&mut out, &PathBuf::from(user).join("llama.cpp"));
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for folder in std::env::split_paths(&paths) {
            if folder.is_absolute() && !folder.to_string_lossy().starts_with(r"\\") {
                push_candidate(&mut out, folder.join("llama-server.exe"));
            }
        }
    }
    out
}

pub(super) fn parse_llama_version(text: &str) -> (Option<u32>, Option<String>) {
    for line in text.lines() {
        let trimmed = line.trim();
        let Some(rest) = trimmed
            .strip_prefix("version:")
            .or_else(|| trimmed.strip_prefix("Version:"))
        else {
            continue;
        };
        let rest = rest.trim();
        if rest.is_empty() {
            continue;
        }
        let first_token = rest.split_whitespace().next().unwrap_or("");
        let digits = first_token.strip_prefix('b').unwrap_or(first_token);
        if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(build) = digits.parse::<u32>() {
                return (Some(build), Some(format!("b{build}")));
            }
        }
        return (None, Some(rest.to_string()));
    }
    (None, None)
}
pub(super) fn command(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.kill_on_drop(true)
        .stdin(Stdio::null())
        .env_remove("GGML_BACKEND_PATH");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
        let cuda = dir.join("cuda_v12");
        if cuda.join("ggml-cuda.dll").is_file() {
            cmd.env("GGML_BACKEND_PATH", cuda.join("ggml-cuda.dll"));
            let path = std::env::var_os("PATH").unwrap_or_default();
            if let Ok(p) =
                std::env::join_paths(std::iter::once(cuda).chain(std::env::split_paths(&path)))
            {
                cmd.env("PATH", p);
            }
        }
    }
    cmd
}
pub(super) type Stamp = Vec<(PathBuf, u64, std::time::SystemTime)>;
fn runtime_files(exe: &Path) -> Result<Stamp, String> {
    let root = exe.parent().ok_or("Invalid runtime path")?;
    let mut files = Vec::new();
    for relative in ["", "cuda_v12"] {
        let dir = root.join(relative);
        if !relative.is_empty() && !dir.join("ggml-cuda.dll").is_file() {
            continue;
        }
        for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
            let p = entry.map_err(|e| e.to_string())?.path();
            if p != exe
                && !p
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("dll"))
            {
                continue;
            }
            let md = p.symlink_metadata().map_err(|e| e.to_string())?;
            if !md.is_file() {
                return Err("Expected a regular runtime file".into());
            }
            files.push((p, md.len(), md.modified().map_err(|e| e.to_string())?));
        }
    }
    files.sort_unstable();
    Ok(files)
}
// Compatibility (not executable trust): this exact installed Windows shim is
// the tested Ollama v0.40.21 build. Stock b13368 uses standard NextN names,
// so its CLI advertising draft-mtp is not proof of legacy format translation.
fn verified_legacy_mtp_compat(exe: &Path, hash: &str, version: &str) -> bool {
    if !cfg!(windows)
        || !version.contains("59b716523")
        || hash != "3b4a96a42fcc48fa9f08bd3607660b509dc4b979ff5f644200a28289cdc7b385"
    {
        return false;
    }
    let Some(dir) = exe.parent() else {
        return false;
    };
    [
        (
            "libllama.dll",
            "37753f7f49aeb51a5fdb312975a9de2f168e00c960d3c49fdba18b56e9903213",
        ),
        (
            "libllama-server-impl.dll",
            "375d06e90be3d56bd509502fee808c5a37c2d63f605a228596d143391223b90a",
        ),
        (
            "libllama-common.dll",
            "802d78dc01c56be5b7e7c90af68578d47d4417646a771142d771598c380d8e0f",
        ),
    ]
    .iter()
    .all(|(name, expected)| {
        crate::fs_util::file_sha256(&dir.join(name)).is_ok_and(|v| v == *expected)
    })
}

pub(super) async fn verify(exe: PathBuf) -> Result<Runtime, RuntimeIssue> {
    let p = exe.clone();
    let hash = tauri::async_runtime::spawn_blocking(move || crate::fs_util::file_sha256(&p))
        .await
        .map_err(|e| RuntimeIssue::Invalid {
            path: exe.clone(),
            detail: e.to_string(),
        })?
        .map_err(|e| RuntimeIssue::Invalid {
            path: exe.clone(),
            detail: e,
        })?;
    let help_out = tokio::time::timeout(
        Duration::from_secs(15),
        command(&exe).arg("--help").output(),
    )
    .await
    .map_err(|_| RuntimeIssue::Invalid {
        path: exe.clone(),
        detail: "таймаут проверки --help".into(),
    })?
    .map_err(|e| RuntimeIssue::Invalid {
        path: exe.clone(),
        detail: e.to_string(),
    })?;
    let help = String::from_utf8_lossy(&help_out.stdout).to_string()
        + &String::from_utf8_lossy(&help_out.stderr);
    if !help_out.status.success() {
        return Err(RuntimeIssue::Invalid {
            path: exe,
            detail: format!("код выхода {}", help_out.status),
        });
    }
    let ver_text = match tokio::time::timeout(
        Duration::from_secs(5),
        command(&exe).arg("--version").output(),
    )
    .await
    {
        Ok(Ok(out)) => {
            String::from_utf8_lossy(&out.stdout).to_string()
                + "\n"
                + &String::from_utf8_lossy(&out.stderr)
        }
        _ => String::new(),
    };
    let (build_num, detected_ver) = parse_llama_version(&ver_text);
    if let Some(build) = build_num {
        if build < MIN_LLAMA_BUILD {
            return Err(RuntimeIssue::Outdated {
                path: exe,
                detected: detected_ver,
                detail: format!("сборка b{build} ниже минимальной {MIN_LLAMA_VERSION}"),
            });
        }
    }
    let missing_flags: Vec<&str> = ["--api-key", "--jinja", "--alias"]
        .iter()
        .copied()
        .filter(|flag| !help.contains(flag))
        .collect();
    if !missing_flags.is_empty() {
        return Err(RuntimeIssue::Outdated {
            path: exe,
            detected: detected_ver,
            detail: format!("отсутствуют флаги: {}", missing_flags.join(", ")),
        });
    }
    let version = detected_ver.unwrap_or_else(|| "llama.cpp".into());
    let short_hash = &hash[..hash.len().min(12)];
    let legacy_mtp_compat = verified_legacy_mtp_compat(&exe, &hash.to_ascii_lowercase(), &version);
    Ok(Runtime {
        exe,
        id: format!("llama.cpp:{version}:{short_hash}"),
        version: version.clone(),
        lazy: help.contains("--lazy-mode"),
        split: help.contains("--n-cpu-moe"),
        kv: help.contains("--cache-type-v") && help.contains("--flash-attn"),
        kv_q4: help.contains("--flash-attn")
            && supports_kv_type(&help, "--cache-type-k TYPE", "q8_0")
            && supports_kv_type(&help, "--cache-type-v TYPE", "q4_0"),
        moe_mmap_mode: help.contains("--load-mode MODE")
            && help.contains("- auto: mmap")
            && help.contains("- mmap: memory-map"),
        fit_target: help.contains("--fit-target"),
        cache_ram: help.contains("--cache-ram"),
        no_webui: help.contains("--no-webui"),
        ngl_auto: help.contains("auto") && help.contains("--n-gpu-layers"),
        device_flag: help.contains("--device"),
        mmproj: help.contains("--mmproj"),
        video: help.contains("--mmproj")
            && help.contains("--video-fps")
            && help.contains("--video-ffmpeg-dir"),
        ubatch: help.contains("--ubatch-size"),
        moe_cache: help.contains("--moe-cache-mib"),
        moe_cpu_share: help.contains("--moe-cache-cpu-share"),
        mtp: [
            "--spec-type",
            "draft-mtp",
            "--spec-draft-n-max",
            "--spec-draft-backend-sampling",
            "--spec-draft-type-k",
            "--spec-draft-type-v",
        ]
        .iter()
        .all(|flag| help.contains(flag)),
        external_mtp: (version == crate::llama_pins::TAG || legacy_mtp_compat)
            && help.contains("--model-draft")
            && help.contains("draft-mtp")
            && help.contains("--spec-draft-n-max"),
        legacy_mtp_compat,
    })
}

// The current help explicitly lists accepted K/V cache types. Do not infer
// q4 from unrelated draft or model quantization arguments.
fn supports_kv_type(help: &str, flag: &str, kind: &str) -> bool {
    let mut lines = help.lines();
    while let Some(line) = lines.next() {
        if line.contains(flag) && !line.contains("-draft") {
            return lines.next().is_some_and(|next| {
                next.trim()
                    .strip_prefix("allowed values: ")
                    .is_some_and(|types| types.split(',').any(|value| value.trim() == kind))
            });
        }
    }
    false
}

async fn resolve_runtime(app: &tauri::AppHandle) -> Result<Runtime, RuntimeIssue> {
    let state = app.state::<Engine>();
    let mut cached = state.runtime.lock().await;
    let candidates = locate_candidates(app);
    if candidates.is_empty() {
        *cached = None;
        return Err(RuntimeIssue::Missing);
    }
    let mut first_issue: Option<RuntimeIssue> = None;
    for exe in candidates {
        let Ok(md) = runtime_files(&exe) else {
            if first_issue.is_none() {
                first_issue = Some(RuntimeIssue::Invalid {
                    path: exe,
                    detail: "не удалось прочитать файлы движка".into(),
                });
            }
            continue;
        };
        if let Some((old, r)) = cached.as_ref() {
            if r.exe == exe && &md == old {
                return Ok(r.clone());
            }
        }
        match verify(exe).await {
            Ok(r) => {
                *cached = Some((md, r.clone()));
                return Ok(r);
            }
            Err(issue) => {
                // Prefer reporting an outdated version over a generic invalid binary if we saw one.
                if first_issue.is_none()
                    || matches!(issue, RuntimeIssue::Outdated { .. })
                        && !matches!(first_issue, Some(RuntimeIssue::Outdated { .. }))
                {
                    first_issue = Some(issue);
                }
            }
        }
    }
    *cached = None;
    Err(first_issue.unwrap_or(RuntimeIssue::Missing))
}
pub async fn runtime(app: &tauri::AppHandle) -> Result<Runtime, String> {
    resolve_runtime(app).await.map_err(|e| e.message())
}
fn backend_matches_devices(backend: &str, devices: &[LlamaDevice]) -> bool {
    if backend == "cpu" {
        return true;
    }
    devices.iter().any(|device| {
        let id = device.id.to_ascii_lowercase();
        match backend {
            "cuda" | "cuda13" => id.starts_with("cuda"),
            "vulkan" => id.starts_with("vulkan"),
            "rocm" => id.starts_with("rocm") || id.starts_with("hip"),
            "sycl" => id.starts_with("sycl"),
            "openvino" => id.starts_with("openvino") || id.starts_with("ov"),
            _ => false,
        }
    })
}
pub(crate) async fn validate_installation(exe: PathBuf, backend: &str) -> Result<(), String> {
    let runtime = verify(exe).await.map_err(|issue| issue.message())?;
    if backend == "cpu" {
        return Ok(());
    }
    let devices = query_devices(&runtime).await?;
    if !backend_matches_devices(backend, &devices) {
        return Err("The selected GPU backend could not detect a compatible device. The previous runtime was retained. Choose another backend (Vulkan or CPU).".into());
    }
    Ok(())
}
pub(crate) fn video_ffmpeg_dir() -> Option<PathBuf> {
    let exe = crate::audio_inference::conversion::ffmpeg()?;
    let dir = exe.parent()?;
    let probe = dir.join(if cfg!(windows) {
        "ffprobe.exe"
    } else {
        "ffprobe"
    });
    let m = std::fs::symlink_metadata(&probe).ok()?;
    if !m.is_file() || crate::agent_file_scope::is_reparse(&m) {
        return None;
    }
    Some(dir.to_path_buf())
}
pub async fn status(app: &tauri::AppHandle) -> Value {
    match resolve_runtime(app).await {
        Ok(r) => json!({
            "connected": true,
            "installed": true,
            "state": "ready",
            "backend": "llama.cpp",
            "version": r.version,
            "minVersion": MIN_LLAMA_VERSION,
            "path": r.exe.to_string_lossy(),
            "capabilities": r.capabilities(),
            "externalMtp": r.external_mtp && r.kv,
            "externalNextnMtp": r.external_mtp && r.kv && r.version == crate::llama_pins::TAG,
        }),
        Err(issue) => json!({
            "connected": false,
            "installed": issue.path().is_some(),
            "state": issue.state(),
            "backend": "llama.cpp",
            "version": issue.version(),
            "minVersion": MIN_LLAMA_VERSION,
            "path": issue.path().map(|p| p.to_string_lossy().into_owned()),
            "error": issue.message(),
        }),
    }
}
pub async fn restart(app: &tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<Engine>();
    state.shutdown();
    {
        let mut cached = state.runtime.lock().await;
        *cached = None;
    }
    runtime(app).await.map(|_| ())
}

#[cfg(test)]
mod boundary_tests {
    use super::*;
    #[test]
    fn kv_precision_probe_uses_the_actual_option_values() {
        let help = "--cache-type-k TYPE\n allowed values: f16, q8_0\n--cache-type-v TYPE\n allowed values: f16, q8_0\n--cache-type-v-draft TYPE\n allowed values: q4_0";
        assert!(supports_kv_type(help, "--cache-type-k TYPE", "q8_0"));
        assert!(!supports_kv_type(help, "--cache-type-v TYPE", "q4_0"));
        assert!(supports_kv_type(
            "--cache-type-v TYPE\n allowed values: f16, q4_0",
            "--cache-type-v TYPE",
            "q4_0"
        ));
    }
    #[test]
    fn incompatible_accelerator_fails_install_before_replacing_runtime() {
        let devices = vec![LlamaDevice {
            id: "CUDA0".into(),
            name: "NVIDIA RTX".into(),
            total_mib: Some(8192),
            free_mib: Some(6000),
        }];
        assert!(backend_matches_devices("cuda13", &devices));
        assert!(backend_matches_devices("cuda", &devices));
        assert!(!backend_matches_devices("rocm", &devices));
        assert!(!backend_matches_devices("sycl", &devices));
        assert!(!backend_matches_devices("vulkan", &devices));
        assert!(!backend_matches_devices("cuda13", &[]));
        assert!(backend_matches_devices("cpu", &[]));
    }
    #[test]
    fn runtime_stamp_tracks_executable_and_companion_libraries_only() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-runtime-stamp-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let exe = root.join("llama-server.exe");
        std::fs::write(&exe, b"synthetic-executable").unwrap();
        let first = runtime_files(&exe).unwrap();
        assert_eq!(first.len(), 1);
        std::fs::write(root.join("notes.txt"), b"not a runtime dependency").unwrap();
        assert_eq!(runtime_files(&exe).unwrap(), first);
        let library = root.join("ggml-base.dll");
        std::fs::write(&library, b"synthetic-library").unwrap();
        let second = runtime_files(&exe).unwrap();
        assert_eq!(second.len(), 2);
        assert_ne!(first, second);
        std::fs::write(&library, b"changed-synthetic-library").unwrap();
        assert_ne!(runtime_files(&exe).unwrap(), second);
        std::fs::remove_dir_all(root).unwrap();
    }
}
