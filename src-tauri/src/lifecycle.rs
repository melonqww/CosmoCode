use std::sync::atomic::{AtomicBool, Ordering};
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
        app.exit(0);
        return;
    }
    let state = app.state::<ShutdownState>();
    if !state.0.swap(true, Ordering::SeqCst) {
        if app.emit_to("main", "cosmocode-exit-requested", ()).is_err() {
            state.0.store(false, Ordering::SeqCst);
            show(app);
        }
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
    app.exit(0);
    Ok(())
}
