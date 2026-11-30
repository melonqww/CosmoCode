use serde_json::{json, Value};
use std::{fs, path::PathBuf};
fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(crate::storage::root(app)?.join("plans"))
}
fn plan_path(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    if id.len() != 36 || !id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("Некорректный идентификатор плана".into());
    }
    Ok(root(app)?.join(format!("{id}.md")))
}
#[tauri::command]
pub fn save_plan_artifact(
    app: tauri::AppHandle,
    id: String,
    content: String,
    name: String,
) -> Result<Value, String> {
    if content.trim().is_empty() || content.len() > 2 * 1024 * 1024 {
        return Err("План пуст или слишком большой".into());
    }
    let path = plan_path(&app, &id)?;
    fs::create_dir_all(root(&app)?).map_err(|e| e.to_string())?;
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    use std::io::Write;
    file.write_all(content.as_bytes())
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())?;
    let name: String = name
        .chars()
        .filter(|c| !c.is_control() && !r#"\/:*?"<>|"#.contains(*c))
        .take(100)
        .collect();
    let name = if name.trim().is_empty() {
        "План.md".into()
    } else {
        format!("{}.md", name.trim().trim_end_matches(".md"))
    };
    Ok(json!({"id":id,"name":name}))
}
#[tauri::command]
pub fn export_plan_artifact(
    app: tauri::AppHandle,
    id: String,
    destination: String,
) -> Result<(), String> {
    let source = plan_path(&app, &id)?;
    let mut target = PathBuf::from(destination);
    if target
        .extension()
        .and_then(|e| e.to_str())
        .is_none_or(|e| !e.eq_ignore_ascii_case("md"))
    {
        target.set_extension("md");
    }
    let parent = target
        .parent()
        .ok_or("Нет папки назначения")?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let data = crate::storage::root(&app)?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if parent.starts_with(&data) {
        return Err("Выберите папку за пределами данных приложения".into());
    }
    fs::copy(source, target).map_err(|e| e.to_string())?;
    Ok(())
}
