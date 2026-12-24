use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    sync::Mutex,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
static ACTIVATION_TARGET: Mutex<Option<String>> = Mutex::new(None);

pub fn activate_target(app: &tauri::AppHandle, target: &str) {
    use tauri::Emitter;
    if target.len() <= 4096 && (target.starts_with("chat:") || target.starts_with("obsidian:")) {
        if let Ok(mut pending) = ACTIVATION_TARGET.lock() {
            *pending = Some(target.to_owned());
        }
        let _ = app.emit("cosmocode-notification-activated", target);
    }
    crate::lifecycle::show(app);
}

#[tauri::command]
pub fn take_completion_activation() -> Option<String> {
    ACTIVATION_TARGET.lock().ok()?.take()
}

#[derive(Serialize, Deserialize)]
pub struct Sound {
    id: String,
    name: String,
}
static LAST_PLAY: Mutex<Option<Instant>> = Mutex::new(None);
// PlaySound's asynchronous memory buffer must live until playback is stopped.
static PLAYING_WAV: Mutex<Option<Vec<u8>>> = Mutex::new(None);
pub(crate) fn custom_id(id: &str) -> bool {
    id.strip_prefix("custom-")
        .is_some_and(|s| !s.is_empty() && s.len() <= 30 && s.bytes().all(|c| c.is_ascii_digit()))
}
fn validate_wav(b: &[u8]) -> Result<(), String> {
    let valid = b.len() >= 46
        && b.len() <= 44 + 22050 * 2 * 5
        && &b[0..4] == b"RIFF"
        && &b[8..16] == b"WAVEfmt "
        && b[16..20] == 16u32.to_le_bytes()
        && b[20..24] == [1, 0, 1, 0]
        && b[24..28] == 22050u32.to_le_bytes()
        && b[28..32] == 44100u32.to_le_bytes()
        && b[32..36] == [2, 0, 16, 0]
        && &b[36..40] == b"data"
        && u32::from_le_bytes(b[4..8].try_into().unwrap()) as usize == b.len() - 8
        && u32::from_le_bytes(b[40..44].try_into().unwrap()) as usize == b.len() - 44
        && (b.len() - 44).is_multiple_of(2);
    if valid {
        Ok(())
    } else {
        Err("Invalid sound: expected mono PCM WAV, 22050 Hz, up to 5 seconds".into())
    }
}
fn sound_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = crate::storage::resolved_root(app)?.join("sounds");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}
#[tauri::command]
pub fn completion_sounds(app: tauri::AppHandle) -> Result<Vec<Sound>, String> {
    let dir = sound_dir(&app)?;
    let mut sounds = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        if let Ok(meta) = fs::read(&path)
            .and_then(|b| serde_json::from_slice::<Sound>(&b).map_err(std::io::Error::other))
        {
            if custom_id(&meta.id)
                && fs::read(dir.join(format!("{}.wav", meta.id)))
                    .is_ok_and(|b| validate_wav(&b).is_ok())
            {
                sounds.push(meta);
            }
        }
    }
    sounds.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(sounds)
}
#[tauri::command]
pub fn import_completion_sound(
    app: tauri::AppHandle,
    name: String,
    data: String,
) -> Result<Sound, String> {
    if data.len() > 300_000 {
        return Err("Sound too large".into());
    }
    let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
    validate_wav(&bytes)?;
    let sound = Sound {
        id: format!(
            "custom-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ),
        name: name.chars().filter(|c| !c.is_control()).take(75).collect(),
    };
    let dir = sound_dir(&app)?;
    fs::write(dir.join(format!("{}.wav", sound.id)), bytes).map_err(|e| e.to_string())?;
    fs::write(
        dir.join(format!("{}.json", sound.id)),
        serde_json::to_vec(&sound).unwrap(),
    )
    .map_err(|e| e.to_string())?;
    Ok(sound)
}
fn update_at(
    dir: &std::path::Path,
    id: &str,
    name: &str,
    data: Option<&str>,
) -> Result<Sound, String> {
    let name = name.trim();
    if !custom_id(id)
        || name.is_empty()
        || name.chars().count() > 75
        || name.chars().any(|c| c.is_control())
    {
        return Err("Invalid sound name or ID".into());
    }
    let meta_path = dir.join(format!("{id}.json"));
    let existing: Sound = serde_json::from_slice(&fs::read(&meta_path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if existing.id != id {
        return Err("Sound ID does not match".into());
    }
    let sound = Sound {
        id: id.into(),
        name: name.into(),
    };
    let wav_path = dir.join(format!("{id}.wav"));
    let old = if let Some(data) = data {
        if data.len() > 300_000 {
            return Err("Sound too large".into());
        }
        let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
        validate_wav(&bytes)?;
        let old = fs::read(&wav_path).map_err(|e| e.to_string())?;
        stop_completion_sound();
        let temp = dir.join(format!("{id}.wav.tmp"));
        fs::write(&temp, bytes).map_err(|e| e.to_string())?;
        fs::rename(&temp, &wav_path).map_err(|e| e.to_string())?;
        Some(old)
    } else {
        None
    };
    let temp = dir.join(format!("{id}.json.tmp"));
    let result = fs::write(&temp, serde_json::to_vec(&sound).unwrap())
        .and_then(|_| fs::rename(&temp, &meta_path));
    if let Err(error) = result {
        if let Some(old) = old {
            fs::write(&wav_path, old).map_err(|e| format!("{error}; restore: {e}"))?;
        }
        return Err(error.to_string());
    }
    Ok(sound)
}
#[tauri::command]
pub fn update_completion_sound(
    app: tauri::AppHandle,
    id: String,
    name: String,
    data: Option<String>,
) -> Result<Sound, String> {
    update_at(&sound_dir(&app)?, &id, &name, data.as_deref())
}
#[tauri::command]
pub fn remove_completion_sound(app: tauri::AppHandle, id: String) -> Result<(), String> {
    if !custom_id(&id) {
        return Err("Invalid sound ID".into());
    }
    stop_completion_sound();
    let dir = sound_dir(&app)?;
    for ext in ["wav", "json"] {
        let path = dir.join(format!("{id}.{ext}"));
        if path.exists() {
            fs::remove_file(path).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
#[tauri::command]
pub fn stop_completion_sound() {
    let Ok(mut playing) = PLAYING_WAV.lock() else {
        return;
    };
    #[cfg(windows)]
    unsafe {
        windows_sys::Win32::Media::Audio::PlaySoundW(std::ptr::null(), std::ptr::null_mut(), 0);
    }
    *playing = None;
}
#[tauri::command]
pub fn play_completion_sound(
    app: tauri::AppHandle,
    id: String,
    preview: bool,
    volume: Option<f64>,
) -> Result<(), String> {
    let volume = volume.unwrap_or(100.0);
    if !volume.is_finite() || !(0.0..=200.0).contains(&volume) {
        return Err("Volume must be between 0 and 200 percent".into());
    }
    if volume == 0.0 {
        stop_completion_sound();
        return Ok(());
    }
    let path = if matches!(id.as_str(), "soft" | "click" | "notes") {
        if cfg!(debug_assertions) {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("resources/sounds")
                .join(format!("{id}.wav"))
        } else {
            app.path()
                .resolve(
                    format!("resources/sounds/{id}.wav"),
                    tauri::path::BaseDirectory::Resource,
                )
                .map_err(|e| e.to_string())?
        }
    } else if custom_id(&id) {
        sound_dir(&app)?.join(format!("{id}.wav"))
    } else {
        return Err("Invalid sound ID".into());
    };
    let bytes = scaled_wav(&fs::read(&path).map_err(|e| e.to_string())?, volume)?;
    let mut last = LAST_PLAY.lock().map_err(|e| e.to_string())?;
    if !preview && last.is_some_and(|t| t.elapsed().as_millis() < 1000) {
        return Ok(());
    }
    play_bytes(bytes)?;
    *last = Some(Instant::now());
    Ok(())
}
fn scaled_wav(bytes: &[u8], volume: f64) -> Result<Vec<u8>, String> {
    validate_wav(bytes)?;
    if !volume.is_finite() || !(0.0..=200.0).contains(&volume) {
        return Err("Volume must be between 0 and 200 percent".into());
    }
    let mut output = bytes.to_vec();
    for sample in output[44..].as_chunks_mut::<2>().0 {
        let value = i16::from_le_bytes([sample[0], sample[1]]) as f64;
        let scaled = (value * volume / 100.0)
            .round()
            .clamp(i16::MIN as f64, i16::MAX as f64) as i16;
        sample.copy_from_slice(&scaled.to_le_bytes());
    }
    Ok(output)
}
fn play_bytes(bytes: Vec<u8>) -> Result<(), String> {
    let mut playing = PLAYING_WAV.lock().map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        use windows_sys::Win32::Media::Audio::*;
        // Stop the previous stream before releasing its buffer.
        unsafe {
            PlaySoundW(std::ptr::null(), std::ptr::null_mut(), 0);
        }
        *playing = Some(bytes);
        if unsafe {
            PlaySoundW(
                playing.as_ref().unwrap().as_ptr().cast(),
                std::ptr::null_mut(),
                SND_MEMORY | SND_ASYNC | SND_NODEFAULT,
            )
        } == 0
        {
            return Err("Windows could not play the sound".into());
        }
    }
    #[cfg(not(windows))]
    {
        *playing = Some(bytes);
    }
    Ok(())
}
/// Check the actual top-level foreground window, not WebView keyboard focus.
#[tauri::command]
pub fn completion_window_active(app: tauri::AppHandle) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return false;
    };
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) {
        return false;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetAncestor, GetForegroundWindow, GA_ROOT,
        };
        let Ok(hwnd) = window.hwnd() else {
            return false;
        };
        let foreground = unsafe { GetForegroundWindow() };
        !foreground.is_null() && unsafe { GetAncestor(foreground, GA_ROOT) } == hwnd.0.cast()
    }
    #[cfg(not(windows))]
    {
        window.is_focused().unwrap_or(false)
    }
}

#[tauri::command]
pub fn show_completion_notification(
    app: tauri::AppHandle,
    title: String,
    body: String,
    target: Option<String>,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        let id = &app.config().identifier;
        let icon = notification_icon(&app)?;
        match show_windows_notification_target(id, &icon, &title, &body, target.as_deref()) {
            Ok(()) => Ok(()),
            Err(first_err) => {
                // Repair Start Menu shortcut + COM activator (handles post-reinstall 0x80070490 "Element not found") and retry once.
                let _ = setup(&app);
                std::thread::sleep(std::time::Duration::from_millis(120));
                if show_windows_notification_target(id, &icon, &title, &body, target.as_deref())
                    .is_ok()
                {
                    return Ok(());
                }
                // Final fallback via tauri-plugin-notification so the user still receives the toast.
                use tauri_plugin_notification::NotificationExt;
                app.notification()
                    .builder()
                    .title(&title)
                    .body(&body)
                    .show()
                    .map_err(|_| first_err)
            }
        }
    }
    #[cfg(not(windows))]
    {
        use tauri_plugin_notification::NotificationExt;
        app.notification()
            .builder()
            .title(title)
            .body(body)
            .show()
            .map_err(|e| e.to_string())
    }
}
#[cfg(windows)]
fn notification_icon(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let icon = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("notification-assets-v2")
        .join("notification.png");
    fs::create_dir_all(icon.parent().ok_or("Invalid notification icon path")?)
        .map_err(|e| e.to_string())?;
    for (path, bytes) in [
        (&icon, include_bytes!("../icons/128x128.png").as_slice()),
        (
            &icon.with_extension("ico"),
            include_bytes!("../icons/icon.ico").as_slice(),
        ),
    ] {
        if fs::read(path).ok().as_deref() != Some(bytes) {
            fs::write(path, bytes).map_err(|e| e.to_string())?;
        }
    }
    let text = icon.to_string_lossy().replace('/', "\\");
    Ok(PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(&text)))
}
pub fn setup(app: &tauri::AppHandle) -> Result<(), String> {
    if crate::verification_mode() {
        return Ok(());
    }
    #[cfg(windows)]
    {
        register_windows_notification(&app.config().identifier, &notification_icon(app)?)?;
        ensure_notification_shortcut(
            &app.config().identifier,
            &std::env::current_exe().map_err(|e| e.to_string())?,
            &notification_icon(app)?.with_extension("ico"),
        )?;
        crate::completion_activation::register(app)?;
    }
    Ok(())
}
#[cfg(windows)]
fn ensure_notification_shortcut(
    id: &str,
    exe: &std::path::Path,
    icon: &std::path::Path,
) -> Result<(), String> {
    let id = id.to_owned();
    let exe = exe.to_path_buf();
    let icon = icon.to_path_buf();
    // A dedicated STA avoids interfering with the WebView's COM apartment.
    std::thread::spawn(move || -> Result<(), String> {
        use windows::{
            core::{Interface, GUID, HSTRING, PCWSTR},
            Win32::{
                Foundation::PROPERTYKEY,
                System::{
                    Com::{
                        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                        IPersistFile,
                        StructuredStorage::{InitPropVariantFromCLSID, PROPVARIANT},
                        CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READWRITE,
                    },
                    Variant::VT_LPWSTR,
                },
                UI::Shell::{
                    FOLDERID_Programs, IShellLinkW, PropertiesSystem::IPropertyStore,
                    SHChangeNotify, SHGetKnownFolderPath, SHStrDupW, ShellLink, KF_FLAG_DEFAULT,
                    SHCNE_CREATE, SHCNF_FLUSH, SHCNF_PATHW,
                },
            },
        };
        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe {
                    CoUninitialize();
                }
            }
        }
        let run = || -> windows::core::Result<()> {
            unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
                let _apartment = Apartment;
                let folder = SHGetKnownFolderPath(&FOLDERID_Programs, KF_FLAG_DEFAULT, None)?;
                let folder_text = folder.to_string();
                CoTaskMemFree(Some(folder.0.cast()));
                let folder = PathBuf::from(folder_text?);
                let key = PROPERTYKEY {
                    fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
                    pid: 5,
                };
                let activator_key = PROPERTYKEY {
                    fmtid: key.fmtid,
                    pid: 26,
                };
                for name in ["CosmoCode.lnk", "CosmoCode Notifications.lnk"] {
                    let path = folder.join(name);
                    let path_text = HSTRING::from(path.as_os_str());
                    let link: IShellLinkW =
                        CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
                    let file: IPersistFile = link.cast()?;
                    let store: IPropertyStore = link.cast()?;
                    if path.is_file() {
                        file.Load(PCWSTR(path_text.as_ptr()), STGM_READWRITE)?;
                        let existing = store.GetValue(&key)?;
                        let mut target = [0u16; 32768];
                        link.GetPath(&mut target, std::ptr::null_mut(), 0)?;
                        let target = String::from_utf16_lossy(
                            &target[..target.iter().position(|c| *c == 0).unwrap_or(target.len())],
                        );
                        if existing.to_string() == id
                            && store
                                .GetValue(&activator_key)?
                                .to_string()
                                .eq_ignore_ascii_case(crate::completion_activation::CLSID_TEXT)
                            && target.eq_ignore_ascii_case(&exe.to_string_lossy())
                        {
                            let mut location = [0u16; 32768];
                            let mut index = 0;
                            link.GetIconLocation(&mut location, &mut index)?;
                            let location = String::from_utf16_lossy(
                                &location[..location
                                    .iter()
                                    .position(|c| *c == 0)
                                    .unwrap_or(location.len())],
                            );
                            if location.eq_ignore_ascii_case(&icon.to_string_lossy()) && index == 0
                            {
                                return Ok(());
                            }
                        }
                        // Preserve unrelated shortcuts; repair our own dev shortcut
                        // when the installed application has a different executable.
                        if existing.to_string() != id
                            && !target.eq_ignore_ascii_case(&exe.to_string_lossy())
                        {
                            continue;
                        }
                    }
                    link.SetPath(&HSTRING::from(exe.as_os_str()))?;
                    if let Some(parent) = exe.parent() {
                        link.SetWorkingDirectory(&HSTRING::from(parent.as_os_str()))?;
                    }
                    link.SetDescription(windows::core::w!("CosmoCode"))?;
                    link.SetIconLocation(&HSTRING::from(icon.as_os_str()), 0)?;
                    let mut value = PROPVARIANT::default();
                    let raw = &mut *value.Anonymous.Anonymous;
                    raw.vt = VT_LPWSTR;
                    raw.Anonymous.pwszVal = SHStrDupW(&HSTRING::from(&id))?;
                    store.SetValue(&key, &value)?;
                    store.Commit()?;
                    store.SetValue(
                        &activator_key,
                        &InitPropVariantFromCLSID(&crate::completion_activation::CLSID)?,
                    )?;
                    store.Commit()?;
                    file.Save(PCWSTR(path_text.as_ptr()), true)?;
                    SHChangeNotify(
                        SHCNE_CREATE,
                        SHCNF_PATHW | SHCNF_FLUSH,
                        Some(path_text.as_ptr().cast()),
                        None,
                    );
                    return Ok(());
                }
                Err(windows::core::Error::new(
                    windows::core::HRESULT(0x800700B7u32 as i32),
                    "CosmoCode shortcut names are already used by another application",
                ))
            }
        };
        run().map_err(|e| e.to_string())
    })
    .join()
    .map_err(|_| "Notification shortcut registration failed".to_string())?
}
#[tauri::command]
pub fn completion_notifications_enabled(app: tauri::AppHandle) -> Result<bool, String> {
    if crate::verification_mode() {
        return Ok(false);
    }
    #[cfg(windows)]
    {
        setup(&app)?;
        windows_notifications_enabled(&app.config().identifier)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(true)
    }
}
#[cfg(windows)]
fn windows_notifications_enabled(id: &str) -> Result<bool, String> {
    use windows::{
        core::HSTRING,
        UI::Notifications::{NotificationSetting, ToastNotificationManager},
    };
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(id))
        .map_err(|e| e.to_string())?;
    Ok(notifier.Setting().map_err(|e| e.to_string())? == NotificationSetting::Enabled)
}
#[cfg(windows)]
fn register_windows_notification(id: &str, icon: &std::path::Path) -> Result<(), String> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(format!("Software\\Classes\\AppUserModelId\\{id}"))
        .map_err(|e| e.to_string())?;
    key.set_value("DisplayName", &"CosmoCode")
        .map_err(|e| e.to_string())?;
    key.set_value(
        "IconUri",
        &icon.with_extension("ico").to_string_lossy().as_ref(),
    )
    .map_err(|e| e.to_string())?;
    key.set_value("IconBackgroundColor", &"0")
        .map_err(|e| e.to_string())?;
    key.set_value("CustomActivator", &crate::completion_activation::CLSID_TEXT)
        .map_err(|e| e.to_string())?;
    let wide = id.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    unsafe {
        let result =
            windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(wide.as_ptr());
        if result < 0 {
            return Err(format!(
                "Could not register CosmoCode notification identity: {result}"
            ));
        }
    }
    Ok(())
}
#[cfg(all(windows, test))]
fn show_windows_notification(
    id: &str,
    icon: &std::path::Path,
    title: &str,
    body: &str,
) -> Result<(), String> {
    show_windows_notification_target(id, icon, title, body, None)
}
#[cfg(windows)]
fn show_windows_notification_target(
    id: &str,
    icon: &std::path::Path,
    title: &str,
    body: &str,
    target: Option<&str>,
) -> Result<(), String> {
    register_windows_notification(id, icon)?;
    // If Windows reports Element not found (0x80070490) on Setting(), still attempt delivery / fallback rather than failing early.
    if let Ok(false) = windows_notifications_enabled(id) {
        return Err("Windows has disabled notifications for CosmoCode. Enable them in Windows notification settings.".into());
    }
    use windows::{
        core::HSTRING,
        Data::Xml::Dom::XmlDocument,
        UI::Notifications::{ToastNotification, ToastNotificationManager},
    };
    fn escape(value: &str) -> String {
        value
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
            .replace('\'', "&apos;")
    }
    let icon_url =
        reqwest::Url::from_file_path(icon).map_err(|_| "Invalid notification icon path")?;
    let xml = format!("<toast activationType=\"foreground\" launch=\"{}\" duration=\"long\"><visual><binding template=\"ToastGeneric\"><image placement=\"appLogoOverride\" src=\"{}\"/><text>{}</text><text>{}</text></binding></visual><audio silent=\"true\"/></toast>",escape(target.unwrap_or("")),escape(icon_url.as_str()),escape(title),escape(body));
    let document = XmlDocument::new().map_err(|e| e.to_string())?;
    document
        .LoadXml(&HSTRING::from(xml))
        .map_err(|e| e.to_string())?;
    let toast = ToastNotification::CreateToastNotification(&document).map_err(|e| e.to_string())?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(id))
        .and_then(|notifier| notifier.Show(&toast))
        .or_else(|_| {
            // Fallback to the process's explicit AUMID notifier if CreateToastNotifierWithId returned 0x80070490.
            ToastNotificationManager::CreateToastNotifier()
                .and_then(|notifier| notifier.Show(&toast))
        })
        .map_err(|e| e.to_string())
}
#[cfg(all(windows, debug_assertions))]
pub fn verify_native(app: tauri::AppHandle, report: PathBuf) {
    std::thread::spawn(move || {
        use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};
        std::thread::sleep(std::time::Duration::from_secs(2));
        let initialized = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let result = initialized.ok().map_err(|e| e.to_string()).and_then(|_| {
            show_completion_notification(
                app,
                "CosmoCode · Проверка доставки".into(),
                "Тест уведомления из запущенного приложения после полной регистрации Windows."
                    .into(),
                None,
            )
        });
        let value = match result {
            Ok(()) => {
                serde_json::json!({"accepted":true,"source":"running CosmoCode application","visible":null})
            }
            Err(error) => serde_json::json!({"accepted":false,"error":error}),
        };
        let _ = fs::write(report, serde_json::to_vec_pretty(&value).unwrap());
        if initialized.is_ok() {
            unsafe {
                CoUninitialize();
            }
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn custom_sound_edit_preserves_id_and_rejects_invalid_replacements() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/.sounds-runtime")
            .join(format!(
                "native-{}",
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
        fs::create_dir_all(&dir).unwrap();
        let soft = include_bytes!("../resources/sounds/soft.wav");
        let click = include_bytes!("../resources/sounds/click.wav");
        fs::write(dir.join("custom-123.wav"), soft).unwrap();
        fs::write(
            dir.join("custom-123.json"),
            r#"{"id":"custom-123","name":"Original"}"#,
        )
        .unwrap();
        let name = "🎵".repeat(75);
        let sound = update_at(&dir, "custom-123", &name, None).unwrap();
        assert_eq!(sound.name, name);
        assert_eq!(sound.id, "custom-123");
        assert!(update_at(&dir, "custom-123", &"я".repeat(76), None).is_err());
        assert!(update_at(&dir, "custom-123", "  ", None).is_err());
        assert!(update_at(&dir, "../escape", "Name", None).is_err());
        assert!(update_at(&dir, "soft", "Name", None).is_err());
        assert!(update_at(
            &dir,
            "custom-123",
            "Renamed",
            Some(&STANDARD.encode(b"invalid"))
        )
        .is_err());
        assert_eq!(fs::read(dir.join("custom-123.wav")).unwrap(), soft);
        update_at(
            &dir,
            "custom-123",
            "New name",
            Some(&STANDARD.encode(click)),
        )
        .unwrap();
        assert_eq!(fs::read(dir.join("custom-123.wav")).unwrap(), click);
        let saved: Sound =
            serde_json::from_slice(&fs::read(dir.join("custom-123.json")).unwrap()).unwrap();
        assert_eq!(saved.id, "custom-123");
        assert_eq!(saved.name, "New name");
        assert!(dir.starts_with(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../tests/.sounds-runtime")
        ));
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn presets_are_short_valid_pcm() {
        for b in [
            include_bytes!("../resources/sounds/soft.wav").as_slice(),
            include_bytes!("../resources/sounds/click.wav").as_slice(),
            include_bytes!("../resources/sounds/notes.wav").as_slice(),
        ] {
            assert!(validate_wav(b).is_ok());
            assert!(b.len() < 44144);
        }
    }
    #[test]
    fn sound_volume_scales_pcm_without_changing_original_or_header() {
        let original = include_bytes!("../resources/sounds/soft.wav");
        assert_eq!(scaled_wav(original, 100.0).unwrap(), original);
        let muted = scaled_wav(original, 0.0).unwrap();
        assert!(muted[44..].iter().all(|b| *b == 0));
        for volume in [50.0, 200.0] {
            let scaled = scaled_wav(original, volume).unwrap();
            assert_eq!(&scaled[..44], &original[..44]);
            for (before, after) in original[44..]
                .chunks_exact(2)
                .zip(scaled[44..].chunks_exact(2))
            {
                let sample = i16::from_le_bytes([before[0], before[1]]) as f64;
                let expected = (sample * volume / 100.0)
                    .round()
                    .clamp(i16::MIN as f64, i16::MAX as f64) as i16;
                assert_eq!(i16::from_le_bytes([after[0], after[1]]), expected);
            }
        }
        for value in [-1.0, 201.0, f64::NAN, f64::INFINITY] {
            assert!(scaled_wav(original, value).is_err());
        }
    }
    #[test]
    fn rejects_bad_audio_and_paths() {
        assert!(validate_wav(b"RIFF").is_err());
        assert!(!custom_id("custom-../x"));
        assert!(!custom_id("soft"));
        assert!(custom_id("custom-123"));
        let mut b = include_bytes!("../resources/sounds/soft.wav").to_vec();
        b[24] = 0;
        assert!(validate_wav(&b).is_err());
    }
    #[cfg(windows)]
    #[test]
    #[ignore = "Shows one local CosmoCode notification and plays the three completion sounds"]
    fn windows_completion_smoke() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        ensure_notification_shortcut(
            "io.github.melonqww.cosmocode",
            &root.join("target/debug/CosmoCode.exe"),
            &root.join("icons/icon.ico"),
        )
        .unwrap();
        std::thread::sleep(std::time::Duration::from_secs(2));
        show_windows_notification(
            "io.github.melonqww.cosmocode",
            &root.join("icons/128x128.png"),
            "CosmoCode",
            "Проверка уведомления и трёх звуков завершения.",
        )
        .unwrap();
        let key = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
            .open_subkey("Software\\Classes\\AppUserModelId\\io.github.melonqww.cosmocode")
            .unwrap();
        assert_eq!(
            key.get_value::<String, _>("DisplayName").unwrap(),
            "CosmoCode"
        );
        for id in ["soft", "click", "notes"] {
            let bytes = fs::read(root.join(format!("resources/sounds/{id}.wav"))).unwrap();
            play_bytes(scaled_wav(&bytes, 100.0).unwrap()).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(650));
        }
        stop_completion_sound();
    }
}
