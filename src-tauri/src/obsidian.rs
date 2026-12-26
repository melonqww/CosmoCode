#[path = "obsidian_retrieval.rs"]
mod retrieval;
use crate::agent_file_scope::{is_reparse, AgentFileScope};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
#[cfg(debug_assertions)]
use std::io::Read;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    time::UNIX_EPOCH,
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianEntry {
    name: String,
    relative_path: String,
    is_directory: bool,
    modified: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianVaultListing {
    vault_name: String,
    entries: Vec<ObsidianEntry>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianSearchHit {
    name: String,
    relative_path: String,
    snippet: String,
}

fn canonical_root(root: &str) -> Result<PathBuf, String> {
    let path = Path::new(root)
        .canonicalize()
        .map_err(|e| format!("Не удалось открыть папку Vault: {e}"))?;
    if !path.is_dir() {
        return Err("Выбранный путь не является папкой".into());
    }
    Ok(path)
}

fn safe_note_path(root: &Path, relative_path: &str, must_exist: bool) -> Result<PathBuf, String> {
    let trimmed = relative_path.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.starts_with('/') || trimmed.contains("..") {
        return Err("Некорректный путь заметки".into());
    }
    let rel = if trimmed.to_lowercase().ends_with(".md") {
        trimmed
    } else {
        format!("{trimmed}.md")
    };
    let candidate = root.join(&rel);
    if must_exist {
        let canonical = candidate
            .canonicalize()
            .map_err(|e| format!("Не удалось найти заметку: {e}"))?;
        if !canonical.starts_with(root) || !canonical.is_file() {
            return Err("Путь находится за пределами Vault".into());
        }
        return Ok(canonical);
    }
    // For new files, verify nearest existing ancestor is inside root.
    let mut check = candidate.parent().unwrap_or(root).to_path_buf();
    while !check.exists() {
        match check.parent() {
            Some(parent) => check = parent.to_path_buf(),
            None => return Err("Некорректный путь заметки".into()),
        }
    }
    let canonical_parent = check
        .canonicalize()
        .map_err(|e| format!("Не удалось проверить папку: {e}"))?;
    if !canonical_parent.starts_with(root) {
        return Err("Путь находится за пределами Vault".into());
    }
    Ok(candidate)
}

fn should_skip_dir(name: &str) -> bool {
    matches!(
        name,
        ".obsidian" | ".git" | ".trash" | "node_modules" | ".DS_Store"
    )
}

fn walk_vault(
    root: &Path,
    dir: &Path,
    entries: &mut Vec<ObsidianEntry>,
    limit: usize,
    scope: Option<&AgentFileScope>,
) {
    if entries.len() >= limit || scope.is_some_and(|guard| !guard.allows(dir)) {
        return;
    }
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<PathBuf> = read
        .filter_map(|e| e.ok().map(|v| v.path()))
        .filter(|p| scope.is_none_or(|guard| guard.allows(p)))
        .collect();
    items.sort_by(|a, b| {
        let ad = a.is_dir();
        let bd = b.is_dir();
        bd.cmp(&ad).then_with(|| a.file_name().cmp(&b.file_name()))
    });
    for path in items {
        if entries.len() >= limit {
            break;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if is_reparse(&meta) {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if meta.is_dir() {
            if should_skip_dir(name) || name.starts_with('.') {
                continue;
            }
            let Ok(rel) = path.strip_prefix(root) else {
                continue;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            entries.push(ObsidianEntry {
                name: name.to_owned(),
                relative_path: rel_str,
                is_directory: true,
                modified: 0,
            });
            walk_vault(root, &path, entries, limit, scope);
        } else if name.to_lowercase().ends_with(".md") {
            let Ok(rel) = path.strip_prefix(root) else {
                continue;
            };
            let modified = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            entries.push(ObsidianEntry {
                name: name.to_owned(),
                relative_path: rel.to_string_lossy().replace('\\', "/"),
                is_directory: false,
                modified,
            });
        }
    }
}

#[tauri::command]
pub fn obsidian_list_vault(root: String) -> Result<ObsidianVaultListing, String> {
    list_vault_filtered(root, None)
}
fn list_vault_filtered(
    root: String,
    scope: Option<&AgentFileScope>,
) -> Result<ObsidianVaultListing, String> {
    let canonical = canonical_root(&root)?;
    let vault_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Obsidian Vault")
        .to_owned();
    let mut entries = Vec::new();
    walk_vault(&canonical, &canonical, &mut entries, 2000, scope);
    Ok(ObsidianVaultListing {
        vault_name,
        entries,
    })
}

#[tauri::command]
pub fn obsidian_read_note(root: String, relative_path: String) -> Result<String, String> {
    let canonical = canonical_root(&root)?;
    let target = safe_note_path(&canonical, &relative_path, true)?;
    fs::read_to_string(&target).map_err(|e| format!("Не удалось прочитать заметку: {e}"))
}

#[tauri::command]
pub fn obsidian_write_note(
    root: String,
    relative_path: String,
    content: String,
) -> Result<String, String> {
    let canonical = canonical_root(&root)?;
    let target = safe_note_path(&canonical, &relative_path, false)?;
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать папку: {e}"))?;
    }
    // Open without truncating first: on Windows OPEN_REPARSE_POINT prevents following
    // a final symlink/junction, then inspect the opened handle before changing bytes.
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    #[cfg(not(windows))]
    if fs::symlink_metadata(&target).is_ok_and(|metadata| metadata.file_type().is_symlink()) {
        return Err("Нельзя записывать заметку через ссылку".into());
    }
    let mut file = options
        .open(&target)
        .map_err(|e| format!("Не удалось сохранить заметку: {e}"))?;
    let metadata = file
        .metadata()
        .map_err(|e| format!("Не удалось проверить заметку: {e}"))?;
    #[cfg(windows)]
    let reparse = {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let reparse = metadata.file_type().is_symlink();
    if reparse || !metadata.is_file() {
        return Err("Нельзя записывать заметку через ссылку или в папку".into());
    }
    file.set_len(0)
        .and_then(|_| file.write_all(content.as_bytes()))
        .map_err(|e| format!("Не удалось сохранить заметку: {e}"))?;
    let rel = target
        .strip_prefix(&canonical)
        .unwrap_or(&target)
        .to_string_lossy()
        .replace('\\', "/");
    Ok(rel)
}

#[tauri::command]
pub fn obsidian_append_note(
    root: String,
    relative_path: String,
    addition: String,
) -> Result<String, String> {
    let canonical = canonical_root(&root)?;
    let candidate = safe_note_path(&canonical, &relative_path, false)?;
    let existing = if candidate.try_exists().map_err(|e| e.to_string())? {
        let safe = safe_note_path(&canonical, &relative_path, true)?;
        fs::read_to_string(safe)
            .map_err(|e| format!("Не удалось прочитать заметку; дополнение отменено: {e}"))?
    } else {
        String::new()
    };
    let joined = if existing.is_empty() {
        addition
    } else {
        format!("{}\n\n{}", existing.trim_end(), addition.trim_start())
    };
    obsidian_write_note(root, relative_path, joined)
}

fn asset_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("bmp") => "image/bmp",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}

fn find_asset_in_vault(
    root: &Path,
    dir: &Path,
    target_name: &str,
    depth: usize,
) -> Option<PathBuf> {
    if depth > 6 {
        return None;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return None;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if meta.is_dir() {
            if should_skip_dir(name) || name.starts_with('.') {
                continue;
            }
            if let Some(found) = find_asset_in_vault(root, &path, target_name, depth + 1) {
                return Some(found);
            }
        } else if name.eq_ignore_ascii_case(target_name) {
            if let Ok(canon) = path.canonicalize() {
                if canon.starts_with(root) && canon.is_file() {
                    return Some(canon);
                }
            }
        }
    }
    None
}

#[tauri::command]
pub fn obsidian_save_asset(
    root: String,
    filename: String,
    data_base64: String,
) -> Result<String, String> {
    let canonical = canonical_root(&root)?;
    let raw_name = filename
        .trim()
        .replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or("attachment.png")
        .to_string();
    let cleaned: String = raw_name
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let safe_name = cleaned.trim().trim_matches('.').to_string();
    if safe_name.is_empty() || safe_name.contains("..") {
        return Err("Некорректное имя файла вложения".into());
    }
    let payload = data_base64
        .split_once(",")
        .map(|(_, rhs)| rhs)
        .unwrap_or(&data_base64)
        .trim();
    let bytes = STANDARD
        .decode(payload)
        .map_err(|_| "Некорректные данные вложения (base64)".to_string())?;
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("Вложение превышает лимит 16 МБ".into());
    }
    let attachments_dir = canonical.join("attachments");
    fs::create_dir_all(&attachments_dir)
        .map_err(|e| format!("Не удалось создать папку attachments: {e}"))?;
    let canon_dir = attachments_dir
        .canonicalize()
        .map_err(|e| format!("Не удалось проверить папку attachments: {e}"))?;
    if !canon_dir.starts_with(&canonical) {
        return Err("Папка attachments находится за пределами Vault".into());
    }
    let mut target = canon_dir.join(&safe_name);
    if target.exists() {
        let stem = Path::new(&safe_name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("file");
        let ext = Path::new(&safe_name)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("bin");
        for i in 2..1000 {
            let candidate = canon_dir.join(format!("{stem}-{i}.{ext}"));
            if !candidate.exists() {
                target = candidate;
                break;
            }
        }
    }
    fs::write(&target, &bytes).map_err(|e| format!("Не удалось сохранить вложение: {e}"))?;
    let rel = target
        .strip_prefix(&canonical)
        .unwrap_or(&target)
        .to_string_lossy()
        .replace('\\', "/");
    Ok(rel)
}

#[tauri::command]
pub fn obsidian_read_asset(root: String, reference: String) -> Result<String, String> {
    let canonical = canonical_root(&root)?;
    let trimmed = reference.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.starts_with('/') || trimmed.contains("..") {
        return Err("Некорректный путь вложения".into());
    }
    let direct = canonical.join(&trimmed);
    let resolved = if let Ok(canon) = direct.canonicalize() {
        if canon.starts_with(&canonical) && canon.is_file() {
            Some(canon)
        } else {
            None
        }
    } else {
        let in_att = canonical.join("attachments").join(&trimmed);
        if let Ok(canon) = in_att.canonicalize() {
            if canon.starts_with(&canonical) && canon.is_file() {
                Some(canon)
            } else {
                None
            }
        } else {
            let base_name = trimmed.rsplit('/').next().unwrap_or(&trimmed);
            find_asset_in_vault(&canonical, &canonical, base_name, 0)
        }
    }
    .ok_or_else(|| "Файл вложения не найден в Vault".to_string())?;
    let meta = fs::metadata(&resolved).map_err(|e| e.to_string())?;
    if meta.len() > 12 * 1024 * 1024 {
        return Err("Вложение слишком велико для предпросмотра".into());
    }
    let bytes = fs::read(&resolved).map_err(|e| format!("Не удалось прочитать вложение: {e}"))?;
    let mime = asset_mime(&resolved);
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(&bytes)))
}

fn safe_entry_path(root: &Path, relative_path: &str, must_exist: bool) -> Result<PathBuf, String> {
    let trimmed = relative_path
        .trim()
        .replace('\\', "/")
        .trim_matches('/')
        .to_owned();
    if trimmed.is_empty() || trimmed.contains("..") {
        return Err("Некорректный путь".into());
    }
    let mut candidate = root.to_path_buf();
    for part in trimmed.split('/').filter(|part| !part.is_empty()) {
        candidate.push(part);
    }
    if must_exist {
        let canonical = candidate
            .canonicalize()
            .map_err(|e| format!("Не удалось найти элемент: {e}"))?;
        if !canonical.starts_with(root) || canonical == root {
            return Err("Путь находится за пределами Vault".into());
        }
        return Ok(canonical);
    }
    let mut check = candidate.parent().unwrap_or(root).to_path_buf();
    while !check.exists() {
        match check.parent() {
            Some(parent) => check = parent.to_path_buf(),
            None => return Err("Некорректный путь".into()),
        }
    }
    let canonical_parent = check
        .canonicalize()
        .map_err(|e| format!("Не удалось проверить папку: {e}"))?;
    if !canonical_parent.starts_with(root) {
        return Err("Путь находится за пределами Vault".into());
    }
    Ok(candidate)
}

#[tauri::command]
pub fn obsidian_delete_note(root: String, relative_path: String) -> Result<(), String> {
    obsidian_delete_entry(root, relative_path)
}

#[tauri::command]
pub fn obsidian_delete_entry(root: String, relative_path: String) -> Result<(), String> {
    let canonical = canonical_root(&root)?;
    let target = safe_entry_path(&canonical, &relative_path, true)?;
    if target.is_dir() {
        fs::remove_dir_all(&target).map_err(|e| format!("Не удалось удалить папку: {e}"))
    } else {
        fs::remove_file(&target).map_err(|e| format!("Не удалось удалить заметку: {e}"))
    }
}

#[tauri::command]
pub fn obsidian_open_in_explorer(root: String) -> Result<(), String> {
    let canonical = canonical_root(&root)?;
    let clean = crate::fs_util::strip_windows_prefix(&canonical);
    #[cfg(target_os = "windows")]
    {
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        Command::new(std::path::Path::new(&system_root).join("explorer.exe"))
            .arg(&clean)
            .spawn()
            .map_err(|e| format!("Не удалось открыть проводник: {e}"))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&clean)
            .spawn()
            .map_err(|e| format!("Не удалось открыть Finder: {e}"))?;
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(&clean)
            .spawn()
            .map_err(|e| format!("Не удалось открыть папку: {e}"))?;
    }
    Ok(())
}

#[tauri::command]
pub fn obsidian_create_folder(root: String, relative_path: String) -> Result<String, String> {
    let canonical = canonical_root(&root)?;
    let trimmed = relative_path.trim().replace('\\', "/");
    if trimmed.is_empty() || trimmed.starts_with('/') || trimmed.contains("..") {
        return Err("Некорректное имя папки".into());
    }
    let target = canonical.join(&trimmed);
    let mut check = target.parent().unwrap_or(&canonical).to_path_buf();
    while !check.exists() {
        match check.parent() {
            Some(parent) => check = parent.to_path_buf(),
            None => return Err("Некорректный путь папки".into()),
        }
    }
    let canonical_parent = check
        .canonicalize()
        .map_err(|e| format!("Не удалось проверить папку: {e}"))?;
    if !canonical_parent.starts_with(&canonical) {
        return Err("Путь находится за пределами Vault".into());
    }
    fs::create_dir_all(&target).map_err(|e| format!("Не удалось создать папку: {e}"))?;
    Ok(trimmed)
}

#[tauri::command]
pub fn obsidian_move_entry(
    root: String,
    from_path: String,
    to_path: String,
) -> Result<String, String> {
    let canonical = canonical_root(&root)?;
    let src = safe_entry_path(&canonical, &from_path, true)?;
    let src_is_md = src.is_file()
        && src
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("md"));
    let target_rel = if src_is_md && !to_path.trim().to_lowercase().ends_with(".md") {
        format!("{}.md", to_path.trim())
    } else {
        to_path.trim().to_owned()
    };
    let dst = safe_entry_path(&canonical, &target_rel, false)?;
    let src_rel = src
        .strip_prefix(&canonical)
        .unwrap_or(&src)
        .to_string_lossy()
        .replace('\\', "/");
    let dst_rel = dst
        .strip_prefix(&canonical)
        .unwrap_or(&dst)
        .to_string_lossy()
        .replace('\\', "/");
    if src_rel == dst_rel {
        return Ok(dst_rel);
    }
    let moving_into_self = if src.is_dir() {
        if cfg!(windows) {
            let src_lower = src_rel.to_lowercase();
            let dst_lower = dst_rel.to_lowercase();
            dst_lower.starts_with(&format!("{src_lower}/"))
        } else {
            dst.starts_with(&src)
        }
    } else {
        false
    };
    if moving_into_self {
        return Err("Нельзя переместить папку внутрь самой себя".into());
    }
    let case_only_rename = cfg!(windows)
        && src_rel != dst_rel
        && dst.exists()
        && dst.canonicalize().ok().as_deref() == Some(src.as_path());
    if !case_only_rename && dst.exists() {
        return Err("Файл или папка с таким именем уже существует".into());
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Не удалось создать папку: {e}"))?;
    }
    if case_only_rename {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let temp = dst.with_file_name(format!(
            ".cosmocode-rename-{stamp}-{}",
            dst.file_name().and_then(|n| n.to_str()).unwrap_or("tmp")
        ));
        fs::rename(&src, &temp)
            .map_err(|e| format!("Не удалось переместить или переименовать элемент: {e}"))?;
        if let Err(err) = fs::rename(&temp, &dst) {
            let _ = fs::rename(&temp, &src);
            return Err(format!(
                "Не удалось переместить или переименовать элемент: {err}"
            ));
        }
    } else {
        fs::rename(&src, &dst)
            .map_err(|e| format!("Не удалось переместить или переименовать элемент: {e}"))?;
    }
    let final_path = dst.canonicalize().unwrap_or(dst);
    let rel = final_path
        .strip_prefix(&canonical)
        .unwrap_or(&final_path)
        .to_string_lossy()
        .replace('\\', "/");
    Ok(rel)
}

