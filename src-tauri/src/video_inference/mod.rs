//! Explicit, pinned video generation. Native chat video understanding is a separate capability-gated module.
mod journal;
pub(crate) mod media;
pub(crate) mod openrouter;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use tauri::Emitter;
use tokio::{io::AsyncReadExt, process::Command, sync::Notify};
const GOOGLE_MODEL: &str = "api:google:gemini-omni-1.2-flash";
const GOOGLE_BASE: &str = "https://generativelanguage.googleapis.com/v1beta/openai";
const GOOGLE_ENDPOINT: &str = "https://generativelanguage.googleapis.com/v1beta/interactions";
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Blob {
    repo: String,
    revision: String,
    path: String,
    role: String,
    bytes: u64,
    sha: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Variant {
    id: String,
    quant: String,
    bytes: u64,
    files: Vec<Blob>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Recipe {
    resolutions: Vec<String>,
    aspects: Vec<String>,
    frames: Vec<u32>,
    fps: Vec<u32>,
    cfg: f64,
    high_noise_cfg: f64,
    flow_shift: Option<f64>,
    prompt_mode: String,
    roles: Vec<String>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Family {
    id: String,
    name: String,
    repo: String,
    family: String,
    billions: f64,
    mode: String,
    license: String,
    source: String,
    recipe: Recipe,
    variants: Vec<Variant>,
}
static CATALOG: LazyLock<Vec<Family>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("catalog.json")).expect("compiled video catalog")
});
fn package(model: &str) -> Option<(&'static Family, &'static Variant)> {
    let id = model.strip_prefix("video-gen:")?;
    CATALOG.iter().find_map(|f| {
        f.variants
            .iter()
            .find(|v| v.id == id && recipe_compatible(f, v))
            .map(|v| (f, v))
    })
}
fn thread_limit() -> u32 {
    std::thread::available_parallelism()
        .map(|n| n.get() as u32)
        .unwrap_or(4)
        .clamp(1, 32)
}
fn default_guidance(f: &Family, v: &Variant) -> f64 {
    if v.files.iter().any(|b| b.role == "highNoise") {
        f.recipe.high_noise_cfg
    } else {
        f.recipe.cfg
    }
}
#[derive(Debug, PartialEq)]
struct LocalOptions {
    steps: u32,
    guidance: f64,
    seed: i64,
    threads: u32,
}
impl LocalOptions {
    fn cli_args(&self) -> [String; 8] {
        [
            "--steps".into(),
            self.steps.to_string(),
            "--cfg-scale".into(),
            self.guidance.to_string(),
            "--seed".into(),
            self.seed.to_string(),
            "--threads".into(),
            self.threads.to_string(),
        ]
    }
}
fn local_options(r: &Request, f: &Family, v: &Variant) -> Result<LocalOptions, String> {
    let options = LocalOptions {
        steps: r.steps.unwrap_or(20),
        guidance: r.guidance.unwrap_or_else(|| default_guidance(f, v)),
        seed: r.seed.unwrap_or(42),
        threads: r.threads.unwrap_or(4.min(thread_limit())),
    };
    if !(8..=60).contains(&options.steps)
        || !options.guidance.is_finite()
        || !(1.0..=15.0).contains(&options.guidance)
        || !(-1..=i32::MAX as i64).contains(&options.seed)
        || !(1..=thread_limit()).contains(&options.threads)
        || r.quality.is_some()
        || r.duration.is_some()
    {
        return Err("video_settings".into());
    }
    Ok(options)
}
fn recipe_compatible(f: &Family, v: &Variant) -> bool {
    let r = &f.recipe;
    !r.frames.is_empty()
        && !r.fps.is_empty()
        && !r.aspects.is_empty()
        && !r.resolutions.is_empty()
        && r.frames.iter().all(|n| *n > 0 && *n <= 33)
        && r.fps.iter().all(|n| *n > 0 && *n <= 24)
        && r.aspects
            .iter()
            .all(|a| matches!(a.as_str(), "1:1" | "16:9" | "9:16"))
        && r.resolutions
            .iter()
            .all(|a| matches!(a.as_str(), "256" | "480" | "720"))
        && r.cfg.is_finite()
        && (1.0..=15.0).contains(&r.cfg)
        && r.high_noise_cfg.is_finite()
        && (1.0..=15.0).contains(&r.high_noise_cfg)
        && r.flow_shift
            .is_none_or(|v| v.is_finite() && (0.1..=10.0).contains(&v))
        && matches!(r.prompt_mode.as_str(), "plain" | "lingbot_json")
        && matches!(f.mode.as_str(), "text" | "image" | "both")
        && r.roles
            .iter()
            .all(|role| v.files.iter().filter(|b| &b.role == role).count() == 1)
        && v.files.iter().all(|b| r.roles.contains(&b.role))
        && r.roles.iter().any(|r| r == "diffusion")
        && r.roles.iter().any(|r| r == "vae")
}
fn segment(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 96
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
fn plain(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| !crate::agent_file_scope::is_reparse(&m))
}
fn folder(root: &Path, name: &str) -> Result<PathBuf, String> {
    if !segment(name) {
        return Err("video_path".into());
    }
    let target = root.join(name);
    fs::create_dir_all(&target).map_err(|_| "video_path")?;
    if !plain(&target)
        || target.canonicalize().map_err(|_| "video_path")?.parent()
            != Some(root.canonicalize().map_err(|_| "video_path")?.as_path())
    {
        return Err("video_path".into());
    }
    Ok(target)
}
fn models_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    folder(&crate::storage::root(app)?, "video-models")
}
fn weight_path(root: &Path, b: &Blob) -> PathBuf {
    root.join(format!(
        "{}.{}",
        b.sha,
        if b.path.ends_with(".gguf") {
            "gguf"
        } else {
            "safetensors"
        }
    ))
}
fn ready(root: &Path, v: &Variant) -> bool {
    v.files.iter().all(|b| {
        let p = weight_path(root, b);
        plain(&p) && fs::metadata(&p).is_ok_and(|m| m.is_file() && m.len() == b.bytes)
    })
}
#[tauri::command]
pub fn video_catalog(app: tauri::AppHandle) -> Result<Value, String> {
    let root = models_root(&app)?;
    let runtime = crate::image_inference::local_sd::find_sd_cli(&app).is_some();
    let families = CATALOG
        .iter()
        .map(|f| {
            let mut val = json!(f);
            val["variants"] = json!(f
                .variants
                .iter()
                .filter(|v| recipe_compatible(f, v))
                .map(|v| {
                    let mut row = json!(v);
                    row["installed"] = json!(ready(&root, v));
                    row
                })
                .collect::<Vec<_>>());
            val
        })
        .collect::<Vec<_>>();
    Ok(json!({"families":families,"runtimeReady":runtime}))
}
#[tauri::command]
pub fn local_video_models(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    let root = models_root(&app)?;
    let runtime = crate::image_inference::local_sd::find_sd_cli(&app).is_some();
    Ok(CATALOG.iter().flat_map(|f|f.variants.iter().filter(|v|ready(&root,v)).map(|v|json!({"name":format!("video-gen:{}",v.id),"displayName":format!("{} {}",f.name,v.quant),"size":v.bytes,"modified_at":"","digest":v.id,"family":f.family,"videoGenerator":true,"capabilities":["video-generation"],"inputModalities":if f.mode=="text"{vec!["text"]}else{vec!["text","image"]},"outputModalities":["video"],"readiness":if runtime{"ready"}else{"missing_runtime"},"runtimeReady":runtime,"details":{"family":f.family,"parameter_size":format!("{}B",f.billions),"quantization_level":v.quant}}))).collect())
}
#[tauri::command]
pub async fn video_model_capabilities(app: tauri::AppHandle, model: String) -> Value {
    if model.starts_with("api:openrouter:") {
        return openrouter::capabilities(&app, &model).await;
    }
    if model == GOOGLE_MODEL {
        return json!({"generator":crate::storage::audio_provider_credential(&app,"google",GOOGLE_BASE,"gemini-omni-1.2-flash").is_ok_and(|key|!key.trim().is_empty()),"timingIdentity":"api:google:gemini-omni-1.2-flash","local":false,"text":true,"image":true,"resolutions":["360p","720p","1080p"],"aspects":["16:9","9:16"],"durations":[3,4,5,6,7,8,9,10,11,12,13,14,15],"formats":["mp4"],"maxCount":1});
    }
    let Some((f, v)) = package(&model) else {
        return json!({"generator":false});
    };
    let runtime_path = crate::image_inference::local_sd::find_sd_cli(&app);
    let runtime = runtime_path.is_some();
    let identity = runtime_path.as_ref().and_then(|p| {
        Some(format!(
            "{}:{}",
            crate::model_speed::image_runtime_identity(p)?,
            crate::sd_runtime::trusted_in(p.parent()?)?.1
        ))
    });
    let installed = models_root(&app).is_ok_and(|r| ready(&r, v));
    json!({"generator":runtime&&installed,"local":true,"text":f.mode!="image","image":f.mode!="text","resolutions":f.recipe.resolutions,"aspects":f.recipe.aspects,"frames":f.recipe.frames,"fps":f.recipe.fps,"formats":["webm"],"maxCount":4,"timingIdentity":identity,"runtimeReady":runtime,"installed":installed,"seedSupported":true,"advanced":{"steps":{"min":8,"max":60,"default":20},"guidance":{"min":1.0,"max":15.0,"default":default_guidance(f,v)},"threads":{"min":1,"max":thread_limit(),"default":4.min(thread_limit())},"seedDefault":42,"extraHighNoiseSteps":if v.files.iter().any(|b|b.role=="highNoise"){8}else{0}}})
}
static EARLY: LazyLock<Mutex<HashMap<String, std::time::Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static LOCAL: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(|| tokio::sync::Mutex::new(()));
static JOBS: LazyLock<Mutex<HashMap<String, Arc<Notify>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
struct Guard(String);
impl Drop for Guard {
    fn drop(&mut self) {
        if let Ok(mut m) = JOBS.lock() {
            m.remove(&self.0);
        }
    }
}
fn begin(id: &str) -> Result<(Guard, Arc<Notify>), String> {
    if !segment(id) {
        return Err("video_request".into());
    }
    let mut m = JOBS.lock().map_err(|_| "video_busy")?;
    if let Ok(mut stopped) = EARLY.lock() {
        stopped.retain(|_, time| time.elapsed().as_secs() < 120);
        if stopped.remove(id).is_some() {
            return Err("video_cancelled".into());
        }
    }
    if m.contains_key(id) {
        return Err("video_busy".into());
    }
    let s = Arc::new(Notify::new());
    m.insert(id.into(), s.clone());
    Ok((Guard(id.into()), s))
}
#[tauri::command]
pub fn stop_video_generation(app: tauri::AppHandle, request_id: String, suspend: Option<bool>) {
    if let Ok(root) = crate::storage::root(&app) {
        if let Ok(mut j) = journal::Job::load(&root, &request_id) {
            if !matches!(j.status.as_str(), "completed" | "cancelled" | "failed") {
                let _ = j.mark(
                    &root,
                    if suspend.unwrap_or(false) {
                        "suspended"
                    } else {
                        "paused"
                    },
                );
            }
        }
    }
    if let Ok(m) = JOBS.lock() {
        if let Some(s) = m.get(&request_id) {
            s.notify_one();
        } else if segment(&request_id) {
            if let Ok(mut stopped) = EARLY.lock() {
                stopped.retain(|_, time| time.elapsed().as_secs() < 120);
                if stopped.len() < 128 {
                    stopped.insert(request_id, std::time::Instant::now());
                }
            }
        }
    }
}
fn event(app: &tauri::AppHandle, id: &str, stage: &str, percent: Option<f64>) {
    let _ = app.emit(
        "video-generation-progress",
        json!({"requestId":id,"stage":stage,"percent":percent}),
    );
}
async fn hash(path: &Path, stop: &Notify) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut f = tokio::fs::File::open(path)
        .await
        .map_err(|_| "video_model_missing")?;
    let mut h = Sha256::new();
    let mut b = vec![0; 256 * 1024];
    loop {
        let n = tokio::select! {biased;_=stop.notified()=>return Err("video_cancelled".into()),v=f.read(&mut b)=>v.map_err(|_|"video_model_integrity")?};
        if n == 0 {
            break;
        }
        h.update(&b[..n]);
    }
    Ok(format!("{:x}", h.finalize()))
}
static INSTALL: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(|| tokio::sync::Mutex::new(()));
#[tauri::command]
pub async fn install_video_model(
    app: tauri::AppHandle,
    model: String,
    request_id: String,
    approved_bytes: u64,
    license_accepted: bool,
) -> Result<(), String> {
    let (family, v) = package(&model).ok_or("video_model_unknown")?;
    if family.license != "apache-2.0" && !license_accepted {
        return Err("video_license_required".into());
    }
    if approved_bytes != v.bytes {
        return Err("video_download_approval".into());
    }
    let (_guard, stop) = begin(&request_id)?;
    let _lock = tokio::select! {biased;_=stop.notified()=>return Err("video_cancelled".into()),l=INSTALL.lock()=>l};
    let root = models_root(&app)?;
    let missing = v
        .files
        .iter()
        .filter(|b| !weight_path(&root, b).is_file())
        .map(|b| b.bytes)
        .sum();
    crate::audio_inference::generative::check_disk(&root, missing)
        .map_err(|_| "video_disk_space")?;
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(90))
        .timeout(Duration::from_secs(7200))
        .build()
        .map_err(|_| "video_network")?;
    let mut completed = 0;
    for b in &v.files {
        let path = weight_path(&root, b);
        if path.exists() && !plain(&path) {
            return Err("video_path".into());
        }
        let partial = PathBuf::from(format!("{}.part", path.display()));
        if partial.exists() && !plain(&partial) {
            return Err("video_path".into());
        }
        if !path.is_file() {
            let url = reqwest::Url::parse(&format!(
                "https://huggingface.co/{}/resolve/{}/{}",
                b.repo, b.revision, b.path
            ))
            .map_err(|_| "video_model_unknown")?;
            tokio::select! {biased;_=stop.notified()=>return Err("video_cancelled".into()),r=crate::model_library::fetch_verified_audio_weight(&client,url,&path,b.bytes,b.sha.clone(),|n|event(&app,&request_id,"download",Some(100.*(completed+n)as f64/v.bytes as f64)))=>r?};
        }
        if !plain(&path)
            || fs::metadata(&path)
                .map_err(|_| "video_model_missing")?
                .len()
                != b.bytes
            || hash(&path, &stop).await? != b.sha
        {
            return Err("video_model_integrity".into());
        }
        completed += b.bytes;
        event(
            &app,
            &request_id,
            "download",
            Some(100. * completed as f64 / v.bytes as f64),
        );
    }
    let _ = app.emit("video-models-changed", ());
    Ok(())
}
#[tauri::command]
pub fn delete_video_model(app: tauri::AppHandle, model: String) -> Result<(), String> {
    let (_, variant) = package(&model).ok_or("video_model_unknown")?;
    let _generation = LOCAL.try_lock().map_err(|_| "video_busy")?;
    let _install = INSTALL.try_lock().map_err(|_| "video_busy")?;
    let root = models_root(&app)?;
    let retained = CATALOG
        .iter()
        .flat_map(|f| &f.variants)
        .filter(|v| v.id != variant.id && ready(&root, v))
        .flat_map(|v| v.files.iter().map(|b| b.sha.as_str()))
        .collect::<std::collections::HashSet<_>>();
    for b in &variant.files {
        if retained.contains(b.sha.as_str()) {
            continue;
        }
        let file = weight_path(&root, b);
        if file.exists() {
            if !plain(&file) || !file.is_file() {
                return Err("video_path".into());
            }
            fs::remove_file(&file).map_err(|_| "video_model_remove")?;
        }
    }
    let _ = app.emit("video-models-changed", ());
    Ok(())
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    request_id: String,
    chat_id: String,
    #[serde(default)]
    message_id: Option<String>,
    model: String,
    prompt: String,
    aspect: String,
    resolution: String,
    frames: Option<u32>,
    fps: Option<u32>,
    duration: Option<u32>,
    #[serde(default)]
    steps: Option<u32>,
    #[serde(default)]
    guidance: Option<f64>,
    #[serde(default)]
    seed: Option<i64>,
    #[serde(default)]
    threads: Option<u32>,
    #[serde(default)]
    quality: Option<String>,
    reference_image: Option<String>,
    approved_cloud: bool,
}
fn dims(aspect: &str, resolution: &str) -> Result<(u32, u32), String> {
    let wide = match resolution {
        "256" => (448, 256),
        "480" => (832, 480),
        "720" => (1280, 720),
        _ => return Err("video_settings".into()),
    };
    match aspect {
        "16:9" => Ok(wide),
        "9:16" => Ok((wide.1, wide.0)),
        "1:1" => Ok((wide.1, wide.1)),
        _ => Err("video_settings".into()),
    }
}
fn image_input(value: &str) -> Result<(String, Vec<u8>), String> {
    let (header, encoded) = value.split_once(',').ok_or("video_image")?;
    if encoded.len() > 20 * 1024 * 1024 {
        return Err("video_image".into());
    }
    let b = STANDARD.decode(encoded).map_err(|_| "video_image")?;
    let (mime, _, _) = crate::image_inference::storage::sniff_mime_and_ext(&b, None);
    if !matches!(mime, "image/png" | "image/jpeg") || header != format!("data:{mime};base64") {
        return Err("video_image".into());
    }
    let (w, h) = crate::image_inference::storage::sniff_dimensions(&b).ok_or("video_image")?;
    if w > 4096 || h > 4096 || w == 0 || h == 0 {
        return Err("video_image".into());
    }
    Ok((mime.into(), b))
}
fn step_percent(line: &str) -> Option<f64> {
    if line.contains("it/s") || line.contains("s/it") || line.contains("%") {
        crate::image_inference::local_sd::parse_sd_step_progress(line)
    } else {
        None
    }
}

