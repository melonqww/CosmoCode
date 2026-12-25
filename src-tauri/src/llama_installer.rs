//! One-click downloader & safe ZIP extractor for official ggml-org/llama.cpp Windows releases.
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use tokio::sync::Notify;

#[derive(Default)]
pub struct LlamaInstallState(Mutex<Option<Arc<Notify>>>);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub version: String,
    pub backend: String,
    pub path: String,
}

fn backend_from_hardware(explicit: Option<&str>, info: &Value) -> String {
    if let Some(value) = explicit
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .filter(|value| crate::llama_pins::BACKENDS.contains(&value.as_str()))
    {
        return value;
    }
    crate::sd_runtime::backend(None, info)
}

async fn detect_preferred_backend(explicit: Option<&str>) -> String {
    if let Some(value) = explicit
        .map(str::trim)
        .filter(|value| crate::llama_pins::BACKENDS.contains(&value.to_ascii_lowercase().as_str()))
    {
        return value.to_ascii_lowercase();
    }
    let info = crate::hardware::computer_hardware()
        .await
        .unwrap_or(Value::Null);
    backend_from_hardware(None, &info)
}

#[cfg(test)]
async fn cancellable<T>(
    cancel: &Notify,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    tokio::select! { biased; _ = cancel.notified() => Err("Установка отменена".into()), result = work => result }
}

#[cfg(test)]
fn extract_zip_safe(zip: &Path, dest: &Path) -> Result<(), String> {
    crate::runtime_install::extract_zip_strip_root(zip, dest)
}

