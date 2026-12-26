use std::{
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, State,
};

#[derive(Default)]
pub struct ShutdownState(pub AtomicBool);
pub struct TrayBehavior(pub AtomicBool);
impl Default for TrayBehavior {
    fn default() -> Self {
        Self(AtomicBool::new(true))
    }
}
pub struct InterfaceLabels {
    open: MenuItem<tauri::Wry>,
    automations: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

#[tauri::command]
pub fn set_minimize_to_tray(state: State<'_, TrayBehavior>, enabled: bool) {
    state.0.store(enabled, Ordering::SeqCst);
}

#[tauri::command]
pub fn set_interface_labels(
    app: tauri::AppHandle,
    state: State<'_, InterfaceLabels>,
    open_label: String,
    automations_label: Option<String>,
    quit_label: String,
    tooltip: String,
) -> Result<(), String> {
    state
        .open
        .set_text(open_label)
        .map_err(|error| error.to_string())?;
    if let Some(label) = automations_label {
        state
            .automations
            .set_text(label)
            .map_err(|error| error.to_string())?;
    }
    state
        .quit
        .set_text(quit_label)
        .map_err(|error| error.to_string())?;
    if let Some(tray) = app.tray_by_id("cosmocode-tray") {
        tray.set_tooltip(Some(tooltip))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}
pub(crate) fn show(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}
pub(crate) fn request_exit(app: &tauri::AppHandle) {
    // The startup-error screen has no history-save event listener.
    // It owns no profile and can exit directly without waiting for JS.
    if crate::storage::root(app).is_err() {
        app.state::<crate::llama_engine::Engine>().shutdown();
        app.exit(0);
        return;
    }
    let state = app.state::<ShutdownState>();
    show(app);
    if !state.0.swap(true, Ordering::SeqCst)
        && app.emit_to("main", "cosmocode-exit-requested", ()).is_err()
    {
        state.0.store(false, Ordering::SeqCst);
        show(app);
    }
}
pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // Keep the startup error page available when the profile cannot be opened.
    if crate::storage::root(app.handle()).is_ok() {
        crate::speech::setup_microphone(app.handle())?;
    }
    let open = MenuItem::with_id(app, "show", "Open CosmoCode", true, None::<&str>)?;
    let automations = MenuItem::with_id(app, "automations", "Automations", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &automations, &quit])?;
    let icon = tauri::include_image!("icons/32x32.png");
    if let Some(window) = app.get_webview_window("main") {
        window.set_icon(tauri::include_image!("icons/128x128.png"))?;
    }
    TrayIconBuilder::with_id("cosmocode-tray")
        .icon(icon)
        .tooltip("CosmoCode")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show(app),
            "automations" => {
                show(app);
                let _ = app.emit_to("main", "cosmocode-open-automations", ());
            }
            "quit" => request_exit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show(tray.app_handle());
            }
        })
        .build(app)?;
    app.manage(InterfaceLabels {
        open,
        automations,
        quit,
    });
    let ticker_app = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last_mono = Instant::now();
        let mut last_wall = SystemTime::now();
        // Consume the immediate initial tick so startup waits one cycle before firing.
        interval.tick().await;
        loop {
            interval.tick().await;
            if ticker_app.state::<ShutdownState>().0.load(Ordering::SeqCst) {
                break;
            }
            let now_mono = Instant::now();
            let now_wall = SystemTime::now();
            let mono_secs = now_mono.saturating_duration_since(last_mono).as_secs();
            let wall_secs = now_wall
                .duration_since(last_wall)
                .map(|d| d.as_secs())
                .unwrap_or(mono_secs);
            let woke = wall_secs > mono_secs.saturating_add(30);
            last_mono = now_mono;
            last_wall = now_wall;
            let timestamp_ms = now_wall
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let _ = ticker_app.emit_to(
                "main",
                "cosmocode-automation-tick",
                serde_json::json!({ "woke": woke, "timestampMs": timestamp_ms }),
            );
        }
    });
    Ok(())
}
#[tauri::command]
pub fn shutdown_requested(state: State<'_, ShutdownState>) -> bool {
    state.0.load(Ordering::SeqCst)
}
#[tauri::command]
pub fn abort_app_exit(app: tauri::AppHandle, state: State<'_, ShutdownState>) {
    state.0.store(false, Ordering::SeqCst);
    show(&app);
}
#[tauri::command]
pub fn complete_app_exit(
    app: tauri::AppHandle,
    state: State<'_, ShutdownState>,
) -> Result<(), String> {
    if !state.0.load(Ordering::SeqCst) {
        return Err("Выход не был запрошен через трей".into());
    }
    crate::model_setup::cancel_all(&app);
    crate::speech::cancel_all(&app);
    crate::audio_inference::cancel_all();
    if let Ok(guard) = app.state::<crate::sd_installer::SdInstallState>().0.lock() {
        if let Some(notify) = guard.as_ref() {
            notify.notify_one();
        }
    }
    if let Ok(guard) = app
        .state::<crate::model_library::components::ComponentInstallState>()
        .0
        .lock()
    {
        if let Some(notify) = guard.as_ref() {
            notify.notify_one();
        }
    }
    app.state::<crate::llama_engine::Engine>().shutdown();
    app.exit(0);
    Ok(())
}
