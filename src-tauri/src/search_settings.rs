use std::path::PathBuf;
fn key_path(app: &tauri::AppHandle, provider: &str) -> Result<PathBuf, String> {
    if !["tavily", "brave"].contains(&provider) {
        return Err("Неизвестный сервис поиска".into());
    }
    crate::storage::config(app, &format!("{provider}-key.dpapi"))
}
mod protection;
pub(crate) use protection::protect;
pub(crate) fn load_key(app: &tauri::AppHandle, provider: &str) -> Result<Option<String>, String> {
    let path = key_path(app, provider)?;
    match std::fs::read(path) {
        Ok(bytes) => {
            if bytes.len() > 16384 {
                return Err("Повреждено хранилище ключей поиска".into());
            }
            let key = String::from_utf8(protect(&bytes, true)?)
                .map_err(|_| "Повреждено хранилище ключей поиска")?;
            Ok(Some(key))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Не удалось прочитать хранилище ключей поиска".into()),
    }
}
#[tauri::command]
pub fn save_search_key(app: tauri::AppHandle, provider: String, key: String) -> Result<(), String> {
    let key = key.trim();
    let path = key_path(&app, &provider)?;
    if key.is_empty() {
        match std::fs::remove_file(path) {
            Ok(()) => return Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err("Не удалось удалить ключ".into()),
        }
    }
    if (provider == "tavily" && !key.starts_with("tvly-"))
        || key.len() < 8
        || key.len() > 512
        || !key.is_ascii()
        || key.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("Укажите корректный API-ключ выбранного сервиса".into());
    }
    let bytes = protect(key.as_bytes(), false)?;
    std::fs::create_dir_all(path.parent().ok_or("Недоступна папка настроек")?)
        .map_err(|_| "Не удалось сохранить ключ")?;
    let temporary = path.with_extension("tmp");
    std::fs::write(&temporary, bytes).map_err(|_| "Не удалось сохранить ключ")?;
    std::fs::rename(temporary, path).map_err(|_| "Не удалось сохранить ключ".to_string())
}
