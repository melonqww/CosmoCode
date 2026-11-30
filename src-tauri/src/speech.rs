use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{Emitter, Manager, State};
use tokio::sync::oneshot;

pub const SETTINGS_KEY: &str = "cosmocode.speech-settings.v1";
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechModel {
    id: String,
    name: String,
    bytes: u64,
    sha: String,
}
fn models() -> &'static Vec<SpeechModel> {
    static MODELS: std::sync::OnceLock<Vec<SpeechModel>> = std::sync::OnceLock::new();
    MODELS.get_or_init(|| {
        vec![
            SpeechModel {
                id: "tiny".into(),
                name: "Whisper tiny".into(),
                bytes: 77691713,
                sha: "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21".into(),
            },
            SpeechModel {
                id: "base".into(),
                name: "Whisper base".into(),
                bytes: 147951465,
                sha: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe".into(),
            },
            SpeechModel {
                id: "small".into(),
                name: "Whisper small".into(),
                bytes: 487601967,
                sha: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b".into(),
            },
        ]
    })
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpeechConfig {
    pub model: String,
    pub language: String,
    pub threads: u32,
}
impl Default for SpeechConfig {
    fn default() -> Self {
        Self {
            model: "base".into(),
            language: "auto".into(),
            threads: 2,
        }
    }
}
pub fn valid_settings(value: &serde_json::Value) -> bool {
    serde_json::from_value::<SpeechConfig>(value.clone()).is_ok_and(|config| {
        (models().iter().any(|model| model.id == config.model) || valid_custom_id(&config.model))
            && config.threads > 0
            && config.threads <= 256
            && (config.language == "auto"
                || serde_json::from_str::<Vec<serde_json::Value>>(include_str!(
                    "../../src/lib/modelLanguages.json"
                ))
                .is_ok_and(|languages| {
                    languages.iter().any(|language| {
                        language["code"] == config.language && config.language != "yue"
                    })
                }))
    })
}
fn configuration(app: &tauri::AppHandle) -> Result<SpeechConfig, String> {
    let value = crate::storage::preference(app, SETTINGS_KEY)?;
    if value.is_null() {
        return Ok(SpeechConfig::default());
    }
    if !valid_settings(&value) {
        return Err("speech_settings".into());
    }
    serde_json::from_value(value).map_err(|_| "speech_settings".into())
}
fn spec(id: &str) -> Result<&'static SpeechModel, String> {
    models()
        .iter()
        .find(|model| model.id == id)
        .ok_or_else(|| "speech_model".into())
}
#[derive(Serialize, Deserialize)]
struct CatalogSpeech {
    model: SpeechModel,
}
fn valid_custom_id(id: &str) -> bool {
    id.strip_prefix("hf-")
        .is_some_and(|value| value.len() == 64 && value.bytes().all(|c| c.is_ascii_hexdigit()))
}
fn custom_models(app: &tauri::AppHandle) -> Result<Vec<CatalogSpeech>, String> {
    let file = directory(app)?.join("catalog.json");
    if !file.exists() {
        return Ok(vec![]);
    }
    let bytes = fs::read(file).map_err(|_| "speech_storage")?;
    if bytes.len() > 256000 {
        return Err("speech_storage".into());
    }
    let records: Vec<CatalogSpeech> =
        serde_json::from_slice(&bytes).map_err(|_| "speech_storage")?;
    if records.len() > 100
        || records
            .iter()
            .any(|record| !valid_custom_id(&record.model.id))
    {
        return Err("speech_model".into());
    }
    Ok(records)
}
fn resolve(app: &tauri::AppHandle, id: &str) -> Result<SpeechModel, String> {
    if let Ok(model) = spec(id) {
        return Ok(model.clone());
    }
    custom_models(app)?
        .into_iter()
        .find(|record| record.model.id == id)
        .map(|record| record.model)
        .ok_or_else(|| "speech_model".into())
}
#[tauri::command]
pub fn delete_speech_model(app: tauri::AppHandle, model: String) -> Result<(), String> {
    let (_job, _cancel) = begin(
        &app,
        format!(
            "delete-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
        ),
    )?;
    let selected = resolve(&app, &model)?;
    let path = directory(&app)?.join(format!("ggml-{}.bin", selected.id));
    if path.exists() {
        fs::remove_file(path).map_err(|_| "speech_storage")?
    }
    if valid_custom_id(&model) {
        let records = custom_models(&app)?
            .into_iter()
            .filter(|record| record.model.id != model)
            .collect::<Vec<_>>();
        fs::write(
            directory(&app)?.join("catalog.json"),
            serde_json::to_vec(&records).map_err(|_| "speech_storage")?,
        )
        .map_err(|_| "speech_storage")?
    }
    Ok(())
}
#[tauri::command]
pub async fn install_catalog_speech_model(
    app: tauri::AppHandle,
    id: String,
    repo: String,
    file: String,
) -> Result<(), String> {
    if !crate::hugging_face::valid_repo(&repo) || !compatible_file(&file) {
        return Err("speech_model".into());
    }
    let (_job, mut cancel) = begin(&app, id.clone())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| "speech_download")?;
    let response=tokio::select!{_=&mut cancel=>return Err("speech_cancelled".into()),value=client.get(format!("https://huggingface.co/api/models/{repo}?blobs=true")).send()=>value.map_err(|_|"speech_download")?}.error_for_status().map_err(|_|"speech_download")?;
    let bytes = tokio::select! {_=&mut cancel=>return Err("speech_cancelled".into()),value=response.bytes()=>value.map_err(|_|"speech_download")?};
    if bytes.len() > 8_000_000 {
        return Err("speech_model".into());
    }
    let metadata: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| "speech_model")?;
    if metadata["gated"] != false && !metadata["gated"].is_null() {
        return Err("speech_model".into());
    }
    if !repo.to_lowercase().contains("whisper")
        && !metadata["tags"].as_array().is_some_and(|tags| {
            tags.iter()
                .any(|tag| tag.as_str().is_some_and(|tag| tag.contains("whisper")))
        })
    {
        return Err("speech_model".into());
    }
    let entry = metadata["siblings"]
        .as_array()
        .and_then(|files| files.iter().find(|entry| entry["rfilename"] == file))
        .ok_or("speech_model")?;
    let size = entry["size"].as_u64().ok_or("speech_model")?;
    let sha = entry["lfs"]["sha256"].as_str().ok_or("speech_model")?;
    if size < 1_000_000
        || size > 4_000_000_000
        || sha.len() != 64
        || !sha.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err("speech_model".into());
    }
    let model = SpeechModel {
        id: format!(
            "hf-{:x}",
            Sha256::digest(format!("{repo}/{file}").as_bytes())
        ),
        name: format!("{repo} · {file}"),
        bytes: size,
        sha: sha.into(),
    };
    download_model(
        app.clone(),
        id,
        model.clone(),
        format!("https://huggingface.co/{repo}/resolve/main/{file}"),
        cancel,
    )
    .await?;
    let mut records = custom_models(&app)?;
    records.retain(|record| record.model.id != model.id);
    if records.len() >= 100 {
        return Err("speech_storage".into());
    }
    records.push(CatalogSpeech { model });
    fs::write(
        directory(&app)?.join("catalog.json"),
        serde_json::to_vec(&records).map_err(|_| "speech_storage")?,
    )
    .map_err(|_| "speech_storage")?;
    Ok(())
}
pub fn compatible_file(file: &str) -> bool {
    !file.contains('/')
        && !file.contains('\\')
        && !file.contains("..")
        && file.starts_with("ggml-")
        && file.ends_with(".bin")
        && file.len() < 160
        && file
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
}
#[cfg(test)]
mod settings_tests {
    use super::*;
    #[test]
    fn speech_configuration_accepts_supported_variants_and_arguments_only() {
        for model in ["tiny", "base", "small"] {
            assert!(valid_settings(
                &serde_json::json!({"model":model,"language":"ru","threads":4})
            ));
            assert!(spec(model).unwrap().bytes > 0);
        }
        for value in [
            serde_json::json!({"model":"../../bad","language":"ru","threads":2}),
            serde_json::json!({"model":"base","language":"--model","threads":2}),
            serde_json::json!({"model":"base","language":"auto","threads":0}),
            serde_json::json!({"model":"base","language":"auto","threads":2,"download":true}),
        ] {
            assert!(!valid_settings(&value));
        }
        assert_eq!(spec("base").unwrap().sha.len(), 64);
        assert!(compatible_file("ggml-medium-q5_0.bin"));
        assert!(!compatible_file("../ggml-base.bin"));
        assert!(!compatible_file("model.safetensors"));
        assert!(valid_settings(
            &serde_json::json!({"model":format!("hf-{}","a".repeat(64)),"language":"auto","threads":2})
        ));
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledSpeechModel {
    #[serde(flatten)]
    model: SpeechModel,
    ready: bool,
}
#[derive(Default)]
pub struct MicrophoneAccess(pub AtomicBool);
#[derive(Default)]
pub struct SpeechState(Mutex<Option<(String, Option<oneshot::Sender<()>>)>>);
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechStatus {
    runtime_ready: bool,
    model_ready: bool,
    microphone_allowed: bool,
    models: Vec<InstalledSpeechModel>,
    selected_model: String,
    busy: bool,
}
fn directory(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(crate::storage::root(app)?.join("speech"))
}
fn runtime(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let bundled = app.path().resolve(
        "resources/whisper/whisper-cli.exe",
        tauri::path::BaseDirectory::Resource,
    ).map_err(|_| "speech_runtime".to_owned())?;
    let bundled = crate::fs_util::strip_windows_prefix(&bundled);
    if bundled.is_file() {
        return Ok(bundled);
    }
    if cfg!(debug_assertions) {
        return Ok(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/whisper/whisper-cli.exe")
        );
    }
    Ok(bundled)
}
#[tauri::command]
pub fn speech_status(app: tauri::AppHandle) -> Result<SpeechStatus, String> {
    let config = configuration(&app)?;
    let dir = directory(&app)?;
    let ready = |model: &SpeechModel| {
        fs::metadata(dir.join(format!("ggml-{}.bin", model.id)))
            .is_ok_and(|file| file.is_file() && file.len() == model.bytes)
    };
    Ok(SpeechStatus {
        microphone_allowed: app.state::<MicrophoneAccess>().0.load(Ordering::SeqCst),
        runtime_ready: runtime(&app)?.is_file(),
        model_ready: resolve(&app, &config.model).is_ok_and(|model| ready(&model)),
        selected_model: config.model,
        models: models()
            .iter()
            .cloned()
            .chain(custom_models(&app)?.into_iter().map(|record| record.model))
            .map(|model| InstalledSpeechModel {
                ready: ready(&model),
                model,
            })
            .collect(),
        busy: app
            .state::<SpeechState>()
            .0
            .lock()
            .map_err(|_| "speech_busy")?
            .is_some(),
    })
}
struct Job {
    app: tauri::AppHandle,
    id: String,
}
impl Drop for Job {
    fn drop(&mut self) {
        let state = self.app.state::<SpeechState>();
        if let Ok(mut active) = state.0.lock() {
            if active.as_ref().map(|v| v.0.as_str()) == Some(self.id.as_str()) {
                *active = None;
            }
        };
    }
}
fn begin(app: &tauri::AppHandle, id: String) -> Result<(Job, oneshot::Receiver<()>), String> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("speech_request".into());
    }
    let state = app.state::<SpeechState>();
    let mut active = state.0.lock().map_err(|_| "speech_busy")?;
    if active.is_some() {
        return Err("speech_busy".into());
    }
    let (sender, receiver) = oneshot::channel();
    *active = Some((id.clone(), Some(sender)));
    Ok((
        Job {
            app: app.clone(),
            id,
        },
        receiver,
    ))
}
#[tauri::command]
pub fn cancel_speech(state: State<'_, SpeechState>, id: String) {
    if let Ok(mut active) = state.0.lock() {
        if let Some((current, sender)) = active.as_mut() {
            if *current == id {
                if let Some(sender) = sender.take() {
                    let _ = sender.send(());
                }
            }
        }
    }
}
pub fn cancel_all(app: &tauri::AppHandle) {
    if let Ok(mut active) = app.state::<SpeechState>().0.lock() {
        if let Some((_, sender)) = active.as_mut() {
            if let Some(sender) = sender.take() {
                let _ = sender.send(());
            }
        }
    }
}
#[tauri::command]
pub async fn install_speech_model(
    app: tauri::AppHandle,
    id: String,
    model: Option<String>,
) -> Result<(), String> {
    let config = configuration(&app)?;
    let selected = spec(model.as_deref().unwrap_or(&config.model))?.clone();
    let url = format!(
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-{}.bin",
        selected.id
    );
    install_model(app, id, selected, url).await
}
async fn install_model(
    app: tauri::AppHandle,
    id: String,
    selected: SpeechModel,
    url: String,
) -> Result<(), String> {
    let (_job, cancel) = begin(&app, id.clone())?;
    download_model(app, id, selected, url, cancel).await
}
async fn download_model(
    app: tauri::AppHandle,
    id: String,
    selected: SpeechModel,
    url: String,
    cancel: oneshot::Receiver<()>,
) -> Result<(), String> {
    if !runtime(&app)?.is_file() {
        return Err("speech_runtime".into());
    }
    let dir = directory(&app)?;
    fs::create_dir_all(&dir).map_err(|_| "speech_storage")?;
    let target = dir.join(format!("ggml-{}.bin", selected.id));
    if fs::metadata(&target)
        .map(|m| m.len() == selected.bytes)
        .unwrap_or(false)
    {
        return Ok(());
    }
    let partial = dir.join(format!("ggml-{}.bin.part", selected.id));
    let download = async {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(30))
            .timeout(Duration::from_secs(1800))
            .build()
            .map_err(|_| "speech_download")?;
        let mut response = client
            .get(url)
            .send()
            .await
            .map_err(|_| "speech_download")?
            .error_for_status()
            .map_err(|_| "speech_download")?;
        let mut file = fs::File::create(&partial).map_err(|_| "speech_storage")?;
        let mut hash = Sha256::new();
        let mut bytes = 0u64;
        let mut last = 101;
        while let Some(chunk) = response.chunk().await.map_err(|_| "speech_download")? {
            bytes += chunk.len() as u64;
            if bytes > selected.bytes {
                return Err("speech_checksum");
            }
            file.write_all(&chunk).map_err(|_| "speech_storage")?;
            hash.update(&chunk);
            let percent = (bytes * 100 / selected.bytes) as u32;
            if percent != last {
                last = percent;
                let _ = app.emit(
                    "speech-download-progress",
                    serde_json::json!({"id":id,"percent":percent,"downloadedBytes":bytes,"totalBytes":selected.bytes}),
                );
            }
        }
        if bytes != selected.bytes || format!("{:x}", hash.finalize()) != selected.sha {
            return Err("speech_checksum");
        }
        let mut header = [0u8; 4];
        std::io::Read::read_exact(
            &mut fs::File::open(&partial).map_err(|_| "speech_storage")?,
            &mut header,
        )
        .map_err(|_| "speech_checksum")?;
        if u32::from_le_bytes(header) != 0x67676d6c {
            return Err("speech_model");
        }
        file.sync_all().map_err(|_| "speech_storage")?;
        drop(file);
        fs::rename(&partial, &target).map_err(|_| "speech_storage")?;
        Ok(())
    };
    let result = tokio::select! { _=cancel => Err("speech_cancelled"), value=download => value };
    if result.is_err() {
        let _ = fs::remove_file(partial);
    }
    result.map_err(str::to_owned)
}
struct AudioFiles {
    audio: PathBuf,
    text: PathBuf,
}
impl Drop for AudioFiles {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.audio);
        let _ = fs::remove_file(&self.text);
    }
}
#[tauri::command]
pub async fn transcribe_speech(
    app: tauri::AppHandle,
    id: String,
    audio: String,
) -> Result<String, String> {
    let config = configuration(&app)?;
    let selected = resolve(&app, &config.model)?;
    let (_job, mut cancel) = begin(&app, id.clone())?;
    if audio.len() > 5_200_000 {
        return Err("speech_audio".into());
    }
    let bytes = STANDARD.decode(audio).map_err(|_| "speech_audio")?;
    if bytes.len() < 44
        || bytes.len() > 3_840_044
        || &bytes[..4] != b"RIFF"
        || &bytes[8..12] != b"WAVE"
        || &bytes[12..16] != b"fmt "
        || &bytes[36..40] != b"data"
        || u32::from_le_bytes(bytes[16..20].try_into().unwrap()) != 16
        || u16::from_le_bytes(bytes[20..22].try_into().unwrap()) != 1
        || u16::from_le_bytes(bytes[22..24].try_into().unwrap()) != 1
        || u32::from_le_bytes(bytes[24..28].try_into().unwrap()) != 16000
        || u16::from_le_bytes(bytes[34..36].try_into().unwrap()) != 16
        || u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize != bytes.len() - 44
    {
        return Err("speech_audio".into());
    }
    if !runtime(&app)?.is_file() {
        return Err("speech_runtime".into());
    }
    let dir = directory(&app)?;
    if !fs::metadata(dir.join(format!("ggml-{}.bin", selected.id)))
        .is_ok_and(|file| file.is_file() && file.len() == selected.bytes)
    {
        return Err("speech_model".into());
    }
    fs::create_dir_all(&dir).map_err(|_| "speech_storage")?;
    let memory = crate::hardware::computer_resources()?;
    let reserve = crate::storage::preference(&app, "photon-workspace-settings-v1")?["reserveRAMGB"]
        .as_f64()
        .unwrap_or(7.0);
    if memory["availableRAMGB"].as_f64().unwrap_or(0.0) - reserve
        < selected.bytes as f64 / 1073741824.0 * 2.0 + 0.25
    {
        return Err(
            "Недостаточно свободной RAM для распознавания с сохранением резерва системы".into(),
        );
    }
    let output = dir.join(format!("voice-{id}"));
    let files = AudioFiles {
        audio: output.with_extension("wav"),
        text: output.with_extension("txt"),
    };
    fs::write(&files.audio, bytes).map_err(|_| "speech_storage")?;
    let thread_count = config.threads.clamp(1, crate::compute_budget::threads());
    let _cpu = tokio::select! {_= &mut cancel=>return Err("speech_cancelled".into()),permit=crate::compute_budget::acquire(thread_count)=>permit?};
    let mut command = tokio::process::Command::new(runtime(&app)?);
    command
        .args([
            "--no-gpu",
            "--output-txt",
            "--no-prints",
            "--no-timestamps",
            "--suppress-nst",
        ])
        .arg("--threads")
        .arg(thread_count.to_string())
        .arg("--language")
        .arg(&config.language)
        .arg("--model")
        .arg(dir.join(format!("ggml-{}.bin", selected.id)))
        .arg("--file")
        .arg(&files.audio)
        .arg("--output-file")
        .arg(&output)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000 | 0x00004000);
    let mut child = command.spawn().map_err(|_| "speech_runtime")?;
    let result = tokio::select! {
        _=cancel=>Err("speech_cancelled"),
        _=tokio::time::sleep(Duration::from_secs(300))=>Err("speech_timeout"),
        result=child.wait()=>result.map_err(|_|"speech_runtime")
    };
    if result.is_err() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    let result = result.map_err(str::to_owned)?;
    if !result.success() {
        return Err("speech_transcription".into());
    }
    let text = fs::read_to_string(&files.text).map_err(|_| "speech_transcription")?;
    let text = text.trim().trim_start_matches('﻿').trim().to_owned();
    if text.is_empty() {
        return Err("speech_empty".into());
    }
    Ok(text)
}