async fn local(
    app: &tauri::AppHandle,
    r: &Request,
    stop: &Notify,
) -> Result<(Vec<u8>, String), String> {
    let _local = tokio::select! {biased;_=stop.notified()=>return Err("video_cancelled".into()),l=LOCAL.lock()=>l};
    let (f, v) = package(&r.model).ok_or("video_model_unknown")?;
    if (f.mode == "image" && r.reference_image.is_none())
        || (f.mode == "text" && r.reference_image.is_some())
    {
        return Err("video_image_required_or_unsupported".into());
    }
    let frames = r.frames.ok_or("video_settings")?;
    let fps = r.fps.ok_or("video_settings")?;
    if !f.recipe.frames.contains(&frames)
        || !f.recipe.fps.contains(&fps)
        || !f.recipe.aspects.contains(&r.aspect)
        || !f.recipe.resolutions.contains(&r.resolution)
    {
        return Err("video_settings".into());
    }
    let options = local_options(r, f, v)?;
    let (w, h) = dims(&r.aspect, &r.resolution)?;
    let root = models_root(app)?;
    if !ready(&root, v) {
        return Err("video_model_missing".into());
    }
    let sd = crate::image_inference::local_sd::find_sd_cli(app).ok_or("video_runtime")?;
    let memory = v.bytes as f64 / 1073741824. + 3. + (w * h * frames) as f64 / 50_000_000.;
    let backend = crate::sd_runtime::trusted_in(sd.parent().ok_or("video_runtime")?)
        .map(|(_, b)| b)
        .ok_or("video_runtime")?;
    let gpu = crate::hardware::available_memory()
        .await?
        .gpu_gb
        .unwrap_or(0.0);
    let diffusion_gb = v
        .files
        .iter()
        .filter(|b| matches!(b.role.as_str(), "diffusion" | "highNoise"))
        .map(|b| b.bytes)
        .max()
        .unwrap_or(0) as f64
        / 1073741824.;
    let gpu_reserve = (diffusion_gb + 2. + (w * h * frames) as f64 / 10_000_000.).clamp(3.5, 6.5);
    let gpu_mode = matches!(backend.as_str(), "cuda" | "vulkan") && gpu >= gpu_reserve;
    let assignment = if gpu_mode {
        if backend == "cuda" {
            "te=cpu,vae=cpu,diffusion=cuda0"
        } else {
            "te=cpu,vae=cpu,diffusion=vulkan0"
        }
    } else {
        "cpu"
    };
    let _lease = tokio::select! {biased;_=stop.notified()=>return Err("video_cancelled".into()),l=crate::resource_scheduler::acquire_media(app,&r.request_id,&r.model,memory,if gpu_mode{gpu_reserve}else{0.0},"video")=>l?};
    for b in &v.files {
        if hash(&weight_path(&root, b), stop).await? != b.sha {
            return Err("video_model_integrity".into());
        }
    }
    let temp = crate::runtime_install::TempDir::new(&root, ".video-generation-")?;
    let out = temp.path().join("clip.webm");
    let identity = crate::model_speed::image_runtime_identity(&sd)
        .map(|v| format!("{}:{}", v, if gpu_mode { backend.as_str() } else { "cpu" }))
        .unwrap_or_default();
    let mut cmd = Command::new(sd);
    cmd.arg("--mode").arg("vid_gen");
    for b in &v.files {
        let flag = match b.role.as_str() {
            "diffusion" => "--diffusion-model",
            "highNoise" => "--high-noise-diffusion-model",
            "vae" => "--vae",
            "t5" => "--t5xxl",
            "clip" => "--clip_vision",
            "llm" => "--llm",
            "audioVae" => "--audio-vae",
            "connectors" => "--embeddings-connectors",
            _ => return Err("video_model_unknown".into()),
        };
        cmd.arg(flag).arg(weight_path(&root, b));
    }
    if let Some(image) = &r.reference_image {
        let (mime, b) = image_input(image)?;
        let file = temp.path().join(if mime == "image/png" {
            "reference.png"
        } else {
            "reference.jpg"
        });
        fs::write(&file, b).map_err(|_| "video_image")?;
        cmd.arg("--init-img").arg(file);
    }
    if v.files.iter().any(|b| b.role == "highNoise") {
        cmd.args(["--high-noise-steps", "8"]);
    }
    let prompt = if f.recipe.prompt_mode == "lingbot_json" {
        json!({"caption":{"comprehensive_description":r.prompt}}).to_string()
    } else {
        r.prompt.clone()
    };
    if let Some(flow) = f.recipe.flow_shift {
        cmd.arg("--flow-shift").arg(format!("{flow:.1}"));
    }
    cmd.args([
        "--prompt",
        &prompt,
        "-W",
        &w.to_string(),
        "-H",
        &h.to_string(),
        "--video-frames",
        &frames.to_string(),
        "--fps",
        &fps.to_string(),
        "--sampling-method",
        "euler",
        "--vae-tiling",
        "--offload-to-cpu",
        "--backend",
        assignment,
    ])
    .args(options.cli_args())
    .arg("-o")
    .arg(&out)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd.spawn().map_err(|_| "video_runtime")?;
    event(app, &r.request_id, "generating", None);
    let stdout = child.stdout.take().ok_or("video_runtime")?;
    let stderr = child.stderr.take().ok_or("video_runtime")?;
    let (sender, mut receiver) = tokio::sync::mpsc::channel(64);
    let stdout_reader = tokio::spawn(crate::image_inference::local_sd::read_sd_output(
        stdout,
        sender.clone(),
    ));
    let stderr_reader = tokio::spawn(crate::image_inference::local_sd::read_sd_output(
        stderr, sender,
    ));
    let deadline = tokio::time::sleep(Duration::from_secs(1800));
    tokio::pin!(deadline);
    let mut progress = 0.;
    let mut failure = "video_generation_failed";
    let mut log_open = true;
    let result: Result<(), String> = loop {
        tokio::select! {biased;_=stop.notified()=>{let _=child.kill().await;break Err("video_cancelled".into())},_=&mut deadline=>{let _=child.kill().await;break Err("video_timeout".into())},line=receiver.recv(),if log_open=>{if let Some(l)=line{let lower=l.to_ascii_lowercase();if lower.contains("out of memory")||lower.contains("failed to alloc"){failure="video_memory";}else if lower.contains("failed to load")||lower.contains("unsupported model"){failure="video_model_incompatible";}
        if let Some(p)=step_percent(&l){if p>=progress{progress=p;event(app,&r.request_id,"generating",Some(p))}}}else{log_open=false}},status=child.wait()=>{break if status.is_ok_and(|s|s.success()){Ok(())}else{Err(failure.into())}}}
    };
    stdout_reader.abort();
    stderr_reader.abort();
    result?;
    event(app, &r.request_id, "saving", None);
    Ok((media::read_bounded(&out)?, identity))
}
fn api_body(r: &Request) -> Result<Value, String> {
    if !r.approved_cloud
        || !matches!(r.resolution.as_str(), "360p" | "720p" | "1080p")
        || !matches!(r.aspect.as_str(), "16:9" | "9:16")
        || !r.duration.is_some_and(|n| (3..=15).contains(&n))
        || r.seed.is_some()
        || r.steps.is_some()
        || r.guidance.is_some()
        || r.threads.is_some()
        || r.quality.is_some()
        || r.frames.is_some()
        || r.fps.is_some()
    {
        return Err("video_cloud_approval_or_settings".into());
    }
    let input = if let Some(image) = &r.reference_image {
        let (mime, bytes) = image_input(image)?;
        json!([{"type":"text","text":r.prompt},{"type":"image","mime_type":mime,"data":STANDARD.encode(bytes)}])
    } else {
        json!(r.prompt)
    };
    Ok(
        json!({"model":"gemini-omni-1.2-flash","input":input,"background":true,"response_format":{"type":"video","resolution":r.resolution,"aspect_ratio":r.aspect,"duration":format!("{}s",r.duration.unwrap())}}),
    )
}
fn parse_api(v: &Value) -> Result<Vec<u8>, String> {
    let mut outputs = v["steps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|s| s["type"] == "model_output")
        .flat_map(|s| s["content"].as_array().into_iter().flatten())
        .filter(|s| s["type"] == "video");
    let item = outputs.next().ok_or("video_empty_response")?;
    if outputs.next().is_some() || item["mime_type"] != "video/mp4" {
        return Err("video_invalid_response".into());
    }
    let data = item["data"].as_str().ok_or("video_invalid_response")?;
    if data.len() > media::MAX_BYTES * 4 / 3 + 4 {
        return Err("video_size".into());
    }
    STANDARD
        .decode(data)
        .map_err(|_| "video_invalid_response".into())
}
async fn response(mut res: reqwest::Response) -> Result<Value, String> {
    if !res.status().is_success() {
        return Err(format!("video_provider_http_{}", res.status().as_u16()));
    }
    let mut bytes = vec![];
    while let Some(chunk) = res.chunk().await.map_err(|_| "video_network")? {
        if bytes.len() + chunk.len() > media::MAX_BYTES * 4 / 3 + 1024 * 1024 {
            return Err("video_size".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "video_invalid_response".into())
}
async fn cancel_remote(client: &reqwest::Client, url: &str, key: &str) {
    let _ = tokio::time::timeout(
        Duration::from_secs(8),
        client
            .post(format!("{url}/cancel"))
            .header("x-goog-api-key", key)
            .header("Api-Revision", "2026-05-20")
            .send(),
    )
    .await;
}
// Only production cloud() supplies a real official endpoint. Tests use localhost with a synthetic key.
// Keep the provider contract and local test injection explicit instead of hiding credentials or cancellation in global state.
#[allow(clippy::too_many_arguments)]
async fn cloud_exchange(
    client: &reqwest::Client,
    endpoint: &str,
    key: &str,
    body: Value,
    stop: &Notify,
    poll: Duration,
    timeout: Duration,
    mut waiting: impl FnMut(),
    mut journal: Option<(&Path, &mut journal::Job)>,
) -> Result<Vec<u8>, String> {
    tokio::select! {biased;_=stop.notified()=>return Err("video_cancelled".into()),_=std::future::ready(())=>{}};
    let create = async {
        response(
            client
                .post(endpoint)
                .header("x-goog-api-key", key)
                .header("Api-Revision", "2026-05-20")
                .json(&body)
                .send()
                .await
                .map_err(|_| "video_network")?,
        )
        .await
    };
    tokio::pin!(create);
    let previous = journal.as_ref().and_then(|(_, j)| j.receipt.clone());
    let (mut v, early_cancel) = if let Some((id, url)) = previous {
        if !segment(&id) || url != format!("{endpoint}/{id}") {
            return Err("video_provider_url".into());
        }
        (
            response(
                client
                    .get(&url)
                    .header("x-goog-api-key", key)
                    .header("Api-Revision", "2026-05-20")
                    .send()
                    .await
                    .map_err(|_| "video_network")?,
            )
            .await?,
            false,
        )
    } else {
        tokio::select! {biased;_=stop.notified()=>(create.await?,true),x=&mut create=>(x?,false)}
    };
    let id = v["id"]
        .as_str()
        .filter(|s| segment(s))
        .ok_or("video_invalid_response")?
        .to_string();
    let url = format!("{endpoint}/{id}");
    if let Some((root, j)) = journal.as_mut() {
        if let Some((old, old_url)) = &j.receipt {
            if old != &id || old_url != &url {
                return Err("video_provider_job".into());
            }
        } else {
            j.accepted(root, id.clone(), url.clone())?;
        }
    }
    if early_cancel {
        if !journal.as_ref().is_some_and(|(root, j)| {
            journal::Job::load(root, &j.id).is_ok_and(|saved| saved.status == "suspended")
        }) {
            cancel_remote(client, &url, key).await;
        }
        return Err("video_cancelled".into());
    }
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        match v["status"].as_str() {
            Some("completed") => return parse_api(&v),
            Some("in_progress" | "pending" | "queued") => {}
            Some("cancelled") => {
                if let Some((root, j)) = journal.as_mut() {
                    j.mark(root, "cancelled")?;
                }
                return Err("video_cancelled".into());
            }
            Some("failed") => {
                if let Some((root, j)) = journal.as_mut() {
                    j.mark(root, "failed")?;
                }
                return Err("video_provider_failed".into());
            }
            _ => return Err("video_provider_failed".into()),
        }
        waiting();
        let next = tokio::select! {biased;_=stop.notified()=>{if !journal.as_ref().is_some_and(|(root,j)|journal::Job::load(root,&j.id).is_ok_and(|saved|saved.status=="suspended")){cancel_remote(client,&url,key).await;}return Err("video_cancelled".into())},_=tokio::time::sleep_until(deadline)=>None,x=async{tokio::time::sleep(poll).await;response(client.get(&url).header("x-goog-api-key",key).header("Api-Revision","2026-05-20").send().await.map_err(|_|"video_network")?).await}=>Some(x)};
        match next {
            Some(Ok(x)) => {
                if x["id"].as_str() != Some(id.as_str()) {
                    cancel_remote(client, &url, key).await;
                    return Err("video_invalid_response".into());
                }
                v = x
            }
            Some(Err(e)) => return Err(e),
            None => {
                return Err("video_provider_may_continue".into());
            }
        }
    }
}
async fn cloud(app: &tauri::AppHandle, r: &Request, stop: &Notify) -> Result<Vec<u8>, String> {
    let body = api_body(r)?;
    let key = crate::storage::audio_provider_credential(
        app,
        "google",
        GOOGLE_BASE,
        "gemini-omni-1.2-flash",
    )?;
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| "video_network")?;
    let root = crate::storage::root(app)?;
    let mut j = journal::Job::create(&root, r, &key, body.clone())?;
    cloud_exchange(
        &client,
        GOOGLE_ENDPOINT,
        &key,
        body,
        stop,
        Duration::from_secs(5),
        Duration::from_secs(900),
        || event(app, &r.request_id, "provider", None),
        Some((&root, &mut j)),
    )
    .await
}

#[tauri::command]
pub async fn generate_video(
    app: tauri::AppHandle,
    request: Request,
) -> Result<media::Record, String> {
    if !segment(&request.chat_id)
        || request.prompt.trim().is_empty()
        || request.prompt.len() > 16000
    {
        return Err("video_request".into());
    }
    let (_guard, stop) = begin(&request.request_id)?;
    let started = std::time::Instant::now();
    let mut settings = json!({"resolution":request.resolution,"aspect":request.aspect,"frames":request.frames,"fps":request.fps,"duration":request.duration,"seed":request.seed,"quality":request.quality});
    if let Some((f, v)) = package(&request.model) {
        let o = local_options(&request, f, v)?;
        settings["steps"] = json!(o.steps);
        settings["guidance"] = json!(o.guidance);
        settings["threads"] = json!(o.threads);
        settings["seed"] = json!(o.seed);
    }

    let (bytes, identity, confirmed_cost_usd) = if request.model == GOOGLE_MODEL {
        (
            cloud(&app, &request, &stop).await?,
            GOOGLE_MODEL.to_string(),
            None,
        )
    } else if request.model.starts_with("api:openrouter:") {
        let (bytes, cost) = openrouter::generate(&app, &request, &stop).await?;
        (bytes, request.model.clone(), cost)
    } else {
        let (bytes, identity) = local(&app, &request, &stop).await?;
        (bytes, identity, None)
    };
    if request.model.starts_with("api:") {
        journal::Job::load(&crate::storage::root(&app)?, &request.request_id)?
            .scope_exists(&crate::storage::root(&app)?)?;
    }
    let record = media::save(
        &app,
        &request.chat_id,
        &request.model,
        &request.prompt,
        &bytes,
        started.elapsed().as_millis() as u64,
        identity,
        settings,
        confirmed_cost_usd,
        request
            .model
            .starts_with("api:")
            .then_some(request.request_id.as_str()),
    )?;
    if request.model.starts_with("api:") {
        let root = crate::storage::root(&app)?;
        journal::Job::load(&root, &request.request_id)?.mark(&root, "completed")?;
    }
    event(&app, &request.request_id, "completed", Some(100.));
    Ok(record)
}

#[tauri::command]
pub fn list_cloud_video_jobs(app: tauri::AppHandle) -> Result<Vec<Value>, String> {
    journal::public_jobs(&crate::storage::root(&app)?)
}
#[tauri::command]
pub async fn resume_cloud_video_job(
    app: tauri::AppHandle,
    request_id: String,
    chat_id: String,
    message_id: String,
    automatic: bool,
) -> Result<media::Record, String> {
    let root = crate::storage::root(&app)?;
    let mut j = journal::Job::load(&root, &request_id)?;
    if j.chat_id != chat_id || j.message_id != message_id {
        return Err("video_scope".into());
    }
    j.scope_exists(&root)?;
    if automatic && j.receipt.is_none() && j.status != "completed" {
        return Err("video_job_confirmation_required".into());
    }
    if automatic && j.status == "paused" {
        return Err("video_job_paused".into());
    }
    let (_guard, stop) = begin(&request_id)?;
    // A crash after artifact publication is reconciled without another provider request.
    if let Some(record) = media::list(&app, Some(&chat_id))?
        .into_iter()
        .find(|r| r.id == format!("video-job-{request_id}") && r.model == j.model)
    {
        j.mark(&root, "completed")?;
        return Ok(record);
    }
    if matches!(j.status.as_str(), "completed" | "failed" | "cancelled") {
        return Err("video_job_terminal".into());
    }
    let result = if j.model == GOOGLE_MODEL {
        if j.receipt.is_none() {
            j.mark(&root, "unknown")?;
            return Err("video_job_outcome_unknown".into());
        }
        let key = crate::storage::audio_provider_credential(
            &app,
            "google",
            GOOGLE_BASE,
            "gemini-omni-1.2-flash",
        )?;
        j.authorize(&key)?;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(90))
            .build()
            .map_err(|_| "video_network")?;
        cloud_exchange(
            &client,
            GOOGLE_ENDPOINT,
            &key,
            Value::Null,
            &stop,
            Duration::from_secs(5),
            Duration::from_secs(900),
            || event(&app, &request_id, "provider", None),
            Some((&root, &mut j)),
        )
        .await
        .map(|bytes| (bytes, None))
    } else if j.model.starts_with("api:openrouter:") {
        openrouter::resume(&app, &root, &mut j, &stop).await
    } else {
        return Err("video_model_unknown".into());
    };
    let (bytes, cost) = result?;
    j.scope_exists(&root)?;
    let record = media::save(
        &app,
        &chat_id,
        &j.model,
        &j.prompt,
        &bytes,
        journal::now().saturating_sub(j.created),
        j.model.clone(),
        j.settings.clone(),
        cost,
        Some(&request_id),
    )?;
    j.mark(&root, "completed")?;
    event(&app, &request_id, "completed", Some(100.));
    Ok(record)
}

