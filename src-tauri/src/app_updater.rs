use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tauri::Emitter;
use tokio::sync::Notify;

const REPO_API_RELEASES: &str = "https://api.github.com/repos/melonqww/CosmoCode/releases?per_page=15";
const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

static UPDATE_CANCELED: AtomicBool = AtomicBool::new(false);
static UPDATE_DOWNLOADING: AtomicBool = AtomicBool::new(false);
static UPDATE_CANCEL_NOTIFY: LazyLock<Notify> = LazyLock::new(Notify::new);

struct DownloadGuard;
impl Drop for DownloadGuard {
    fn drop(&mut self) {
        UPDATE_DOWNLOADING.store(false, Ordering::SeqCst);
    }
}

async fn wait_update_cancel() {
    loop {
        let notified = UPDATE_CANCEL_NOTIFY.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        if UPDATE_CANCELED.load(Ordering::SeqCst) {
            return;
        }
        notified.await;
    }
}

fn updates_dir(root: &Path) -> PathBuf {
    root.join("updates")
}

fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let cleaned = raw.trim().trim_start_matches(['v', 'V']);
    let core = cleaned.split(['-', '+']).next().unwrap_or(cleaned);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub fn is_newer_version(latest: &str, current: &str) -> bool {
    match (parse_semver(latest), parse_semver(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

fn sanitize_version_tag(version: &str) -> String {
    version
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-' || *c == '_')
        .collect()
}

fn is_allowed_download_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("https://github.com/melonqww/cosmocode/")
        || lower.starts_with("https://objects.githubusercontent.com/")
        || lower.starts_with("https://release-assets.githubusercontent.com/")
}

fn github_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(format!("CosmoCode/{CURRENT_VERSION}"))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

fn extract_sha256_for_asset(text: &str, asset_name: &str) -> Option<String> {
    let target = asset_name.to_ascii_lowercase();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let tokens: Vec<&str> = trimmed.split_whitespace().collect();
        if let Some(first) = tokens.first() {
            if first.len() == 64 && first.chars().all(|c| c.is_ascii_hexdigit()) {
                if tokens.len() == 1
                    || tokens
                        .iter()
                        .skip(1)
                        .any(|tok| tok.trim_start_matches('*').to_ascii_lowercase().ends_with(&target))
                {
                    return Some(first.to_ascii_lowercase());
                }
            }
        }
    }
    None
}

fn find_installer_asset(release: &Value) -> Option<&Value> {
    release["assets"].as_array()?.iter().find(|a| {
        let name = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
        name.ends_with(".exe") && (name.contains("setup") || name.contains("cosmocode"))
    })
}

fn select_latest_release<'a>(
    releases: &'a [Value],
    current_version: &str,
) -> Option<(&'a Value, &'a Value, String)> {
    let mut best: Option<((u64, u64, u64, bool), &'a Value, &'a Value, String)> = None;
    for release in releases {
        if release["draft"].as_bool() == Some(true) {
            continue;
        }
        let tag = release["tag_name"].as_str().unwrap_or("").trim();
        let version = tag.trim_start_matches(['v', 'V']).to_string();
        let Some((maj, min, patch)) = parse_semver(&version) else {
            continue;
        };
        if !is_newer_version(&version, current_version) {
            continue;
        }
        let Some(asset) = find_installer_asset(release) else {
            continue;
        };
        let is_stable = release["prerelease"].as_bool() != Some(true) && !version.contains('-');
        let rank = (maj, min, patch, is_stable);
        if best.as_ref().is_none_or(|(best_rank, _, _, _)| rank > *best_rank) {
            best = Some((rank, release, asset, version));
        }
    }
    best.map(|(_, release, asset, version)| (release, asset, version))
}

