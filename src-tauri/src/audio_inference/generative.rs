//! Optional local text-to-music and sound effects. The native runner and model
//! package specification are pinned. Weight inspection never downloads weights.
use super::{begin_job, AudioRequest, Guard, JOBS};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
    time::Duration,
};
use tauri::Emitter;
use tokio::sync::Notify;
const VERSION: &str = "v0.9.9";
const CPU_ARCHIVE: &str = "audio-v0.9.9-bin-windows-x64-cpu-portable.zip";
const CPU_BYTES: u64 = 42075187;
const CPU_SHA: &str = "ff5bd6f59d5ab11b765f0b1253df74da63b4edf153845d68064ddfa2decc410f";
// User explicitly approved optional in-app downloads larger than 500 MB ONLY
// after affirmative, exact-size/license confirmation. The current PC's test cap
// is separate: automated tests never download these large model files.
const LARGE_MODEL_BYTES: u64 = 500_000_000;
const DOWNLOAD_LIMIT: u64 = 32 * 1024 * 1024 * 1024;
const SPECS: &[(&str, &str)] = &[
    ("stable_audio", include_str!("stable_audio_spec.json")),
    ("ace_step", include_str!("ace_step_spec.json")),
    (
        "moss_soundeffect",
        include_str!("moss_soundeffect_spec.json"),
    ),
    ("heartmula", include_str!("heartmula_spec.json")),
    (
        "magenta_realtime_3",
        include_str!("magenta_realtime_3_spec.json"),
    ),
    (
        "magenta_realtime_2",
        include_str!("magenta_realtime_2_spec.json"),
    ),
];
static RUNTIME_MANIFEST: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("audiocpp_runtime_manifest.json"))
        .expect("verified runtime manifest")
});
fn verify_runtime_tree(dir: &Path, hashes: bool) -> Result<(), String> {
    for record in RUNTIME_MANIFEST["files"]
        .as_array()
        .ok_or("audio_runtime_integrity")?
    {
        let rel = record["file"].as_str().ok_or("audio_runtime_integrity")?;
        let path = dir.join(rel);
        if super::is_reparse(&path)
            || path.parent().is_some_and(super::is_reparse)
            || !fs::metadata(&path)
                .is_ok_and(|m| m.is_file() && Some(m.len()) == record["bytes"].as_u64())
        {
            return Err("audio_runtime_integrity".into());
        }
        if hashes
            && crate::runtime_install::sha256(&path)? != record["sha256"].as_str().unwrap_or("")
        {
            return Err("audio_runtime_integrity".into());
        }
    }
    // Prevent search-order injection via additional unverified DLLs.
    for entry in fs::read_dir(dir)
        .map_err(|_| "audio_runtime_integrity")?
        .flatten()
    {
        let p = entry.path();
        if p.extension().is_some_and(|v| v.eq_ignore_ascii_case("dll"))
            && !RUNTIME_MANIFEST["files"]
                .as_array()
                .unwrap()
                .iter()
                .any(|v| v["file"].as_str().is_some_and(|s| entry.file_name() == s))
        {
            return Err("audio_runtime_integrity".into());
        }
    }
    Ok(())
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    id: String,
    display_name: String,
    kind: String,
    files: Vec<String>,
    // Legacy receipts are normalized to the current pinned package specification.
    #[serde(default)]
    family: String,
    #[serde(default)]
    repo: String,
    #[serde(default)]
    experimental: bool,
    #[serde(default)]
    license_url: String,
    #[serde(default)]
    license: String,
    #[serde(default)]
    attribution: String,
}
fn packages() -> Vec<Package> {
    SPECS.iter().flat_map(|(family,raw)| {
    let spec:Value=serde_json::from_str(raw).expect("pinned upstream audio spec");
    let fallback=spec["package_defaults"]["download"]["repo"].as_str().unwrap_or("");
    let experimental=spec["status"]!="supported";
    spec["packages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| v["format"] == "gguf")
        .filter_map(|v| {
            let id = v["id"].as_str()?;
            let files = v["files"]
                .as_array()?
                .iter()
                .map(|f| f.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()?;
            if files.len() != 1 || !files[0].ends_with(".gguf") {
                return None;
            }
            let repo=v["download"]["repo"].as_str().unwrap_or(fallback);
            if !matches!(repo,"audio-cpp/audio.cpp-gguf"|"CaptainArni/audio.cpp-gguf"|"audio-cpp/Magenta-RealTime-3-GGUF"|"audio-cpp/Magenta-RealTime-2-GGUF") || v["download"]["gated"]==true {return None;}
            let (license,license_url,attribution)=match *family {
                "stable_audio" => {
                    let variant=if id.contains("_small_sfx_"){"small-sfx"}else if id.contains("_small_music_"){"small-music"}else{"medium"};
                    ("Stability AI Community License",format!("https://huggingface.co/stabilityai/stable-audio-3-{variant}/blob/main/LICENSE"),"Powered by Stability AI")
                },
                "ace_step"=>("MIT","https://huggingface.co/ACE-Music/Ace-Step1.5".into(),"ACE-Step"),
                "moss_soundeffect"=>("Apache-2.0","https://huggingface.co/OpenMOSS-Team/MOSS-SoundEffect-v2.0".into(),"OpenMOSS"),
                "heartmula"=>("Apache-2.0","https://huggingface.co/HeartMuLa/HeartMuLa-oss-3B".into(),"HeartMuLa"),
                "magenta_realtime_3"=>("CC BY 4.0","https://huggingface.co/google/magenta-realtime-3".into(),"Google Magenta RealTime 3"),
                "magenta_realtime_2"=>("CC BY 4.0","https://huggingface.co/google/magenta-realtime-2".into(),"Google Magenta RealTime 2"),

                _=>return None
            };
            Some(Package {
                id: id.into(),
                display_name: v["display_name"].as_str()?.into(),
                kind: if *family=="moss_soundeffect" || id.contains("_sfx_"){"sound"}else{"music"}.into(),
                files,
                family:(*family).into(),
                repo:repo.into(),
                experimental,
                license:license.into(),
                license_url,
                attribution:attribution.into(),
            })
        })
        .collect::<Vec<_>>()}).collect()
}
fn model_filename(p: &Package) -> &str {
    // Keep stable-audio's earlier on-disk name; other runtimes may infer their
    // variant from the exact official file name (e.g. ACE-Step Base/Turbo).
    if p.family == "stable_audio" {
        "model.gguf"
    } else {
        p.files[0].rsplit('/').next().unwrap()
    }
}
fn max_duration(p: &Package) -> u32 {
    if p.family == "moss_soundeffect" {
        30
    } else {
        120
    }
}
fn default_duration(p: &Package) -> f64 {
    if p.kind == "sound" {
        8.
    } else if p.family.starts_with("magenta_") {
        10.
    } else {
        30.
    }
}
fn package(id: &str) -> Result<Package, String> {
    packages()
        .into_iter()
        .find(|p| p.id == id)
        .ok_or("audio_model".into())
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    package: Package,
    revision: String,
    file: String,
    bytes: u64,
    sha256: String,
    license_url: String,
    source_url: String,
    can_download: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    preview: Preview,
    id: String,
}
fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let p = crate::storage::root(app)?.join("generative-audio");
    fs::create_dir_all(&p).map_err(|e| e.to_string())?;
    if super::is_reparse(&p) {
        return Err("audio_path_redirected".into());
    }
    Ok(p)
}
fn model_dir(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    let tail = id
        .strip_prefix("audio-gen:")
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("audio_model")?;
    let d = root(app)?.join("models").join(tail);
    for p in [d.parent().unwrap(), d.as_path()] {
        if super::is_reparse(p) {
            return Err("audio_path_redirected".into());
        }
    }
    Ok(d)
}
pub(crate) fn check_disk(path: &Path, needed: u64) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let mut available = 0u64;
        // SAFETY: NUL-terminated path lives through the synchronous call, and the
        // single output pointer references a live writable u64.
        unsafe {
            windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                windows::core::PCWSTR(wide.as_ptr()),
                Some(&mut available),
                None,
                None,
            )
        }
        .map_err(|_| "audio_disk_space")?;
        if available < needed.saturating_add(256 * 1024 * 1024) {
            return Err("audio_disk_space".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (path, needed);
        Err("audio_runtime_platform".into())
    }
}
fn read_receipt(app: &tauri::AppHandle, id: &str) -> Result<Receipt, String> {
    let d = model_dir(app, id)?;
    let p = d.join("receipt.json");
    if super::is_reparse(&p) || !fs::metadata(&p).is_ok_and(|m| m.is_file() && m.len() < 16000) {
        return Err("audio_model_missing".into());
    }
    let mut receipt: Receipt = serde_json::from_slice(&fs::read(p).map_err(|_| "audio_model")?)
        .map_err(|_| "audio_model")?;
    let spec = package(&receipt.preview.package.id)?;
    if receipt.id != id
        || id.strip_prefix("audio-gen:") != Some(receipt.preview.sha256.as_str())
        || receipt.preview.file != spec.files[0]
        || receipt.preview.package.kind != spec.kind
    {
        return Err("audio_model_integrity".into());
    }
    receipt.preview.package = spec;
    Ok(receipt)
}
fn weight_present(app: &tauri::AppHandle, id: &str, receipt: &Receipt) -> Result<(), String> {
    let file = model_dir(app, id)?.join(model_filename(&receipt.preview.package));
    if super::is_reparse(&file)
        || !fs::metadata(file).is_ok_and(|m| m.is_file() && m.len() == receipt.preview.bytes)
    {
        return Err("audio_model_missing".into());
    }
    Ok(())
}
fn runtime_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(root(app)?.join("runtime").join(VERSION))
}
fn executable(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let d = runtime_dir(app)?;
    let receipt = d.join("verified.json");
    let exe = d.join("audiocpp_cli.exe");
    if super::is_reparse(&d)
        || super::is_reparse(d.parent().unwrap())
        || super::is_reparse(&receipt)
        || super::is_reparse(&exe)
    {
        return Err("audio_path_redirected".into());
    }
    let value: Value =
        serde_json::from_slice(&fs::read(receipt).map_err(|_| "audio_runtime_missing")?)
            .map_err(|_| "audio_runtime_missing")?;
    if value["archiveSha256"] != CPU_SHA || !exe.is_file() {
        return Err("audio_runtime_missing".into());
    }
    verify_runtime_tree(&d, false)?;
    Ok(exe)
}
#[tauri::command]
pub fn generative_audio_catalog(app: tauri::AppHandle) -> Value {
    json!({"packages":packages(),"runtimeReady":executable(&app).is_ok(),"runtimeBytes":CPU_BYTES,"runtimeVersion":VERSION,"exportFormats":super::conversion::formats()})
}
#[tauri::command]
pub async fn preview_generative_audio_model(package_id: String) -> Result<Preview, String> {
    let package = package(&package_id)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(40))
        .build()
        .map_err(|_| "audio_network")?;
    let mut response = client
        .get(format!(
            "https://huggingface.co/api/models/{}?blobs=true",
            package.repo
        ))
        .send()
        .await
        .map_err(|_| "audio_network")?
        .error_for_status()
        .map_err(|_| "audio_network")?;
    let mut data = Vec::new();
    while let Some(c) = response.chunk().await.map_err(|_| "audio_network")? {
        if data.len() + c.len() > 8_000_000 {
            return Err("audio_metadata_size".into());
        }
        data.extend_from_slice(&c);
    }
    let v: Value = serde_json::from_slice(&data).map_err(|_| "audio_metadata")?;
    resolve_preview(package, &v)
}
fn resolve_preview(package: Package, v: &Value) -> Result<Preview, String> {
    if v["gated"] != false
        || v["private"] != false
        || !v["id"]
            .as_str()
            .is_some_and(|id| id.eq_ignore_ascii_case(&package.repo))
    {
        return Err("audio_access_required".into());
    }
    let revision: String = v["sha"]
        .as_str()
        .filter(|s| s.len() == 40 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("audio_revision")?
        .into();
    let file = package.files[0].clone();
    let entry = v["siblings"]
        .as_array()
        .and_then(|a| a.iter().find(|r| r["rfilename"] == file))
        .ok_or("audio_companion_required")?;
    let bytes = entry["lfs"]["size"]
        .as_u64()
        .filter(|v| *v > 0)
        .ok_or("audio_model_size")?;
    let sha256 = entry["lfs"]["sha256"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("audio_metadata")?
        .into();
    let source_url = format!(
        "https://huggingface.co/{}/blob/{revision}/{file}",
        package.repo
    );
    let license_url = package.license_url.clone();
    Ok(Preview {
        package,
        revision,
        file,
        bytes,
        sha256,
        license_url,
        source_url,
        can_download: bytes <= DOWNLOAD_LIMIT,
    })
}
fn begin(id: &str) -> Result<(Arc<Notify>, Guard), String> {
    begin_job(id, id, 1)
}
fn progress(app: &tauri::AppHandle, id: &str, stage: &str, received: u64, total: u64) {
    let _ = app.emit(
        "audio-download-progress",
        json!({"requestId":id,"stage":stage,"received":received,"total":total}),
    );
}
#[tauri::command]
pub async fn install_generative_audio_runtime(
    app: tauri::AppHandle,
    request_id: String,
) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("audio_runtime_platform".into());
    }
    if executable(&app).is_ok() {
        return Ok(());
    }
    let (stop, _guard) = begin(&request_id)?;
    let dest = runtime_dir(&app)?;
    let parent = dest.parent().ok_or("audio_runtime")?;
    if super::is_reparse(parent) || dest.exists() {
        return Err("audio_runtime_integrity".into());
    }
    let stage = crate::runtime_install::TempDir::new(parent, ".audio-runtime-")?;
    check_disk(parent, 200 * 1024 * 1024)?;
    let archive = stage.path().join("runtime.zip");
    let url =
        format!("https://github.com/0xShug0/audio.cpp/releases/download/{VERSION}/{CPU_ARCHIVE}");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(1200))
        .build()
        .map_err(|_| "audio_network")?;
    crate::runtime_install::download_verified(
        &client,
        &url,
        &archive,
        CPU_BYTES,
        CPU_SHA,
        &stop,
        |n| progress(&app, &request_id, "runtime", n, CPU_BYTES),
    )
    .await?;
    install_runtime_archive(&archive, stage.path(), &dest, &stop).await
}
async fn install_runtime_archive(
    archive: &Path,
    stage_path: &Path,
    dest: &Path,
    stop: &Notify,
) -> Result<(), String> {
    crate::runtime_install::verify_download(archive, CPU_BYTES, CPU_SHA)?;
    let unpack = stage_path.join("unpack");
    let a = archive.to_path_buf();
    let u = unpack.clone();
    tokio::task::spawn_blocking(move || crate::runtime_install::extract_zip(&a, &u, false))
        .await
        .map_err(|_| "audio_runtime")??;
    // Retain only CLI, runtime DLLs, pinned model spec and notices. No server or
    // Python tools are installed or run by the application.
    let slim = stage_path.join("slim");
    fs::create_dir(&slim).map_err(|_| "audio_storage")?;
    fs::create_dir(slim.join("model_specs")).map_err(|_| "audio_storage")?;
    for entry in fs::read_dir(&unpack)
        .map_err(|_| "audio_runtime")?
        .flatten()
    {
        let p = entry.path();
        let name = entry.file_name();
        if p.is_file()
            && (name == "audiocpp_cli.exe"
                || name == "LICENSE"
                || p.extension().is_some_and(|e| e == "dll"))
        {
            fs::copy(&p, slim.join(name)).map_err(|_| "audio_runtime")?;
        }
    }
    fs::copy(
        unpack.join("model_specs/stable_audio.json"),
        slim.join("model_specs/stable_audio.json"),
    )
    .map_err(|_| "audio_runtime")?;
    if !slim.join("audiocpp_cli.exe").is_file() {
        return Err("audio_runtime_missing".into());
    }
    verify_runtime_tree(&slim, true)?;
    tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),_=std::future::ready(())=>{}}
    fs::write(
        slim.join("verified.json"),
        serde_json::to_vec(&json!({"archiveSha256":CPU_SHA,"version":VERSION})).unwrap(),
    )
    .map_err(|_| "audio_runtime")?;
    fs::rename(slim, dest).map_err(|_| "audio_runtime")?;
    Ok(())
}
fn check_header(path: &Path) -> Result<(), String> {
    let mut f = fs::File::open(path).map_err(|_| "audio_model_missing")?;
    let mut b = [0; 8];
    f.read_exact(&mut b).map_err(|_| "audio_model")?;
    if &b[..4] != b"GGUF" || !matches!(u32::from_le_bytes(b[4..].try_into().unwrap()), 2 | 3) {
        return Err("audio_model".into());
    }
    Ok(())
}
fn require_large_download_consent(
    bytes: u64,
    from_file: bool,
    approved: Option<bool>,
) -> Result<(), String> {
    if !from_file && bytes > LARGE_MODEL_BYTES && approved != Some(true) {
        return Err("audio_large_download_required".into());
    }
    Ok(())
}
#[tauri::command]
// Keep the explicit IPC consent, revision and byte-bound fields separate.
#[allow(clippy::too_many_arguments)]
pub async fn install_generative_audio_model(
    app: tauri::AppHandle,
    package_id: String,
    revision: String,
    license_accepted: bool,
    large_download_approved: Option<bool>,
    approved_bytes: u64,
    request_id: String,
    local_path: Option<String>,
) -> Result<String, String> {
    if package(&package_id)?.family == "stable_audio" && !license_accepted {
        return Err("audio_license_required".into());
    }
    let (stop, _guard) = begin(&request_id)?;
    let preview = tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),v=preview_generative_audio_model(package_id)=>v?};
    if preview.revision != revision || approved_bytes != preview.bytes {
        return Err("audio_metadata_changed".into());
    }
    require_large_download_consent(preview.bytes, local_path.is_some(), large_download_approved)?;
    let id = format!("audio-gen:{}", preview.sha256);
    let dest = model_dir(&app, &id)?;
    if let Ok(receipt) = read_receipt(&app, &id) {
        if weight_present(&app, &id, &receipt).is_ok() {
            return Ok(id);
        }
        // An existing damaged installation can be explicitly removed in Audio Models.
        return Err("audio_model_repair_required".into());
    }
    if dest.exists() {
        return Err("audio_model_integrity".into());
    }
    let parent = dest.parent().ok_or("audio_path")?;
    fs::create_dir_all(parent).map_err(|_| "audio_storage")?;
    let stage = crate::runtime_install::TempDir::new(parent, ".audio-weight-")?;
    let target = stage.path().join(model_filename(&preview.package));
    if let Some(source) = local_path {
        let source = PathBuf::from(source);
        if super::is_reparse(&source)
            || !fs::metadata(&source).is_ok_and(|m| m.is_file() && m.len() == preview.bytes)
        {
            return Err("audio_model_size".into());
        }
        check_disk(parent, preview.bytes)?;
        let mut input = tokio::fs::File::open(source)
            .await
            .map_err(|_| "audio_storage")?;
        let mut output = tokio::fs::File::create(&target)
            .await
            .map_err(|_| "audio_storage")?;
        tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),copied=tokio::io::copy(&mut input,&mut output)=>if copied.map_err(|_|"audio_storage")?!=preview.bytes{return Err("audio_model_size".into());}}
        drop(output);
        if super::hash_cancellable(&target, &stop).await? != preview.sha256 {
            return Err("audio_model_integrity".into());
        }
    } else {
        if preview.bytes > DOWNLOAD_LIMIT {
            return Err("audio_download_limit".into());
        }
        let pending = parent.join(format!("pending-{}", preview.sha256));
        if super::is_reparse(&pending) {
            return Err("audio_path_redirected".into());
        }
        fs::create_dir_all(&pending).map_err(|_| "audio_storage")?;
        let file = pending.join("model.gguf");
        let partial = pending.join("model.gguf.part");
        if super::is_reparse(&file) || super::is_reparse(&partial) {
            return Err("audio_path_redirected".into());
        }
        let existing = fs::metadata(&partial)
            .ok()
            .map_or(0, |m| m.len().min(preview.bytes));
        check_disk(&pending, preview.bytes.saturating_sub(existing))?;
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(90))
            .timeout(Duration::from_secs(7200))
            .build()
            .map_err(|_| "audio_network")?;
        let url = reqwest::Url::parse(&format!(
            "https://huggingface.co/{}/resolve/{}/{}",
            preview.package.repo, preview.revision, preview.file
        ))
        .map_err(|_| "audio_model")?;
        if !file.is_file() {
            tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),r=crate::model_library::fetch_verified_audio_weight(&client,url,&file,preview.bytes,preview.sha256.clone(),|n|progress(&app,&request_id,"model",n,preview.bytes))=>r?};
        }
        if !fs::metadata(&file).is_ok_and(|m| m.len() == preview.bytes)
            || super::hash_cancellable(&file, &stop).await? != preview.sha256
        {
            return Err("audio_model_integrity".into());
        }
        check_header(&file)?;
        tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),_=std::future::ready(())=>{}}
        // A verified completed download must survive pause until atomic publishing.
        fs::rename(file, &target).map_err(|_| "audio_storage")?;
        let _ = fs::remove_dir(pending);
    }
    check_header(&target)?;
    // No cancellation point after moving a completed download from its resume folder.
    fs::write(
        stage.path().join("receipt.json"),
        serde_json::to_vec(&Receipt {
            id: id.clone(),
            preview,
        })
        .unwrap(),
    )
    .map_err(|_| "audio_storage")?;
    fs::rename(stage.path(), dest).map_err(|_| "audio_storage")?;
    let _ = app.emit("cosmocode-audio-models-changed", ());
    Ok(id)
}
pub fn list(app: &tauri::AppHandle) -> Vec<Value> {
    let Ok(r) = root(app) else { return vec![] };
    let dir = r.join("models");
    if super::is_reparse(&dir) {
        return vec![];
    }
    let Ok(rows) = fs::read_dir(dir) else {
        return vec![];
    };
    rows.flatten().take(100).filter_map(|v|{let id=format!("audio-gen:{}",v.file_name().to_string_lossy());let row=read_receipt(app,&id).ok()?;Some(json!({"name":id,"displayName":row.preview.package.display_name,"size":row.preview.bytes,"capabilities":["audio-generation"],"inputModalities":["text"],"outputModalities":["audio"],"readiness":if weight_present(app,&id,&row).is_err(){"missing-audio-model"}else if executable(app).is_ok(){"ready"}else{"missing-audio-runtime"},"audioKind":row.preview.package.kind,"license":row.preview.license_url}))}).collect()
}
pub fn capabilities(app: &tauri::AppHandle, id: &str) -> Value {
    match read_receipt(app, id) {
        Ok(r) => {
            let p = r.preview.package;
            json!({"generator":true,"kind":p.kind,"formats":super::conversion::formats(),"duration":true,"maxCount":4,"timingIdentity":format!("audio.cpp:{VERSION}:cpu:4:{}",r.preview.sha256),"progressKind":if p.family=="stable_audio"{"stages"}else{"indeterminate"},"maxDuration":max_duration(&p),"defaultDuration":default_duration(&p),"lyrics":p.family=="ace_step"||p.family=="heartmula","runtimeReady":executable(app).is_ok(),"source":"audio.cpp","attribution":p.attribution})
        }
        Err(_) => json!({"generator":false,"kind":"none"}),
    }
}
pub fn attribution(app: &tauri::AppHandle, id: &str) -> Option<String> {
    read_receipt(app, id)
        .ok()
        .map(|r| r.preview.package.attribution)
}
pub fn delete(app: &tauri::AppHandle, id: &str) -> Result<(), String> {
    let jobs = JOBS.lock().map_err(|_| "audio_busy")?;
    if !jobs.active.is_empty() {
        return Err("audio_busy".into());
    }
    let receipt = read_receipt(app, id)?;
    let model_file = model_filename(&receipt.preview.package);
    let dir = model_dir(app, id)?;
    delete_model_files(&dir, model_file)
}
fn delete_model_files(dir: &Path, model_file: &str) -> Result<(), String> {
    for e in fs::read_dir(dir).map_err(|_| "audio_model")? {
        let e = e.map_err(|_| "audio_model")?;
        if super::is_reparse(&e.path())
            || !e.file_type().is_ok_and(|v| v.is_file())
            || !e
                .file_name()
                .to_str()
                .is_some_and(|name| name == model_file || name == "receipt.json")
        {
            return Err("audio_model_changed".into());
        }
    }
    for file in [model_file, "receipt.json"] {
        let path = dir.join(file);
        if path.exists() {
            fs::remove_file(path).map_err(|_| "audio_model")?;
        }
    }
    fs::remove_dir(dir).map_err(|_| "audio_model")?;
    Ok(())
}
pub async fn generate(
    app: &tauri::AppHandle,
    request: &AudioRequest,
    stop: &Notify,
) -> Result<(Vec<u8>, Option<f64>), String> {
    let receipt = read_receipt(app, &request.model)?;
    weight_present(app, &request.model, &receipt)?;
    let cli = executable(app)?;
    let package = receipt.preview.package;
    let model = model_dir(app, &request.model)?.join(model_filename(&package));
    let duration = request.duration.unwrap_or(default_duration(&package));
    validate_options(&package, request, duration)?;
    let format = request.output_format.as_deref().unwrap_or("wav");
    if !super::conversion::formats().contains(&format) {
        return Err("audio_format".into());
    }
    let _lease = tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),r=crate::resource_scheduler::acquire_speech(app,&request.request_id,&request.model,receipt.preview.bytes as f64/1073741824.*2.+2.)=>r?};
    let _cpu = tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),r=crate::compute_budget::acquire(4)=>r?};
    let runtime = cli.parent().ok_or("audio_runtime")?.to_path_buf();
    tokio::task::spawn_blocking(move || verify_runtime_tree(&runtime, true))
        .await
        .map_err(|_| "audio_runtime_integrity")??;
    if super::hash_cancellable(&model, stop).await? != receipt.preview.sha256 {
        return Err("audio_model_integrity".into());
    }
    tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),_=std::future::ready(())=>{}}
    let stage = crate::runtime_install::TempDir::new(&root(app)?, ".audio-generate-")?;
    let output = stage.path().join("output.wav");
    let _ = app.emit(
        "audio-generation-progress",
        json!({"requestId":request.request_id,"jobToken":request.job_token,"stage":"generating"}),
    );
    let mut cmd = generation_command(&cli, &model, &package, request, duration, &output)?;
    let mut child = cmd.spawn().map_err(|_| "audio_runtime")?;
    let stdout = child.stdout.take().ok_or("audio_runtime")?;
    let progress = async {
        use tokio::io::AsyncBufReadExt;
        let mut lines = tokio::io::BufReader::new(stdout).lines();
        let mut last = 0;
        while let Some(line) = lines.next_line().await.map_err(|_| "audio_runtime")? {
            if let Some((phase, completed)) = runtime_progress(&package.family, &line) {
                if completed > last {
                    last = completed;
                    let _=app.emit("audio-generation-progress",json!({"requestId":request.request_id,"jobToken":request.job_token,"stage":phase,"completedStages":completed,"totalStages":4}));
                }
            }
        }
        child.wait().await.map_err(|_| "audio_runtime")
    };
    let result = tokio::select! {biased;_=stop.notified()=>Err("audio_cancelled"),_=tokio::time::sleep(Duration::from_secs(1800))=>Err("audio_timeout"),r=progress=>r};
    if result.is_err() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    if !result.map_err(str::to_owned)?.success() {
        return Err("audio_generation".into());
    }
    let _ = app.emit(
        "audio-generation-progress",
        json!({"requestId":request.request_id,"jobToken":request.job_token,"stage":"encoding"}),
    );
    let wav = super::conversion::read_bounded_audio(&output, super::library::MAX_BYTES)?;
    let actual_duration = super::library::wav_duration(&wav);
    drop(wav);
    Ok((
        super::conversion::convert_file(&output, format, stage.path(), stop).await?,
        actual_duration,
    ))
}
// Only milestones actually emitted by pinned audio.cpp v0.9.9. Stage percentage is NOT elapsed-time percentage.
fn runtime_progress(family: &str, line: &str) -> Option<(&'static str, u32)> {
    if family != "stable_audio" || !line.starts_with("[TIMING ts=") {
        return None;
    }
    let (_, tail) = line.split_once("] ")?;
    let (key, value) = tail.split_once(' ')?;
    if !value
        .trim()
        .parse::<f64>()
        .is_ok_and(|n| n.is_finite() && n >= 0.)
    {
        return None;
    }
    match key {
        "stable_audio.conditioner_ms" => Some(("conditioned", 1)),
        "stable_audio.rf_dit_ms" => Some(("synthesized", 2)),
        "stable_audio.same_decode_ms" => Some(("decoded", 3)),
        _ => None,
    }
}

