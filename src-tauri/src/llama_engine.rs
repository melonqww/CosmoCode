//! Direct llama.cpp backend. The scheduler owns admission, this module owns a single
//! inference slot. Only the HTTP request (not the child) belongs to a chat turn.
use crate::{gguf::Metadata, model_library::LocalGguf};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;
use tokio::{io::AsyncReadExt, process::Child, sync::Mutex as AsyncMutex};

mod protocol;
mod runtime;
#[cfg(test)]
use protocol::Decoder;
pub use protocol::{payload, Stream};
use runtime::{command, Stamp};
#[cfg(test)]
use runtime::{parse_llama_devices, parse_llama_version, verify};
#[allow(unused_imports)]
pub use runtime::{
    restart, runtime, status, EngineCapabilities, LlamaDevice, Modality, MIN_LLAMA_BUILD,
    MIN_LLAMA_VERSION,
};
pub(crate) use runtime::{validate_installation, video_ffmpeg_dir, Runtime};
#[cfg(test)]
use std::path::PathBuf;

const GIB: f64 = 1073741824.;
#[derive(Default)]
pub struct Engine {
    pub gate: AsyncMutex<()>,
    server: Mutex<Option<Server>>,
    runtime: AsyncMutex<Option<(Stamp, Runtime)>>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum KvPrecision {
    F16,
    Q8,
    Mixed,
}
impl KvPrecision {
    fn types(self) -> (&'static str, &'static str) {
        match self {
            Self::F16 => ("f16", "f16"),
            Self::Q8 => ("q8_0", "q8_0"),
            Self::Mixed => ("q8_0", "q4_0"),
        }
    }
    fn bytes_per_token(self, meta: &Metadata) -> f64 {
        let (k, v) = meta.kv_bytes_split().unwrap_or_default();
        match self {
            Self::F16 => k as f64 + v as f64,
            Self::Q8 => (k as f64 + v as f64) * 34. / 64.,
            Self::Mixed => k as f64 * 34. / 64. + v as f64 * 18. / 64.,
        }
    }
}
#[derive(Clone, Debug, PartialEq)]
struct Plan {
    requested_ctx: u32,
    ctx: u32,
    context_reason: &'static str,
    slots: u32,
    threads: u32,
    batch: u32,
    gpu: Option<u64>,
    device: Option<String>,
    cpu_experts: u32,
    kv_precision: KvPrecision,
    kv_explicit: bool,
    cpu_projector: bool,
    ubatch: Option<u32>,
    moe_cache_mib: u32,
    moe_cpu_share: f64,
    moe_load_mode: Option<&'static str>,
    mtp: bool,
    mtp_depth: u8,
    mtp_reason: &'static str,
    mtp_free_vram: f64,
    mtp_min_vram: f64,
    requested_tuning: Value,
}
fn tuning_key(options: &Value) -> Value {
    json!([
        options["num_ubatch"],
        options["num_slots"],
        options["moe_cache"],
        options["moe_cpu_share"],
        options["kv_precision"],
        options["speculative_mtp"],
        options["speculative_depth"],
        options["num_gpu"],
        options["device"],
        options["num_batch"],
        options["num_thread"]
    ])
}
fn measured_free(devices: &[LlamaDevice], selected: Option<&str>) -> Option<f64> {
    let eligible = devices
        .iter()
        .filter(|device| {
            !device.id.to_ascii_lowercase().starts_with("cpu")
                && !device.name.to_ascii_lowercase().contains("cpu")
                && device.total_mib.is_some_and(|total| total > 0)
        })
        .collect::<Vec<_>>();
    let device = if let Some(id) = selected {
        eligible.into_iter().find(|d| d.id == id)?
    } else if eligible.len() == 1 {
        eligible[0]
    } else {
        return None;
    };
    device
        .free_mib
        .filter(|free| device.total_mib.is_some_and(|total| *free <= total))
        .map(|mib| mib as f64 / 1024.0)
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
/// Resident RAM+VRAM footprint estimate for scheduler admission.
/// Dense models count 100% of weights; MoE models loaded via mmap + --no-warmup
/// page cold experts on demand, avoiding false rejections on 32 GB machines while
/// still rejecting genuinely oversized loads.
pub fn scheduler_weights_gb(m: &LocalGguf, r: &Runtime) -> f64 {
    let meta = &m.meta;
    let active_bytes = meta
        .bytes
        .saturating_sub(if r.lazy { meta.lazy } else { 0 });
    let projector = m
        .projector
        .as_ref()
        .and_then(|p| p.metadata().ok())
        .map_or(0, |md| md.len());
    let experts_bytes: u64 = meta.experts.values().copied().sum();
    let effective_bytes = if experts_bytes > 0 && experts_bytes < active_bytes {
        let shared = active_bytes - experts_bytes;
        shared + ((experts_bytes as f64) * 0.55) as u64
    } else {
        active_bytes
    };
    (effective_bytes as f64 + projector as f64) / GIB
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
    let cpu_only = gpu == Some(0)
        || device
            .as_deref()
            .is_some_and(|d| d.eq_ignore_ascii_case("none"));
    let threads = options["num_thread"].as_u64().unwrap_or(1) as u32;
    let (weights, _, default_q8) = estimates(m, r, ctx);
    let raw_kv_per_tok = m.meta.kv_bytes().unwrap_or(0) as f64 / GIB;
    // Automatically enable q8_0 KV cache when memory is tight to prevent OOM without user intervention.
    let q8 = default_q8
        || (r.kv
            && !cpu_only
            && free > 0.0
            && weights + raw_kv_per_tok * (ctx as f64) + 1.5 > free);
    let auto_kv = if q8 {
        KvPrecision::Q8
    } else {
        KvPrecision::F16
    };
    // Explicit local profile only. Never automatically switch to 4-bit V,
    // and never do so for vision, CPU, MoE or unverified runtimes.
    let kv_precision = match options["kv_precision"].as_u64() {
        Some(1) if r.kv => KvPrecision::F16,
        Some(2) if r.kv && !cpu_only && free.is_finite() && free > 0.0 => KvPrecision::Q8,
        Some(3)
            if r.kv_q4
                && !cpu_only
                && free.is_finite()
                && free > 0.0
                && m.projector.is_none()
                && m.meta.arch() == "qwen35"
                && m.meta.legacy_mtp
                && r.legacy_mtp_compat
                && m.meta.experts.is_empty()
                && m.meta.kv_bytes_split().is_some()
                && options["speculative_mtp"].as_u64() != Some(1) =>
        {
            KvPrecision::Mixed
        }
        _ => auto_kv,
    };
    let kv = kv_precision.bytes_per_token(&m.meta) / GIB;
    // Automatic context step-down for dense GPU-resident models only when the runtime
    // cannot automatically split layers across VRAM and system RAM (-ngl auto --fit-target).
    if !cpu_only
        && !(r.ngl_auto && r.fit_target)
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
    let ubatch = if r.ubatch {
        options["num_ubatch"]
            .as_u64()
            .map(|n| (n.clamp(32, 2048) as u32).min(batch))
    } else {
        None
    };
    let shared = weights - m.meta.experts.values().sum::<u64>() as f64 / GIB;
    // Prefer native fitting. Explicit CPU experts only when shared layers fit
    // and the backend cannot place all experts on the GPU.
    let mut cpu_experts = if r.split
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
    // Opt-in: keep shared weights resident, reserve cache from measured VRAM and
    // place additional experts on CPU to avoid counting the same VRAM twice.
    let mut moe_cache_mib = 0;
    if options["moe_cache"].as_u64() == Some(1)
        && r.moe_cache
        && r.split
        && !cpu_only
        && gpu.is_none()
        && (m.meta.lazy == 0 || r.lazy)
        && r.moe_mmap_mode
        && !m.meta.experts.is_empty()
        && available > shared + 0.5
        && weights > available
    {
        let room = available - shared;
        let candidate = ((room * 0.35 * 1024.0) as u32).clamp(256, 4096);
        let remaining = room - candidate as f64 / 1024.0;
        if remaining > 0.0 {
            cpu_experts = cpu_layers(&m.meta, (remaining * GIB) as u64);
            if cpu_experts > 0 {
                moe_cache_mib = candidate;
            }
        }
    }
    let moe_cpu_share = if moe_cache_mib > 0 && r.moe_cpu_share {
        options["moe_cpu_share"]
            .as_f64()
            .unwrap_or(0.0)
            .clamp(0.0, 1.0)
    } else {
        0.0
    };
    // b13368 documents native in-place mmap pinning and adaptive direct I/O
    // on Windows/CUDA. Older builds only have pageable mmap experts; explicit
    // mmap avoids loading a second pinned copy. Never force global DIO/mlock.
    let moe_load_mode =
        (moe_cache_mib > 0).then_some(if r.version == crate::llama_pins::TAG && cfg!(windows) {
            "auto"
        } else {
            "mmap"
        });
    // Embedded MTP or an exact, verified external Gemma4 assistant.
    let external = m.mtp_companion.as_ref().filter(|c| c.path.is_some());
    let sidecar_bytes = external.map_or(0, |c| c.pair.head_bytes);
    let legacy = r.legacy_mtp_compat && m.meta.legacy_mtp;
    // The verified shim excludes embedded vision tensors from text inference.
    // Stock runtimes must not assume they can read that legacy layout.
    let mtp_weights = if legacy {
        (weights - m.meta.vision_bytes as f64 / GIB).max(0.0)
    } else {
        weights
    };
    // The exact legacy build uses native layer fitting with a further 1-GiB
    // runtime fit target. Preserve a full 1-GiB planning margin for this
    // measured layout, with no bypass on insufficient/unknown GPU memory.
    // Generic NextN paths retain the original 2-GiB margin.
    let mtp_min_vram = mtp_weights
        + sidecar_bytes as f64 / GIB
        + kv * ctx as f64
        + if legacy && r.ngl_auto && r.fit_target {
            1.0
        } else {
            2.0
        };
    let mtp_reason = if options["speculative_mtp"].as_u64() != Some(1) {
        "disabled"
    } else if !r.mtp && external.is_none() {
        "unsupported-runtime"
    } else if external.is_some() && !r.supports_external_mtp(&m.meta) {
        "unsupported-external-mtp-runtime"
    } else if !(m.meta.mtp || legacy || external.is_some()) {
        if m.mtp_companion.is_some() {
            "missing-mtp-head"
        } else {
            "incompatible-model"
        }
    } else if external.is_some()
        && (ctx > 32000 || kv_precision != KvPrecision::F16 || cpu_experts > 0 || gpu.is_some())
    {
        "unverified-external-mtp-profile"
    } else if moe_cache_mib > 0 || cpu_only || m.projector.is_some() {
        "incompatible-profile"
    } else if legacy && kv_precision == KvPrecision::Q8 && ctx >= 32000 {
        // The measured 4B long-context Q8+MTP coding case omitted a required
        // source ID. Do not combine those modes at long allocations by default.
        "unverified-long-kv-precision"
    } else if !free.is_finite() || free <= mtp_min_vram {
        "insufficient-vram"
    } else {
        "enabled"
    };
    let mtp = mtp_reason == "enabled";
    let mtp_depth = if mtp {
        options["speculative_depth"]
            .as_u64()
            .unwrap_or(2)
            .clamp(1, 3) as u8
    } else {
        0
    };
    // Enable 2 parallel slots automatically when VRAM comfortably fits weights + 2x KV cache.
    let slots = if options["num_slots"].as_u64() != Some(1)
        && !mtp
        && moe_cache_mib == 0
        && !cpu_only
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
        context_reason: if ctx < requested_ctx {
            "legacy-vram-fit"
        } else {
            "requested-allocation"
        },
        slots,
        threads,
        batch,
        gpu,
        device,
        cpu_experts,
        kv_precision,
        kv_explicit: options["kv_precision"].as_u64() == Some(1) && r.kv,
        cpu_projector: cpu_only || weights > available,
        ubatch,
        moe_cache_mib,
        moe_cpu_share,
        moe_load_mode,
        mtp,
        mtp_depth,
        mtp_reason,
        mtp_free_vram: free,
        mtp_min_vram,
        requested_tuning: tuning_key(options),
    }
}
/// A cache is a second device copy of host experts, not free memory.
fn moe_cache_fits(m: &LocalGguf, r: &Runtime, p: &Plan, ram: f64, free: f64) -> bool {
    if !ram.is_finite() || !free.is_finite() || ram < 5.0 || free <= 0.0 {
        return false;
    }
    let (weights, _, _) = estimates(m, r, p.ctx);
    let host_experts = m
        .meta
        .experts
        .iter()
        .filter(|(layer, _)| **layer < p.cpu_experts)
        .map(|(_, bytes)| *bytes as f64 / GIB)
        .sum::<f64>();
    let shared = (weights - m.meta.experts.values().sum::<u64>() as f64 / GIB).max(0.0);
    let kv = p.kv_precision.bytes_per_token(&m.meta) * p.ctx as f64 * p.slots as f64 / GIB;
    let duplication = p.moe_cache_mib as f64 / 1024.0;
    // Reserve enough physical RAM even if shared tensors are temporarily
    // faulted during loading; never count pagefile or assume direct I/O.
    ram >= host_experts + shared + 5.0 && ram + free >= weights + kv + duplication + 5.0
}
#[derive(Clone)]
pub struct Endpoint {
    base: String,
    key: String,
    pub context: u32,
    template_caps: Value,
    pub(crate) performance_plan: Value,
    tool_counts: Arc<Mutex<crate::token_count::TextCountCache<u64>>>,
}
fn validate_template_tools(caps: &Value, body: &Value) -> Result<(), String> {
    let has_tools = body["tools"]
        .as_array()
        .is_some_and(|tools| !tools.is_empty());
    if has_tools && (caps["supports_tools"] == false || caps["supports_tool_calls"] == false) {
        return Err("local_template_tools_unsupported".into());
    }
    Ok(())
}
impl Endpoint {
    pub(crate) fn same_instance(&self, other: &Self) -> bool {
        self.base == other.base && self.key == other.key
    }
    fn req(&self, path: &str, post: bool) -> Result<reqwest::RequestBuilder, String> {
        let http = crate::http::local_client()?;
        let url = format!("{}{path}", self.base);
        Ok((if post { http.post(url) } else { http.get(url) }).bearer_auth(&self.key))
    }
    pub async fn count(&self, text: &str) -> Result<u64, String> {
        self.tokenize(text, false).await
    }
    pub async fn count_tools(&self, text: &str) -> Result<u64, String> {
        if text.len() > 512 * 1024 {
            return self.count(text).await;
        }
        if let Some(hit) = self.tool_counts.lock().ok().and_then(|mut c| c.get(text)) {
            return Ok(hit);
        }
        let value = self.count(text).await?;
        if let Ok(mut c) = self.tool_counts.lock() {
            c.insert(text.to_owned(), value);
        }
        Ok(value)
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
    pub async fn verify_chat_capability(&self, video: bool) -> Result<(), String> {
        let value = self
            .req("/v1/models", false)?
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .map_err(|_| "video_input_runtime")?
            .error_for_status()
            .map_err(|_| "video_input_runtime")?
            .json::<Value>()
            .await
            .map_err(|_| "video_input_runtime")?;
        let ready = value["data"].as_array().is_some_and(|a| {
            a.len() == 1
                && a[0]["architecture"]["input_modalities"]
                    .as_array()
                    .is_some_and(|m| m.iter().any(|v| v == "video"))
        });
        if video && !ready {
            return Err("video_input_unsupported".into());
        }
        if value["data"]
            .as_array()
            .and_then(|a| a.first())
            .and_then(|v| v["architecture"]["output_modalities"].as_array())
            .is_some_and(|a| !a.is_empty() && !a.iter().any(|v| v == "text"))
        {
            return Err("local_model_not_chat".into());
        }
        Ok(())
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
pub(crate) fn secret() -> Result<String, String> {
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
fn startup_error(summary: &str, log: &Mutex<VecDeque<u8>>, secret: &str) -> String {
    let bytes = log
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .copied()
        .collect::<Vec<_>>();
    let text = String::from_utf8_lossy(&bytes);
    let safe = if secret.is_empty() {
        text.into_owned()
    } else {
        text.replace(secret, "[redacted]")
    };
    let tail = safe
        .chars()
        .rev()
        .take(8192)
        .collect::<String>()
        .chars()
        .rev()
        .collect::<String>();
    if tail.trim().is_empty() {
        summary.to_owned()
    } else {
        format!("{summary}\n{}", tail.trim())
    }
}

async fn launch(m: &LocalGguf, r: &Runtime, p: Plan) -> Result<Server, String> {
    let socket = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = socket.local_addr().map_err(|e| e.to_string())?.port();
    let mut endpoint = Endpoint {
        base: format!("http://127.0.0.1:{port}"),
        key: secret()?,
        context: p.ctx,
        template_caps: Value::Null,
        performance_plan: json!({"schedulerRequestedContext":p.requested_ctx,"plannedContextPerSlot":p.ctx,"plannedTotalContext":p.ctx.saturating_mul(p.slots),"contextReductionReason":p.context_reason,"slots":p.slots,"gpuLayers":p.gpu,"device":p.device,"cpuExperts":p.cpu_experts,"q8KV":p.kv_precision==KvPrecision::Q8,"kvKey":p.kv_precision.types().0,"kvValue":p.kv_precision.types().1,"batch":p.batch,"ubatch":p.ubatch,"moeCacheMiB":p.moe_cache_mib,"moeCpuShare":p.moe_cpu_share,"moeLoadMode":p.moe_load_mode,"mtp":p.mtp,"mtpSource":if p.mtp {if m.mtp_companion.is_some(){"external-head"}else{"embedded"}}else{"none"},"mtpDepth":p.mtp_depth,"mtpReason":p.mtp_reason,"mtpFreeVRAMGiB":p.mtp_free_vram,"mtpMinimumVRAMGiB":p.mtp_min_vram,"cpuProjector":p.cpu_projector}),
        tool_counts: Arc::new(Mutex::new(Default::default())),
    };
    let mut cmd = command(&r.exe);
    if r.video {
        if let Some(dir) = runtime::video_ffmpeg_dir() {
            cmd.arg("--video-ffmpeg-dir").arg(dir);
        }
    }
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
                if r.ngl_auto {
                    "auto".into()
                } else {
                    "99".into()
                },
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
    if let Some(ubatch) = p.ubatch {
        cmd.arg("--ubatch-size").arg(ubatch.to_string());
    }
    if p.moe_cache_mib > 0 {
        if let Some(mode) = p.moe_load_mode {
            cmd.args(["--load-mode", mode])
                .env_remove("LLAMA_MOE_CACHE_DIRECT_IO")
                .env_remove("GGML_CUDA_REGISTER_HOST");
        }
        cmd.arg("--moe-cache-mib").arg(p.moe_cache_mib.to_string());
        if r.moe_cpu_share {
            cmd.arg("--moe-cache-cpu-share")
                .arg(p.moe_cpu_share.to_string());
        }
    }
    if p.mtp {
        if let Some(path) = m.mtp_companion.as_ref().and_then(|c| c.path.as_ref()) {
            cmd.arg("--model-draft")
                .arg(crate::fs_util::strip_windows_prefix(path));
            cmd.args([
                "--spec-type",
                "draft-mtp",
                "--spec-draft-n-max",
                &p.mtp_depth.to_string(),
            ]);
        } else {
            cmd.args([
                "--spec-type",
                "draft-mtp",
                "--spec-draft-n-max",
                &p.mtp_depth.to_string(),
                "--spec-draft-backend-sampling",
                "--spec-draft-type-k",
                "q8_0",
                "--spec-draft-type-v",
                "q8_0",
            ]);
        }
    }
    if r.lazy && m.meta.lazy > 0 {
        cmd.args(["--lazy-mode", "on"]);
    }
    if !m.meta.experts.is_empty() {
        cmd.arg("--no-warmup");
    }
    if p.kv_explicit || p.kv_precision != KvPrecision::F16 || (p.mtp && m.mtp_companion.is_some()) {
        let (k, v) = p.kv_precision.types();
        cmd.args([
            "--cache-type-k",
            k,
            "--cache-type-v",
            v,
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
    let log_reader = tokio::spawn(async move {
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
            let _ = tokio::time::timeout(Duration::from_millis(250), log_reader).await;
            return Err(startup_error(
                &format!("llama-server завершился при загрузке ({exit})"),
                &log,
                &endpoint.key,
            ));
        }
        if start.elapsed() > Duration::from_secs(240) {
            let _ = child.kill().await;
            let _ = child.wait().await;
            let _ = tokio::time::timeout(Duration::from_millis(250), log_reader).await;
            return Err(startup_error(
                "Истекло время загрузки GGUF",
                &log,
                &endpoint.key,
            ));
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
    endpoint.performance_plan["engineContextPerSlot"] = json!(endpoint.context);
    if endpoint.context < p.ctx {
        endpoint.performance_plan["contextReductionReason"] =
            json!("runtime-reported-smaller-context");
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
                return json!({"models":[{"name":name,"context_length":s.endpoint.context,"size":s.bytes,"slots":s.plan.slots}]});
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
    pub async fn relieve_async(&self, app: &tauri::AppHandle) -> bool {
        let Ok(_permit) = self.gate.try_lock() else {
            return false;
        };
        let removed = {
            let tasks = app.state::<crate::inference::ModelResidencyState>();
            let Ok(active) = tasks.0.try_lock() else {
                return false;
            };
            let mut slot = self.slot();
            if slot.as_ref().is_some_and(|s| !active.is_active(&s.name)) {
                slot.take()
            } else {
                None
            }
        };
        if let Some(mut previous) = removed {
            let _ = previous.child.kill().await;
            let _ = tokio::time::timeout(Duration::from_secs(3), previous.child.wait()).await;
            true
        } else {
            false
        }
    }
    pub async fn unload_if_unused(&self, app: &tauri::AppHandle, model: &str) -> bool {
        let _permit = self.gate.lock().await;
        let removed = {
            let tasks = app.state::<crate::inference::ModelResidencyState>();
            let active = tasks.0.lock().await;
            let mut slot = self.slot();
            if slot
                .as_ref()
                .is_some_and(|s| s.name == model && !active.is_active(&s.name))
            {
                slot.take()
            } else {
                None
            }
        };
        if let Some(mut previous) = removed {
            let _ = previous.child.kill().await;
            let _ = tokio::time::timeout(Duration::from_secs(3), previous.child.wait()).await;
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
                    && tuning_key(opts) == s.plan.requested_tuning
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
            let _ = tokio::time::timeout(Duration::from_secs(3), previous.child.wait()).await;
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        let memory = crate::hardware::available_memory().await?;
        let free = if opts["num_gpu"].as_u64() == Some(0) {
            0.0
        } else if req_device.is_some() || memory.gpu_gb.is_none() {
            runtime::query_devices(r)
                .await
                .ok()
                .and_then(|devices| measured_free(&devices, req_device.as_deref()))
                .unwrap_or_default()
        } else {
            memory.gpu_gb.unwrap_or_default()
        };
        let mut effective_opts = opts.clone();
        // Do not add pinned expert cache if the complete active model + safety
        // margin cannot fit across presently free RAM and selected VRAM.
        let (weight_gb, _, _) = estimates(m, r, opts["num_ctx"].as_u64().unwrap_or(16000) as u32);
        let requested_moe = opts["moe_cache"].as_u64() == Some(1) && !m.meta.experts.is_empty();
        if requested_moe
            && (!memory.ram_gb.is_finite()
                || !free.is_finite()
                || memory.ram_gb + free < weight_gb + 5.0)
        {
            return Err("moe_cache_memory: insufficient physical RAM/VRAM for a safe load".into());
        }
        // Draft verification retains additional buffers; prefer plain decode on
        // memory-constrained systems even if a profile requested speculation.
        let mtp_extra_ram = m
            .mtp_companion
            .as_ref()
            .filter(|c| c.path.is_some())
            .map_or(0.0, |c| c.pair.head_bytes as f64 / GIB);
        let mtp_ram_limited = !memory.ram_gb.is_finite() || memory.ram_gb < 5.0 + mtp_extra_ram;
        if mtp_ram_limited {
            effective_opts["speculative_mtp"] = json!(0);
        }
        let mut initial_plan = plan(m, r, &effective_opts, free);
        if mtp_ram_limited && opts["speculative_mtp"].as_u64() == Some(1) {
            initial_plan.mtp_reason = "insufficient-ram";
        }
        if requested_moe
            && initial_plan.moe_cache_mib > 0
            && !moe_cache_fits(m, r, &initial_plan, memory.ram_gb, free)
        {
            return Err(
                "moe_cache_memory: insufficient physical RAM for host experts and GPU cache".into(),
            );
        }
        if requested_moe && initial_plan.moe_cache_mib == 0 && memory.ram_gb < weight_gb + 5.0 {
            return Err(
                "moe_cache_memory: cache unavailable; insufficient physical RAM for a safe fallback".into(),
            );
        }
        initial_plan.requested_tuning = tuning_key(opts);
        let mut first = launch(m, r, initial_plan.clone()).await;
        if first.is_err()
            && (initial_plan.moe_cache_mib > 0
                || initial_plan.mtp
                || initial_plan.ubatch.is_some()
                || initial_plan.kv_precision == KvPrecision::Mixed
                || initial_plan.kv_explicit
                || opts["kv_precision"].as_u64() == Some(2))
        {
            let mut safe = opts.clone();
            for key in [
                "moe_cache",
                "moe_cpu_share",
                "speculative_mtp",
                "speculative_depth",
                "num_ubatch",
                "kv_precision",
            ] {
                safe[key] = Value::Null;
            }
            if requested_moe && memory.ram_gb < weight_gb + 5.0 {
                return Err(
                    "moe_cache_memory: cache startup failed; unsafe unbounded fallback prevented"
                        .into(),
                );
            }
            let mtp_failed = initial_plan.mtp;
            initial_plan = plan(m, r, &safe, free);
            if mtp_failed {
                initial_plan.mtp_reason = "startup-fallback";
            }
            initial_plan.requested_tuning = tuning_key(opts);
            first = launch(m, r, initial_plan.clone()).await;
        }
        let mut server = match first {
            Ok(s) => s,
            Err(first_err) if is_oom_error(&first_err) => {
                // Automatic OOM recovery step 1: force q8_0 KV cache, 1 slot, halved context.
                let mut conservative = initial_plan.clone();
                conservative.kv_precision = if r.kv {
                    KvPrecision::Q8
                } else {
                    KvPrecision::F16
                };
                conservative.slots = 1;
                conservative.ctx = (conservative.ctx / 2).max(4096);
                conservative.context_reason = "startup-oom-recovery";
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
                        cpu_plan.context_reason = "cpu-fallback-after-oom";
                        cpu_plan.batch = 256;
                        cpu_plan.cpu_experts = 0;
                        cpu_plan.moe_cache_mib = 0;
                        cpu_plan.moe_cpu_share = 0.0;
                        cpu_plan.moe_load_mode = None;
                        if requested_moe && memory.ram_gb < weight_gb + 5.0 {
                            return Err(
                                "moe_cache_memory: CPU fallback has insufficient physical RAM"
                                    .into(),
                            );
                        }
                        cpu_plan.mtp = false;
                        cpu_plan.mtp_depth = 0;
                        if opts["speculative_mtp"].as_u64() == Some(1) {
                            cpu_plan.mtp_reason = "cpu-fallback";
                        }
                        cpu_plan.ubatch = None;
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
        if !ttl.is_zero() {
            tokio::time::sleep(ttl).await;
        }
        let state = app.state::<Engine>();
        let _gate = state.gate.lock().await;
        let removed = {
            let tasks = app.state::<crate::inference::ModelResidencyState>();
            let active = tasks.0.lock().await;
            let mut slot = state.slot();
            if slot
                .as_ref()
                .is_some_and(|s| s.last == at && !active.is_active(&s.name))
            {
                slot.take()
            } else {
                None
            }
        };
        if let Some(mut previous) = removed {
            let _ = previous.child.kill().await;
            let _ = tokio::time::timeout(Duration::from_secs(3), previous.child.wait()).await;
            crate::resource_scheduler::notify_changed(&app);
        }
    });
}

// Convert the normalized local envelope once into OpenAI-compatible llama-server format.
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn warm_endpoint_identity_changes_on_replacement() {
        let original = Endpoint {
            base: "http://127.0.0.1:1".into(),
            key: "one".into(),
            context: 4096,
            template_caps: Value::Null,
            performance_plan: Value::Null,
            tool_counts: Arc::new(Mutex::new(Default::default())),
        };
        assert!(original.same_instance(&original.clone()));
        let mut changed = original.clone();
        changed.key = "two".into();
        assert!(!original.same_instance(&changed));
        changed = original.clone();
        changed.base = "http://127.0.0.1:2".into();
        assert!(!original.same_instance(&changed));
    }
    #[test]
    fn startup_stderr_preserves_oom_cause_but_not_server_secret() {
        let log = Mutex::new(VecDeque::from(
            b"CUDA failed to allocate memory; token=fixture-secret".to_vec(),
        ));
        let error = startup_error("server exited", &log, "fixture-secret");
        assert!(is_oom_error(&error));
        assert!(error.contains("server exited"));
        assert!(!error.contains("fixture-secret"));
        let large = Mutex::new(VecDeque::from(vec![b'x'; 32768]));
        assert!(startup_error("exit", &large, "").len() <= 8200);
        assert_eq!(
            startup_error("exit", &Mutex::new(VecDeque::new()), ""),
            "exit"
        );
    }
    #[test]
    fn unsupported_template_tools_are_rejected_but_plain_chat_and_unknown_caps_work() {
        let tools = json!({"tools":[{"type":"function","function":{"name":"read_text_file"}}]});
        let deepseek_template = json!({"supports_tool_calls":true,"supports_tools":false});
        assert_eq!(
            validate_template_tools(&deepseek_template, &tools).unwrap_err(),
            "local_template_tools_unsupported"
        );
        assert!(validate_template_tools(&deepseek_template, &json!({"messages":[]})).is_ok());
        assert!(validate_template_tools(&deepseek_template, &json!({"tools":[]})).is_ok());
        assert!(validate_template_tools(&Value::Null, &tools).is_ok());
        assert!(validate_template_tools(
            &json!({"supports_tools":true,"supports_tool_calls":true}),
            &tools
        )
        .is_ok());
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
            let line = format!(
                "data: {}\r\n",
                json!({"choices":[{"delta":{"content":piece}}]})
            );
            if let Some(ev) = d.event(line.as_bytes()).unwrap() {
                thinking.push_str(ev["message"]["thinking"].as_str().unwrap_or(""));
                content.push_str(ev["message"]["content"].as_str().unwrap_or(""));
            }
        }
        let _ = d
            .event(
                format!(
                    "data: {}\r\n",
                    json!({"choices":[{"finish_reason":"stop"}]})
                )
                .as_bytes(),
            )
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
            input_modalities: vec![
                Modality::Text,
                Modality::Image,
                Modality::Audio,
                Modality::Video,
            ],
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
        assert_eq!(
            v["inputModalities"],
            json!(["text", "image", "audio", "video"])
        );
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
    fn scheduler_weights_and_auto_fit_context_planning() {
        let gib = GIB as u64;
        let runtime = Runtime {
            exe: PathBuf::from("llama-server.exe"),
            id: "test".into(),
            version: "b5000".into(),
            video: false,
            lazy: true,
            split: true,
            kv: true,
            kv_q4: true,
            moe_mmap_mode: true,
            fit_target: true,
            cache_ram: true,
            no_webui: true,
            ngl_auto: true,
            device_flag: true,
            mmproj: true,
            ubatch: true,
            moe_cache: true,
            moe_cpu_share: true,
            mtp: true,
            external_mtp: false,
            legacy_mtp_compat: false,
        };
        // Dense 5 GiB model (like deepseek-r1:8b): 100% weight counted, and auto-fit keeps full requested ctx.
        let mut dense_meta = Metadata::default();
        dense_meta.bytes = 5 * gib;
        dense_meta.info = json!({
            "general.architecture": "qwen3",
            "qwen3.block_count": 36,
            "qwen3.attention.head_count": 32,
            "qwen3.attention.head_count_kv": 8,
            "qwen3.attention.key_length": 128,
            "qwen3.attention.value_length": 128
        });
        let dense = LocalGguf {
            name: "deepseek-r1:8b".into(),
            files: vec![],
            projector: None,
            mtp_companion: None,
            mtp_potential: false,
            digest: "d".into(),
            meta: Arc::new(dense_meta),
            is_image_generator: false,
            missing_components: vec![],
        };
        assert!((scheduler_weights_gb(&dense, &runtime) - 5.0).abs() < 0.01);
        let auto_plan = plan(
            &dense,
            &runtime,
            &json!({"num_ctx": 16384, "num_thread": 8}),
            6.6,
        );
        assert_eq!(auto_plan.ctx, 16384);
        let mut legacy = runtime.clone();
        legacy.fit_target = false;
        let legacy_plan = plan(
            &dense,
            &legacy,
            &json!({"num_ctx": 16384, "num_thread": 8}),
            6.6,
        );
        assert!(legacy_plan.ctx < 16384);

        // MoE 33 GiB model with 12 GiB lazy embeddings + 16 GiB experts + 5 GiB shared -> ~13.8 GiB resident estimate.
        let mut moe_meta = Metadata::default();
        moe_meta.bytes = 33 * gib;
        moe_meta.lazy = 12 * gib;
        moe_meta.experts.insert(0, 16 * gib);
        let moe = LocalGguf {
            name: "qwen4:35b-a3b-q4_K_M".into(),
            files: vec![],
            projector: None,
            mtp_companion: None,
            mtp_potential: false,
            digest: "m".into(),
            meta: Arc::new(moe_meta),
            is_image_generator: false,
            missing_components: vec![],
        };
        let est = scheduler_weights_gb(&moe, &runtime);
        assert!((est - 13.8).abs() < 0.05, "expected ~13.8 GiB, got {est}");
    }
    #[test]
    fn performance_tuning_requires_capabilities_model_and_measured_space() {
        let r = Runtime {
            exe: PathBuf::from("llama-server.exe"),
            id: "test".into(),
            version: "b13368".into(),
            video: true,
            lazy: false,
            split: true,
            kv: true,
            kv_q4: true,
            moe_mmap_mode: true,
            fit_target: true,
            cache_ram: true,
            no_webui: true,
            ngl_auto: true,
            device_flag: true,
            mmproj: true,
            ubatch: true,
            moe_cache: true,
            moe_cpu_share: true,
            mtp: true,
            external_mtp: false,
            legacy_mtp_compat: false,
        };
        let gib = GIB as u64;
        let mut external_model = LocalGguf {
            name: "gemma-fixture".into(),
            files: vec![],
            projector: None,
            mtp_companion: Some(crate::model_library::mtp_companions::Companion {
                pair: crate::model_library::mtp_companions::fixture_pair(),
                path: None,
            }),
            mtp_potential: false,
            digest: "test".into(),
            meta: Arc::new(Metadata {
                info: json!({"general.architecture":"gemma4","gemma4.block_count":20,"gemma4.attention.head_count":8,"gemma4.attention.head_count_kv":2,"gemma4.attention.key_length":128,"gemma4.attention.value_length":128}),
                bytes: 3 * gib,
                ..Default::default()
            }),
            is_image_generator: false,
            missing_components: vec![],
        };
        let mut external_runtime = r.clone();
        external_runtime.external_mtp = true;
        let external_opts = json!({"num_ctx":16000,"speculative_mtp":1,"kv_precision":1});
        assert_eq!(
            plan(&external_model, &external_runtime, &external_opts, 8.0).mtp_reason,
            "missing-mtp-head"
        );
        assert!(external_model.details()["optionalMtpComponent"].is_object());
        assert!(external_model.details().get("missingComponents").is_none());
        external_model.mtp_companion.as_mut().unwrap().path =
            Some(PathBuf::from("fixture-only.gguf"));
        assert_eq!(external_model.details()["mtpStatus"], "installed");
        assert!(!plan(&external_model, &r, &external_opts, 8.0).mtp);
        assert!(plan(&external_model, &external_runtime, &external_opts, 8.0).mtp);
        assert!(
            !plan(
                &external_model,
                &external_runtime,
                &json!({"num_ctx":16000,"kv_precision":1}),
                8.0
            )
            .mtp
        );
        assert!(!plan(&external_model, &external_runtime, &external_opts, 2.0).mtp);
        assert!(
            !plan(
                &external_model,
                &external_runtime,
                &json!({"num_ctx":64000,"speculative_mtp":1,"kv_precision":1}),
                24.0
            )
            .mtp
        );
        assert!(
            !plan(
                &external_model,
                &external_runtime,
                &json!({"num_ctx":32000,"speculative_mtp":1,"kv_precision":2}),
                24.0
            )
            .mtp
        );
        external_model.projector = Some(PathBuf::from("fixture-mmproj.gguf"));
        assert!(!plan(&external_model, &external_runtime, &external_opts, 8.0).mtp);
        let mut meta = Metadata::default();
        meta.bytes = 12 * gib;
        for layer in 0..20 {
            meta.experts.insert(layer, gib / 2);
        }
        let mut m = LocalGguf {
            name: "fixture-moe".into(),
            files: vec![],
            projector: None,
            mtp_companion: None,
            mtp_potential: false,
            digest: "test".into(),
            meta: Arc::new(meta),
            is_image_generator: false,
            missing_components: vec![],
        };
        let opts = json!({"num_ctx":16000,"num_thread":8,"num_batch":512,"num_ubatch":1024,"moe_cache":1,"moe_cpu_share":0.5,"speculative_mtp":1});
        let p = plan(&m, &r, &opts, 8.0);
        assert!(p.moe_cache_mib >= 256 && p.cpu_experts > 0);
        assert_eq!(p.moe_cpu_share, 0.5);
        assert_eq!(
            p.moe_load_mode,
            Some(if cfg!(windows) { "auto" } else { "mmap" })
        );
        assert!(moe_cache_fits(&m, &r, &p, 24.0, 8.0));
        assert!(!moe_cache_fits(&m, &r, &p, 5.0, 8.0));
        assert!(!moe_cache_fits(&m, &r, &p, f64::NAN, 8.0));
        let mut mapped = r.clone();
        mapped.version = "b12973".into();
        assert_eq!(plan(&m, &mapped, &opts, 8.0).moe_load_mode, Some("mmap"));
        mapped.moe_mmap_mode = false;
        assert_eq!(plan(&m, &mapped, &opts, 8.0).moe_cache_mib, 0);
        let mut lazy_meta = (*m.meta).clone();
        lazy_meta.bytes += 12 * gib;
        lazy_meta.lazy = 12 * gib;
        let lazy = LocalGguf {
            meta: Arc::new(lazy_meta),
            ..m.clone()
        };
        let mut lazy_runtime = r.clone();
        lazy_runtime.lazy = true;
        assert!(plan(&lazy, &lazy_runtime, &opts, 8.0).moe_cache_mib > 0);
        assert_eq!(plan(&lazy, &r, &opts, 8.0).moe_cache_mib, 0);
        assert_eq!(p.ubatch, Some(512));
        assert!(!p.mtp);
        assert_eq!(p.slots, 1);
        let base = plan(&m, &r, &json!({"num_ctx":16000}), 8.0);
        assert_eq!(base.moe_cache_mib, 0);
        assert!(base.ubatch.is_none());
        let cpu = plan(
            &m,
            &r,
            &json!({"num_ctx":16000,"num_gpu":0,"moe_cache":1,"speculative_mtp":1}),
            8.0,
        );
        assert_eq!(cpu.moe_cache_mib, 0);
        assert!(!cpu.mtp);
        let mut old = r.clone();
        old.moe_cache = false;
        old.mtp = false;
        old.ubatch = false;
        let p = plan(&m, &old, &opts, 8.0);
        assert_eq!(p.moe_cache_mib, 0);
        assert!(p.ubatch.is_none());
        assert!(!p.mtp);
        let dense = Metadata {
            bytes: 3 * gib,
            mtp: true,
            ..Default::default()
        };
        m.meta = Arc::new(dense);
        let p = plan(&m, &r, &opts, 8.0);
        assert_eq!(p.moe_cache_mib, 0);
        assert!(p.mtp);
        m.projector = Some(PathBuf::from("mmproj.gguf"));
        assert!(!plan(&m, &r, &opts, 8.0).mtp);
        m.projector = None;
        m.meta = Arc::new(Metadata {
            bytes: 6 * gib,
            vision_bytes: gib,
            legacy_mtp: true,
            ..Default::default()
        });
        assert!(!plan(&m, &r, &opts, 8.0).mtp);
        let mut compat = r.clone();
        compat.legacy_mtp_compat = true;
        let p = plan(&m, &compat, &opts, 7.0);
        assert!(p.mtp);
        assert_eq!(p.mtp_depth, 2);
        let mut dense = (*m.meta).clone();
        dense.info = json!({"general.architecture":"qwen35","qwen35.block_count":32,
            "qwen35.full_attention_interval":4,"qwen35.attention.head_count_kv":4,
            "qwen35.attention.key_length":256,"qwen35.attention.value_length":256});
        m.meta = Arc::new(dense);
        let mixed = plan(&m, &compat, &json!({"num_ctx":32768,"kv_precision":3}), 8.0);
        assert_eq!(mixed.kv_precision, KvPrecision::Mixed);
        let long_q8 = plan(
            &m,
            &compat,
            &json!({"num_ctx":32000,"kv_precision":2,"speculative_mtp":1}),
            8.0,
        );
        assert!(!long_q8.mtp);
        assert_eq!(long_q8.mtp_reason, "unverified-long-kv-precision");
        assert!(
            plan(
                &m,
                &compat,
                &json!({"num_ctx":32000,"kv_precision":1,"speculative_mtp":1}),
                8.0
            )
            .mtp
        );
        assert_eq!(mixed.kv_precision.bytes_per_token(&m.meta), 13312.);
        assert_ne!(
            plan(
                &m,
                &compat,
                &json!({"num_ctx":32768,"kv_precision":3,"speculative_mtp":1}),
                8.0
            )
            .kv_precision,
            KvPrecision::Mixed
        );
        assert_ne!(
            plan(
                &m,
                &compat,
                &json!({"num_ctx":32768,"kv_precision":3,"num_gpu":0}),
                8.0
            )
            .kv_precision,
            KvPrecision::Mixed
        );
        assert_ne!(
            plan(&m, &r, &json!({"num_ctx":32768,"kv_precision":3}), 8.0).kv_precision,
            KvPrecision::Mixed
        );
        assert_eq!(p.slots, 1);
        assert!(!plan(&m, &compat, &opts, 5.0).mtp);
        assert!(!plan(&m, &compat, &json!({"num_ctx":16000}), 7.0).mtp);
    }
    #[test]
    fn selected_device_memory_never_sums_ambiguous_devices() {
        let cards = vec![
            LlamaDevice {
                id: "CUDA0".into(),
                name: "NVIDIA".into(),
                total_mib: Some(8192),
                free_mib: Some(6000),
            },
            LlamaDevice {
                id: "Vulkan1".into(),
                name: "AMD".into(),
                total_mib: Some(4096),
                free_mib: Some(3000),
            },
        ];
        assert_eq!(measured_free(&cards, None), None);
        assert_eq!(
            measured_free(&cards, Some("Vulkan1")),
            Some(3000.0 / 1024.0)
        );
        assert_eq!(measured_free(&cards, Some("missing")), None);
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
            mtp_companion: None,
            mtp_potential: false,
            digest: "test".into(),
            meta,
            is_image_generator: false,
            missing_components: vec![],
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
        let files = vec![PathBuf::from(
            std::env::var_os("COSMOCODE_TEST_TOOLLESS_GGUF")
                .expect("Set COSMOCODE_TEST_TOOLLESS_GGUF"),
        )];
        let meta = Arc::new(crate::gguf::inspect(&files).unwrap());
        let model = LocalGguf {
            name: "template-check".into(),
            files,
            projector: None,
            mtp_companion: None,
            mtp_potential: false,
            digest: "test".into(),
            meta,
            is_image_generator: false,
            missing_components: vec![],
        };
        let exe = std::env::var_os("COSMOCODE_LLAMA_SERVER")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap())
                    .join("Programs/Ollama/lib/ollama/llama-server.exe")
            });
        let runtime = verify(exe).await.map_err(|e| e.message()).unwrap();
        let options = json!({"num_predict":1536,"num_thread":8,"num_ctx":8192,"temperature":0});
        let server = launch(&model, &runtime, plan(&model, &runtime, &options, 6.))
            .await
            .unwrap();
        assert_eq!(server.endpoint.template_caps["supports_tools"], false);
        let mut body = payload(&json!({"messages":[{"role":"user","content":"Reply with exactly READY_OK."}],"options":options,"think":true})).unwrap();
        let mut stream = Stream::start(&server.endpoint, &body).await.unwrap();
        let mut text = String::new();
        loop {
            let event = stream.next().await.unwrap();
            text.push_str(event["message"]["content"].as_str().unwrap_or(""));
            if event["done"] == true {
                break;
            }
        }
        assert!(text.contains("READY_OK"), "{text}");
        body["tools"] = json!([{"type":"function","function":{"name":"read_text_file","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}}]);
        let error = match Stream::start(&server.endpoint, &body).await {
            Ok(_) => panic!("Unsupported tool request was sent"),
            Err(error) => error,
        };
        assert!(
            error.contains("local_template_tools_unsupported"),
            "{error}"
        );
        eprintln!(
            "Plain chat returned READY_OK; unsupported tool request rejected before generation"
        );
    }
    #[tokio::test]
    #[ignore = "Requires COSMOCODE_TEST_GGUF and COSMOCODE_IMAGE_TOOL_FIXTURE; no models are downloaded"]
    async fn live_saved_image_tool() {
        let fixture_path = PathBuf::from(
            std::env::var_os("COSMOCODE_IMAGE_TOOL_FIXTURE").expect("Set fixture path"),
        );
        let fixture: Value =
            serde_json::from_slice(&std::fs::read(&fixture_path).unwrap()).unwrap();
        let files = vec![PathBuf::from(
            std::env::var_os("COSMOCODE_TEST_GGUF").expect("Set existing GGUF"),
        )];
        let meta = Arc::new(crate::gguf::inspect(&files).unwrap());
        let small = meta.parameters <= 4_000_000_000;
        assert_eq!(fixture["compact"], small);
        eprintln!(
            "native image tool arch={} params={} compact={}",
            meta.arch(),
            meta.parameters,
            small
        );
        let m = LocalGguf {
            name: "saved-image-check".into(),
            files,
            projector: None,
            mtp_companion: None,
            mtp_potential: false,
            digest: "test".into(),
            meta,
            is_image_generator: false,
            missing_components: vec![],
        };
        let exe = PathBuf::from(std::env::var_os("LOCALAPPDATA").unwrap())
            .join("Programs/Ollama/lib/ollama/llama-server.exe");
        let runtime = verify(exe).await.map_err(|e| e.message()).unwrap();
        let mut opts = json!({"num_predict":256,"num_thread":4,"num_ctx":2048,"temperature":0});
        if !small {
            opts["num_gpu"] = json!(0);
        }
        let server = launch(&m, &runtime, plan(&m, &runtime, &opts, 6.))
            .await
            .unwrap();
        let mut body=payload(&json!({"messages":[{"role":"system","content":fixture["system"]},{"role":"user","content":fixture["user"]}],"options":opts,"think":false})).unwrap();
        body["tools"] = fixture["tools"].clone();
        let end = tokio::time::timeout(std::time::Duration::from_secs(180), async {
            let mut stream = Stream::start(&server.endpoint, &body).await.unwrap();
            loop {
                let v = stream.next().await.unwrap();
                if v["done"] == true {
                    break v;
                }
            }
        })
        .await
        .expect("Bounded live tool timeout");
        let calls = end["message"]["tool_calls"]
            .as_array()
            .expect("Model must return a tool call");
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0]["function"]["name"], "place_saved_image");
        let args = &calls[0]["function"]["arguments"];
        for key in ["imageId", "targetId", "targetKind", "operation", "index"] {
            assert_eq!(
                args[key], fixture["args"][key],
                "Exact fixture argument {key}"
            );
        }
        assert!(end["eval_count"].as_u64().unwrap_or(0) > 0);
        let output = fixture_path.with_extension("result.json");
        std::fs::write(&output,serde_json::to_vec_pretty(&json!({"name":"place_saved_image","args":args,"parameters":m.meta.parameters,"evalCount":end["eval_count"],"cpuOnly":!small})).unwrap()).unwrap();
        eprintln!(
            "PASS native narrow image tool: {} tokens; result={}",
            end["eval_count"],
            output.display()
        );
    }
}

#[tauri::command]
pub async fn list_llama_devices(app: tauri::AppHandle) -> Result<Vec<LlamaDevice>, String> {
    runtime::list_llama_devices(app).await
}