#[tauri::command]
pub async fn app_update_check(app: tauri::AppHandle) -> Result<Value, String> {
    let root = crate::storage::root(&app)?;
    let client = github_client()?;
    let resp = client
        .get(REPO_API_RELEASES)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Не удалось проверить обновления: {e}"))?;

    if !resp.status().is_success() {
        return Ok(json!({
            "available": false,
            "currentVersion": CURRENT_VERSION,
            "latestVersion": CURRENT_VERSION,
        }));
    }

    let releases_val: Value = resp
        .json()
        .await
        .map_err(|e| format!("Некорректный ответ GitHub Releases: {e}"))?;
    let releases = releases_val.as_array().cloned().unwrap_or_default();

    let Some((release, asset, latest_version)) = select_latest_release(&releases, CURRENT_VERSION)
    else {
        return Ok(json!({
            "available": false,
            "currentVersion": CURRENT_VERSION,
            "latestVersion": CURRENT_VERSION,
        }));
    };

    let tag = release["tag_name"].as_str().unwrap_or("").trim();
    let assets = release["assets"].as_array().cloned().unwrap_or_default();

    let asset_name = asset["name"].as_str().unwrap_or("CosmoCode-setup.exe").to_string();
    let asset_url = asset["browser_download_url"].as_str().unwrap_or("").to_string();
    let asset_size = asset["size"].as_u64().unwrap_or(0);
    if !is_allowed_download_url(&asset_url) {
        return Err("Недопустимый URL установщика обновления.".into());
    }

    // Optional SHA-256 verification if a checksum file is published with the release
    let mut expected_sha256: Option<String> = None;
    if let Some(sum_asset) = assets.iter().find(|a| {
        let n = a["name"].as_str().unwrap_or("").to_ascii_lowercase();
        n.ends_with(".sha256") || n.contains("sha256")
    }) {
        if let Some(sum_url) = sum_asset["browser_download_url"].as_str() {
            if is_allowed_download_url(sum_url) {
                if let Ok(sum_resp) = client.get(sum_url).send().await {
                    if let Ok(sum_text) = sum_resp.text().await {
                        expected_sha256 = extract_sha256_for_asset(&sum_text, &asset_name);
                    }
                }
            }
        }
    }

    let safe_ver = sanitize_version_tag(&latest_version);
    let target_path = updates_dir(&root).join(format!("CosmoCode_{safe_ver}_setup.exe"));
    let already_downloaded = target_path.is_file()
        && fs::metadata(&target_path)
            .map(|m| asset_size == 0 || m.len() == asset_size)
            .unwrap_or(false);

    Ok(json!({
        "available": true,
        "currentVersion": CURRENT_VERSION,
        "latestVersion": latest_version,
        "releaseName": release["name"].as_str().unwrap_or(tag),
        "releaseUrl": release["html_url"].as_str().unwrap_or("https://github.com/melonqww/CosmoCode/releases/latest"),
        "notes": release["body"].as_str().unwrap_or(""),
        "assetName": asset_name,
        "assetUrl": asset_url,
        "assetSize": asset_size,
        "expectedSha256": expected_sha256,
        "downloadedPath": if already_downloaded { Some(target_path.to_string_lossy().to_string()) } else { None::<String> },
    }))
}

