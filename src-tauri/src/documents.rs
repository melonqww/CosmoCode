use serde_json::Value;
use std::{
    fs,
    io::Write,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri_plugin_opener::OpenerExt;

pub fn document_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(crate::storage::root(app)?.join("documents"))
}
pub(crate) fn resolve_manifest(
    app: &tauri::AppHandle,
    id: &str,
) -> Result<(PathBuf, Value), String> {
    resolve_manifest_at(document_dir(app)?, id)
}
fn resolve_manifest_at(directory: PathBuf, id: &str) -> Result<(PathBuf, Value), String> {
    if id.len() != 36 || !id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("Некорректный идентификатор документа".into());
    }
    let root = directory
        .canonicalize()
        .map_err(|_| "Хранилище документов не найдено")?;
    let folder = root
        .join(id)
        .canonicalize()
        .map_err(|_| "Документ не найден")?;
    if folder.parent() != Some(root.as_path()) {
        return Err("Документ находится вне хранилища".into());
    }
    let manifest = folder
        .join("manifest.json")
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if manifest.parent() != Some(folder.as_path())
        || fs::metadata(&manifest).map_err(|e| e.to_string())?.len() > 600000
    {
        return Err("Некорректные данные документа".into());
    }
    let data: Value = serde_json::from_slice(&fs::read(manifest).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if data["id"].as_str() != Some(id) {
        return Err("Некорректные данные документа".into());
    }
    Ok((folder, data))
}
pub(crate) fn resolve(app: &tauri::AppHandle, id: &str) -> Result<(PathBuf, Value), String> {
    let (folder, data) = resolve_manifest(app, id)?;
    let format = data["format"]
        .as_str()
        .filter(|f| matches!(*f, "pdf" | "docx" | "pptx" | "xlsx" | "csv" | "tsv"))
        .ok_or("Неизвестный формат документа")?;
    let file = folder
        .join(format!("document.{format}"))
        .canonicalize()
        .map_err(|_| "Файл документа не найден")?;
    if file.parent() != Some(folder.as_path())
        || fs::metadata(&file).map_err(|e| e.to_string())?.len() > 25 * 1024 * 1024
    {
        return Err("Некорректный файл документа".into());
    }
    Ok((file, data))
}
#[tauri::command]
pub async fn document_details(app: tauri::AppHandle, id: String) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || resolve(&app, &id).map(|(_, data)| data))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn open_document(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let (file, _) = resolve(&app, &id)?;
    app.opener()
        .open_path(file.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn export_document(
    app: tauri::AppHandle,
    id: String,
    destination: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (source, data) = resolve(&app, &id)?;
        let target = PathBuf::from(destination);
        if !target.is_absolute()
            || target
                .extension()
                .and_then(|e| e.to_str())
                .map(str::to_ascii_lowercase)
                .as_deref()
                != data["format"].as_str()
        {
            return Err("Укажите имя с расширением документа".into());
        }
        let parent = target
            .parent()
            .ok_or("Укажите папку сохранения")?
            .canonicalize()
            .map_err(|e| e.to_string())?;
        let target = parent.join(target.file_name().ok_or("Укажите имя файла")?);
        let managed = document_dir(&app)?
            .canonicalize()
            .map_err(|e| e.to_string())?;
        if target.starts_with(&managed) {
            return Err("Сохраните копию вне внутреннего хранилища приложения".into());
        }
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_nanos();
        let temporary = parent.join(format!(".cosmocode-{nonce}.tmp"));
        let result = (|| {
            let mut output = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&temporary)
                .map_err(|e| e.to_string())?;
            output
                .write_all(&fs::read(source).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
            output.sync_all().map_err(|e| e.to_string())?;
            drop(output);
            fs::rename(&temporary, &target).map_err(|e| e.to_string())
        })();
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn extract_document_attachment(
    app: tauri::AppHandle,
    name: String,
    data_url: String,
    page: Option<u32>,
    view: Option<bool>,
) -> Result<Value, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let format = std::path::Path::new(&name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if page == Some(0) || (view == Some(true) && page.is_none()) {
        return Err("Specify a valid PDF page for visual inspection".into());
    }
    if (page.is_some() || view == Some(true)) && format != "pdf" {
        return Err("Page inspection requires a PDF attachment".into());
    }
    if !matches!(
        format.as_str(),
        "pdf" | "docx" | "pptx" | "xlsx" | "csv" | "tsv"
    ) {
        return Err("Поддерживаются PDF, DOCX, PPTX, XLSX, CSV и TSV".into());
    }
    if data_url.len() > 36 * 1024 * 1024 {
        return Err("Документ превышает 25 МБ".into());
    }
    let encoded = data_url
        .split_once(',')
        .ok_or("Повреждены данные вложения")?
        .1;
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|_| "Повреждены данные вложения")?;
    if bytes.len() > 25 * 1024 * 1024 {
        return Err("Документ превышает 25 МБ".into());
    }
    let expected = std::env::temp_dir().join("CosmoCode-document-imports");
    fs::create_dir_all(&expected).map_err(|e| e.to_string())?;
    let root = expected.canonicalize().map_err(|e| e.to_string())?;
    // canonicalize on Windows adds the extended-path prefix; compare with canonical parent.
    let parent = std::env::temp_dir()
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if root != parent.join("CosmoCode-document-imports") {
        return Err("Каталог вложений перенаправлен".into());
    }
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let id = format!("{}-{nonce}", std::process::id());
    let file = root.join(format!("{id}.{format}"));
    {
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file)
            .map_err(|e| e.to_string())?;
        output.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    let result = crate::tools::adapter(
        &app,
        serde_json::json!({"action":"extract_attachment","documentDir":document_dir(&app)?,"id":id,"format":format,"page":page,"view":view.unwrap_or(false)}),
        std::sync::Arc::new(tokio::sync::Notify::new()),
    )
    .await;
    let _ = fs::remove_file(file);
    result
}

#[cfg(test)]
mod conversion_tests {
    use super::*;
    #[test]
    fn pending_pdf_manifest_resolves_before_binary_exists() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .join("Architecture/validation/native-pdf-regression");
        let id = format!("00000000-0000-0000-0000-{:012x}", std::process::id());
        let folder = root.join(&id);
        fs::create_dir_all(&folder).unwrap();
        fs::write(
            folder.join("manifest.json"),
            serde_json::to_vec(&serde_json::json!({"id":id,"format":"pdf","size":0})).unwrap(),
        )
        .unwrap();
        fs::write(folder.join("document.html"), "<p>Pending PDF</p>").unwrap();
        assert!(!folder.join("document.pdf").exists());
        let (resolved, manifest) = resolve_manifest_at(root.clone(), &id).unwrap();
        assert_eq!(resolved, folder.canonicalize().unwrap());
        assert_eq!(manifest["format"], "pdf");
        assert!(resolve_manifest_at(root, "../outside").is_err());
    }
}