fn validate_options(p: &Package, request: &AudioRequest, duration: f64) -> Result<(), String> {
    if request.prompt.contains('|')
        || request
            .lyrics
            .as_ref()
            .is_some_and(|s| s.len() > 12000 || s.contains('|'))
        || !(1.0..=max_duration(p) as f64).contains(&duration)
    {
        return Err("audio_request".into());
    }
    if request.lyrics.is_some() && !matches!(p.family.as_str(), "ace_step" | "heartmula") {
        return Err("audio_request".into());
    }
    Ok(())
}
fn generation_command(
    cli: &Path,
    model: &Path,
    package: &Package,
    request: &AudioRequest,
    duration: f64,
    output: &Path,
) -> Result<tokio::process::Command, String> {
    let raw = SPECS
        .iter()
        .find(|(f, _)| *f == package.family)
        .ok_or("audio_model")?
        .1;
    let spec_path = output
        .parent()
        .ok_or("audio_path")?
        .join(format!("{}.json", package.family));
    fs::write(&spec_path, raw).map_err(|_| "audio_storage")?;
    let mut cmd = tokio::process::Command::new(cli);
    cmd.current_dir(cli.parent().ok_or("audio_runtime")?)
        .args(["--task", "gen", "--family", &package.family, "--model"])
        .arg(model)
        .args([
            "--backend",
            "cpu",
            "--threads",
            "4",
            "--model-spec-override",
        ])
        .arg(&spec_path);
    if let Some(token) = request.job_token.as_deref() {
        use sha2::{Digest, Sha256};
        let digest = Sha256::digest(token.as_bytes());
        let seed = u32::from_le_bytes(digest[..4].try_into().expect("digest length")) & 0x7fff_ffff;
        cmd.arg("--seed").arg(seed.to_string());
    }
    match package.family.as_str() {
        "stable_audio" => {
            cmd.arg("--text")
                .arg(&request.prompt)
                .arg("--duration-seconds")
                .arg(duration.to_string())
                .args([
                    "--num-inference-steps",
                    "8",
                    "--session-option",
                    "stable_audio.mem_saver=true",
                ]);
        }
        "ace_step" => {
            cmd.arg("--text")
                .arg(&request.prompt)
                .arg("--duration-seconds")
                .arg(duration.to_string())
                .args(["--task-route", "text2music", "--lyrics"])
                .arg(request.lyrics.as_deref().unwrap_or(""));
        }
        "moss_soundeffect" | "magenta_realtime_3" | "magenta_realtime_2" => {
            cmd.arg("--text")
                .arg(&request.prompt)
                .arg("--request-option")
                .arg(format!("duration_sec={duration}"));
        }
        "heartmula" => {
            cmd.arg("--lyrics")
                .arg(request.lyrics.as_deref().unwrap_or(""))
                .arg("--request-option")
                .arg(format!("tags={}", request.prompt))
                .arg("--duration-seconds")
                .arg(duration.to_string());
        }
        _ => return Err("audio_model".into()),
    }
    cmd.args(["--log", "--load-progress", "1", "--metrics"])
        .arg("--out-format")
        .arg("pcm16")
        .arg("--out")
        .arg(output)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .env("OMP_NUM_THREADS", "4");
    #[cfg(windows)]
    cmd.creation_flags(0x08000000 | 0x00004000);
    Ok(cmd)
}