#[tauri::command]
pub async fn app_update_download(
    app: tauri::AppHandle,
    url: String,
    version: String,
    expected_sha256: Option<String>,
) -> Result<Value, String> {
    if !is_allowed_download_url(&url) {
        return Err("Недопустимый источник обновления.".into());
    }
    if UPDATE_DOWNLOADING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("Загрузка обновления уже выполняется.".into());
    }
    let _guard = DownloadGuard;
    UPDATE_CANCELED.store(false, Ordering::SeqCst);

    let result = async {
        let root = crate::storage::root(&app)?;
        let dir = updates_dir(&root);
        fs::create_dir_all(&dir).map_err(|e| format!("Не удалось создать папку обновлений: {e}"))?;

        let safe_ver = sanitize_version_tag(&version);
        let final_path = dir.join(format!("CosmoCode_{safe_ver}_setup.exe"));
        let part_path = dir.join(format!("CosmoCode_{safe_ver}_setup.exe.part"));

        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(60))
            .user_agent(format!("CosmoCode/{CURRENT_VERSION}"))
            .build()
            .map_err(|e| format!("HTTP client error: {e}"))?;

        let mut resp = tokio::select! {
            biased;
            _ = wait_update_cancel() => {
                let _ = app.emit(
                    "cosmocode-app-update-progress",
                    json!({ "status": "canceled", "version": version }),
                );
                return Ok(json!({ "status": "canceled", "version": version }));
            }
            res = client.get(&url).send() => res.map_err(|e| format!("Ошибка загрузки обновления: {e}"))?,
        };

        if !resp.status().is_success() {
            return Err(format!("GitHub вернул HTTP {}", resp.status().as_u16()));
        }

        let total = resp.content_length().unwrap_or(0);
        let mut file = fs::File::create(&part_path)
            .map_err(|e| format!("Не удалось создать файл обновления: {e}"))?;
        let mut hasher = Sha256::new();
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now() - Duration::from_secs(1);

        let _ = app.emit(
            "cosmocode-app-update-progress",
            json!({
                "status": "downloading",
                "version": version,
                "downloaded": 0,
                "total": total,
                "percent": 0,
            }),
        );

        loop {
            let chunk = tokio::select! {
                biased;
                _ = wait_update_cancel() => {
                    drop(file);
                    let _ = fs::remove_file(&part_path);
                    let _ = app.emit(
                        "cosmocode-app-update-progress",
                        json!({ "status": "canceled", "version": version }),
                    );
                    return Ok(json!({ "status": "canceled", "version": version }));
                }
                next = resp.chunk() => match next {
                    Ok(Some(chunk)) => chunk,
                    Ok(None) => break,
                    Err(e) => {
                        drop(file);
                        let _ = fs::remove_file(&part_path);
                        return Err(format!("Обрыв загрузки обновления: {e}"));
                    }
                },
            };
            file.write_all(&chunk)
                .map_err(|e| format!("Ошибка записи файла обновления: {e}"))?;
            hasher.update(&chunk);
            downloaded += chunk.len() as u64;

            if last_emit.elapsed() >= Duration::from_millis(120) {
                let percent = if total > 0 {
                    ((downloaded as f64 / total as f64) * 100.0).min(99.0).round() as u64
                } else {
                    0
                };
                let _ = app.emit(
                    "cosmocode-app-update-progress",
                    json!({
                        "status": "downloading",
                        "version": version,
                        "downloaded": downloaded,
                        "total": total,
                        "percent": percent,
                    }),
                );
                last_emit = Instant::now();
            }
        }
        file.flush().map_err(|e| format!("Ошибка сохранения файла: {e}"))?;
        drop(file);

        let actual_sha = format!("{:x}", hasher.finalize());
        if let Some(expected) = expected_sha256.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if !actual_sha.eq_ignore_ascii_case(expected) {
                let _ = fs::remove_file(&part_path);
                return Err("Контрольная сумма SHA-256 обновления не совпала.".into());
            }
        }

        let _ = fs::remove_file(&final_path);
        fs::rename(&part_path, &final_path)
            .map_err(|e| format!("Не удалось завершить сохранение обновления: {e}"))?;

        let path_str = final_path.to_string_lossy().to_string();
        let _ = app.emit(
            "cosmocode-app-update-progress",
            json!({
                "status": "ready",
                "version": version,
                "downloaded": downloaded,
                "total": if total > 0 { total } else { downloaded },
                "percent": 100,
                "path": path_str,
            }),
        );

        Ok(json!({
            "status": "ready",
            "version": version,
            "path": path_str,
            "sha256": actual_sha,
        }))
    }
    .await;

    if let Err(ref err) = result {
        let _ = app.emit(
            "cosmocode-app-update-progress",
            json!({ "status": "error", "version": version, "error": err }),
        );
    }
    result
}

#[tauri::command]
pub fn app_update_cancel() -> Result<(), String> {
    UPDATE_CANCELED.store(true, Ordering::SeqCst);
    UPDATE_CANCEL_NOTIFY.notify_waiters();
    Ok(())
}

fn build_windows_update_script(pid: u32, installer_clean: &Path, exe_clean: &Path) -> Vec<u8> {
    let esc = |p: &Path| p.to_string_lossy().replace('\'', "''");
    let script = format!(
        "$targetPid = {pid}\n\
         $installer = '{installer}'\n\
         $exe = '{exe}'\n\
         for ($i = 0; $i -lt 40; $i++) {{\n\
           if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) {{ break }}\n\
           Start-Sleep -Milliseconds 300\n\
         }}\n\
         try {{\n\
           Start-Process -FilePath $installer -ArgumentList '/S' -Wait\n\
         }} catch {{}}\n\
         if (Test-Path $exe) {{\n\
           Start-Process -FilePath $exe\n\
         }}\n\
         Remove-Item -Path $installer -Force -ErrorAction SilentlyContinue\n\
         Remove-Item -Path $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue\n",
        pid = pid,
        installer = esc(installer_clean),
        exe = esc(exe_clean),
    );
    // Windows PowerShell 5.1 reads -File scripts as ANSI unless a UTF-8 BOM is present.
    let mut bytes = Vec::with_capacity(3 + script.len());
    bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    bytes.extend_from_slice(script.as_bytes());
    bytes
}

