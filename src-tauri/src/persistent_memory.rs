use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use tauri_plugin_opener::OpenerExt;

pub const USER_MEMORY_MAX_CHARS: usize = 3200;
pub const PROJECT_MEMORY_MAX_CHARS: usize = 4800;

fn memory_dir(root: &Path) -> PathBuf {
    root.join("memory")
}

fn projects_memory_dir(root: &Path) -> PathBuf {
    memory_dir(root).join("projects")
}

fn user_memory_path(root: &Path) -> PathBuf {
    memory_dir(root).join("user-memory.md")
}

fn normalize_project_key(raw: &str) -> String {
    let trimmed = raw.trim().replace('\\', "/");
    let without_trailing = trimmed.trim_end_matches('/');
    if cfg!(windows) {
        without_trailing.to_ascii_lowercase()
    } else {
        without_trailing.to_string()
    }
}

fn slugify(name: &str) -> String {
    let mut out = String::new();
    let mut last_dash = false;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 28 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "project".to_string()
    } else {
        trimmed
    }
}

fn project_memory_path(root: &Path, project_key: &str, project_name: Option<&str>) -> PathBuf {
    let normalized = normalize_project_key(project_key);
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    let digest = hasher.finalize();
    let hash8: String = digest.iter().take(4).map(|b| format!("{b:02x}")).collect();
    let label = project_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| Path::new(&normalized).file_name().and_then(|s| s.to_str()))
        .unwrap_or("project");
    let slug = slugify(label);
    projects_memory_dir(root).join(format!("{slug}-{hash8}.md"))
}

fn read_text_if_exists(path: &Path) -> (bool, String) {
    match fs::read_to_string(path) {
        Ok(text) => (true, text.replace("\r\n", "\n")),
        Err(_) => (false, String::new()),
    }
}

fn write_atomic(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать папку памяти: {e}"))?;
    }
    let normalized = content.replace("\r\n", "\n").trim_end().to_string();
    let final_text = if normalized.is_empty() {
        String::new()
    } else {
        format!("{normalized}\n")
    };
    let tmp = path.with_extension("md.tmp");
    fs::write(&tmp, final_text.as_bytes())
        .map_err(|e| format!("Не удалось записать файл памяти: {e}"))?;
    fs::rename(&tmp, path)
        .or_else(|_| {
            let _ = fs::remove_file(path);
            fs::rename(&tmp, path)
        })
        .map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("Не удалось сохранить файл памяти: {e}")
        })
}

fn collapse_blank_lines(text: &str) -> String {
    let mut out = Vec::new();
    let mut blanks = 0usize;
    let normalized = text.replace("\r\n", "\n");
    for line in normalized.lines() {
        if line.trim().is_empty() {
            blanks += 1;
            if blanks <= 1 {
                out.push("");
            }
        } else {
            blanks = 0;
            out.push(line.trim_end());
        }
    }
    out.join("\n").trim().to_string()
}

