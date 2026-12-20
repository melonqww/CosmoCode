//! WebView permission integration and trusted microphone origins.
use super::{directory, MicrophoneAccess};
use std::path::PathBuf;
use std::time::Duration;
use std::{
    fs,
    sync::{atomic::Ordering, Mutex},
};
use tauri::Manager;
use tokio::sync::oneshot;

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
pub(super) async fn allow_microphone_access(app: tauri::AppHandle) -> Result<(), String> {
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn microphone_only_accepts_owned_application_origins() {
        assert!(trusted_microphone_origin("http://tauri.localhost/"));
        assert!(trusted_microphone_origin("https://tauri.localhost/"));
        for origin in [
            "https://example.com",
            "https://tauri.localhost.example.com",
            "file:///index.html",
            "http://tauri.localhost:3000",
            "http://localhost:9999",
            "invalid",
        ] {
            assert!(!trusted_microphone_origin(origin), "{origin}");
        }
    }
}

pub(super) fn runtime(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let bundled = app
        .path()
        .resolve(
            "resources/whisper/whisper-cli.exe",
            tauri::path::BaseDirectory::Resource,
        )
        .map_err(|_| "speech_runtime".to_owned())?;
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

pub(super) fn configure_process(command: &mut tokio::process::Command) {
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000 | 0x00004000);
}
