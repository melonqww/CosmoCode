//! One-click downloader & safe ZIP extractor for official ggml-org/llama.cpp Windows releases.
use flate2::read::DeflateDecoder;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};
use tokio::sync::Notify;

const RELEASES_API: &str = "https://api.github.com/repos/ggml-org/llama.cpp/releases/latest";
const MAX_ZIP_ENTRIES: usize = 512;
const MAX_UNCOMPRESSED_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB safety cap

#[derive(Default)]
pub struct LlamaInstallState(Mutex<Option<Arc<Notify>>>);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub version: String,
    pub backend: String,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ReleaseAsset {
    name: String,
    url: String,
    size: u64,
}

fn backend_from_hardware(explicit: Option<&str>, info: &Value) -> String {
    if let Some(b) = explicit
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "auto")
    {
        let lower = b.to_ascii_lowercase();
        if matches!(lower.as_str(), "cuda" | "vulkan" | "cpu") {
            return lower;
        }
    }
    {
        let gpus = info["gpus"].as_array().cloned().unwrap_or_default();
        let has_nvidia = gpus.iter().any(|g| {
            g["name"].as_str().is_some_and(|n| {
                n.to_ascii_lowercase().contains("nvidia")
                    || n.to_ascii_lowercase().contains("geforce")
                    || n.to_ascii_lowercase().contains("rtx")
                    || n.to_ascii_lowercase().contains("gtx")
            })
        });
        if has_nvidia {
            return "cuda".into();
        }
        if !gpus.is_empty() {
            return "vulkan".into();
        }
    }
    "cpu".into()
}

async fn detect_preferred_backend(explicit: Option<&str>) -> String {
    if let Some(value) = explicit
        .map(str::trim)
        .filter(|value| ["cuda", "vulkan", "cpu"].contains(&value.to_ascii_lowercase().as_str()))
    {
        return value.to_ascii_lowercase();
    }
    let info = crate::hardware::computer_hardware()
        .await
        .unwrap_or(Value::Null);
    backend_from_hardware(None, &info)
}

async fn cancellable<T>(
    cancel: &Notify,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    tokio::select! { biased; _ = cancel.notified() => Err("Установка отменена".into()), result = work => result }
}

fn select_release_assets(
    assets: &[ReleaseAsset],
    backend: &str,
) -> Option<(String, Vec<ReleaseAsset>)> {
    let find_matching = |pred: &dyn Fn(&str) -> bool| -> Option<ReleaseAsset> {
        assets
            .iter()
            .find(|a| {
                let lower = a.name.to_ascii_lowercase();
                lower.ends_with(".zip") && pred(&lower)
            })
            .cloned()
    };

    if backend == "cuda" {
        // Prefer CUDA 12.4 x64, then any CUDA 12.x x64.
        let main =
            find_matching(&|n| n.starts_with("llama-") && n.contains("bin-win-cuda-12.4-x64"))
                .or_else(|| {
                    find_matching(&|n| {
                        n.starts_with("llama-")
                            && n.contains("bin-win-cuda-12")
                            && n.contains("x64")
                    })
                })
                .or_else(|| {
                    find_matching(&|n| {
                        n.starts_with("llama-") && n.contains("bin-win-cuda") && n.contains("x64")
                    })
                });
        if let Some(main_asset) = main {
            let mut chosen = vec![main_asset.clone()];
            // Include matching cudart runtime zip if published alongside the binary archive.
            let cuda_tag = if main_asset.name.to_ascii_lowercase().contains("cuda-12.4") {
                "cuda-12.4"
            } else {
                "cuda-12"
            };
            if let Some(cudart) = find_matching(&|n| {
                n.starts_with("cudart-llama-bin-win-") && n.contains(cuda_tag) && n.contains("x64")
            }) {
                chosen.push(cudart);
            }
            return Some(("cuda".into(), chosen));
        }
    }

    if backend == "vulkan" || backend == "cuda" {
        if let Some(vk) =
            find_matching(&|n| n.starts_with("llama-") && n.contains("bin-win-vulkan-x64"))
        {
            return Some(("vulkan".into(), vec![vk]));
        }
    }

    find_matching(&|n| n.starts_with("llama-") && n.contains("bin-win-cpu-x64"))
        .or_else(|| find_matching(&|n| n.starts_with("llama-") && n.contains("win-avx2-x64")))
        .map(|cpu| ("cpu".into(), vec![cpu]))
}