#[tauri::command]
pub fn app_update_install(app: tauri::AppHandle, installer_path: String) -> Result<(), String> {
    let root = crate::storage::root(&app)?;
    let updates = updates_dir(&root)
        .canonicalize()
        .map_err(|e| format!("Папка обновлений недоступна: {e}"))?;
    let installer = PathBuf::from(&installer_path)
        .canonicalize()
        .map_err(|e| format!("Файл установщика не найден: {e}"))?;
    if !installer.starts_with(&updates) || !installer.is_file() {
        return Err("Установщик должен находиться в папке обновлений CosmoCode.".into());
    }

    let exe_path = std::env::current_exe()
        .map_err(|e| format!("Не удалось определить путь приложения: {e}"))?;
    let pid = std::process::id();

    let installer_clean = crate::fs_util::strip_windows_prefix(&installer);
    let exe_clean = crate::fs_util::strip_windows_prefix(&exe_path);
    let script_path = std::env::temp_dir().join(format!("cosmocode-update-{pid}.ps1"));
    let script_bytes = build_windows_update_script(pid, &installer_clean, &exe_clean);
    fs::write(&script_path, &script_bytes)
        .map_err(|e| format!("Не удалось подготовить установку обновления: {e}"))?;

    let mut cmd = std::process::Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-WindowStyle",
        "Hidden",
        "-File",
        &script_path.to_string_lossy(),
    ])
    .stdin(std::process::Stdio::null())
    .stdout(std::process::Stdio::null())
    .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.spawn()
        .map_err(|e| format!("Не удалось запустить установщик: {e}"))?;

    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_works() {
        assert!(is_newer_version("0.1.2", "0.1.1"));
        assert!(is_newer_version("v0.2.0", "0.1.9"));
        assert!(is_newer_version("1.0.0", "0.9.9"));
        assert!(!is_newer_version("0.1.1", "0.1.1"));
        assert!(!is_newer_version("0.1.0", "0.1.1"));
    }

    #[test]
    fn extracts_sha256_for_asset() {
        let hash = "a".repeat(64);
        let text = format!("{hash}  CosmoCode_0.1.2_x64-setup.exe\n");
        assert_eq!(
            extract_sha256_for_asset(&text, "CosmoCode_0.1.2_x64-setup.exe").as_deref(),
            Some(hash.as_str())
        );
    }

    #[test]
    fn selects_newest_non_draft_beta_or_stable_release() {
        let releases = vec![
            json!({
                "tag_name": "v0.3.0-beta",
                "draft": true,
                "prerelease": true,
                "assets": [{"name": "CosmoCode_0.3.0_x64-setup.exe", "browser_download_url": "https://github.com/melonqww/CosmoCode/releases/download/v0.3.0-beta/CosmoCode_0.3.0_x64-setup.exe"}]
            }),
            json!({
                "tag_name": "v0.1.3-beta",
                "draft": false,
                "prerelease": true,
                "assets": [{"name": "CosmoCode_0.1.3_x64-setup.exe", "browser_download_url": "https://github.com/melonqww/CosmoCode/releases/download/v0.1.3-beta/CosmoCode_0.1.3_x64-setup.exe"}]
            }),
            json!({
                "tag_name": "v0.1.2-beta",
                "draft": false,
                "prerelease": true,
                "assets": [{"name": "CosmoCode_0.1.2_x64-setup.exe", "browser_download_url": "https://github.com/melonqww/CosmoCode/releases/download/v0.1.2-beta/CosmoCode_0.1.2_x64-setup.exe"}]
            }),
        ];
        let (_, asset, version) = select_latest_release(&releases, "0.1.2").expect("should find 0.1.3-beta");
        assert_eq!(version, "0.1.3-beta");
        assert_eq!(asset["name"], "CosmoCode_0.1.3_x64-setup.exe");
        assert!(select_latest_release(&releases, "0.1.3").is_none());
    }

    #[test]
    fn windows_update_script_has_utf8_bom_and_escapes_cyrillic_and_quotes() {
        let bytes = build_windows_update_script(
            4242,
            Path::new(r"C:\Users\Иван O'Brien\AppData\Local\CosmoCode\updates\setup.exe"),
            Path::new(r"C:\Users\Иван O'Brien\AppData\Local\CosmoCode\CosmoCode.exe"),
        );
        assert!(bytes.starts_with(&[0xEF, 0xBB, 0xBF]));
        let text = std::str::from_utf8(&bytes[3..]).expect("valid utf-8 script");
        assert!(text.contains(r"C:\Users\Иван O''Brien\AppData\Local\CosmoCode\updates\setup.exe"));
        assert!(text.contains(r"C:\Users\Иван O''Brien\AppData\Local\CosmoCode\CosmoCode.exe"));
    }

    #[tokio::test]
    async fn cancel_signal_interrupts_pending_download_wait() {
        UPDATE_CANCELED.store(false, Ordering::SeqCst);
        let waiter = tokio::spawn(wait_update_cancel());
        tokio::task::yield_now().await;
        app_update_cancel().unwrap();
        tokio::time::timeout(Duration::from_secs(2), waiter)
            .await
            .expect("cancel must wake immediately")
            .unwrap();
        UPDATE_CANCELED.store(false, Ordering::SeqCst);
    }
}
