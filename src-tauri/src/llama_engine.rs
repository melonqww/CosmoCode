//! Direct llama.cpp backend. The scheduler owns admission, this module owns a single
//! inference slot. Only the HTTP request (not the child) belongs to a chat turn.
use crate::{gguf::Metadata, model_library::LocalGguf};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;
use tokio::{
    io::AsyncReadExt,
    process::{Child, Command},
    sync::Mutex as AsyncMutex,
};

const GIB: f64 = 1073741824.;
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
    exe: PathBuf,
    pub id: String,
    pub version: String,
    lazy: bool,
    split: bool,
    kv: bool,
    fit_target: bool,
    cache_ram: bool,
    no_webui: bool,
    ngl_auto: bool,
    device_flag: bool,
    mmproj: bool,
}

impl Runtime {
    pub fn capabilities(&self) -> EngineCapabilities {
        let mut input_modalities = vec![Modality::Text];
        if self.mmproj {
            input_modalities.push(Modality::Image);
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

fn parse_llama_devices(text: &str) -> Vec<LlamaDevice> {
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

#[tauri::command]
pub async fn list_llama_devices(app: tauri::AppHandle) -> Result<Vec<LlamaDevice>, String> {
    let r = runtime(&app).await?;
    let out = tokio::time::timeout(
        Duration::from_secs(6),
        command(&r.exe).arg("--list-devices").output(),
    )
    .await
    .map_err(|_| "Таймаут опроса устройств llama-server".to_string())?
    .map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&out.stdout).to_string()
        + "\n"
        + &String::from_utf8_lossy(&out.stderr);
    Ok(parse_llama_devices(&text))
}

#[derive(Clone, Debug)]
enum RuntimeIssue {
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
    fn state(&self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Outdated { .. } => "outdated",
            Self::Invalid { .. } => "invalid",
        }
    }
    fn path(&self) -> Option<&Path> {
        match self {
            Self::Missing => None,
            Self::Outdated { path, .. } | Self::Invalid { path, .. } => Some(path.as_path()),
        }
    }
    fn version(&self) -> Option<&str> {
        match self {
            Self::Outdated { detected, .. } => detected.as_deref(),
            _ => None,
        }
    }
    fn message(&self) -> String {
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
        if !out
            .iter()
            .any(|p| p.to_string_lossy().eq_ignore_ascii_case(&normalized.to_string_lossy()))
        {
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
            push_candidate(&mut out, local.join("Programs/Ollama/lib/ollama/llama-server.exe"));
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

fn parse_llama_version(text: &str) -> (Option<u32>, Option<String>) {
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
fn command(exe: &Path) -> Command {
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
type Stamp = Vec<(PathBuf, u64, std::time::SystemTime)>;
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
async fn verify(exe: PathBuf) -> Result<Runtime, RuntimeIssue> {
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
    Ok(Runtime {
        exe,
        id: format!("llama.cpp:{version}:{short_hash}"),
        version,
        lazy: help.contains("--lazy-mode"),
        split: help.contains("--n-cpu-moe"),
        kv: help.contains("--cache-type-v") && help.contains("--flash-attn"),
        fit_target: help.contains("--fit-target"),
        cache_ram: help.contains("--cache-ram"),
        no_webui: help.contains("--no-webui"),
        ngl_auto: help.contains("auto") && help.contains("--n-gpu-layers"),
        device_flag: help.contains("--device"),
        mmproj: help.contains("--mmproj"),
    })
}
#[derive(Default)]
pub struct Engine {
    pub gate: AsyncMutex<()>,
    server: Mutex<Option<Server>>,
    runtime: AsyncMutex<Option<(Stamp, Runtime)>>,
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
pub(crate) async fn validate_installation(exe: PathBuf) -> Result<(), String> {
    verify(exe).await.map(|_| ()).map_err(|issue| issue.message())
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

#[derive(Clone, Debug, PartialEq)]
struct Plan {
    requested_ctx: u32,
    ctx: u32,
    slots: u32,
    threads: u32,
    batch: u32,
    gpu: Option<u64>,
    device: Option<String>,
    cpu_experts: u32,
    q8: bool,
    cpu_projector: bool,
}
pub fn estimates(m: &LocalGguf, r: &Runtime, ctx: u32) -> (f64, f64, bool) {
    let meta = &m.meta;
    let weights = meta
        .bytes
        .saturating_sub(if r.lazy { meta.lazy } else { 0 });
    let projector = m
        .projector
        .as_ref()
        .and_then(|p| p.metadata().ok())
        .map_or(0, |md| md.len());
    let q8 = ctx >= 128000 && r.kv && meta.number("full_attention_interval") > 0;
    (
        (weights as f64 + projector as f64) / GIB,
        meta.kv_bytes().unwrap_or(0) as f64 / GIB * if q8 { 34. / 64. } else { 1. },
        q8,
    )
}
fn cpu_layers(m: &Metadata, mut remaining: u64) -> u32 {
    for (index, bytes) in m.experts.iter().rev() {
        if *bytes > remaining {
            return index.saturating_add(1);
        }
        remaining -= bytes;
    }
    0
}
fn is_oom_error(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    [
        "out of memory",
        "cudamalloc",
        "failed to allocate",
        "not enough memory",
        "vk::outofdevicememory",
        "outofdevicememory",
        "ggml_backend_cuda_buffer_type_alloc_buffer",
        "unable to allocate",
        "vram",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}
fn plan(m: &LocalGguf, r: &Runtime, options: &Value, free: f64) -> Plan {
    let requested_ctx = options["num_ctx"].as_u64().unwrap_or(8192) as u32;
    let mut ctx = requested_ctx;
    let gpu = options["num_gpu"].as_u64();
    let device = options["device"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
        .map(str::to_owned);
    let cpu_only = gpu == Some(0) || device.as_deref().is_some_and(|d| d.eq_ignore_ascii_case("none"));
    let threads = options["num_thread"].as_u64().unwrap_or(1) as u32;
    let (weights, base_kv_fp16, default_q8) = estimates(m, r, ctx);
    let raw_kv_per_tok = m.meta.kv_bytes().unwrap_or(0) as f64 / GIB;
    // Automatically enable q8_0 KV cache when memory is tight to prevent OOM without user intervention.
    let q8 = default_q8
        || (r.kv
            && !cpu_only
            && free > 0.0
            && weights + raw_kv_per_tok * (ctx as f64) + 1.5 > free);
    let kv = if q8 {
        raw_kv_per_tok * (34. / 64.)
    } else if default_q8 {
        base_kv_fp16
    } else {
        raw_kv_per_tok
    };
    // Automatic context step-down for dense GPU-resident models when requested context would OOM.
    if !cpu_only
        && gpu.is_none()
        && m.meta.experts.is_empty()
        && free > 1.5
        && weights + 1.2 < free
        && kv > 0.0
        && weights + kv * (ctx as f64) + 1.2 > free
    {
        let budget_for_kv = (free - weights - 1.2).max(0.0);
        for candidate in [131072u32, 65536, 32768, 16384, 8192, 4096] {
            if candidate < ctx && kv * (candidate as f64) <= budget_for_kv {
                ctx = candidate;
                break;
            }
            if candidate == 4096 && candidate < ctx {
                ctx = 4096;
            }
        }
    }
    let batch = options["num_batch"]
        .as_u64()
        .unwrap_or(if ctx >= 16384 && free >= 6.0 {
            1024
        } else if m.meta.experts.is_empty() {
            512
        } else {
            256
        }) as u32;
    let available = (free - 1. - 0.75 - kv * ctx as f64).max(0.);
    let shared = weights - m.meta.experts.values().sum::<u64>() as f64 / GIB;
    // Prefer native fitting. Explicit CPU experts only when shared layers fit
    // and the backend cannot place all experts on the GPU.
    let cpu_experts = if r.split
        && !cpu_only
        && gpu.is_none()
        && available > shared
        && weights > available
        && m.meta.lazy == 0
    {
        cpu_layers(&m.meta, ((available - shared) * GIB) as u64)
    } else {
        0
    };
    // Enable 2 parallel slots automatically when VRAM comfortably fits weights + 2x KV cache.
    let slots = if !cpu_only
        && cpu_experts == 0
        && ctx <= 65536
        && free > weights + 1.5 + kv * (ctx as f64) * 2.5
    {
        2
    } else {
        1
    };
    Plan {
        requested_ctx,
        ctx,
        slots,
        threads,
        batch,
        gpu,
        device,
        cpu_experts,
        q8,
        cpu_projector: cpu_only || weights > available,
    }
}
#[derive(Clone)]
pub struct Endpoint {
    base: String,
    key: String,
    pub context: u32,
    template_caps: Value,
}
fn validate_template_tools(caps: &Value, body: &Value) -> Result<(), String> {
    let has_tools = body["tools"].as_array().is_some_and(|tools| !tools.is_empty());
    if has_tools && (caps["supports_tools"] == false || caps["supports_tool_calls"] == false) {
        return Err("local_template_tools_unsupported".into());
    }
    Ok(())
}
impl Endpoint {
    fn req(&self, path: &str, post: bool) -> Result<reqwest::RequestBuilder, String> {
        let http = crate::http::local_client()?;
        let url = format!("{}{path}", self.base);
        Ok((if post { http.post(url) } else { http.get(url) }).bearer_auth(&self.key))
    }
    pub async fn count(&self, text: &str) -> Result<u64, String> {
        self.tokenize(text, false).await
    }
    async fn tokenize(&self, text: &str, special: bool) -> Result<u64, String> {
        let v = self
            .json(
                "/tokenize",
                &json!({"content":text,"add_special":false,"parse_special":special}),
            )
            .await?;
        v["tokens"]
            .as_array()
            .map(|a| a.len() as u64)
            .ok_or("Invalid tokenizer response".into())
    }
    pub async fn json(&self, path: &str, body: &Value) -> Result<Value, String> {
        self.req(path, true)?
            .timeout(Duration::from_secs(25))
            .json(body)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())
    }
    pub async fn post(&self, body: &Value) -> Result<reqwest::Response, String> {
        validate_template_tools(&self.template_caps, body)?;
        let response = self
            .req("/v1/chat/completions", true)?
            .timeout(Duration::from_secs(3600))
            .json(body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let v = response.json::<Value>().await.unwrap_or_default();
            let message = v["error"]["message"].as_str().unwrap_or("Ошибка генерации");
            return Err(format!(
                "llama.cpp ({status}): {}",
                message.chars().take(512).collect::<String>()
            ));
        }
        Ok(response)
    }
}
struct Server {
    child: Child,
    #[cfg(windows)]
    _job: crate::tools::AdapterJob,
    name: String,
    digest: String,
    endpoint: Endpoint,
    plan: Plan,
    version: String,
    last: Instant,
    ttl: Duration,
    bytes: u64,
    _log: Arc<Mutex<VecDeque<u8>>>,
}
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}
fn secret() -> Result<String, String> {
    let mut b = [0u8; 32];
    #[cfg(windows)]
    {
        use windows_sys::Win32::Security::Cryptography::{
            BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        };
        // SAFETY: the system RNG writes exactly b.len() bytes to the supplied buffer.
        if unsafe {
            BCryptGenRandom(
                std::ptr::null_mut(),
                b.as_mut_ptr(),
                b.len() as u32,
                BCRYPT_USE_SYSTEM_PREFERRED_RNG,
            )
        } != 0
        {
            return Err("System RNG failed".into());
        }
    }
    #[cfg(not(windows))]
    {
        use std::io::Read;
        std::fs::File::open("/dev/urandom")
            .and_then(|mut f| f.read_exact(&mut b))
            .map_err(|e| e.to_string())?;
    }
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}
async fn launch(m: &LocalGguf, r: &Runtime, p: Plan) -> Result<Server, String> {
    let socket = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    let mut endpoint = Endpoint {
        base: format!("http://127.0.0.1:{port}"),
        key: secret()?,
        context: p.ctx,
        template_caps: Value::Null,
    };
    let mut cmd = command(&r.exe);
    let total_ctx = p.ctx.saturating_mul(p.slots.max(1));
    cmd.arg("-m")
        .arg(crate::fs_util::strip_windows_prefix(&m.files[0]))
        .args([
            "--alias",
            "local",
            "--host",
            "127.0.0.1",
            "--port",
            &port.to_string(),
            "--api-key",
            &endpoint.key,
            "-np",
            &p.slots.max(1).to_string(),
            "--jinja",
            "-c",
            &total_ctx.to_string(),
            "-b",
            &p.batch.to_string(),
            "-t",
            &p.threads.to_string(),
            "-ngl",
            &p.gpu.map_or(
                if r.ngl_auto { "auto".into() } else { "99".into() },
                |v| v.to_string(),
            ),
        ]);
    if let Some(dev) = &p.device {
        if r.device_flag {
            cmd.args(["--device", dev]);
        }
    }
    if r.no_webui {
        cmd.arg("--no-webui");
    }
    if r.cache_ram {
        cmd.args(["--cache-ram", "0"]);
    }
    if r.fit_target {
        cmd.args(["--fit-target", "1024"]);
    }
    if p.cpu_experts > 0 {
        cmd.arg("--n-cpu-moe").arg(p.cpu_experts.to_string());
    }
    if r.lazy && m.meta.lazy > 0 {
        cmd.args(["--lazy-mode", "on"]);
    }
    if !m.meta.experts.is_empty() {
        cmd.arg("--no-warmup");
    }
    if p.q8 {
        cmd.args([
            "--cache-type-k",
            "q8_0",
            "--cache-type-v",
            "q8_0",
            "--flash-attn",
            "on",
        ]);
    }
    if let Some(path) = &m.projector {
        cmd.arg("--mmproj")
            .arg(crate::fs_util::strip_windows_prefix(path));
        if p.cpu_projector {
            cmd.arg("--no-mmproj-offload");
        }
    }
    drop(socket);
    let mut child = cmd
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let job = crate::tools::adapter_job(child.id().ok_or("Missing llama PID")?)?;
    let log = Arc::new(Mutex::new(VecDeque::with_capacity(32768)));
    let tail = log.clone();
    let mut stderr = child.stderr.take().ok_or("Missing stderr")?;
    tokio::spawn(async move {
        let mut b = [0; 4096];
        while let Ok(n) = stderr.read(&mut b).await {
            if n == 0 {
                break;
            }
            let mut q = tail.lock().unwrap_or_else(|e| e.into_inner());
            let trim = (q.len() + n).saturating_sub(32768);
            q.drain(..trim);
            q.extend(&b[..n]);
        }
    });
    let start = Instant::now();
    loop {
        if let Some(exit) = child.try_wait().map_err(|e| e.to_string())? {
            return Err(format!("llama-server завершился при загрузке ({exit})"));
        }
        if start.elapsed() > Duration::from_secs(240) {
            return Err("Истекло время загрузки GGUF".into());
        }
        if let Ok(resp) = endpoint
            .req("/props", false)?
            .timeout(Duration::from_secs(2))
            .send()
            .await
        {
            if resp.status().is_success() {
                let props = resp.json::<Value>().await.map_err(|e| e.to_string())?;
                endpoint.template_caps = props["chat_template_caps"].clone();
                if let Some(ctx) = props["default_generation_settings"]["n_ctx"]
                    .as_u64()
                    .filter(|v| *v > 0 && *v <= u32::MAX as u64)
                {
                    let per_slot = (ctx as u32).min(p.ctx);
                    endpoint.context = per_slot;
                    break;
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    Ok(Server {
        child,
        #[cfg(windows)]
        _job: job,
        name: m.name.clone(),
        digest: m.digest.clone(),
        plan: p,
        endpoint,
        version: r.id.clone(),
        last: Instant::now(),
        ttl: Duration::from_secs(60),
        bytes: (estimates(m, r, 8192).0 * GIB) as u64,
        _log: log,
    })
}

impl Engine {
    fn slot(&self) -> std::sync::MutexGuard<'_, Option<Server>> {
        self.server.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn shutdown(&self) {
        self.slot().take();
    }
    pub fn resident(&self, name: &str) -> Value {
        let mut slot = self.slot();
        if let Some(s) = slot.as_mut() {
            if s.child.try_wait().ok().flatten().is_some() {
                slot.take();
            } else if s.name == name {
                return json!({"models":[{"name":name,"context_length":s.endpoint.context,"size":s.bytes}]});
            }
        }
        json!({"models":[]})
    }
    pub fn endpoint(&self, name: &str) -> Option<Endpoint> {
        self.slot()
            .as_ref()
            .filter(|s| s.name == name)
            .map(|s| s.endpoint.clone())
    }
    pub fn relieve(&self, app: &tauri::AppHandle) -> bool {
        let Ok(_permit) = self.gate.try_lock() else {
            return false;
        };
        let tasks = app.state::<crate::inference::ModelResidencyState>();
        let Ok(active) = tasks.0.try_lock() else {
            return false;
        };
        let mut slot = self.slot();
        if slot
            .as_ref()
            .is_some_and(|s| !active.values().any(|v| v == &s.name))
        {
            slot.take();
            true
        } else {
            false
        }
    }
    // Called with the exclusive generation permit. Never re-plan a warm model
    // using free VRAM that already excludes its own allocations.
    pub async fn open(
        &self,
        app: &tauri::AppHandle,
        m: &LocalGguf,
        r: &Runtime,
        body: &Value,
    ) -> Result<Endpoint, String> {
        let opts = &body["options"];
        let keep_alive_secs = body["keep_alive"]
            .as_u64()
            .or_else(|| {
                let s = body["keep_alive"].as_str()?.trim();
                if let Some(m) = s.strip_suffix('m') {
                    m.parse::<u64>().ok().map(|v| v.saturating_mul(60))
                } else {
                    s.trim_end_matches('s').parse::<u64>().ok()
                }
            })
            .unwrap_or(60)
            .min(3600);
        let ttl = Duration::from_secs(keep_alive_secs);
        let req_device = opts["device"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"))
            .map(str::to_owned);
        let old = {
            let mut slot = self.slot();
            if let Some(s) = slot.as_mut() {
                if s.name == m.name
                    && s.digest == m.digest
                    && s.version == r.id
                    && Some(s.plan.requested_ctx as u64) == opts["num_ctx"].as_u64()
                    && opts["num_thread"] == s.plan.threads
                    && opts["num_gpu"].as_u64() == s.plan.gpu
                    && req_device == s.plan.device
                    && opts["num_batch"]
                        .as_u64()
                        .is_none_or(|n| n == s.plan.batch as u64)
                    && s.child.try_wait().is_ok_and(|v| v.is_none())
                {
                    s.ttl = ttl;
                    return Ok(s.endpoint.clone());
                }
            }
            slot.take()
        };
        if let Some(mut previous) = old {
            let _ = previous.child.kill().await;
        }
        let free = crate::hardware::available_memory()
            .await?
            .gpu_gb
            .unwrap_or_default();
        let initial_plan = plan(m, r, opts, free);
        let mut server = match launch(m, r, initial_plan.clone()).await {
            Ok(s) => s,
            Err(first_err) if is_oom_error(&first_err) => {
                // Automatic OOM recovery step 1: force q8_0 KV cache, 1 slot, halved context.
                let mut conservative = initial_plan.clone();
                conservative.q8 = r.kv;
                conservative.slots = 1;
                conservative.ctx = (conservative.ctx / 2).max(4096);
                conservative.batch = conservative.batch.min(512);
                match launch(m, r, conservative.clone()).await {
                    Ok(s) => s,
                    Err(second_err) if is_oom_error(&second_err) => {
                        // Automatic OOM recovery step 2: safe CPU fallback so the user is never blocked.
                        let mut cpu_plan = conservative;
                        cpu_plan.gpu = Some(0);
                        cpu_plan.device = Some("none".into());
                        cpu_plan.slots = 1;
                        cpu_plan.ctx = cpu_plan.ctx.min(8192);
                        cpu_plan.batch = 256;
                        cpu_plan.cpu_experts = 0;
                        cpu_plan.cpu_projector = true;
                        launch(m, r, cpu_plan).await?
                    }
                    Err(err) => return Err(err),
                }
            }
            Err(err) => return Err(err),
        };
        server.ttl = ttl;
        let ep = server.endpoint.clone();
        let mut slot = self.slot();
        if app
            .state::<crate::lifecycle::ShutdownState>()
            .0
            .load(std::sync::atomic::Ordering::SeqCst)
        {
            return Err("Приложение завершает работу".into());
        }
        *slot = Some(server);
        Ok(ep)
    }
}
pub struct Turn<'a> {
    _permit: tokio::sync::MutexGuard<'a, ()>,
    app: &'a tauri::AppHandle,
}
impl<'a> Turn<'a> {
    pub async fn enter(app: &'a tauri::AppHandle) -> Self {
        Self {
            _permit: app.state::<Engine>().inner().gate.lock().await,
            app,
        }
    }
}
impl Drop for Turn<'_> {
    fn drop(&mut self) {
        expire(self.app)
    }
}
pub fn expire(app: &tauri::AppHandle) {
    let at = Instant::now();
    let ttl = {
        let state = app.state::<Engine>();
        let mut slot = state.slot();
        let Some(s) = slot.as_mut() else { return };
        s.last = at;
        s.ttl
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(ttl).await;
        let state = app.state::<Engine>();
        let _gate = state.gate.lock().await;
        let tasks = app.state::<crate::inference::ModelResidencyState>();
        let active = tasks.0.lock().await;
        let mut slot = state.slot();
        if slot
            .as_ref()
            .is_some_and(|s| s.last == at && !active.values().any(|v| v == &s.name))
        {
            slot.take();
        }
    });
}

// Convert the normalized local envelope once into OpenAI-compatible llama-server format.
pub fn payload(local: &Value) -> Result<Value, String> {
    let mut pending = Vec::<(String, String)>::new();
    let mut messages = Vec::new();
    for (idx, m) in local["messages"]
        .as_array()
        .ok_or("Missing messages")?
        .iter()
        .enumerate()
    {
        let mut message = json!({"role":m["role"],"content":m["content"]});
        if let Some(trace) = m["thinking"].as_str() {
            message["reasoning_content"] = json!(trace)
        }
        if m["role"] == "assistant" {
            pending.clear();
            if let Some(calls) = m["tool_calls"].as_array() {
                let mut mapped = Vec::new();
                for (j, c) in calls.iter().enumerate() {
                    let id = c["id"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("call_{idx}_{j}"));
                    let f = &c["function"];
                    let name = f["name"].as_str().ok_or("Missing function name")?;
                    let args = match &f["arguments"] {
                        Value::String(s) => s.clone(),
                        Value::Null => "{}".to_owned(),
                        v => v.to_string(),
                    };
                    pending.push((id.clone(), name.to_owned()));
                    mapped.push(json!({"type":"function","id":id,"function":{"name":name,"arguments":args}}))
                }
                message["tool_calls"] = json!(mapped);
            }
        }
        if m["role"] == "tool" {
            let pos = pending
                .iter()
                .position(|(_, name)| m["tool_name"] == *name)
                .unwrap_or(0);
            if !pending.is_empty() {
                let (id, name) = pending.remove(pos);
                message["tool_call_id"] = json!(id);
                message["name"] = json!(name)
            } else {
                message["tool_call_id"] = json!(format!("result_{idx}"))
            }
        }
        if let Some(images) = m["images"].as_array().filter(|a| !a.is_empty()) {
            let mut parts = vec![json!({"type":"text","text":m["content"]})];
            for image in images {
                let data = image.as_str().ok_or("Invalid image payload")?;
                let mime = if data.starts_with("iVBOR") {
                    "png"
                } else if data.starts_with("/9j/") {
                    "jpeg"
                } else if data.starts_with("UklGR") {
                    "webp"
                } else {
                    return Err("Unsupported inline image".into());
                };
                parts.push(json!({"type":"image_url","image_url":{"url":format!("data:image/{mime};base64,{data}")}}));
            }
            message["content"] = json!(parts);
        }
        messages.push(message)
    }
    let opts = &local["options"];
    let mut body = json!({"model":"local","stream":true,"stream_options":{"include_usage":true},"cache_prompt":true,"messages":messages,"max_tokens":opts["num_predict"]});
    for key in [
        "temperature",
        "top_p",
        "top_k",
        "min_p",
        "repeat_penalty",
        "repeat_last_n",
        "frequency_penalty",
        "presence_penalty",
        "seed",
        "stop",
    ] {
        if let Some(v) = opts.get(key) {
            body[key] = v.clone()
        }
    }
    if let Some(tools) = local.get("tools") {
        body["tools"] = tools.clone()
    }
    if let Some(format) = local.get("format") {
        body["response_format"] = json!({"type":"json_schema","json_schema":{"name":"result","strict":true,"schema":format}})
    }
    if !local["think"].is_null() {
        let mut kwargs = json!({"enable_thinking":local["think"]!=false});
        if let Some(effort) = local["think"].as_str() {
            kwargs["reasoning_effort"] = json!(effort)
        }
        body["chat_template_kwargs"] = kwargs;
    }
    Ok(body)
}
impl Endpoint {
    pub async fn prompt_tokens(&self, body: &Value) -> Result<u64, String> {
        validate_template_tools(&self.template_caps, body)?;
        if body["messages"]
            .as_array()
            .is_some_and(|a| a.iter().any(|m| m["content"].is_array()))
        {
            return Err("Image tokens depend on projector".into());
        }
        let template = self.json("/apply-template", body).await?;
        self.tokenize(
            template["prompt"].as_str().ok_or("No rendered prompt")?,
            true,
        )
        .await
    }
}
#[derive(Default)]
struct ControlTokenFilter {
    pending: String,
}

impl ControlTokenFilter {
    const TOKENS: [&'static str; 5] = [
        "<|im_end|>",
        "<|endoftext|>",
        "<|eot_id|>",
        "<｜end▁of▁sentence｜>",
        "<|end|>",
    ];

    fn push(&mut self, piece: &str) -> String {
        if piece.is_empty() && self.pending.is_empty() {
            return String::new();
        }
        self.pending.push_str(piece);
        let mut out = String::new();
        loop {
            let mut next_match: Option<(usize, usize)> = None;
            for tok in Self::TOKENS {
                if let Some(pos) = self.pending.find(tok) {
                    if next_match.map(|(best, _)| pos < best).unwrap_or(true) {
                        next_match = Some((pos, tok.len()));
                    }
                }
            }
            if let Some((idx, len)) = next_match {
                out.push_str(&self.pending[..idx]);
                self.pending.drain(..idx + len);
            } else {
                let keep = Self::trailing_prefix(&self.pending);
                let emit_len = self.pending.len() - keep;
                if emit_len > 0 {
                    out.push_str(&self.pending[..emit_len]);
                    self.pending.drain(..emit_len);
                }
                break;
            }
        }
        out
    }

    fn flush(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let mut rest = std::mem::take(&mut self.pending);
        for tok in Self::TOKENS {
            if rest.contains(tok) {
                rest = rest.replace(tok, "");
            }
        }
        rest
    }

    fn trailing_prefix(s: &str) -> usize {
        let mut best = 0;
        for tok in Self::TOKENS {
            let max_check = (tok.len() - 1).min(s.len());
            for len in 1..=max_check {
                if s.is_char_boundary(s.len() - len) && tok.starts_with(&s[s.len() - len..]) {
                    best = best.max(len);
                }
            }
        }
        best
    }
}

#[derive(Default)]
struct Decoder {
    calls: Vec<crate::api_inference::StreamedToolCall>,
    usage: Value,
    timings: Value,
    reason: Option<String>,
    thought_splitter: crate::api_inference::ThoughtTagSplitter,
    control_filter: ControlTokenFilter,
}
impl Decoder {
    fn event(&mut self, line: &[u8]) -> Result<Option<Value>, String> {
        let line = std::str::from_utf8(line).map_err(|e| e.to_string())?.trim();
        let Some(data) = line.strip_prefix("data:").map(str::trim) else {
            return Ok(None);
        };
        if data == "[DONE]" {
            let reason = self
                .reason
                .take()
                .ok_or("llama-server завершил поток без finish_reason")?;
            let (flushed_thinking, flushed_raw_content) = self.thought_splitter.flush();
            let mut flushed_content = self.control_filter.push(&flushed_raw_content);
            flushed_content.push_str(&self.control_filter.flush());
            let mut calls = Vec::new();
            if reason != "length" {
                for (i, c) in self.calls.drain(..).enumerate() {
                    let args: Value = if c.args.trim().is_empty() {
                        json!({})
                    } else {
                        serde_json::from_str(&c.args)
                            .map_err(|_| "Неполные аргументы инструмента")?
                    };
                    if !args.is_object() || c.name.is_empty() {
                        return Err("Некорректный вызов инструмента".into());
                    }
                    calls.push(json!({"id":if c.id.is_empty(){format!("call_{i}")}else{c.id},"function":{"name":c.name,"arguments":args}}))
                }
            }
            let ns = |k: &str| {
                self.timings[k]
                    .as_f64()
                    .filter(|v| v.is_finite() && *v >= 0.)
                    .map(|v| (v * 1e6) as u64)
            };
            return Ok(Some(
                json!({"done":true,"done_reason":reason,"message":{"content":flushed_content,"thinking":flushed_thinking,"tool_calls":calls},
 "prompt_eval_count":self.usage["prompt_tokens"].as_u64().or_else(||self.timings["prompt_n"].as_u64().map(|n|n.saturating_add(self.timings["cache_n"].as_u64().unwrap_or(0)))),
 "eval_count":self.usage["completion_tokens"].as_u64().or_else(||self.timings["predicted_n"].as_u64()),
 "eval_duration":ns("predicted_ms"),"prompt_eval_duration":ns("prompt_ms")}),
            ));
        }
        let v: Value = serde_json::from_str(data).map_err(|e| e.to_string())?;
        if !v["error"].is_null() {
            return Err(v["error"]["message"]
                .as_str()
                .unwrap_or("llama-server stream error")
                .into());
        }
        if v["usage"].is_object() {
            self.usage = v["usage"].clone()
        }
        if v["timings"].is_object() {
            self.timings = v["timings"].clone()
        }
        let choice = &v["choices"][0];
        if let Some(reason) = choice["finish_reason"].as_str() {
            self.reason = Some(reason.to_owned())
        }
        let d = &choice["delta"];
        if let Some(calls) = d["tool_calls"].as_array() {
            for c in calls {
                if c["index"].as_u64().is_some_and(|n| n >= 128) || self.calls.len() > 128 {
                    return Err("Too many tool calls".into());
                }
                crate::api_inference::merge_streamed_tool_call(&mut self.calls, c)
            }
        }
        let structured_thinking = d["reasoning_content"]
            .as_str()
            .or_else(|| d["reasoning"].as_str())
            .or_else(|| d["thinking"].as_str())
            .unwrap_or("");
        let raw_text = d["content"].as_str().unwrap_or("");
        let (inline_thinking, split_content) = if raw_text.is_empty() {
            (String::new(), String::new())
        } else {
            self.thought_splitter.push(raw_text)
        };
        let text = self.control_filter.push(&split_content);
        let mut thinking = String::with_capacity(structured_thinking.len() + inline_thinking.len());
        thinking.push_str(structured_thinking);
        thinking.push_str(&inline_thinking);
        if text.is_empty() && thinking.is_empty() {
            return Ok(None);
        }
        Ok(Some(
            json!({"done":false,"message":{"content":text,"thinking":thinking}}),
        ))
    }
}
pub struct Stream {
    response: reqwest::Response,
    buffer: Vec<u8>,
    decoder: Decoder,
    total: usize,
}
impl Stream {
    pub async fn start(ep: &Endpoint, body: &Value) -> Result<Self, String> {
        Ok(Self {
            response: ep.post(body).await?,
            buffer: Vec::new(),
            decoder: Decoder::default(),
            total: 0,
        })
    }
    pub async fn next(&mut self) -> Result<Value, String> {
        loop {
            while let Some(end) = self.buffer.iter().position(|b| *b == b'\n') {
                let line = self.buffer.drain(..=end).collect::<Vec<_>>();
                if let Some(v) = self.decoder.event(&line)? {
                    return Ok(v);
                }
            }
            match self.response.chunk().await.map_err(|e| e.to_string())? {
                Some(bytes) => {
                    self.total += bytes.len();
                    if self.total > 32 * 1024 * 1024 {
                        return Err("llama-server response too large".into());
                    }
                    self.buffer.extend_from_slice(&bytes)
                }
                None => {
                    if !self.buffer.is_empty() {
                        if let Some(v) = self.decoder.event(&std::mem::take(&mut self.buffer))? {
                            return Ok(v);
                        }
                    }
                    return Err("Поток llama-server оборвался до [DONE]".into());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unsupported_template_tools_are_rejected_but_plain_chat_and_unknown_caps_work() {
        let tools = json!({"tools":[{"type":"function","function":{"name":"read_text_file"}}]});
        let deepseek_template = json!({"supports_tool_calls":true,"supports_tools":false});
        assert_eq!(validate_template_tools(&deepseek_template, &tools).unwrap_err(), "local_template_tools_unsupported");
        assert!(validate_template_tools(&deepseek_template, &json!({"messages":[]})).is_ok());
        assert!(validate_template_tools(&deepseek_template, &json!({"tools":[]})).is_ok());
        assert!(validate_template_tools(&Value::Null, &tools).is_ok());
        assert!(validate_template_tools(&json!({"supports_tools":true,"supports_tool_calls":true}), &tools).is_ok());
        assert!(validate_template_tools(&json!({"supports_tool_calls":false}), &tools).is_err());
    }
    #[test]
    fn history_schema_sampling() {
        let body=payload(&json!({"messages":[{"role":"system","content":"<selected_skill>notes</selected_skill>"},{"role":"user","content":"Hi","images":["iVBORabc","/9j/xyz"]},
 {"role":"assistant","thinking":"trace","content":"","tool_calls":[{"function":{"name":"one","arguments":{"id":4}}},{"id":"id2","function":{"name":"two","arguments":"{}"}}]},
 {"role":"tool","content":"second","tool_name":"two"},{"role":"tool","content":"first","tool_name":"one"}],
 "think":"high","options":{"num_predict":128,"temperature":0.6,"top_p":0.92,"top_k":11,"min_p":0.02,"repeat_penalty":1.1,"seed":77,"presence_penalty":0.5,"frequency_penalty":0.8,"stop":["end"]},"format":{"type":"object"}})).unwrap();
        let m = &body["messages"];
        assert_eq!(m[1]["content"].as_array().unwrap().len(), 3);
        assert_eq!(m[2]["reasoning_content"], "trace");
        assert_eq!(m[3]["tool_call_id"], "id2");
        assert_eq!(m[4]["tool_call_id"], m[2]["tool_calls"][0]["id"]);
        assert_eq!(
            m[2]["tool_calls"][0]["function"]["arguments"],
            r#"{"id":4}"#
        );
        assert_eq!(body["response_format"]["json_schema"]["strict"], true);
        assert_eq!(body["chat_template_kwargs"]["reasoning_effort"], "high");
        assert_eq!(body["stream_options"]["include_usage"], true);
        assert_eq!(body["max_tokens"], 128);
        for k in [
            "temperature",
            "top_p",
            "top_k",
            "min_p",
            "repeat_penalty",
            "seed",
            "presence_penalty",
            "frequency_penalty",
            "stop",
        ] {
            assert!(body.get(k).is_some())
        }
    }
    #[test]
    fn sse_split_calls_usage_and_reasoning() {
        let mut d = Decoder::default();
        let mut send = |v: Value| d.event(format!("data: {v}\r\n").as_bytes()).unwrap();
        assert_eq!(
            send(json!({"choices":[{"delta":{"reasoning_content":"мысль"}}]})).unwrap()["message"]
                ["thinking"],
            "мысль"
        );
        for part in [
            json!({"index":0,"id":"a","function":{"name":"lookup","arguments":"{\"id\":"}}),
            json!({"index":0,"function":{"arguments":"7}"}}),
        ] {
            send(json!({"choices":[{"delta":{"tool_calls":[part]}}]}));
        }
        send(
            json!({"choices":[{"finish_reason":"tool_calls"}],"timings":{"predicted_ms":12.5,"prompt_ms":4.0}}),
        );
        send(json!({"choices":[],"usage":{"prompt_tokens":23,"completion_tokens":9}}));
        let v = d.event(b"data: [DONE]").unwrap().unwrap();
        assert_eq!(v["eval_duration"], 12500000);
        assert_eq!(v["eval_count"], 9);
        assert_eq!(v["prompt_eval_count"], 23);
        assert_eq!(
            v["message"]["tool_calls"][0]["function"]["arguments"]["id"],
            7
        );
        assert!(Decoder::default().event(b"data: [DONE]").is_err());
    }
    #[test]
    fn decoder_splits_inline_think_tags_and_strips_leaked_stop_tokens() {
        let mut d = Decoder::default();
        let mut thinking = String::new();
        let mut content = String::new();
        for piece in [
            "<thi",
            "nk>step 1 ",
            "and 2</th",
            "ink>Answer",
            "<|im_",
            "end|> done<|endoftext|>",
        ] {
            let line = format!("data: {}\r\n", json!({"choices":[{"delta":{"content":piece}}]}));
            if let Some(ev) = d.event(line.as_bytes()).unwrap() {
                thinking.push_str(ev["message"]["thinking"].as_str().unwrap_or(""));
                content.push_str(ev["message"]["content"].as_str().unwrap_or(""));
            }
        }
        let _ = d
            .event(format!("data: {}\r\n", json!({"choices":[{"finish_reason":"stop"}]})).as_bytes())
            .unwrap();
        let done = d.event(b"data: [DONE]").unwrap().unwrap();
        thinking.push_str(done["message"]["thinking"].as_str().unwrap_or(""));
        content.push_str(done["message"]["content"].as_str().unwrap_or(""));
        assert_eq!(thinking, "step 1 and 2");
        assert_eq!(content, "Answer done");
    }
    #[test]
    fn modality_contract_serializes_future_modalities() {
        let caps = EngineCapabilities {
            backend: "llama.cpp",
            input_modalities: vec![Modality::Text, Modality::Image, Modality::Audio, Modality::Video],
            output_modalities: vec![Modality::Text],
            streaming: true,
            tool_calling: true,
            structured_output: true,
            thinking_control: true,
            vision_projector: true,
            native_tokenization: true,
        };
        let v = serde_json::to_value(&caps).unwrap();
        assert_eq!(v["backend"], "llama.cpp");
        assert_eq!(v["inputModalities"], json!(["text", "image", "audio", "video"]));
        assert_eq!(v["outputModalities"], json!(["text"]));
        assert_eq!(v["nativeTokenization"], true);
    }
    #[test]
    fn placement() {
        let mut m = Metadata::default();
        m.experts.extend([(0, 512), (1, 256), (2, 128)]);
        assert_eq!(cpu_layers(&m, 384), 1);
        assert_eq!(cpu_layers(&m, 0), 3)
    }
    #[test]
    fn version_parsing() {
        assert_eq!(
            parse_llama_version("version: 5234 (abcd1234)\nbuilt with MSVC"),
            (Some(5234), Some("b5234".into()))
        );
        assert_eq!(
            parse_llama_version("version: b4700 (old)"),
            (Some(4700), Some("b4700".into()))
        );
        assert_eq!(
            parse_llama_version("version: 1.1.0-dev (build 1, commit 59b716523)"),
            (None, Some("1.1.0-dev (build 1, commit 59b716523)".into()))
        );
    }
    #[test]
    fn device_parsing_extracts_gpu_and_vram() {
        let out = "Available devices:\n  CUDA0: NVIDIA GeForce RTX 4060 Ti (8187 MiB, 7075 MiB free)\n  Vulkan0: AMD Radeon Graphics (2048 MiB, 1800 MiB free)\n";
        let devs = parse_llama_devices(out);
        assert_eq!(devs.len(), 2);
        assert_eq!(devs[0].id, "CUDA0");
        assert_eq!(devs[0].name, "NVIDIA GeForce RTX 4060 Ti");
        assert_eq!(devs[0].total_mib, Some(8187));
        assert_eq!(devs[0].free_mib, Some(7075));
        assert_eq!(devs[1].id, "Vulkan0");
    }
    #[tokio::test]
    #[ignore = "requires local GGUF and a compatible llama-server"]
    async fn live_stream() {
        let file = PathBuf::from(std::env::var_os("COSMOCODE_TEST_GGUF").unwrap());
        let files = vec![file];
        let meta = Arc::new(crate::gguf::inspect(&files).unwrap());
        eprintln!(
            "arch={} params={} kv={:?} thinking={}",
            meta.arch(),
            meta.parameters,
            meta.kv_bytes(),
            meta.thinking
        );
        let m = LocalGguf {
            name: "test".into(),
            files,
            projector: None,
            digest: "test".into(),
            meta,
        };
        let exe = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap())
            .join("Programs/Ollama/lib/ollama/llama-server.exe");
        let r = verify(exe).await.map_err(|e| e.message()).unwrap();
        let opts = json!({"num_predict":768,"num_thread":8,"num_ctx":8192,"temperature":0});
        let server = launch(&m, &r, plan(&m, &r, &opts, 6.)).await.unwrap();
        let ep = &server.endpoint;
        let pid = server.child.id().unwrap();
        let make = |text: &str, think: bool| {
            payload(
                &json!({"messages":[{"role":"user","content":text}],"options":opts,"think":think}),
            )
            .unwrap()
        };
        let input = make("Count from 1 to 500.", false);
        let n = ep.prompt_tokens(&input).await.unwrap();
        assert!(n > 0);
        let mut stream = Stream::start(ep, &input).await.unwrap();
        assert_eq!(stream.next().await.unwrap()["done"], false);
        drop(stream);
        for i in 0..3 {
            let mut body = make("Return just the sum of 17 and 25.", i == 1);
            if i == 0 {
                body["response_format"] = json!({"type":"json_schema","json_schema":{"name":"result","strict":true,"schema":{"type":"object","properties":{"answer":{"type":"integer"}},"required":["answer"],"additionalProperties":false}}})
            }
            if i == 2 {
                body["messages"][0]["content"] =
                    json!("Call lookup with numeric id 742. Do not answer in prose.");
                body["tools"] = json!([{"type":"function","function":{"name":"lookup","description":"Get a record by id.","parameters":{"type":"object","properties":{"id":{"type":"integer"}},"required":["id"]}}}])
            }
            let mut stream = Stream::start(ep, &body).await.unwrap();
            let mut text = String::new();
            let mut reasoning = 0;
            let end = loop {
                let v = stream.next().await.unwrap();
                if v["done"] == true {
                    break v;
                }
                text.push_str(v["message"]["content"].as_str().unwrap_or_default());
                reasoning += v["message"]["thinking"].as_str().unwrap_or_default().len()
            };
            eprintln!("pid={pid} mode={i} output={text} reasoning_bytes={reasoning} end={end}");
            assert_eq!(server.child.id(), Some(pid));
            assert!(end["eval_count"].as_u64().unwrap() > 0);
            assert!(end["eval_duration"].as_u64().unwrap() > 0);
            if i == 0 {
                assert_eq!(reasoning, 0);
                assert_eq!(serde_json::from_str::<Value>(&text).unwrap()["answer"], 42)
            }
            if i == 1 {
                assert!(reasoning > 0);
                assert!(text.contains("42"))
            }
            if i == 2 {
                assert_eq!(
                    end["message"]["tool_calls"][0]["function"]["arguments"]["id"],
                    742
                )
            }
        }
    }
    #[tokio::test]
    #[ignore = "requires COSMOCODE_TEST_TOOLLESS_GGUF and a compatible llama-server"]
    async fn live_template_without_tools_keeps_plain_chat() {
        let files = vec![PathBuf::from(std::env::var_os("COSMOCODE_TEST_TOOLLESS_GGUF").expect("Set COSMOCODE_TEST_TOOLLESS_GGUF"))];
        let meta = Arc::new(crate::gguf::inspect(&files).unwrap());
        let model = LocalGguf { name: "template-check".into(), files, projector: None, digest: "test".into(), meta };
        let exe = std::env::var_os("COSMOCODE_LLAMA_SERVER").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap()).join("Programs/Ollama/lib/ollama/llama-server.exe"));
        let runtime = verify(exe).await.map_err(|e| e.message()).unwrap();
        let options = json!({"num_predict":1536,"num_thread":8,"num_ctx":8192,"temperature":0});
        let server = launch(&model, &runtime, plan(&model, &runtime, &options, 6.)).await.unwrap();
        assert_eq!(server.endpoint.template_caps["supports_tools"], false);
        let mut body = payload(&json!({"messages":[{"role":"user","content":"Reply with exactly READY_OK."}],"options":options,"think":true})).unwrap();
        let mut stream = Stream::start(&server.endpoint, &body).await.unwrap();
        let mut text = String::new();
        loop {
            let event = stream.next().await.unwrap();
            text.push_str(event["message"]["content"].as_str().unwrap_or(""));
            if event["done"] == true { break; }
        }
        assert!(text.contains("READY_OK"), "{text}");
        body["tools"] = json!([{"type":"function","function":{"name":"read_text_file","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}}]);
        let error = match Stream::start(&server.endpoint, &body).await { Ok(_) => panic!("Unsupported tool request was sent"), Err(error) => error };
        assert!(error.contains("local_template_tools_unsupported"), "{error}");
        eprintln!("Plain chat returned READY_OK; unsupported tool request rejected before generation");
    }
}