pub fn apply_memory_update(
    existing: &str,
    action: &str,
    content: Option<&str>,
    match_text: Option<&str>,
    max_chars: usize,
) -> Result<String, String> {
    let current = existing.replace("\r\n", "\n");
    let next = match action {
        "add" => {
            let addition = content.unwrap_or("").trim();
            if addition.is_empty() {
                return Err("Memory entry content cannot be empty.".into());
            }
            if current.contains(addition) {
                current.trim().to_string()
            } else {
                let formatted = if addition.contains('\n')
                    || addition.starts_with('-')
                    || addition.starts_with('#')
                    || addition.starts_with('*')
                {
                    addition.to_string()
                } else {
                    format!("- {addition}")
                };
                if current.trim().is_empty() {
                    formatted
                } else {
                    format!("{}\n{}", current.trim_end(), formatted)
                }
            }
        }
        "replace" => {
            let replacement = content.unwrap_or("").trim();
            if let Some(needle) = match_text.map(str::trim).filter(|s| !s.is_empty()) {
                if !current.contains(needle) {
                    return Err("Target text to replace was not found in memory.".into());
                }
                current.replacen(needle, replacement, 1)
            } else {
                replacement.to_string()
            }
        }
        "remove" => {
            let needle = match_text
                .or(content)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "Specify matchText to remove from memory.".to_string())?;
            if !current.contains(needle) {
                return Err("Target text to remove was not found in memory.".into());
            }
            let filtered: Vec<&str> = current
                .lines()
                .filter(|line| !line.contains(needle))
                .collect();
            let joined = filtered.join("\n");
            if joined == current {
                current.replace(needle, "")
            } else {
                joined
            }
        }
        "clear" => String::new(),
        other => return Err(format!("Unsupported memory action: {other}")),
    };

    let cleaned = collapse_blank_lines(&next);
    let char_count = cleaned.chars().count();
    if char_count > max_chars {
        return Err(format!(
            "Memory size limit exceeded ({char_count}/{max_chars} chars). Condense or replace outdated entries first."
        ));
    }
    Ok(cleaned)
}

fn resolve_scope_path(
    root: &Path,
    scope: &str,
    project_key: Option<&str>,
    project_name: Option<&str>,
) -> Result<(PathBuf, usize), String> {
    match scope {
        "user" => Ok((user_memory_path(root), USER_MEMORY_MAX_CHARS)),
        "project" => {
            let key = project_key
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "No active project selected for project memory.".to_string())?;
            Ok((
                project_memory_path(root, key, project_name),
                PROJECT_MEMORY_MAX_CHARS,
            ))
        }
        other => Err(format!("Invalid memory scope: {other}")),
    }
}

fn state_json(root: &Path, project_key: Option<&str>, project_name: Option<&str>) -> Value {
    let mem_dir = memory_dir(root);
    let proj_dir = projects_memory_dir(root);
    let user_path = user_memory_path(root);
    let (user_exists, user_content) = read_text_if_exists(&user_path);
    let user_chars = user_content.trim().chars().count();

    let (project_path, project_exists, project_content, project_chars) =
        if let Some(key) = project_key.map(str::trim).filter(|s| !s.is_empty()) {
            let path = project_memory_path(root, key, project_name);
            let (exists, content) = read_text_if_exists(&path);
            let chars = content.trim().chars().count();
            (
                Some(path.to_string_lossy().to_string()),
                exists,
                content,
                chars,
            )
        } else {
            (None, false, String::new(), 0)
        };

    json!({
        "memoryDir": mem_dir.to_string_lossy(),
        "projectDir": proj_dir.to_string_lossy(),
        "userPath": user_path.to_string_lossy(),
        "userExists": user_exists,
        "userContent": user_content,
        "userChars": user_chars,
        "userLimit": USER_MEMORY_MAX_CHARS,
        "projectPath": project_path,
        "projectExists": project_exists,
        "projectContent": project_content,
        "projectChars": project_chars,
        "projectLimit": PROJECT_MEMORY_MAX_CHARS,
    })
}

#[tauri::command]
pub fn memory_get_state(
    app: tauri::AppHandle,
    project_key: Option<String>,
    project_name: Option<String>,
) -> Result<Value, String> {
    let root = crate::storage::root(&app)?;
    Ok(state_json(
        &root,
        project_key.as_deref(),
        project_name.as_deref(),
    ))
}

#[tauri::command]
pub fn memory_save_content(
    app: tauri::AppHandle,
    scope: String,
    content: String,
    project_key: Option<String>,
    project_name: Option<String>,
) -> Result<Value, String> {
    let root = crate::storage::root(&app)?;
    let (path, limit) = resolve_scope_path(
        &root,
        scope.trim(),
        project_key.as_deref(),
        project_name.as_deref(),
    )?;
    let cleaned = collapse_blank_lines(&content);
    let chars = cleaned.chars().count();
    if chars > limit {
        return Err(format!(
            "Превышен лимит памяти ({chars}/{limit} символов). Сократите текст."
        ));
    }
    write_atomic(&path, &cleaned)?;
    Ok(state_json(
        &root,
        project_key.as_deref(),
        project_name.as_deref(),
    ))
}