pub(super) async fn verify_native(
    app: &tauri::AppHandle,
    fixtures: &Path,
) -> Result<Value, String> {
    let archive = fixtures.join("audiocpp/runtime.zip");
    if !archive.is_file() {
        return Ok(json!({"skipped":"verified optional runtime archive not available"}));
    }
    let dest = runtime_dir(app)?;
    if dest.exists() {
        return Err("verification runtime already exists".into());
    }
    let stage = crate::runtime_install::TempDir::new(
        dest.parent().ok_or("audio_runtime")?,
        ".verify-runtime-",
    )?;
    let stop = Notify::new();
    install_runtime_archive(&archive, stage.path(), &dest, &stop).await?;
    let cli = executable(app)?;
    let mut families = vec![];
    for (family, _) in SPECS {
        let p = packages()
            .into_iter()
            .find(|p| p.family == *family)
            .ok_or("missing family")?;
        let req = AudioRequest {
            job_token: None,
            batch_count: None,
            request_id: "verify-missing".into(),
            chat_id: "verify".into(),
            model: "missing".into(),
            prompt: "A soft wind in a quiet garden".into(),

            output_format: Some("wav".into()),

            duration: None,

            lyrics: None,
        };
        let output = stage.path().join("missing.wav");
        let mut cmd = generation_command(
            &cli,
            &stage.path().join("missing.gguf"),
            &p,
            &req,
            1.,
            &output,
        )?;
        let status = tokio::time::timeout(Duration::from_secs(15), cmd.status())
            .await
            .map_err(|_| "audio runtime smoke timed out")?
            .map_err(|e| e.to_string())?;
        if status.success() || output.exists() {
            return Err("missing audio model produced an artifact".into());
        }
        families.push(*family);
    }
    let mut cmd = tokio::process::Command::new(&cli);
    cmd.arg("--version").current_dir(&dest).kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let version = tokio::time::timeout(Duration::from_secs(15), cmd.output())
        .await
        .map_err(|_| "audio runtime version timed out")?
        .map_err(|e| e.to_string())?;
    if !version.status.success() {
        return Err("audio runtime version check failed".into());
    }
    let license = dest.join("LICENSE");
    let original = fs::read(&license).map_err(|e| e.to_string())?;
    let mut changed = original.clone();
    changed[0] ^= 1;
    fs::write(&license, &changed).map_err(|e| e.to_string())?;
    let detected = verify_runtime_tree(&dest, true).is_err();
    fs::write(&license, &original).map_err(|e| e.to_string())?;
    if !detected {
        return Err("runtime tamper not detected".into());
    }
    verify_runtime_tree(&dest, true)?;
    let no_consent = install_generative_audio_model(
        app.clone(),
        packages()[0].id.clone(),
        "invalid".into(),
        false,
        None,
        0,
        "verify-no-consent".into(),
        None,
    )
    .await;
    if !no_consent
        .as_ref()
        .err()
        .is_some_and(|e| e == "audio_license_required")
    {
        return Err("unapproved model request accepted".into());
    }
    Ok(
        json!({"checks":["pinned archive installation","runtime executable version","native missing-model refusal","runtime integrity tamper detection","large download denied without consent"],"version":String::from_utf8_lossy(&version.stdout),"musicInferenceTested":false,"runtimeBytes":CPU_BYTES,"missingModelFamilies":families}),
    )
}
#[cfg(test)]
mod tests {
    #[test]
    fn large_consent_distinguishes_imports_and_downloads() {
        assert!(super::require_large_download_consent(500_000_000, false, None).is_ok());
        assert!(super::require_large_download_consent(500_000_001, false, None).is_err());
        assert!(super::require_large_download_consent(500_000_001, false, Some(false)).is_err());
        assert!(super::require_large_download_consent(500_000_001, false, Some(true)).is_ok());
        assert!(super::require_large_download_consent(500_000_001, true, None).is_ok());
    }
    use super::*;
    #[test]
    fn upstream_gguf_packages_distinguish_music_from_sfx() {
        let p = packages();
        assert_eq!(p.len(), 24);
        assert!(p
            .iter()
            .all(|p| matches!(p.kind.as_str(), "music" | "sound")));
        assert!(package("supertonic_3_q8_0").is_err());
        assert!(p.iter().any(|p| p.kind == "sound"));
        assert!(p.iter().any(|p| p.kind == "music"));
        assert!(p
            .iter()
            .all(|p| p.files.len() == 1 && p.files[0].ends_with(".gguf")));
        assert!(package("../../arbitrary").is_err());
    }

