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
            vision_companion: manifest.vision_companion.clone(),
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
    // Retry the original immutable URL, not an expiring CDN redirect. Each attempt
    // reopens the verified .part offset, so a body disconnect does not restart GBs.
    for attempt in 0..3 {
        match fetch_file_once(client, url.clone(), path, expected, &mut progress).await {
            Err(error) if error.starts_with("DOWNLOAD_NETWORK:") && attempt < 2 => {
                tokio::time::sleep(Duration::from_millis(500 * (attempt + 1))).await;
            }
            result => return result,
        }
    }
    unreachable!()
}

async fn fetch_file_once(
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
        let valid = expected.sha256.as_ref().is_none_or(|sha| {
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

    let mut request = client
        .get(url.clone())
        .header(reqwest::header::ACCEPT_ENCODING, "identity");
    if existing > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={existing}-"));
    }
    let mut response = request
        .send()
        .await
        .map_err(|_| "DOWNLOAD_NETWORK: connection interrupted; retry to resume".to_owned())?;

    // Handle 416 Range Not Satisfiable by restarting from byte 0.
    if response.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE && existing > 0 {
        let _ = fs::remove_file(&partial);
        existing = 0;
        response = client
            .get(url)
            .header(reqwest::header::ACCEPT_ENCODING, "identity")
            .send()
            .await
            .map_err(|_| "DOWNLOAD_NETWORK: connection interrupted; retry to resume".to_owned())?;
    }
    let mut response = response.error_for_status().map_err(|e| e.to_string())?;

    let resuming = existing > 0
        && response.status() == reqwest::StatusCode::PARTIAL_CONTENT
        && response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|cr| cr.starts_with(&format!("bytes {existing}-")));

    if response.status() == reqwest::StatusCode::PARTIAL_CONTENT && !resuming {
        return Err("DOWNLOAD_RANGE_INVALID".into());
    }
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
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "DOWNLOAD_NETWORK: response interrupted; retry to resume".to_owned())?
    {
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
        return Err("DOWNLOAD_NETWORK: response truncated; retry to resume".into());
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

#[cfg(test)]
mod transfer_tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;

    fn fixture() -> (PathBuf, ModelFile) {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root =
            std::env::temp_dir().join(format!("cosmocode-resume-{}-{nonce}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let expected:ModelFile=serde_json::from_value(serde_json::json!({"path":"fixture.gguf","bytes":8,"sha256":format!("{:x}",Sha256::digest(b"abcdefgh"))})).unwrap();
        (root, expected)
    }

    #[tokio::test]
    async fn interrupted_body_resumes_exact_bytes_and_verifies_digest() {
        let (root, expected) = fixture();
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap();
        let worker = std::thread::spawn(move || {
            for index in 0..2 {
                let (mut socket, _) = server.accept().unwrap();
                let mut request = [0; 4096];
                let n = socket.read(&mut request).unwrap();
                let text = String::from_utf8_lossy(&request[..n]).to_ascii_lowercase();
                if index == 0 {
                    assert!(!text.contains("range:"));
                    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 8\r\nConnection: close\r\n\r\nabcd").unwrap();
                } else {
                    assert!(text.contains("range: bytes=4-"));
                    socket.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Length: 4\r\nContent-Range: bytes 4-7/8\r\nConnection: close\r\n\r\nefgh").unwrap();
                }
            }
        });
        let file = root.join("fixture.gguf");
        let mut progress = Vec::new();
        fetch_file(
            &reqwest::Client::new(),
            format!("http://{addr}/fixture").parse().unwrap(),
            &file,
            &expected,
            |n| progress.push(n),
        )
        .await
        .unwrap();
        worker.join().unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"abcdefgh");
        assert!(!partial_path(&file).unwrap().exists());
        assert_eq!(progress.last(), Some(&8));
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn wrong_range_never_replaces_preserved_partial_or_publishes_model() {
        let (root, expected) = fixture();
        let file = root.join("fixture.gguf");
        let partial = partial_path(&file).unwrap();
        fs::write(&partial, b"bad").unwrap();
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap();
        let worker = std::thread::spawn(move || {
            let (mut socket, _) = server.accept().unwrap();
            let mut request = [0; 4096];
            assert!(socket.read(&mut request).unwrap() > 0);
            socket.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Length: 4\r\nContent-Range: bytes 4-7/8\r\nConnection: close\r\n\r\nefgh").unwrap();
        });
        let error = fetch_file(
            &reqwest::Client::new(),
            format!("http://{addr}/fixture").parse().unwrap(),
            &file,
            &expected,
            |_| {},
        )
        .await
        .unwrap_err();
        assert_eq!(error, "DOWNLOAD_RANGE_INVALID");
        assert!(!file.exists());
        assert_eq!(fs::read(&partial).unwrap(), b"bad");
        worker.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