#[tauri::command]
pub fn memory_update_entry(
    app: tauri::AppHandle,
    scope: String,
    action: String,
    content: Option<String>,
    match_text: Option<String>,
    project_key: Option<String>,
    project_name: Option<String>,
) -> Result<Value, String> {
    let root = crate::storage::root(&app)?;
    let (path, limit) = resolve_scope_path(
        &root,
        scope.trim(),
        project_key.as_deref(),
        project_name.as_deref(),
    )?;
    let (_, existing) = read_text_if_exists(&path);
    let updated = apply_memory_update(
        &existing,
        action.trim(),
        content.as_deref(),
        match_text.as_deref(),
        limit,
    )?;
    write_atomic(&path, &updated)?;
    let chars = updated.chars().count();
    Ok(json!({
        "ok": true,
        "scope": scope,
        "action": action,
        "path": path.to_string_lossy(),
        "chars": chars,
        "limit": limit,
        "content": updated,
    }))
}

#[tauri::command]
pub fn memory_open_file(
    app: tauri::AppHandle,
    scope: String,
    project_key: Option<String>,
    project_name: Option<String>,
) -> Result<(), String> {
    let root = crate::storage::root(&app)?;
    let (path, _) = resolve_scope_path(
        &root,
        scope.trim(),
        project_key.as_deref(),
        project_name.as_deref(),
    )?;
    if !path.is_file() {
        let starter = if scope.trim() == "user" {
            "# User Memory\n\n"
        } else {
            "# Project Context\n\n"
        };
        write_atomic(&path, starter)?;
    }
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|e| format!("Не удалось открыть файл памяти: {e}"))
}

#[tauri::command]
pub fn memory_open_folder(app: tauri::AppHandle, scope: String) -> Result<(), String> {
    let root = crate::storage::root(&app)?;
    let dir = if scope.trim() == "project" {
        projects_memory_dir(&root)
    } else {
        memory_dir(&root)
    };
    fs::create_dir_all(&dir).map_err(|e| format!("Не удалось открыть папку памяти: {e}"))?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| format!("Не удалось открыть Проводник: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn add_replace_remove_and_limit() {
        let s1 = apply_memory_update("", "add", Some("User prefers concise answers"), None, 200)
            .unwrap();
        assert_eq!(s1, "- User prefers concise answers");

        let s2 = apply_memory_update(&s1, "add", Some("User prefers concise answers"), None, 200)
            .unwrap();
        assert_eq!(s2, s1);

        let s3 =
            apply_memory_update(&s2, "add", Some("Primary OS: Windows 11"), None, 200).unwrap();
        assert!(s3.contains("Windows 11"));

        let s4 = apply_memory_update(
            &s3,
            "replace",
            Some("- Primary OS: Windows 11 Pro"),
            Some("- Primary OS: Windows 11"),
            200,
        )
        .unwrap();
        assert!(s4.contains("Windows 11 Pro"));

        let s5 = apply_memory_update(&s4, "remove", None, Some("Windows 11 Pro"), 200).unwrap();
        assert!(!s5.contains("Windows 11"));

        let too_big = "x".repeat(250);
        assert!(apply_memory_update("", "add", Some(&too_big), None, 200).is_err());
    }

    #[test]
    fn project_path_is_deterministic_and_isolated() {
        let root = Path::new("C:/CosmoCodeData");
        let p1 = project_memory_path(root, "D:\\Projects\\CosmoCode\\", Some("CosmoCode"));
        let p2 = project_memory_path(root, "d:/projects/cosmocode", Some("CosmoCode"));
        assert_eq!(p1, p2);
        assert!(p1.starts_with(root.join("memory").join("projects")));
    }
}