fn trusted_microphone_origin(uri: &str) -> bool {
    let Ok(url) = tauri::Url::parse(uri) else {
        return false;
    };
    let packaged = (url.scheme() == "http" || url.scheme() == "https")
        && url.host_str() == Some("tauri.localhost")
        && url.port().is_none();
    let development = cfg!(debug_assertions)
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("localhost" | "127.0.0.1"))
        && url.port() == Some(1420);
    packaged || development
}
#[cfg(windows)]
pub fn setup_microphone(app: &tauri::AppHandle) -> Result<(), String> {
    use webview2_com::{
        take_pwstr, Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler,
    };
    use windows::core::{Interface, PWSTR};
    let allowed = fs::read_to_string(directory(app)?.join("microphone-permission.json"))
        .ok()
        .and_then(|value| serde_json::from_str::<bool>(&value).ok())
        .unwrap_or(false);
    app.state::<MicrophoneAccess>()
        .0
        .store(allowed, Ordering::SeqCst);
    let window = app.get_webview_window("main").ok_or("speech_runtime")?;
    let handle = app.clone();
    window
        .with_webview(move |webview| {
            let configured = (|| -> windows::core::Result<()> {
                unsafe {
                    let core = webview.controller().CoreWebView2()?;
                    let mut token = 0;
                    core.add_PermissionRequested(
                        &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                            let Some(args) = args else {
                                return Ok(());
                            };
                            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                            args.PermissionKind(&mut kind)?;
                            if kind != COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
                                return Ok(());
                            }
                            let mut uri = PWSTR::null();
                            args.Uri(&mut uri)?;
                            let uri = take_pwstr(uri);
                            let allowed = trusted_microphone_origin(&uri)
                                && handle.state::<MicrophoneAccess>().0.load(Ordering::SeqCst);
                            if let Ok(settings) =
                                args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()
                            {
                                settings.SetSavesInProfile(false)?;
                            }
                            args.SetState(if allowed {
                                COREWEBVIEW2_PERMISSION_STATE_ALLOW
                            } else {
                                COREWEBVIEW2_PERMISSION_STATE_DENY
                            })?;
                            Ok(())
                        })),
                        &mut token,
                    )?;
                    Ok(())
                }
            })();
            if let Err(error) = configured {
                eprintln!("Microphone permission handler: {error}");
            }
        })
        .map_err(|_| "speech_runtime".to_string())
}
#[cfg(not(windows))]
pub fn setup_microphone(_: &tauri::AppHandle) -> Result<(), String> {
    Ok(())
}
#[tauri::command]
pub async fn allow_microphone_access(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::sync::Arc;
        use webview2_com::{
            Microsoft::Web::WebView2::Win32::*, SetPermissionStateCompletedHandler,
        };
        use windows::core::{Interface, HSTRING};
        let window = app.get_webview_window("main").ok_or("speech_runtime")?;
        let url = window.url().map_err(|_| "speech_runtime")?;
        if !trusted_microphone_origin(url.as_str()) {
            return Err("speech_permission".into());
        }
        let origin = url.origin().ascii_serialization();
        let (sender, receiver) = oneshot::channel();
        let reply = Arc::new(Mutex::new(Some(sender)));
        let completion = reply.clone();
        window
            .with_webview(move |webview| {
                let result = (|| -> windows::core::Result<()> {
                    unsafe {
                        let core: ICoreWebView2_13 = webview.controller().CoreWebView2()?.cast()?;
                        let profile: ICoreWebView2Profile4 = core.Profile()?.cast()?;
                        profile.SetPermissionState(
                            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                            &HSTRING::from(origin),
                            COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                            &SetPermissionStateCompletedHandler::create(Box::new(move |result| {
                                if let Ok(mut slot) = completion.lock() {
                                    if let Some(sender) = slot.take() {
                                        let _ = sender.send(
                                            result.map_err(|_| "speech_permission".to_string()),
                                        );
                                    }
                                }
                                Ok(())
                            })),
                        )
                    }
                })();
                if result.is_err() {
                    if let Ok(mut slot) = reply.lock() {
                        if let Some(sender) = slot.take() {
                            let _ = sender.send(Err("speech_permission".to_string()));
                        }
                    }
                }
            })
            .map_err(|_| "speech_permission")?;
        tokio::time::timeout(Duration::from_secs(5), receiver)
            .await
            .map_err(|_| "speech_permission")?
            .map_err(|_| "speech_permission")??;
    }
    let dir = directory(&app)?;
    fs::create_dir_all(&dir).map_err(|_| "speech_storage")?;
    fs::write(dir.join("microphone-permission.json"), "true").map_err(|_| "speech_storage")?;
    app.state::<MicrophoneAccess>()
        .0
        .store(true, Ordering::SeqCst);
    Ok(())
}