fn extract_snippet(content: &str, needle: &str) -> String {
    let lower = content.to_lowercase();
    if let Some(pos) = lower.find(needle) {
        let start = lower
            .char_indices()
            .rev()
            .find(|(idx, _)| *idx <= pos.saturating_sub(45))
            .map(|(idx, _)| idx)
            .unwrap_or(0);
        let char_offset = lower[..start].chars().count();
        let snippet: String = content
            .chars()
            .skip(char_offset)
            .take(140)
            .collect::<String>()
            .replace(['\n', '\r'], " ");
        return snippet.trim().to_owned();
    }
    content
        .chars()
        .take(120)
        .collect::<String>()
        .replace('\n', " ")
        .trim()
        .to_owned()
}

#[tauri::command]
pub fn obsidian_search_vault(
    root: String,
    query: String,
) -> Result<Vec<ObsidianSearchHit>, String> {
    search_vault_filtered(root, query, None)
}
fn search_vault_filtered(
    root: String,
    query: String,
    scope: Option<&AgentFileScope>,
) -> Result<Vec<ObsidianSearchHit>, String> {
    let canonical = canonical_root(&root)?;
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    walk_vault(&canonical, &canonical, &mut entries, 2000, scope);
    let mut hits = Vec::new();
    for entry in entries {
        if entry.is_directory {
            continue;
        }
        let name_match = entry.name.to_lowercase().contains(&needle)
            || entry.relative_path.to_lowercase().contains(&needle);
        let full_path = canonical.join(&entry.relative_path);
        if scope.is_some_and(|guard| !guard.allows(&full_path)) {
            continue;
        }
        let content = fs::read_to_string(&full_path).unwrap_or_default();
        let body_match = content.to_lowercase().contains(&needle);
        if name_match || body_match {
            hits.push(ObsidianSearchHit {
                name: entry.name,
                relative_path: entry.relative_path,
                snippet: extract_snippet(&content, &needle),
            });
            if hits.len() >= 40 {
                break;
            }
        }
    }
    Ok(hits)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianRecallNote {
    name: String,
    relative_path: String,
    excerpt: String,
    score: u32,
    start_line: usize,
    end_line: usize,
    related_paths: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsidianRecallResult {
    vault_name: String,
    total_notes: usize,
    all_notes: Vec<String>,
    notes: Vec<ObsidianRecallNote>,
}

fn is_stopword(word: &str) -> bool {
    matches!(
        word,
        "что"
            | "как"
            | "где"
            | "когда"
            | "почему"
            | "зачем"
            | "это"
            | "этот"
            | "эта"
            | "эти"
            | "для"
            | "про"
            | "при"
            | "без"
            | "или"
            | "под"
            | "над"
            | "мне"
            | "мой"
            | "мои"
            | "моя"
            | "моё"
            | "тебе"
            | "его"
            | "её"
            | "них"
            | "они"
            | "она"
            | "оно"
            | "мы"
            | "вы"
            | "там"
            | "тут"
            | "есть"
            | "был"
            | "была"
            | "было"
            | "будет"
            | "можно"
            | "нужно"
            | "надо"
            | "пожалуйста"
            | "сделай"
            | "скажи"
            | "расскажи"
            | "покажи"
            | "найди"
            | "прочитай"
            | "посмотри"
            | "the"
            | "and"
            | "for"
            | "with"
            | "that"
            | "this"
            | "from"
            | "have"
            | "are"
            | "was"
            | "were"
            | "what"
            | "when"
            | "where"
            | "about"
            | "into"
            | "your"
            | "please"
    )
}

fn extract_keywords(query: &str) -> Vec<String> {
    let mut out = Vec::new();
    for raw in query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-')
    {
        let w = raw.trim();
        if w.chars().count() < 3 || is_stopword(w) {
            continue;
        }
        if !out.iter().any(|existing| existing == w) {
            out.push(w.to_owned());
        }
        if out.len() >= 14 {
            break;
        }
    }
    out
}

fn has_explicit_obsidian_trigger(query_lower: &str) -> bool {
    const TRIGGERS: &[&str] = &[
        "obsidian",
        "обсидиан",
        "vault",
        "заметк",
        "память",
        "баз знаний",
        "базе знаний",
        "вспомни",
        "помнишь",
        "моих запис",
    ];
    TRIGGERS.iter().any(|t| query_lower.contains(t))
}

#[tauri::command]
pub fn obsidian_recall_context(
    root: String,
    query: String,
    max_notes: Option<usize>,
    max_chars: Option<usize>,
) -> Result<ObsidianRecallResult, String> {
    retrieval::recall(&root, &query, max_notes, max_chars, None)
}

#[cfg(test)]
mod write_safety_tests {
    use super::*;
    use std::time::SystemTime;
    #[test]
    fn append_preserves_existing_text_and_never_overwrites_unreadable_notes() {
        let base = std::env::temp_dir().join(format!(
            "obsidian-append-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&base).unwrap();
        let root = base.to_string_lossy().to_string();
        obsidian_append_note(root.clone(), "new.md".into(), "first".into()).unwrap();
        obsidian_append_note(root.clone(), "new.md".into(), "second".into()).unwrap();
        assert_eq!(
            fs::read_to_string(base.join("new.md")).unwrap(),
            "first\n\nsecond"
        );
        fs::write(base.join("invalid.md"), [0xff, 0xfe, 0xff]).unwrap();
        assert!(
            obsidian_append_note(root.clone(), "invalid.md".into(), "replacement".into()).is_err()
        );
        assert_eq!(
            fs::read(base.join("invalid.md")).unwrap(),
            vec![0xff, 0xfe, 0xff]
        );
        assert!(obsidian_append_note(root, "../outside.md".into(), "no".into()).is_err());
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn writes_regular_notes_and_does_not_follow_final_symlinks() {
        let base = std::env::temp_dir().join(format!(
            "cosmocode-obsidian-{}",
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let vault = base.join("vault");
        fs::create_dir_all(&vault).unwrap();
        let outside = base.join("outside.md");
        fs::write(&outside, "original").unwrap();
        let root = vault.to_string_lossy().to_string();
        assert!(obsidian_write_note(root.clone(), "inside.md".into(), "first".into()).is_ok());
        assert!(obsidian_write_note(root.clone(), "inside.md".into(), "updated".into()).is_ok());
        assert_eq!(
            fs::read_to_string(vault.join("inside.md")).unwrap(),
            "updated"
        );
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&outside, vault.join("link.md")).is_ok();
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&outside, vault.join("link.md")).is_ok();
        if linked {
            assert!(obsidian_write_note(root, "link.md".into(), "changed".into()).is_err());
            assert_eq!(fs::read_to_string(&outside).unwrap(), "original");
            println!("Symbolic link checked");
        } else {
            println!("Symbolic link check skipped: OS did not allow creating a link");
        }
        let _ = fs::remove_dir_all(base);
    }
    #[test]
    fn case_only_rename_works_in_subfolders_and_for_unicode() {
        let base = std::env::temp_dir().join(format!(
            "cosmocode-obsidian-rename-{}",
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(base.join("sub")).unwrap();
        fs::write(base.join("sub").join("Note.md"), "ascii").unwrap();
        fs::write(base.join("sub").join("Заметка.md"), "cyrillic").unwrap();
        let root = base.to_string_lossy().to_string();
        assert_eq!(
            obsidian_move_entry(root.clone(), "sub/Note.md".into(), "sub/note.md".into()).unwrap(),
            "sub/note.md"
        );
        assert_eq!(
            obsidian_move_entry(
                root.clone(),
                "sub/Заметка.md".into(),
                "sub/заметка.md".into()
            )
            .unwrap(),
            "sub/заметка.md"
        );
        assert!(
            obsidian_move_entry(root.clone(), "sub/note.md".into(), "sub/заметка.md".into())
                .is_err()
        );
        fs::create_dir_all(base.join("attachments")).unwrap();
        fs::write(base.join("attachments").join("photo.png"), [1, 2, 3]).unwrap();
        assert_eq!(
            obsidian_move_entry(
                root.clone(),
                "attachments/photo.png".into(),
                "attachments/photo2.png".into()
            )
            .unwrap(),
            "attachments/photo2.png"
        );
        fs::create_dir_all(base.join("Folder")).unwrap();
        assert!(obsidian_move_entry(root, "Folder".into(), "folder/sub".into()).is_err());
        let _ = fs::remove_dir_all(base);
    }
}

#[tauri::command]
pub async fn obsidian_scoped_materials(
    app: tauri::AppHandle,
    chat_id: String,
    query: String,
    allow_attachments: Option<bool>,
    allow_materials: Option<bool>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::history::scoped_chat_materials(
            &app,
            &chat_id,
            &query,
            false,
            allow_attachments.unwrap_or(true),
            allow_materials.unwrap_or(true),
        )
        .map(|items| serde_json::json!({"items":items,"limit":20,"scope":"selected chat only"}))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn write_unique_scoped_asset(
    root: &Path,
    filename: &str,
    bytes: &[u8],
    scope: Option<&AgentFileScope>,
) -> Result<String, String> {
    let safe = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("file")
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect::<String>();
    let safe = safe.trim().trim_matches('.');
    if safe.is_empty() || safe.contains("..") || safe.len() > 240 {
        return Err("Invalid asset name".into());
    }
    let ext = Path::new(safe)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ![
        "png", "jpg", "jpeg", "webp", "gif", "pdf", "docx", "pptx", "xlsx", "csv", "tsv", "md",
        "txt",
    ]
    .contains(&ext.as_str())
    {
        return Err("Unsupported attachment type".into());
    }
    if bytes.is_empty() || bytes.len() > 25 * 1024 * 1024 {
        return Err("Material exceeds 25 MiB limit or is empty".into());
    }
    let folder = root.join("attachments");
    if let Some(guard) = scope {
        guard.check(&folder.to_string_lossy())?;
    }
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let canonical = folder.canonicalize().map_err(|e| e.to_string())?;
    if canonical.parent() != Some(root) {
        return Err("Unsafe attachments directory".into());
    }
    let meta = fs::symlink_metadata(&folder).map_err(|e| e.to_string())?;
    if meta.is_symlink() {
        return Err("Unsafe attachments directory".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err("Unsafe attachments directory".into());
        }
    }
    let stem = Path::new(safe)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    for n in 1..1000 {
        let name = if n == 1 {
            safe.to_owned()
        } else {
            format!("{stem}-{n}.{ext}")
        };
        let target = canonical.join(&name);
        if let Some(guard) = scope {
            guard.check(&target.to_string_lossy())?;
        }
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(mut opened) => {
                opened
                    .write_all(bytes)
                    .and_then(|_| opened.sync_all())
                    .map_err(|e| e.to_string())?;
                return Ok(format!("attachments/{name}"));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("No unused attachment name found".into())
}

#[cfg(debug_assertions)]
#[allow(clippy::too_many_arguments)]
pub async fn obsidian_attach_scoped_material(
    app: tauri::AppHandle,
    root: String,
    chat_id: String,
    material_id: String,
    note_path: String,
    caption: String,
    exclusions: Option<Vec<String>>,
    allow_attachments: Option<bool>,
    allow_materials: Option<bool>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let allowed = crate::history::scoped_chat_materials(
            &app,
            &chat_id,
            &material_id,
            true,
            allow_attachments.unwrap_or(true),
            allow_materials.unwrap_or(true),
        )?;
        let item = allowed
            .first()
            .ok_or("Material not found in the selected chat")?;
        let vault = canonical_root(&root)?;
        let scope = AgentFileScope::for_vault(&vault, &exclusions.unwrap_or_default())?;
        if !check_agent_note(&scope, &note_path)?.is_file() {
            return Err("File or folder not found.".into());
        }
        scope.check("attachments")?;
        let note = safe_note_path(&vault, &note_path, true)?;
        let (filename, bytes) = if let Some(id) = material_id.strip_prefix("image:") {
            let source = crate::image_inference::library::resolve(&app, id)?;
            let meta = fs::metadata(&source).map_err(|e| e.to_string())?;
            if meta.len() > 25 * 1024 * 1024 {
                return Err("Image exceeds 25 MiB limit".into());
            }
            let mut bytes = Vec::new();
            std::io::Read::take(
                fs::File::open(&source).map_err(|e| e.to_string())?,
                25 * 1024 * 1024 + 1,
            )
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
            (
                item["filename"].as_str().unwrap_or("image.png").to_owned(),
                bytes,
            )
        } else if let Some(id) = material_id.strip_prefix("document:") {
            let (source, metadata) = crate::documents::resolve(&app, id)?;
            let mut bytes = Vec::new();
            std::io::Read::take(
                fs::File::open(source).map_err(|e| e.to_string())?,
                25 * 1024 * 1024 + 1,
            )
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
            (
                metadata["name"]
                    .as_str()
                    .or_else(|| item["filename"].as_str())
                    .unwrap_or("document.docx")
                    .to_owned(),
                bytes,
            )
        } else if let Some(rest) = material_id.strip_prefix("attachment:") {
            let (message, index) = rest.rsplit_once(':').ok_or("Invalid attachment ID")?;
            let index = index
                .parse::<usize>()
                .map_err(|_| "Invalid attachment index")?;
            let (name, data) = crate::history::library_attachment(&app, &chat_id, message, index)?;
            if data.len() > 36 * 1024 * 1024 {
                return Err("Attachment exceeds 25 MiB limit".into());
            }
            let bytes = STANDARD
                .decode(data.split_once(',').map(|(_, s)| s).unwrap_or(&data))
                .map_err(|_| "Invalid attachment bytes")?;
            (name, bytes)
        } else {
            return Err("Invalid material ID".into());
        };
        save_agent_material(
            &vault,
            &scope,
            &note,
            &filename,
            &bytes,
            &caption,
            Some(&material_id),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

fn check_agent_note(scope: &AgentFileScope, path: &str) -> Result<PathBuf, String> {
    let path = path.replace('\\', "/");
    if Path::new(&path).is_absolute() || path.is_empty() {
        return Err("File or folder not found.".into());
    }
    let relative = if path.to_lowercase().ends_with(".md") {
        path
    } else {
        format!("{path}.md")
    };
    scope.check(&relative)
}

/// Agent-only vault entry point. The host, not the model, provides exclusions.
#[tauri::command]
pub fn obsidian_agent_vault(
    root: String,
    exclusions: Vec<String>,
    action: String,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let canonical = canonical_root(&root)?;
    let scope = AgentFileScope::for_vault(&canonical, &exclusions)?;
    scope.check(".")?;
    use serde_json::json;
    let path = args["relativePath"].as_str().unwrap_or("").to_owned();
    match action.as_str() {
        "list" => serde_json::to_value(list_vault_filtered(root, Some(&scope))?)
            .map_err(|e| e.to_string()),
        "search" => serde_json::to_value(
            retrieval::recall(
                &root,
                args["query"].as_str().unwrap_or(""),
                Some(10),
                Some(9000),
                Some(&scope),
            )?
            .notes,
        )
        .map_err(|e| e.to_string()),
        "read" => {
            let target = check_agent_note(&scope, &path)?;
            if !target.is_file() {
                return Err("File or folder not found.".into());
            }
            Ok(json!(retrieval::read_view(
                &canonical,
                &target,
                &scope,
                args["startLine"]
                    .as_u64()
                    .and_then(|v| usize::try_from(v).ok()),
                args["endLine"]
                    .as_u64()
                    .and_then(|v| usize::try_from(v).ok())
            )?))
        }
        "write" => {
            let target = check_agent_note(&scope, &path)?;
            if scope.has_exclusions()
                && target.is_file()
                && retrieval::read_view(&canonical, &target, &scope, None, None)?
                    != fs::read_to_string(&target)
                        .map_err(|_| String::from("File or folder not found."))?
            {
                return Err(
                    "Cannot safely replace this note. Append instead or edit it manually.".into(),
                );
            }
            Ok(json!(obsidian_write_note(
                root,
                path,
                args["content"].as_str().unwrap_or("").to_owned()
            )?))
        }
        "append" => {
            check_agent_note(&scope, &path)?;
            Ok(json!(obsidian_append_note(
                root,
                path,
                args["addition"].as_str().unwrap_or("").to_owned()
            )?))
        }
        "mkdir" => {
            if path.is_empty() || Path::new(&path).is_absolute() {
                return Err("File or folder not found.".into());
            }
            scope.check(&path)?;
            Ok(json!(obsidian_create_folder(root, path)?))
        }
        _ => Err("Unknown scoped vault action".into()),
    }
}
#[tauri::command]
pub fn obsidian_agent_recall(
    root: String,
    exclusions: Vec<String>,
    query: String,
    max_notes: Option<usize>,
    max_chars: Option<usize>,
) -> Result<ObsidianRecallResult, String> {
    let canonical = canonical_root(&root)?;
    let scope = AgentFileScope::for_vault(&canonical, &exclusions)?;
    scope.check(".")?;
    retrieval::recall(&root, &query, max_notes, max_chars, Some(&scope))
}

fn save_agent_material(
    vault: &Path,
    scope: &AgentFileScope,
    note: &Path,
    filename: &str,
    bytes: &[u8],
    caption: &str,
    material_id: Option<&str>,
) -> Result<serde_json::Value, String> {
    let image = matches!(
        Path::new(filename)
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif"
    );
    if image && crate::image_inference::storage::sniff_dimensions(bytes).is_none() {
        return Err("Invalid raster image".into());
    }
    let relative = write_unique_scoped_asset(vault, filename, bytes, Some(scope))?;
    // Append through a non-truncating handle to preserve existing manually edited bytes.
    let mut options = fs::OpenOptions::new();
    options.append(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000);
    }
    let mut opened = options
        .open(note)
        .map_err(|_| format!("Asset saved as {relative}; note could not be opened"))?;
    let metadata = opened.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() {
        return Err(format!("Asset saved as {relative}; note not updated"));
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err(format!("Asset saved as {relative}; unsafe note path"));
        }
    }
    let caption = caption.chars().take(300).collect::<String>();
    let embed = format!(
        "\n\n{}{}[[{}]]\n",
        if caption.trim().is_empty() {
            String::new()
        } else {
            format!("{}\n", caption.trim())
        },
        if image { "!" } else { "" },
        relative
    );
    opened
        .write_all(embed.as_bytes())
        .and_then(|_| opened.sync_all())
        .map_err(|_| format!("Asset saved as {relative}; note append not verified"))?;
    Ok(
        serde_json::json!({"attached":true,"assetPath":relative,"notePath":note.strip_prefix(vault).map_err(|e|e.to_string())?.to_string_lossy().replace('\\',"/"),"materialId":material_id,"bytes":bytes.len(),"verification":{"status":"verified"}}),
    )
}

#[tauri::command]
pub async fn obsidian_attach_inline_agent(
    root: String,
    exclusions: Vec<String>,
    note_path: String,
    filename: String,
    data_base64: String,
    caption: String,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let vault = canonical_root(&root)?;
        let scope = AgentFileScope::for_vault(&vault, &exclusions)?;
        check_agent_note(&scope, &note_path)?;
        scope.check("attachments")?;
        let note = safe_note_path(&vault, &note_path, true)?;
        if data_base64.len() > 36 * 1024 * 1024 {
            return Err("Attachment exceeds 25 MiB limit".into());
        }
        let data = STANDARD
            .decode(
                data_base64
                    .split_once(',')
                    .map(|(_, s)| s)
                    .unwrap_or(&data_base64),
            )
            .map_err(|_| "Invalid attachment bytes")?;
        save_agent_material(&vault, &scope, &note, &filename, &data, &caption, None)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod agent_scope_tests {
    use super::*;
    #[test]
    fn filtered_vault_and_material_copy_preserve_manual_access_and_original_bytes() {
        let base =
            std::env::temp_dir().join(format!("cosmocode-agent-vault-{}", std::process::id()));
        fs::create_dir_all(base.join("private")).unwrap();
        fs::write(base.join("private/secret.md"), "orange SECRET FIXTURE").unwrap();
        fs::write(base.join("visible.md"), "orange manual text").unwrap();
        let root = base.to_string_lossy().into_owned();
        let excludes = vec!["private".to_owned()];
        let list = obsidian_agent_vault(
            root.clone(),
            excludes.clone(),
            "list".into(),
            serde_json::json!({}),
        )
        .unwrap()
        .to_string();
        assert!(list.contains("visible.md"));
        assert!(!list.contains("private"));
        let search = obsidian_agent_vault(
            root.clone(),
            excludes.clone(),
            "search".into(),
            serde_json::json!({"query":"orange"}),
        )
        .unwrap()
        .to_string();
        assert!(search.contains("visible.md"));
        assert!(!search.contains("secret"));
        let recall = obsidian_agent_recall(
            root.clone(),
            excludes.clone(),
            "orange".into(),
            Some(5),
            Some(3000),
        )
        .unwrap();
        let recall = serde_json::to_string(&recall).unwrap();
        assert!(!recall.contains("secret") && !recall.contains("SECRET"));
        for action in ["read", "write", "append"] {
            assert!(obsidian_agent_vault(root.clone(),excludes.clone(),action.into(),serde_json::json!({"relativePath":"private/secret.md","content":"bad","addition":"bad"})).is_err());
        }
        let denied = obsidian_agent_vault(
            root.clone(),
            excludes.clone(),
            "read".into(),
            serde_json::json!({"relativePath":"private/secret.md"}),
        )
        .unwrap_err();
        let absent = obsidian_agent_vault(
            root.clone(),
            excludes.clone(),
            "read".into(),
            serde_json::json!({"relativePath":"absent.md"}),
        )
        .unwrap_err();
        assert_eq!(denied, absent);
        assert_eq!(denied, "File or folder not found.");
        let unmatched = obsidian_agent_vault(
            root.clone(),
            excludes.clone(),
            "search".into(),
            serde_json::json!({"query":"SECRET"}),
        )
        .unwrap();
        assert!(unmatched.as_array().unwrap().is_empty());
        assert_eq!(
            obsidian_read_note(root.clone(), "private/secret.md".into()).unwrap(),
            "orange SECRET FIXTURE"
        );
        let vault = canonical_root(&root).unwrap();
        let scope = AgentFileScope::for_vault(&vault, &excludes).unwrap();
        let note = safe_note_path(&vault, "visible.md", true).unwrap();
        let png=STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/n2sAAAAASUVORK5CYII=").unwrap();
        let copied = save_agent_material(
            &vault,
            &scope,
            &note,
            "orange.png",
            &png,
            "Original orange",
            Some("image:fixture/orange.png"),
        )
        .unwrap();
        assert_eq!(copied["assetPath"], "attachments/orange.png");
        assert_eq!(fs::read(vault.join("attachments/orange.png")).unwrap(), png);
        let second =
            save_agent_material(&vault, &scope, &note, "orange.png", &png, "", None).unwrap();
        assert_eq!(second["assetPath"], "attachments/orange-2.png");
        let doc = save_agent_material(
            &vault,
            &scope,
            &note,
            "report.txt",
            b"fixture document",
            "",
            None,
        )
        .unwrap();
        assert_eq!(doc["assetPath"], "attachments/report.txt");
        let content = fs::read_to_string(&note).unwrap();
        assert!(content.starts_with("orange manual text"));
        assert!(content.contains("![[attachments/orange.png]]"));
        assert!(content.contains("[[attachments/report.txt]]"));
        assert_eq!(
            fs::read(vault.join("attachments/report.txt")).unwrap(),
            b"fixture document"
        );
        let deny = AgentFileScope::for_vault(&vault, &["attachments".into()]).unwrap();
        assert!(save_agent_material(&vault, &deny, &note, "denied.png", &png, "", None).is_err());
        assert!(
            save_agent_material(&vault, &scope, &note, "unsafe.exe", b"bytes", "", None).is_err()
        );
        for path in [
            "attachments/orange.png",
            "attachments/orange-2.png",
            "attachments/report.txt",
            "visible.md",
            "private/secret.md",
        ] {
            fs::remove_file(vault.join(path)).unwrap();
        }
        fs::remove_dir(vault.join("attachments")).unwrap();
        fs::remove_dir(vault.join("private")).unwrap();
        fs::remove_dir(vault).unwrap();
    }
}

/// Storage search uses trusted host scope, not a model-controlled chat or root.
#[tauri::command]
pub async fn obsidian_search_storage(
    app: tauri::AppHandle,
    scope: crate::storage_materials::StorageMaterialScope,
    query: String,
    kind: String,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::storage_materials::search(&app, &scope, &query, &kind)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn obsidian_attach_storage_material(
    app: tauri::AppHandle,
    root: String,
    scope: crate::storage_materials::StorageMaterialScope,
    material_id: String,
    note_path: String,
    caption: String,
    exclusions: Vec<String>,
) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let vault = canonical_root(&root)?;
        let guard = AgentFileScope::for_vault(&vault, &exclusions)?;
        if !check_agent_note(&guard, &note_path)?.is_file() {
            return Err("File or folder not found.".into());
        }
        guard.check("attachments")?;
        let note = safe_note_path(&vault, &note_path, true)?;
        let (filename, bytes) = crate::storage_materials::resolve(&app, &scope, &material_id)?;
        save_agent_material(
            &vault,
            &guard,
            &note,
            &filename,
            &bytes,
            &caption,
            Some(&material_id),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn obsidian_storage_revision(
    app: tauri::AppHandle,
    scope: crate::storage_materials::StorageMaterialScope,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || crate::storage_materials::revision(&app, &scope))
        .await
        .map_err(|e| e.to_string())?
}
