//! Pinned official stable-diffusion.cpp runtime installer.
use crate::{runtime_install, sd_runtime};
use serde::Serialize;
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Emitter, State};
use tokio::sync::Notify;
#[derive(Default)]
pub struct SdInstallState(pub Mutex<Option<Arc<Notify>>>);
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SdRuntimeStatus {
    pub installed: bool,
    pub path: Option<String>,
    pub backend: Option<String>,
    pub source: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SdInstallProgress {
    pub stage: String,
    pub version: String,
    pub backend: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SdInstallResult {
    pub version: String,
    pub backend: String,
    pub path: String,
}
pub(crate) fn discover_sd_cli(app: &tauri::AppHandle) -> Option<(PathBuf, &'static str)> {
    sd_runtime::discover(app)
}
fn extract_zip_bounded(zip_path: &Path, dest: &Path) -> Result<(), String> {
    runtime_install::extract_zip(zip_path, dest, true)
}
#[tauri::command]
pub async fn sd_runtime_status(app: tauri::AppHandle) -> Result<SdRuntimeStatus, String> {
    if let Some((path, source)) = discover_sd_cli(&app) {
        let meta: Value = serde_json::from_slice(
            &fs::read(path.parent().unwrap().join("engine-meta.json"))
                .map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        return Ok(SdRuntimeStatus {
            installed: true,
            path: Some(path.to_string_lossy().into()),
            backend: meta["backend"].as_str().map(str::to_owned),
            source: Some(source.into()),
        });
    }
    Ok(SdRuntimeStatus {
        installed: false,
        path: None,
        backend: None,
        source: None,
    })
}
async fn install_sd_engine_inner(
    app: tauri::AppHandle,
    backend: Option<String>,
    state: State<'_, SdInstallState>,
) -> Result<SdInstallResult, String> {
    let cancel = Arc::new(Notify::new());
    {
        let mut g = state.0.lock().map_err(|_| "SD_STATE_UNAVAILABLE")?;
        if g.is_some() {
            return Err("SD_INSTALL_BUSY".into());
        }
        *g = Some(cancel.clone());
    }
    struct Guard<'a>(&'a SdInstallState);
    impl Drop for Guard<'_> {
        fn drop(&mut self) {
            if let Ok(mut g) = self.0 .0.lock() {
                *g = None;
            }
        }
    }
    let _guard = Guard(&state);
    let hardware = crate::hardware::computer_hardware()
        .await
        .unwrap_or(Value::Null);
    let chosen = sd_runtime::backend(backend.as_deref(), &hardware);
    let pins = sd_runtime::assets(&chosen);
    let version = sd_runtime::TAG.to_owned();
    let total: u64 = pins.iter().map(|a| a.size).sum();
    let emit = |stage: &str, n: u64| {
        let _ = app.emit(
            "sd-install-progress",
            SdInstallProgress {
                stage: stage.into(),
                version: version.clone(),
                backend: chosen.clone(),
                downloaded_bytes: n,
                total_bytes: total,
            },
        );
    };
    emit("checking", 0);
    let root = crate::storage::root(&app)?;
    runtime_install::cleanup_stale(&root, "sd-stage-");
    let mut stage = runtime_install::TempDir::new(&root, "sd-stage-")?;
    let unpack = stage.path().join("unpacked");
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(90))
        .build()
        .map_err(|_| "SD_HTTP_CLIENT")?;
    let mut downloaded = 0u64;
    for a in pins {
        let archive = stage.path().join(a.name);
        let previous = downloaded;
        let mut last = Instant::now();
        runtime_install::download_verified(
            &client,
            &sd_runtime::asset_url(a),
            &archive,
            a.size,
            a.sha256,
            &cancel,
            |n| {
                downloaded = previous + n;
                if last.elapsed() > Duration::from_millis(160) {
                    emit("downloading", downloaded);
                    last = Instant::now();
                }
            },
        )
        .await?;
        emit("extracting", downloaded);
        extract_zip_bounded(&archive, &unpack)?;
    }
    emit("verifying", total);
    sd_runtime::write_receipt(&unpack, &chosen)?;
    let (candidate, _) = sd_runtime::trusted_in(&unpack).ok_or("SD_UNTRUSTED_RUNTIME")?;
    let valid = tokio::select! {_=cancel.notified()=>return Err("SD_CANCELLED".into()),v=sd_runtime::probe(&candidate)=>v};
    if !valid {
        return Err("SD_VERIFY_FAILED".into());
    }
    tokio::select! { biased; _ = cancel.notified() => return Err("SD_CANCELLED".into()), _ = std::future::ready(()) => {} }
    let sd = root.join("sd");
    let backup = stage.path().join("previous");
    let had_old = sd.exists();
    if had_old {
        fs::rename(&sd, &backup).map_err(|e| e.to_string())?;
    }
    if let Err(e) = fs::rename(&unpack, &sd) {
        if had_old {
            if let Err(restore) = fs::rename(&backup, &sd) {
                stage.keep();
                return Err(format!("SD_ACTIVATION_ROLLBACK_FAILED: {e}; {restore}"));
            }
        }
        return Err("SD_ACTIVATION_FAILED".into());
    }
    let name = candidate.file_name().ok_or("SD_VERIFY_FAILED")?;
    emit("completed", total);
    Ok(SdInstallResult {
        version,
        backend: chosen,
        path: sd.join(name).to_string_lossy().into(),
    })
}
#[tauri::command]
pub fn cancel_sd_install(state: State<'_, SdInstallState>) -> Result<(), String> {
    if let Ok(g) = state.0.lock() {
        if let Some(n) = g.as_ref() {
            n.notify_one();
        }
    }
    Ok(())
}
#[cfg(test)]
mod security_baseline {
    use super::*;
    use std::io::Write;
    fn zip(entries: &[(&str, &[u8], u32, u32)]) -> Vec<u8> {
        let mut v = Vec::new();
        let mut central = Vec::new();
        for (name, data, size, crc) in entries {
            let off = v.len() as u32;
            let n = name.as_bytes();
            v.extend_from_slice(&0x04034b50u32.to_le_bytes());
            v.extend_from_slice(&20u16.to_le_bytes());
            v.extend_from_slice(&[0; 4]);
            v.extend_from_slice(&[0; 4]);
            v.extend_from_slice(&crc.to_le_bytes());
            v.extend_from_slice(&(data.len() as u32).to_le_bytes());
            v.extend_from_slice(&size.to_le_bytes());
            v.extend_from_slice(&(n.len() as u16).to_le_bytes());
            v.extend_from_slice(&[0; 2]);
            v.extend_from_slice(n);
            v.extend_from_slice(data);
            central.extend_from_slice(&0x02014b50u32.to_le_bytes());
            central.extend_from_slice(&[20, 0, 20, 0]);
            central.extend_from_slice(&[0; 8]);
            central.extend_from_slice(&crc.to_le_bytes());
            central.extend_from_slice(&(data.len() as u32).to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&(n.len() as u16).to_le_bytes());
            central.extend_from_slice(&[0; 12]);
            central.extend_from_slice(&off.to_le_bytes());
            central.extend_from_slice(n);
        }
        let off = v.len() as u32;
        v.extend_from_slice(&central);
        v.extend_from_slice(&0x06054b50u32.to_le_bytes());
        v.extend_from_slice(&[0; 4]);
        v.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        v.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        v.extend_from_slice(&(central.len() as u32).to_le_bytes());
        v.extend_from_slice(&off.to_le_bytes());
        v.extend_from_slice(&[0; 2]);
        v
    }
    #[test]
    fn security_baseline_rejects_crc_and_duplicate() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-sd-security-baseline-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let z = root.join("input.zip");
        fs::write(&z, zip(&[("sd-cli.exe", b"abc", 3, 0)])).unwrap();
        let result = extract_zip_bounded(&z, &root.join("out"));
        let _ = fs::remove_dir_all(&root);
        assert!(
            result.is_err(),
            "CRC corruption must be rejected before activation"
        );
    }
    #[test]
    fn rejects_duplicate_expansion_and_oversized_directory() {
        let t = crate::runtime_install::TempDir::new(
            &std::env::temp_dir(),
            "cosmocode-zip-regression-",
        )
        .unwrap();
        let z = t.path().join("input.zip");
        for (n, bytes) in [
            (
                "duplicate",
                zip(&[
                    ("a/sd-cli.exe", b"abc", 3, 0x352441c2),
                    ("b/SD-CLI.EXE", b"abc", 3, 0x352441c2),
                ]),
            ),
            (
                "traversal",
                zip(&[("../sd-cli.exe", b"abc", 3, 0x352441c2)]),
            ),
            ("expansion", zip(&[("sd-cli.exe", b"abc", 1, 0x352441c2)])),
        ] {
            fs::write(&z, bytes).unwrap();
            assert!(extract_zip_bounded(&z, &t.path().join(n)).is_err(), "{n}");
        }
        let mut bytes = zip(&[("sd-cli.exe", b"abc", 3, 0x352441c2)]);
        let eocd = bytes.len() - 22;
        bytes[eocd + 12..eocd + 16].copy_from_slice(&u32::MAX.to_le_bytes());
        fs::write(&z, bytes).unwrap();
        assert!(extract_zip_bounded(&z, &t.path().join("huge-directory")).is_err());
    }
    #[test]
    fn deflate_is_stream_bounded_even_with_false_declared_size() {
        use flate2::{write::DeflateEncoder, Compression};
        let t = crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmocode-deflate-")
            .unwrap();
        let z = t.path().join("input.zip");
        for (name, payload, claimed, crc, ok) in [
            ("valid", b"abc".to_vec(), 3, 0x352441c2, true),
            ("false-size", vec![0u8; 512 * 1024], 1, 0, false),
        ] {
            let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&payload).unwrap();
            let compressed = enc.finish().unwrap();
            let mut bytes = zip(&[("sd-cli.exe", &compressed, claimed, crc)]);
            let eocd = bytes.len() - 22;
            let cd = u32::from_le_bytes(bytes[eocd + 16..eocd + 20].try_into().unwrap()) as usize;
            bytes[8..10].copy_from_slice(&8u16.to_le_bytes());
            bytes[cd + 10..cd + 12].copy_from_slice(&8u16.to_le_bytes());
            fs::write(&z, bytes).unwrap();
            let dest = t.path().join(name);
            assert_eq!(extract_zip_bounded(&z, &dest).is_ok(), ok);
            if !ok {
                assert!(!dest.join("sd-cli.exe").exists());
            }
        }
    }
    #[test]
    fn security_baseline_valid_zip_control() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-sd-security-control-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let z = root.join("input.zip");
        fs::write(&z, zip(&[("sd-cli.exe", b"abc", 3, 0x352441c2)])).unwrap();
        extract_zip_bounded(&z, &root.join("out")).unwrap();
        assert_eq!(fs::read(root.join("out/sd-cli.exe")).unwrap(), b"abc");
        let _ = fs::remove_dir_all(root);
    }
}

#[tauri::command]
pub async fn install_sd_engine(
    app: tauri::AppHandle,
    backend: Option<String>,
    state: State<'_, SdInstallState>,
) -> Result<SdInstallResult, crate::native_error::CommandError> {
    install_sd_engine_inner(app, backend, state)
        .await
        .map_err(|e| crate::native_error::CommandError::from_detail(e, ""))
}