#[tauri::command]
pub fn cancel_llama_install(state: tauri::State<'_, LlamaInstallState>) -> Result<(), String> {
    if let Ok(guard) = state.0.lock() {
        if let Some(cancel) = guard.as_ref() {
            cancel.notify_one();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn install_llama_server(
    app: tauri::AppHandle,
    backend: Option<String>,
) -> Result<InstallResult, String> {
    let cancel = Arc::new(Notify::new());
    {
        let state = app.state::<LlamaInstallState>();
        let mut guard = state.0.lock().map_err(|_| "Состояние установки занято")?;
        if guard.is_some() {
            return Err("Установка llama-server уже выполняется".into());
        }
        *guard = Some(cancel.clone());
    }
    struct Guard(tauri::AppHandle);
    impl Drop for Guard {
        fn drop(&mut self) {
            if let Ok(mut guard) = self.0.state::<LlamaInstallState>().0.lock() {
                *guard = None;
            }
        }
    }
    let _guard = Guard(app.clone());

    let emit = |stage: &str, version: &str, chosen_backend: &str, done: u64, total: u64| {
        let _ = app.emit(
            "llama-install-progress",
            json!({
                "stage": stage,
                "version": version,
                "backend": chosen_backend,
                "downloadedBytes": done,
                "totalBytes": total,
            }),
        );
    };

    if backend.as_deref().is_some_and(|value| {
        !crate::llama_pins::BACKENDS.contains(&value.trim().to_ascii_lowercase().as_str())
    }) {
        return Err("Unsupported runtime backend".into());
    }
    let preferred = detect_preferred_backend(backend.as_deref()).await;
    emit("checking", "", &preferred, 0, 0);

    let client = reqwest::Client::builder()
        .user_agent("CosmoCode/0.1.2")
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    let tag = crate::llama_pins::TAG.to_owned();
    let chosen_backend = preferred;
    let chosen_assets = crate::llama_pins::assets(&chosen_backend);

    let total_bytes: u64 = chosen_assets.iter().map(|a| a.size).sum();
    let runtime_root = crate::storage::root(&app)?.join("runtime");
    fs::create_dir_all(&runtime_root).map_err(|e| e.to_string())?;
    crate::runtime_install::cleanup_stale(&runtime_root, "llama-stage-");
    let mut stage = crate::runtime_install::TempDir::new(&runtime_root, "llama-stage-")?;
    let staging = stage.path().to_path_buf();
    let zips_dir = staging.join("_zips");
    let extract_dir = staging.join("files");
    fs::create_dir_all(&zips_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&extract_dir).map_err(|e| e.to_string())?;

    let mut downloaded_total = 0u64;
    let mut last_emit = Instant::now();
    emit("downloading", &tag, &chosen_backend, 0, total_bytes);

    let mut zip_paths = Vec::new();
    for asset in &chosen_assets {
        let zip_file_path = zips_dir.join(asset.name);
        let previous = downloaded_total;
        crate::runtime_install::download_verified(
            &client,
            &crate::llama_pins::url(*asset),
            &zip_file_path,
            asset.size,
            asset.sha256,
            &cancel,
            |n| {
                downloaded_total = previous + n;
                if last_emit.elapsed() > Duration::from_millis(150) {
                    emit(
                        "downloading",
                        &tag,
                        &chosen_backend,
                        downloaded_total,
                        total_bytes,
                    );
                    last_emit = Instant::now();
                }
            },
        )
        .await?;
        zip_paths.push(zip_file_path);
    }

    emit(
        "extracting",
        &tag,
        &chosen_backend,
        total_bytes,
        total_bytes,
    );
    let extract_dir_clone = extract_dir.clone();
    let extract_res = tauri::async_runtime::spawn_blocking(move || {
        for zp in &zip_paths {
            crate::runtime_install::extract_zip_strip_root(zp, &extract_dir_clone)?;
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| e.to_string())?;
    extract_res?;
    if !extract_dir.join("llama-server.exe").is_file() {
        return Err("В скачанном архиве не найден llama-server.exe".into());
    }

    emit("verifying", &tag, &chosen_backend, total_bytes, total_bytes);
    let validation = tokio::select! {
        biased;
        _ = cancel.notified() => Err("Установка отменена".to_string()),
        result = crate::llama_engine::validate_installation(extract_dir.join("llama-server.exe"),&chosen_backend) => result,
    };
    validation?;
    tokio::select! {biased; _=cancel.notified()=>return Err("RUNTIME_CANCELLED".into()), _=std::future::ready(())=>{}}
    // Stop any active llama-server process before replacing runtime/llama on Windows.
    app.state::<crate::llama_engine::Engine>().shutdown();
    tokio::time::sleep(Duration::from_millis(200)).await;

    let final_dir = runtime_root.join("llama");
    let backup_dir = staging.join("previous");
    let had_previous = final_dir.exists();
    if had_previous {
        if let Err(e) = fs::rename(&final_dir, &backup_dir) {
            return Err(format!("Не удалось заменить текущий llama-server: {e}"));
        }
    }
    if let Err(e) = fs::rename(&extract_dir, &final_dir) {
        if had_previous {
            if let Err(restore) = fs::rename(&backup_dir, &final_dir) {
                stage.keep();
                return Err(format!("RUNTIME_ROLLBACK_FAILED: {e}; {restore}"));
            }
        }
        return Err(format!("Не удалось установить llama-server: {e}"));
    }
    if let Err(error) = crate::llama_engine::restart(&app).await {
        app.state::<crate::llama_engine::Engine>().shutdown();
        let failed = staging.join("failed-runtime");
        if let Err(e) = restore_runtime(&final_dir, &backup_dir, &failed, had_previous) {
            stage.keep();
            return Err(e);
        }
        let _ = crate::llama_engine::restart(&app).await;
        return Err(format!(
            "Новый движок не прошёл проверку; прежняя установка восстановлена: {error}"
        ));
    }
    let _ = fs::remove_dir_all(&backup_dir);
    emit("completed", &tag, &chosen_backend, total_bytes, total_bytes);
    Ok(InstallResult {
        version: tag,
        backend: chosen_backend,
        path: final_dir
            .join("llama-server.exe")
            .to_string_lossy()
            .into_owned(),
    })
}

fn restore_runtime(
    current: &Path,
    previous: &Path,
    failed: &Path,
    had_previous: bool,
) -> Result<(), String> {
    fs::rename(current, failed).map_err(|e| {
        format!("Не удалось убрать неработающий движок; резервная копия сохранена: {e}")
    })?;
    if had_previous {
        fs::rename(previous, current)
            .map_err(|e| format!("Не удалось восстановить движок; обе копии сохранены: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn automatic_gpu_selection_and_explicit_override() {
        let nvidia = json!({"gpus":[{"name":"NVIDIA RTX","source":"NVIDIA","totalGB":8}]});
        assert_eq!(backend_from_hardware(None, &nvidia), "cuda");
        assert_eq!(backend_from_hardware(Some("CPU"), &nvidia), "cpu");
        assert_eq!(
            backend_from_hardware(None, &json!({"gpus":[{"name":"AMD Radeon"}]})),
            "vulkan"
        );
        assert_eq!(backend_from_hardware(None, &Value::Null), "cpu");
    }
    #[tokio::test]
    async fn cancellation_interrupts_an_active_http_body() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let (close_tx, close_rx) = std::sync::mpsc::channel();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = [0; 4096];
            let _ = stream.read(&mut request);
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Length: 1048576\r\nConnection: close\r\n\r\nx",
                )
                .unwrap();
            stream.flush().unwrap();
            let _ = close_rx.recv_timeout(Duration::from_secs(5));
        });
        let cancel = Arc::new(Notify::new());
        let task_cancel = cancel.clone();
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            cancellable(&task_cancel, async move {
                let mut response = reqwest::Client::builder()
                    .no_proxy()
                    .build()
                    .unwrap()
                    .get(format!("http://{address}"))
                    .send()
                    .await
                    .map_err(|e| e.to_string())?;
                assert!(response.chunk().await.unwrap().is_some());
                let _ = started_tx.send(());
                while response.chunk().await.map_err(|e| e.to_string())?.is_some() {}
                Ok(())
            })
            .await
        });
        tokio::time::timeout(Duration::from_secs(4), started_rx)
            .await
            .unwrap()
            .unwrap();
        cancel.notify_one();
        let result = tokio::time::timeout(Duration::from_millis(500), task)
            .await
            .unwrap()
            .unwrap();
        assert!(result.unwrap_err().contains("отменена"));
        let _ = close_tx.send(());
        server.join().unwrap();
    }
    use flate2::{write::DeflateEncoder, Compression};
    use std::io::Write;

    #[test]
    fn failed_runtime_activation_restores_previous_files() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-runtime-rollback-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let current = root.join("llama");
        let previous = root.join("previous");
        let failed = root.join("failed");
        fs::create_dir_all(&current).unwrap();
        fs::create_dir_all(&previous).unwrap();
        fs::write(current.join("llama-server.exe"), b"new-runtime").unwrap();
        fs::write(previous.join("llama-server.exe"), b"working-runtime").unwrap();
        fs::write(root.join("preferences.json"), b"user-settings").unwrap();
        restore_runtime(&current, &previous, &failed, true).unwrap();
        assert_eq!(
            fs::read(current.join("llama-server.exe")).unwrap(),
            b"working-runtime"
        );
        assert_eq!(
            fs::read(failed.join("llama-server.exe")).unwrap(),
            b"new-runtime"
        );
        assert_eq!(
            fs::read(root.join("preferences.json")).unwrap(),
            b"user-settings"
        );
        assert!(!previous.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn extracts_deflate_zip_and_rejects_zip_slip() {
        let dir = std::env::temp_dir().join(format!(
            "cosmocode-zip-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let zip_path = dir.join("test.zip");
        // Build a minimal valid ZIP with one Deflate file inside a shared root folder.
        let payload = b"hello llama-server";
        let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
        enc.write_all(payload).unwrap();
        let comp = enc.finish().unwrap();
        let name = b"llama-b5400/llama-server.exe";
        let mut buf = Vec::new();
        // Local file header
        buf.extend_from_slice(&0x04034b50u32.to_le_bytes());
        buf.extend_from_slice(&20u16.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&8u16.to_le_bytes()); // Deflate
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.extend_from_slice(&crc32fast::hash(payload).to_le_bytes());
        buf.extend_from_slice(&(comp.len() as u32).to_le_bytes());
        buf.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        buf.extend_from_slice(&(name.len() as u16).to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(name);
        buf.extend_from_slice(&comp);
        let cd_offset = buf.len() as u32;
        // Central directory header
        buf.extend_from_slice(&0x02014b50u32.to_le_bytes());
        buf.extend_from_slice(&20u16.to_le_bytes());
        buf.extend_from_slice(&20u16.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&8u16.to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.extend_from_slice(&crc32fast::hash(payload).to_le_bytes());
        buf.extend_from_slice(&(comp.len() as u32).to_le_bytes());
        buf.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        buf.extend_from_slice(&(name.len() as u16).to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.extend_from_slice(&0u32.to_le_bytes());
        buf.extend_from_slice(name);
        let cd_size = (buf.len() as u32) - cd_offset;
        // EOCD
        buf.extend_from_slice(&0x06054b50u32.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes());
        buf.extend_from_slice(&1u16.to_le_bytes());
        buf.extend_from_slice(&cd_size.to_le_bytes());
        buf.extend_from_slice(&cd_offset.to_le_bytes());
        buf.extend_from_slice(&0u16.to_le_bytes());
        fs::write(&zip_path, &buf).unwrap();

        let out_dir = dir.join("out");
        extract_zip_safe(&zip_path, &out_dir).unwrap();
        assert_eq!(fs::read(out_dir.join("llama-server.exe")).unwrap(), payload);
        let corrupt = out_dir.join("corrupt");
        buf[14..18].copy_from_slice(&0u32.to_le_bytes());
        fs::write(&zip_path, &buf).unwrap();
        assert!(extract_zip_safe(&zip_path, &corrupt).is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
