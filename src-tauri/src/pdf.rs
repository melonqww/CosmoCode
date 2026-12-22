use serde_json::Value;
use std::{fs, sync::Arc};
use tokio::sync::Notify;

#[cfg(not(windows))]
pub(crate) async fn finalize(
    _: &tauri::AppHandle,
    _: Value,
    _: Arc<Notify>,
) -> Result<Value, String> {
    Err("Создание PDF через WebView2 доступно в Windows".into())
}

#[cfg(windows)]
pub(crate) async fn finalize(
    app: &tauri::AppHandle,
    mut result: Value,
    cancel: Arc<Notify>,
) -> Result<Value, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            Mutex,
        },
        time::Duration,
    };
    use tauri::{webview::PageLoadEvent, WebviewUrl, WebviewWindowBuilder};
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, PrintToPdfCompletedHandler};
    use windows::core::{Interface, HSTRING};
    type Reply = Arc<Mutex<Option<tokio::sync::oneshot::Sender<Result<(), String>>>>>;
    fn finish(reply: &Reply, value: Result<(), String>) {
        if let Ok(mut slot) = reply.lock() {
            if let Some(sender) = slot.take() {
                let _ = sender.send(value);
            }
        }
    }
    struct CloseWindow(tauri::WebviewWindow);
    impl Drop for CloseWindow {
        fn drop(&mut self) {
            let _ = self.0.destroy();
        }
    }
    let id = result["artifact"]["id"]
        .as_str()
        .ok_or("PDF не имеет идентификатора")?
        .to_owned();
    let (folder, mut manifest) = crate::documents::resolve_manifest(app, &id)?;
    if manifest["format"] != "pdf" {
        return Err("Некорректный формат PDF".into());
    }
    let html_path = folder
        .join("document.html")
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if html_path.parent() != Some(folder.as_path()) {
        return Err("PDF находится вне хранилища".into());
    }
    let html = fs::read(&html_path).map_err(|e| e.to_string())?;
    if html.len() > 24 * 1024 * 1024 {
        return Err("HTML документа слишком большой".into());
    }
    let url = format!(
        "data:text/html;charset=utf-8;base64,{}",
        STANDARD.encode(html)
    )
    .parse()
    .map_err(|_| "Не удалось подготовить HTML документа")?;
    let output = folder.join("rendered.tmp.pdf");
    let output_string = output.to_string_lossy().to_string();
    let page_width = manifest["pdfPage"]["width"]
        .as_f64()
        .filter(|v| v.is_finite() && *v >= 1.0 && *v <= 24.0)
        .unwrap_or(8.2677);
    let page_height = manifest["pdfPage"]["height"]
        .as_f64()
        .filter(|v| v.is_finite() && *v >= 1.0 && *v <= 24.0)
        .unwrap_or(11.6929);
    let landscape = page_width > page_height || manifest["design"]["orientation"] == "landscape";
    let print_width = page_width.min(page_height);
    let print_height = page_width.max(page_height);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let reply: Reply = Arc::new(Mutex::new(Some(tx)));
    let started = Arc::new(AtomicBool::new(false));
    let window = WebviewWindowBuilder::new(app, format!("pdf-{id}"), WebviewUrl::External(url))
        .title("CosmoCode PDF")
        .visible(false)
        .skip_taskbar(true)
        .inner_size(1000.0, 800.0)
        .on_navigation(|url| url.scheme() == "data" || url.as_str() == "about:blank")
        .on_page_load(move |window, payload| {
            if payload.url().scheme() != "data"
                || !matches!(payload.event(), PageLoadEvent::Finished)
                || started.swap(true, Ordering::SeqCst)
            {
                return;
            }
            let destination = output_string.clone();
            let callback_reply = reply.clone();
            let error_reply = reply.clone();
            let scheduled = window.with_webview(move |webview| {
                let report = callback_reply.clone();
                let print = (|| -> windows::core::Result<()> {
                    unsafe {
                        let core: ICoreWebView2_7 = webview.controller().CoreWebView2()?.cast()?;
                        let environment: ICoreWebView2Environment6 =
                            webview.environment().cast()?;
                        let settings = environment.CreatePrintSettings()?;
                        settings.SetShouldPrintBackgrounds(true)?;
                        settings.SetShouldPrintHeaderAndFooter(false)?;
                        settings.SetPageWidth(print_width)?;
                        settings.SetPageHeight(print_height)?;
                        settings.SetMarginTop(0.0)?;
                        settings.SetMarginBottom(0.0)?;
                        settings.SetMarginLeft(0.0)?;
                        settings.SetMarginRight(0.0)?;
                        settings.SetOrientation(if landscape {
                            COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE
                        } else {
                            COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT
                        })?;
                        let callback =
                            PrintToPdfCompletedHandler::create(Box::new(move |error, success| {
                                let value =
                                    error.map_err(|e| format!("WebView2: {e}")).and_then(|_| {
                                        if success {
                                            Ok(())
                                        } else {
                                            Err("WebView2 не создал PDF".into())
                                        }
                                    });
                                finish(&callback_reply, value);
                                Ok(())
                            }));
                        core.PrintToPdf(&HSTRING::from(destination), &settings, &callback)
                    }
                })();
                if let Err(error) = print {
                    finish(&report, Err(format!("Не удалось создать PDF: {error}")));
                }
            });
            if let Err(error) = scheduled {
                finish(&error_reply, Err(error.to_string()));
            }
        })
        .build()
        .map_err(|e| format!("Не удалось открыть WebView2 для PDF: {e}"))?;
    let _close = CloseWindow(window);
    tokio::select! {
        _=cancel.notified()=>return Err("Создание PDF остановлено".into()),
        value=tokio::time::timeout(Duration::from_secs(60),rx)=>value.map_err(|_|"Превышено время создания PDF")?.map_err(|_|"Создание PDF прервано")??,
    }
    let binary = fs::read(&output).map_err(|e| e.to_string())?;
    if !binary.starts_with(b"%PDF-") || binary.len() > 25 * 1024 * 1024 {
        return Err("WebView2 вернул некорректный или слишком большой PDF".into());
    }
    fs::rename(&output, folder.join("document.pdf")).map_err(|e| e.to_string())?;
    manifest["size"] = Value::from(binary.len());
    if let Some(object) = manifest.as_object_mut() {
        object.remove("pendingPdf");
    }
    fs::write(
        folder.join("manifest.tmp"),
        serde_json::to_vec(&manifest).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    fs::rename(folder.join("manifest.tmp"), folder.join("manifest.json"))
        .map_err(|e| e.to_string())?;
    result["artifact"]["size"] = Value::from(binary.len());
    if let Some(object) = result.as_object_mut() {
        object.remove("pendingPdf");
    }
    result["verification"] =
        serde_json::json!({"status":"verified","kind":"pdf-signature","size":binary.len()});
    Ok(result)
}
