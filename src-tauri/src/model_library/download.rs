use super::manifest::publish_manifest;
// Resumable transfer and activation; command ownership/cancellation state stays in the facade.
use super::manifest::{file_sha256, is_file_complete_async, partial_path, resolve_url};
use super::{DownloadControl, InstalledModel, ModelFile, PendingManifest, PENDING_MANIFEST};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tauri::Emitter;

pub(super) async fn execute_download(
    app: tauri::AppHandle,
    base: PathBuf,
    folder: PathBuf,
    manifest: PendingManifest,
    cancel: Arc<DownloadControl>,
) -> Result<(), String> {
    let id = manifest.id.clone();
    let total = manifest.total_bytes;
    let download = async {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(90))
            .build()
            .map_err(|e| e.to_string())?;
        let mut completed = 0u64;
        let mut last = std::time::Instant::now() - Duration::from_secs(1);
        for entry in &manifest.files {
            let path = folder.join(&entry.path);
            fs::create_dir_all(path.parent().ok_or("Некорректный путь")?)
                .map_err(|e| e.to_string())?;
            if is_file_complete_async(path.clone(), entry.bytes, entry.sha256.clone()).await {
                completed = completed.saturating_add(entry.bytes);
                let _ = app.emit(
                    "model-library-progress",
                    serde_json::json!({
                        "id": id,
                        "downloadedBytes": completed,
                        "totalBytes": total,
                        "file": entry.path,
                    }),
                );
                continue;
            }
            fetch_file(
                &client,
                resolve_url(&manifest.repo, &manifest.revision, &entry.path)?,
                &path,
                entry,
                |count| {
                    if last.elapsed() > Duration::from_millis(150) {
                        let _ = app.emit(
                            "model-library-progress",
                            serde_json::json!({
                                "id": id,
                                "downloadedBytes": completed + count,
                                "totalBytes": total,
                                "file": entry.path,
                            }),
                        );
                        last = std::time::Instant::now();
                    }
                },
            )
            .await?;
            completed = completed.saturating_add(entry.bytes);
        }
        let installed = InstalledModel {
            id: manifest.id.clone(),
            repo: manifest.repo.clone(),
            revision: manifest.revision.clone(),
            task: manifest.task.clone(),
            family: manifest.family.clone(),
            billions: manifest.billions,
            bytes: total,
            files: manifest.files.clone(),
            installed_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
            alias: None,
        };
        publish_manifest(&folder, &installed)?;
        let _ = fs::remove_file(folder.join(PENDING_MANIFEST));
        Ok(())
    };
    let result = tokio::select! {
        _ = cancel.notified() => Err(cancel.stopped_error()),
        value = download => value,
    };
    settle_download(&base, &folder, result)
}

pub(super) fn settle_download(
    base: &Path,
    folder: &Path,
    result: Result<(), String>,
) -> Result<(), String> {
    // A stop arriving just as installation commits must not delete a finished model.
    if result
        .as_ref()
        .is_err_and(|error| error == "download_cancelled" || error == "download_paused")
        && folder.join("installed.json").is_file()
    {
        return Ok(());
    }
    // Pause/network errors preserve the manifest and partial files for Range resume.
    if result
        .as_ref()
        .is_err_and(|error| error == "download_cancelled")
        && fs::canonicalize(folder).is_ok_and(|path| path.parent() == Some(base))
    {
        fs::remove_dir_all(folder).map_err(|error| error.to_string())?;
    }
    result
}

pub(super) async fn fetch_file(
    client: &reqwest::Client,
    url: reqwest::Url,
    path: &Path,
    expected: &ModelFile,
    mut progress: impl FnMut(u64),
) -> Result<(), String> {
    let partial = partial_path(path)?;
    let mut existing = fs::metadata(&partial)
        .ok()
        .filter(|meta| meta.is_file())
        .map(|meta| meta.len())
        .unwrap_or(0);

    if existing > expected.bytes {
        let _ = fs::remove_file(&partial);
        existing = 0;
    }

    // If the .part file already holds all expected bytes, verify and promote it without hitting the network.
    if existing == expected.bytes && expected.bytes > 0 {
        let valid = expected.sha256.as_ref().map_or(true, |sha| {
            file_sha256(&partial).is_ok_and(|actual| actual.eq_ignore_ascii_case(sha))
        });
        if valid {
            progress(expected.bytes);
            fs::rename(&partial, path).map_err(|e| e.to_string())?;
            return Ok(());
        }
        let _ = fs::remove_file(&partial);
        existing = 0;
    }

    let mut request = client.get(url.clone());
    if existing > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={existing}-"));
    }
    let mut response = request.send().await.map_err(|e| e.to_string())?;

    // Handle 416 Range Not Satisfiable by restarting from byte 0.
    if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing > 0 {
        let _ = fs::remove_file(&partial);
        existing = 0;
        response = client.get(url).send().await.map_err(|e| e.to_string())?;
    }
    let mut response = response.error_for_status().map_err(|e| e.to_string())?;

    let resuming = existing > 0
        && response.status() == reqwest::StatusCode::PARTIAL_CONTENT
        && response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|cr| cr.starts_with(&format!("bytes {existing}-")));

    let (mut file, mut count) = if resuming {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .open(&partial)
            .map_err(|e| e.to_string())?;
        f.seek(SeekFrom::End(0)).map_err(|e| e.to_string())?;
        progress(existing);
        (f, existing)
    } else {
        let f = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&partial)
            .map_err(|e| e.to_string())?;
        (f, 0u64)
    };

    let mut hash = if !resuming { Some(Sha256::new()) } else { None };
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        count += chunk.len() as u64;
        if count > expected.bytes {
            drop(file);
            let _ = fs::remove_file(&partial);
            return Err("Размер файла изменился".into());
        }
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        if let Some(h) = hash.as_mut() {
            h.update(&chunk);
        }
        progress(count);
    }

    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);

    if count != expected.bytes {
        // Keep partial file on unexpected truncation so next resume can continue if shorter.
        if count > expected.bytes {
            let _ = fs::remove_file(&partial);
        }
        return Err("Проверка целостности модели не пройдена".into());
    }

    if let Some(sha) = expected.sha256.as_ref() {
        let actual = match hash {
            Some(h) => format!("{:x}", h.finalize()),
            None => crate::fs_util::file_sha256_async(partial.clone()).await?,
        };
        if !sha.eq_ignore_ascii_case(&actual) {
            let _ = fs::remove_file(&partial);
            return Err("Проверка целостности модели не пройдена".into());
        }
    }

    fs::rename(&partial, path).map_err(|e| e.to_string())?;
    Ok(())
}