fn safe_relative_zip_path(name: &str) -> Option<PathBuf> {
    if name.is_empty() || name.len() > 260 || name.contains('\\') || name.contains(':') {
        return None;
    }
    let trimmed = name.trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let mut out = PathBuf::new();
    for part in trimmed.split('/') {
        if part.is_empty()
            || part == "."
            || part == ".."
            || part
                .chars()
                .any(|c| c.is_control() || "<>\"|?*".contains(c))
        {
            return None;
        }
        out.push(part);
    }
    Some(out)
}

fn read_u16_le(slice: &[u8]) -> u16 {
    u16::from_le_bytes([slice[0], slice[1]])
}
fn read_u32_le(slice: &[u8]) -> u32 {
    u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]])
}

/// Pure-Rust ZIP extractor (Store + Deflate) with strict zip-slip and size bounds.
fn extract_zip_safe(zip_path: &Path, dest: &Path) -> Result<(), String> {
    let mut file = fs::File::open(zip_path).map_err(|e| e.to_string())?;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    if file_len < 22 {
        return Err("Архив повреждён (слишком короткий ZIP)".into());
    }
    // Locate End of Central Directory (EOCD) signature within the last 66 KiB.
    let tail_size = file_len.min(65557) as usize;
    file.seek(SeekFrom::End(-(tail_size as i64)))
        .map_err(|e| e.to_string())?;
    let mut tail = vec![0u8; tail_size];
    file.read_exact(&mut tail).map_err(|e| e.to_string())?;
    let eocd_pos = (0..=tail_size - 22)
        .rev()
        .find(|&i| read_u32_le(&tail[i..i + 4]) == 0x06054b50)
        .ok_or("Не найден заголовок ZIP (EOCD)")?;
    let cd_entries = read_u16_le(&tail[eocd_pos + 10..eocd_pos + 12]) as usize;
    let cd_size = read_u32_le(&tail[eocd_pos + 12..eocd_pos + 16]) as u64;
    let cd_offset = read_u32_le(&tail[eocd_pos + 16..eocd_pos + 20]) as u64;
    if cd_entries > MAX_ZIP_ENTRIES {
        return Err("Архив содержит слишком много файлов".into());
    }
    if cd_offset.saturating_add(cd_size) > file_len {
        return Err("Некорректный каталог ZIP".into());
    }
    file.seek(SeekFrom::Start(cd_offset))
        .map_err(|e| e.to_string())?;
    let mut cd = vec![0u8; cd_size as usize];
    file.read_exact(&mut cd).map_err(|e| e.to_string())?;

    struct Entry {
        rel: PathBuf,
        method: u16,
        comp_size: u64,
        uncomp_size: u64,
        local_offset: u64,
    }
    let mut entries = Vec::with_capacity(cd_entries);
    let mut pos = 0usize;
    let mut total_uncomp = 0u64;
    for _ in 0..cd_entries {
        if pos + 46 > cd.len() || read_u32_le(&cd[pos..pos + 4]) != 0x02014b50 {
            return Err("Повреждённая запись каталога ZIP".into());
        }
        let method = read_u16_le(&cd[pos + 10..pos + 12]);
        let comp_size = read_u32_le(&cd[pos + 20..pos + 24]) as u64;
        let uncomp_size = read_u32_le(&cd[pos + 24..pos + 28]) as u64;
        let name_len = read_u16_le(&cd[pos + 28..pos + 30]) as usize;
        let extra_len = read_u16_le(&cd[pos + 30..pos + 32]) as usize;
        let comment_len = read_u16_le(&cd[pos + 32..pos + 34]) as usize;
        let local_offset = read_u32_le(&cd[pos + 42..pos + 46]) as u64;
        if pos + 46 + name_len + extra_len + comment_len > cd.len() {
            return Err("Выход за границы каталога ZIP".into());
        }
        let name = std::str::from_utf8(&cd[pos + 46..pos + 46 + name_len])
            .map_err(|_| "Некорректное имя файла в ZIP")?;
        pos += 46 + name_len + extra_len + comment_len;
        if name.ends_with('/') {
            continue;
        }
        let rel = safe_relative_zip_path(name)
            .ok_or_else(|| format!("Небезопасный путь в архиве: {name}"))?;
        total_uncomp = total_uncomp
            .checked_add(uncomp_size)
            .filter(|&v| v <= MAX_UNCOMPRESSED_BYTES)
            .ok_or("Размер распакованного архива превышает лимит")?;
        entries.push(Entry {
            rel,
            method,
            comp_size,
            uncomp_size,
            local_offset,
        });
    }

    // Flatten a single shared top-level folder (common in GitHub release zips) so llama-server.exe sits at dest root.
    let strip_prefix: Option<std::ffi::OsString> =
        if !entries.is_empty() && entries.iter().all(|e| e.rel.components().count() >= 2) {
            let first = entries[0]
                .rel
                .components()
                .next()
                .map(|c| c.as_os_str().to_os_string());
            if first.as_ref().is_some_and(|root| {
                entries.iter().all(|e| {
                    e.rel.components().next().map(|c| c.as_os_str()) == Some(root.as_os_str())
                })
            }) {
                first
            } else {
                None
            }
        } else {
            None
        };

    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    for entry in entries {
        let rel = if let Some(ref prefix) = strip_prefix {
            entry.rel.strip_prefix(prefix).unwrap_or(&entry.rel)
        } else {
            &entry.rel
        };
        let target = dest.join(rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        file.seek(SeekFrom::Start(entry.local_offset))
            .map_err(|e| e.to_string())?;
        let mut lfh = [0u8; 30];
        file.read_exact(&mut lfh).map_err(|e| e.to_string())?;
        if read_u32_le(&lfh[0..4]) != 0x04034b50 {
            return Err("Повреждённый локальный заголовок ZIP".into());
        }
        let lfh_name_len = read_u16_le(&lfh[26..28]) as u64;
        let lfh_extra_len = read_u16_le(&lfh[28..30]) as u64;
        file.seek(SeekFrom::Current((lfh_name_len + lfh_extra_len) as i64))
            .map_err(|e| e.to_string())?;
        let mut out = fs::File::create(&target).map_err(|e| e.to_string())?;
        let mut limited = (&mut file).take(entry.comp_size);
        let written = match entry.method {
            0 => std::io::copy(&mut limited, &mut out).map_err(|e| e.to_string())?,
            8 => {
                let mut decoder = DeflateDecoder::new(limited);
                std::io::copy(&mut decoder, &mut out).map_err(|e| e.to_string())?
            }
            other => return Err(format!("Неподдерживаемый метод сжатия ZIP: {other}")),
        };
        if written != entry.uncomp_size {
            return Err("Несовпадение размера файла при распаковке ZIP".into());
        }
    }
    Ok(())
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

    let preferred = detect_preferred_backend(backend.as_deref()).await;
    emit("checking", "", &preferred, 0, 0);

    let client = reqwest::Client::builder()
        .user_agent("CosmoCode/0.1.2")
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;

    let release: Value = tokio::select! {
        _ = cancel.notified() => return Err("Установка отменена".into()),
        res = async {
            client
                .get(RELEASES_API)
                .header("Accept", "application/vnd.github+json")
                .send()
                .await
                .map_err(|_| "Нет соединения с GitHub для загрузки llama-server".to_string())?
                .error_for_status()
                .map_err(|e| format!("GitHub вернул ошибку: {e}"))?
                .json::<Value>()
                .await
                .map_err(|e| e.to_string())
        } => res?,
    };

    let tag = release["tag_name"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Не удалось определить последнюю версию llama-server")?
        .to_string();
    let assets: Vec<ReleaseAsset> = release["assets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let name = item["name"].as_str()?.to_string();
            let url = item["browser_download_url"].as_str()?.to_string();
            let size = item["size"].as_u64().unwrap_or(0);
            if url.starts_with("https://github.com/")
                || url.starts_with("https://objects.githubusercontent.com/")
            {
                Some(ReleaseAsset { name, url, size })
            } else {
                None
            }
        })
        .collect();

    let (chosen_backend, chosen_assets) = select_release_assets(&assets, &preferred)
        .ok_or("Не найден подходящий Windows x64 архив llama-server в последнем релизе")?;

    let total_bytes: u64 = chosen_assets.iter().map(|a| a.size).sum();
    let runtime_root = crate::storage::root(&app)?.join("runtime");
    fs::create_dir_all(&runtime_root).map_err(|e| e.to_string())?;
    let staging = runtime_root.join(format!(
        "llama-staging-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
    ));
    let zips_dir = staging.join("_zips");
    let extract_dir = staging.join("files");
    fs::create_dir_all(&zips_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&extract_dir).map_err(|e| e.to_string())?;

    let cleanup = |dir: &Path| {
        let _ = fs::remove_dir_all(dir);
    };

    let mut downloaded_total = 0u64;
    let mut last_emit = Instant::now();
    emit("downloading", &tag, &chosen_backend, 0, total_bytes);

    let mut zip_paths = Vec::new();
    for asset in &chosen_assets {
        let zip_file_path = zips_dir.join(&asset.name);
        let download = async {
            let mut resp = client
                .get(&asset.url)
                .send()
                .await
                .map_err(|e| e.to_string())?
                .error_for_status()
                .map_err(|e| e.to_string())?;
            let mut out = fs::File::create(&zip_file_path).map_err(|e| e.to_string())?;
            while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
                out.write_all(&chunk).map_err(|e| e.to_string())?;
                downloaded_total = downloaded_total.saturating_add(chunk.len() as u64);
                if last_emit.elapsed() > Duration::from_millis(150) {
                    emit(
                        "downloading",
                        &tag,
                        &chosen_backend,
                        downloaded_total,
                        total_bytes.max(downloaded_total),
                    );
                    last_emit = Instant::now();
                }
            }
            out.sync_all().map_err(|e| e.to_string())?;
            Ok(())
        };
        let res = cancellable(&cancel, download).await;
        if let Err(err) = res {
            cleanup(&staging);
            return Err(err);
        }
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
            extract_zip_safe(zp, &extract_dir_clone)?;
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Err(err) = extract_res {
        cleanup(&staging);
        return Err(err);
    }
    if !extract_dir.join("llama-server.exe").is_file() {
        cleanup(&staging);
        return Err("В скачанном архиве не найден llama-server.exe".into());
    }

    emit("verifying", &tag, &chosen_backend, total_bytes, total_bytes);
    let validation = tokio::select! {
        biased;
        _ = cancel.notified() => Err("Установка отменена".to_string()),
        result = crate::llama_engine::validate_installation(extract_dir.join("llama-server.exe")) => result,
    };
    if let Err(error) = validation {
        cleanup(&staging);
        return Err(error);
    }
    // Stop any active llama-server process before replacing runtime/llama on Windows.
    app.state::<crate::llama_engine::Engine>().shutdown();
    tokio::time::sleep(Duration::from_millis(200)).await;

    let final_dir = runtime_root.join("llama");
    let backup_dir = runtime_root.join("llama-previous");
    let _ = fs::remove_dir_all(&backup_dir);
    let had_previous = final_dir.exists();
    if had_previous {
        if let Err(e) = fs::rename(&final_dir, &backup_dir) {
            cleanup(&staging);
            return Err(format!("Не удалось заменить текущий llama-server: {e}"));
        }
    }
    if let Err(e) = fs::rename(&extract_dir, &final_dir) {
        if had_previous {
            let _ = fs::rename(&backup_dir, &final_dir);
        }
        cleanup(&staging);
        return Err(format!("Не удалось установить llama-server: {e}"));
    }
    if let Err(error) = crate::llama_engine::restart(&app).await {
        app.state::<crate::llama_engine::Engine>().shutdown();
        let failed = staging.join("failed-runtime");
        restore_runtime(&final_dir, &backup_dir, &failed, had_previous)?;
        cleanup(&staging);
        let _ = crate::llama_engine::restart(&app).await;
        return Err(format!(
            "Новый движок не прошёл проверку; прежняя установка восстановлена: {error}"
        ));
    }
    cleanup(&staging);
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
        let nvidia = json!({"gpus":[{"name":"NVIDIA RTX"}]});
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
    fn selects_cuda_with_cudart_vulkan_and_cpu_assets() {
        let assets = vec![
            ReleaseAsset {
                name: "llama-b5400-bin-win-cpu-x64.zip".into(),
                url: "u1".into(),
                size: 10,
            },
            ReleaseAsset {
                name: "llama-b5400-bin-win-vulkan-x64.zip".into(),
                url: "u2".into(),
                size: 20,
            },
            ReleaseAsset {
                name: "llama-b5400-bin-win-cuda-12.4-x64.zip".into(),
                url: "u3".into(),
                size: 30,
            },
            ReleaseAsset {
                name: "cudart-llama-bin-win-cuda-12.4-x64.zip".into(),
                url: "u4".into(),
                size: 40,
            },
        ];
        let (b, list) = select_release_assets(&assets, "cuda").unwrap();
        assert_eq!(b, "cuda");
        assert_eq!(list.len(), 2);
        let (b, list) = select_release_assets(&assets, "vulkan").unwrap();
        assert_eq!(b, "vulkan");
        assert_eq!(list.len(), 1);
        let (b, list) = select_release_assets(&assets, "cpu").unwrap();
        assert_eq!(b, "cpu");
        assert_eq!(list.len(), 1);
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
        buf.extend_from_slice(&0u32.to_le_bytes());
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
        buf.extend_from_slice(&0u32.to_le_bytes());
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
        assert!(safe_relative_zip_path("../evil.exe").is_none());
        assert!(safe_relative_zip_path("C:/evil.exe").is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