#[tauri::command]
pub fn list_stored_video(
    app: tauri::AppHandle,
    chat_id: Option<String>,
) -> Result<Vec<media::Record>, String> {
    media::list(&app, chat_id.as_deref())
}
#[tauri::command]
pub fn read_generated_video(app: tauri::AppHandle, path: String) -> Result<String, String> {
    media::read(&app, &path)
}
#[tauri::command]
pub fn export_stored_video_download(app: tauri::AppHandle, path: String) -> Result<String, String> {
    media::export(&app, &path)
}
#[tauri::command]
pub fn reveal_stored_video(
    app: tauri::AppHandle,
    owner_chat_id: String,
    record_id: String,
    viewing_chat_id: Option<String>,
) -> Result<(), String> {
    media::reveal(&app, &owner_chat_id, &record_id, viewing_chat_id.as_deref())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn video_actual_cli_settings_and_cloud_gating() {
        let (root, mut r) =
            journal::tests::fixture("tuning-param-check", "video-gen:wan21-13-q4_k_m");
        r.duration = None;
        let (f, v) = package(&r.model).unwrap();
        let defaults = local_options(&r, f, v).unwrap();
        assert_eq!(defaults.steps, 20);
        assert_eq!(defaults.seed, 42);
        assert_eq!(defaults.guidance, default_guidance(f, v));
        r.steps = Some(12);
        r.guidance = Some(4.5);
        r.seed = Some(123);
        r.threads = Some(1);
        let options = local_options(&r, f, v).unwrap();
        assert_eq!(
            options.cli_args(),
            [
                "--steps",
                "12",
                "--cfg-scale",
                "4.5",
                "--seed",
                "123",
                "--threads",
                "1"
            ]
        );
        r.seed = Some(-1);
        assert!(local_options(&r, f, v).is_ok());
        r.steps = Some(61);
        assert!(local_options(&r, f, v).is_err());
        r.steps = Some(20);
        r.threads = Some(thread_limit() + 1);
        assert!(local_options(&r, f, v).is_err());
        r.threads = Some(1);
        r.guidance = Some(f64::NAN);
        assert!(local_options(&r, f, v).is_err());
        r.guidance = None;
        r.threads = None;
        r.steps = None;
        r.seed = Some(123);
        r.model = GOOGLE_MODEL.into();
        r.duration = Some(3);
        r.resolution = "720p".into();
        r.aspect = "16:9".into();
        assert!(api_body(&r).is_err());
        r.seed = None;
        assert!(api_body(&r).is_ok());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn catalog_pins_complete() {
        assert!(CATALOG.len() >= 7);
        for f in CATALOG.iter() {
            for v in &f.variants {
                assert!(recipe_compatible(f, v));
                assert_eq!(v.bytes, v.files.iter().map(|b| b.bytes).sum::<u64>());
                assert!(v
                    .files
                    .iter()
                    .all(|b| b.sha.len() == 64 && b.revision.len() == 40));
                assert!(v.files.iter().any(|b| b.role == "vae"));
                assert!(v.files.iter().any(|b| b.role == "t5" || b.role == "llm"));
            }
        }
        assert_eq!(
            package("video-gen:wan21-13-q4_k_m").unwrap().1.bytes,
            4942991958
        );
    }
    async fn fixture(replies: Vec<Value>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/interactions", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let mut seen = vec![];
            for reply in replies {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut raw = vec![];
                let mut b = [0u8; 4096];
                loop {
                    let count = stream.read(&mut b).await.unwrap();
                    if count == 0 {
                        break;
                    }
                    raw.extend_from_slice(&b[..count]);
                    if let Some(end) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        let head = String::from_utf8_lossy(&raw[..end]);
                        let length = head
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|x| x.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        if raw.len() >= end + 4 + length {
                            break;
                        }
                    }
                }
                let request = String::from_utf8_lossy(&raw);
                assert!(request
                    .to_ascii_lowercase()
                    .contains("x-goog-api-key: fake-test-only"));
                seen.push(request.lines().next().unwrap().into());
                let body = reply.to_string();
                let response=format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body);
                stream.write_all(response.as_bytes()).await.unwrap();
            }
            seen
        });
        (url, server)
    }
    #[tokio::test]
    async fn google_async_fixture_poll_and_cancel() {
        let completed = json!({"id":"v1_test","status":"completed","steps":[{"type":"model_output","content":[{"type":"video","mime_type":"video/mp4","data":STANDARD.encode(b"fixture bytes")}]}]});
        let (url, server) = fixture(vec![
            json!({"id":"v1_test","status":"in_progress"}),
            completed,
        ])
        .await;
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let output = cloud_exchange(
            &client,
            &url,
            "fake-test-only",
            json!({"model":"gemini-omni-1.2-flash","background":true}),
            &Notify::new(),
            Duration::from_millis(1),
            Duration::from_secs(2),
            || {},
            None,
        )
        .await
        .unwrap();
        assert_eq!(output, b"fixture bytes");
        assert_eq!(
            server.await.unwrap(),
            vec![
                "POST /interactions HTTP/1.1",
                "GET /interactions/v1_test HTTP/1.1"
            ]
        );
        let (url, server) = fixture(vec![
            json!({"id":"v1_test","status":"in_progress"}),
            json!({"id":"v1_test","status":"cancelled"}),
        ])
        .await;
        let stop = Notify::new();
        let result = cloud_exchange(
            &client,
            &url,
            "fake-test-only",
            json!({"model":"gemini-omni-1.2-flash"}),
            &stop,
            Duration::from_secs(1),
            Duration::from_secs(2),
            || stop.notify_one(),
            None,
        )
        .await;
        assert!(result.is_err());
        assert_eq!(
            server.await.unwrap(),
            vec![
                "POST /interactions HTTP/1.1",
                "POST /interactions/v1_test/cancel HTTP/1.1"
            ]
        );
    }

    #[tokio::test]
    async fn google_known_receipt_restarts_with_get_not_post() {
        let (root, r) = journal::tests::fixture("google-resume", GOOGLE_MODEL);
        let done = json!({"id":"known","status":"completed","steps":[{"type":"model_output","content":[{"type":"video","mime_type":"video/mp4","data":STANDARD.encode(b"fixture")}]}]});
        let (url, server) = fixture(vec![done]).await;
        let mut j = journal::Job::create(
            &root,
            &r,
            "fake-test-only",
            json!({"model":"gemini-omni-1.2-flash"}),
        )
        .unwrap();
        j.accepted(&root, "known".into(), format!("{url}/known"))
            .unwrap();
        drop(j);
        let mut j = journal::Job::load(&root, "google-resume").unwrap();
        let c = reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();
        let bytes = cloud_exchange(
            &c,
            &url,
            "fake-test-only",
            Value::Null,
            &Notify::new(),
            Duration::from_millis(1),
            Duration::from_secs(2),
            || {},
            Some((&root, &mut j)),
        )
        .await
        .unwrap();
        assert_eq!(bytes, b"fixture");
        assert_eq!(
            server.await.unwrap(),
            vec!["GET /interactions/known HTTP/1.1"]
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn rejects_bad_api() {
        assert!(parse_api(&json!({"steps":[{"type":"model_output","content":[{"type":"video","mime_type":"video/mp4","uri":"https://example.org/out"}]}]})).is_err());
        assert!(parse_api(&json!({"steps":[]})).is_err());
        assert_eq!(
            step_percent("[====================] 3/20 1.3it/s"),
            Some(15.0)
        );
    }
}
