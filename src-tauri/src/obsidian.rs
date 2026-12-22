use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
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

fn walk_vault(root: &Path, dir: &Path, entries: &mut Vec<ObsidianEntry>, limit: usize) {
    if entries.len() >= limit {
        return;
    }
    let Ok(read) = fs::read_dir(dir) else {
        return;
    };
    let mut items: Vec<PathBuf> = read.filter_map(|e| e.ok().map(|v| v.path())).collect();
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
            walk_vault(root, &path, entries, limit);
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
    let canonical = canonical_root(&root)?;
    let vault_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Obsidian Vault")
        .to_owned();
    let mut entries = Vec::new();
    walk_vault(&canonical, &canonical, &mut entries, 2000);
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
    let canonical = canonical_root(&root)?;
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    walk_vault(&canonical, &canonical, &mut entries, 2000);
    let mut hits = Vec::new();
    for entry in entries {
        if entry.is_directory {
            continue;
        }
        let name_match = entry.name.to_lowercase().contains(&needle)
            || entry.relative_path.to_lowercase().contains(&needle);
        let full_path = canonical.join(&entry.relative_path);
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

fn extract_wikilinks(content: &str) -> Vec<String> {
    let mut links = Vec::new();
    let mut rest = content;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else {
            break;
        };
        let raw = &after[..end];
        let target = raw
            .split('|')
            .next()
            .unwrap_or(raw)
            .split('#')
            .next()
            .unwrap_or(raw)
            .trim()
            .to_lowercase();
        if !target.is_empty() && !links.iter().any(|x| x == &target) {
            links.push(target);
            if links.len() >= 12 {
                break;
            }
        }
        rest = &after[end + 2..];
    }
    links
}

fn build_note_excerpt(content: &str, keywords: &[String], budget: usize) -> String {
    let trimmed = content.trim();
    if trimmed.chars().count() <= budget {
        return trimmed.to_owned();
    }
    // Split by markdown paragraphs/sections and pick the most relevant ones
    let blocks: Vec<&str> = trimmed
        .split("\n\n")
        .map(|b| b.trim())
        .filter(|b| !b.is_empty())
        .collect();
    if blocks.len() <= 1 {
        let slice: String = trimmed.chars().take(budget).collect();
        return format!("{}…", slice.trim());
    }
    let mut ranked: Vec<(usize, u32, &str)> = blocks
        .iter()
        .enumerate()
        .map(|(idx, block)| {
            let low = block.to_lowercase();
            let mut s: u32 = if idx == 0 { 2 } else { 0 };
            for kw in keywords {
                if low.contains(kw.as_str()) {
                    s += if block.starts_with('#') { 6 } else { 4 };
                }
            }
            (idx, s, *block)
        })
        .collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    let mut chosen: Vec<(usize, &str)> = Vec::new();
    let mut used = 0usize;
    for (idx, _, block) in ranked {
        let len = block.chars().count();
        if used + len + 4 <= budget {
            chosen.push((idx, block));
            used += len + 4;
        } else if chosen.is_empty() {
            let cut: String = block.chars().take(budget).collect();
            return format!("{}…", cut.trim());
        }
        if used + 120 >= budget {
            break;
        }
    }
    chosen.sort_by_key(|(idx, _)| *idx);
    chosen
        .into_iter()
        .map(|(_, b)| b)
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[tauri::command]
pub fn obsidian_recall_context(
    root: String,
    query: String,
    max_notes: Option<usize>,
    max_chars: Option<usize>,
) -> Result<ObsidianRecallResult, String> {
    let canonical = canonical_root(&root)?;
    let vault_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("Obsidian Vault")
        .to_owned();
    let query_lower = query.trim().to_lowercase();
    let explicit = has_explicit_obsidian_trigger(&query_lower);
    let keywords = extract_keywords(&query);

    let mut entries = Vec::new();
    walk_vault(&canonical, &canonical, &mut entries, 1500);
    let md_entries: Vec<ObsidianEntry> = entries.into_iter().filter(|e| !e.is_directory).collect();
    let total_notes = md_entries.len();
    let all_notes: Vec<String> = if explicit {
        md_entries
            .iter()
            .take(60)
            .map(|e| e.relative_path.clone())
            .collect()
    } else {
        Vec::new()
    };

    if md_entries.is_empty() || (keywords.is_empty() && !explicit) {
        return Ok(ObsidianRecallResult {
            vault_name,
            total_notes,
            all_notes,
            notes: Vec::new(),
        });
    }

    let limit_notes = max_notes.unwrap_or(4).clamp(1, 10);
    let total_budget = max_chars.unwrap_or(5000).clamp(600, 18000);
    let per_note_budget = (total_budget / limit_notes).max(600);

    let mut scored: Vec<(u32, u64, ObsidianEntry, String)> = Vec::new();
    for entry in md_entries {
        let stem_lower = entry.name.to_lowercase().trim_end_matches(".md").to_owned();
        let path_lower = entry.relative_path.to_lowercase();
        let full_path = canonical.join(&entry.relative_path);
        let content = fs::read_to_string(&full_path).unwrap_or_default();
        let content_lower = content.to_lowercase();

        let mut score: u32 = 0;
        let mut matched_keywords = 0u32;
        for kw in &keywords {
            let mut hit = false;
            if stem_lower.contains(kw.as_str()) {
                score += 10;
                hit = true;
            } else if path_lower.contains(kw.as_str()) {
                score += 7;
                hit = true;
            }
            if content_lower.contains(&format!("#{kw}")) {
                score += 7;
                hit = true;
            }
            if content_lower
                .lines()
                .any(|l| l.starts_with('#') && l.contains(kw.as_str()))
            {
                score += 6;
                hit = true;
            }
            if content_lower.contains(kw.as_str()) {
                score += 3;
                hit = true;
            }
            if hit {
                matched_keywords += 1;
            }
        }
        if matched_keywords >= 2 {
            score += matched_keywords * 2;
        }

        if score > 0 {
            scored.push((score, entry.modified, entry, content));
        } else if explicit {
            scored.push((1, entry.modified, entry, content));
        }
    }

    // Wikilink graph boost: if top notes link to another note via [[Title]], boost that target
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    let top_links: Vec<String> = scored
        .iter()
        .take(2)
        .filter(|(s, _, _, _)| *s >= 8)
        .flat_map(|(_, _, _, content)| extract_wikilinks(content))
        .collect();
    if !top_links.is_empty() {
        for (score, _, entry, _) in &mut scored {
            let stem = entry.name.to_lowercase().trim_end_matches(".md").to_owned();
            if top_links.iter().any(|link| link == &stem) {
                *score += 6;
            }
        }
        scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    }

    let min_score = if explicit { 1 } else { 8 };
    let mut notes = Vec::new();
    let mut used_chars = 0usize;
    for (score, _, entry, content) in scored {
        if score < min_score || notes.len() >= limit_notes || used_chars >= total_budget {
            break;
        }
        let remaining = total_budget.saturating_sub(used_chars);
        let budget = per_note_budget.min(remaining);
        if budget < 140 {
            break;
        }
        let excerpt = build_note_excerpt(&content, &keywords, budget);
        used_chars += excerpt.chars().count();
        notes.push(ObsidianRecallNote {
            name: entry.name,
            relative_path: entry.relative_path,
            excerpt,
            score,
        });
    }

    Ok(ObsidianRecallResult {
        vault_name,
        total_notes,
        all_notes,
        notes,
    })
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