    #[test]
    fn only_real_stable_audio_milestones_are_counted() {
        assert_eq!(
            runtime_progress(
                "stable_audio",
                "[TIMING ts=20261227-160706] stable_audio.conditioner_ms 275.8334"
            ),
            Some(("conditioned", 1))
        );
        assert_eq!(
            runtime_progress(
                "stable_audio",
                "[TIMING ts=20261227-160710] stable_audio.rf_dit_ms 3812.1785"
            ),
            Some(("synthesized", 2))
        );
        assert_eq!(
            runtime_progress(
                "stable_audio",
                "[TIMING ts=20261227-160710] stable_audio.same_decode_ms 622.7811"
            ),
            Some(("decoded", 3))
        );
        assert_eq!(
            runtime_progress(
                "ace_step",
                "[TIMING ts=20261227-160710] stable_audio.same_decode_ms 622.7811"
            ),
            None
        );
        assert_eq!(
            runtime_progress(
                "stable_audio",
                "[TIMING ts=20261227-160710] stable_audio.same_decode_ms nan"
            ),
            None
        );
        assert_eq!(
            runtime_progress("stable_audio", "metrics.wall_ms=8325.31"),
            None
        );
    }
    #[test]
    fn sound_and_music_keep_distinct_duration_and_lyrics_boundaries() {
        let packages = packages();
        let sound = packages
            .iter()
            .find(|p| p.family == "moss_soundeffect")
            .unwrap();
        let music = packages.iter().find(|p| p.family == "ace_step").unwrap();
        let mut req = AudioRequest {
            job_token: None,
            batch_count: None,
            request_id: "test".into(),
            chat_id: "test".into(),
            model: "audio-gen:test".into(),
            prompt: "Original sound".into(),
            output_format: Some("wav".into()),
            duration: Some(8.),
            lyrics: None,
        };
        assert!(validate_options(sound, &req, 8.).is_ok());
        assert!(validate_options(sound, &req, 31.).is_err());
        req.lyrics = Some("Original words".into());
        assert!(validate_options(sound, &req, 8.).is_err());
        assert!(validate_options(music, &req, 30.).is_ok());
    }
    #[test]
    fn every_supported_package_uses_generation_not_tts() {
        let dir =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), ".audio-command-test-")
                .unwrap();
        let req = AudioRequest {
            job_token: None,
            batch_count: None,
            request_id: "test".into(),
            chat_id: "test".into(),
            model: "audio-gen:test".into(),
            prompt: "Original sound".into(),
            output_format: Some("wav".into()),
            duration: Some(8.),
            lyrics: None,
        };
        for p in packages() {
            let cmd = generation_command(
                &dir.path().join("cli.exe"),
                &dir.path().join("model.gguf"),
                &p,
                &req,
                8.,
                &dir.path().join("out.wav"),
            )
            .unwrap();
            let args = cmd
                .as_std()
                .get_args()
                .map(|x| x.to_string_lossy())
                .collect::<Vec<_>>();
            assert!(args
                .windows(2)
                .any(|pair| pair[0] == "--task" && pair[1] == "gen"));
            assert!(!args.iter().any(|a| a == "tts"));
        }
    }
    #[test]
    fn discarded_voice_packages_are_not_discoverable() {
        assert!(package("supertonic_3_f16").is_err());
        assert!(package("supertonic_3_orig").is_err());
        assert!(packages().iter().all(|p| p.kind != "speech"));
    }
    #[tokio::test]
    #[ignore = "explicit catalog metadata-only audit"]
    async fn live_all_audio_package_metadata() {
        for p in packages() {
            let id = p.id.clone();
            let preview = preview_generative_audio_model(id.clone())
                .await
                .unwrap_or_else(|e| panic!("{id}: {e}"));
            assert!(preview.bytes > 0);
            assert_eq!(preview.revision.len(), 40);
            assert_eq!(preview.sha256.len(), 64);
            println!(
                "AUDIO {id} {} {} {}",
                preview.bytes, preview.revision, preview.sha256
            );
        }
    }
}

#[cfg(test)]
mod recovery_tests {
    use super::*;
    #[test]
    fn incomplete_model_can_be_removed_but_unknown_files_are_preserved() {
        let dir =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), ".audio-recovery-test-")
                .unwrap();
        let model = dir.path().join("model");
        fs::create_dir(&model).unwrap();
        fs::write(model.join("receipt.json"), b"test").unwrap();
        fs::write(model.join("unrelated.txt"), b"keep").unwrap();
        assert!(delete_model_files(&model, "model.gguf").is_err());
        assert!(model.join("receipt.json").exists());
        assert!(model.join("unrelated.txt").exists());
        fs::remove_file(model.join("unrelated.txt")).unwrap();
        assert!(delete_model_files(&model, "model.gguf").is_ok());
        assert!(!model.exists());
    }
}
