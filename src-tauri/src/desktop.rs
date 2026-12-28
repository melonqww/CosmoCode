//! Desktop integration boundary: project-scoped opening, attachments and OS state.
use crate::fs_util;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectEntry {
    name: String,
    relative_path: String,
    is_directory: bool,
}

fn project_path(root: &str, relative_path: Option<&str>) -> Result<(PathBuf, PathBuf), String> {
    let root = Path::new(root)
        .canonicalize()
        .map_err(|error| format!("Не удалось открыть папку проекта: {error}"))?;
    let requested = relative_path
        .filter(|value| !value.is_empty())
        .map(|value| root.join(value))
        .unwrap_or_else(|| root.clone());
    let target = requested
        .canonicalize()
        .map_err(|error| format!("Не удалось прочитать путь: {error}"))?;
    if !target.starts_with(&root) {
        return Err("Путь находится за пределами папки проекта".into());
    }
    Ok((root, target))
}

#[tauri::command]
pub(crate) fn read_project_directory(
    root: String,
    relative_path: Option<String>,
) -> Result<Vec<ProjectEntry>, String> {
    let (root, directory) = project_path(&root, relative_path.as_deref())?;
    if !directory.is_dir() {
        return Err("Это не папка".into());
    }

    let mut entries = Vec::new();
    for item in
        fs::read_dir(&directory).map_err(|error| format!("Не удалось прочитать папку: {error}"))?
    {
        let Ok(item) = item else {
            continue;
        };
        let path = item.path();
        let Ok(metadata) = fs::symlink_metadata(&path) else {
            continue;
        };
        if metadata.file_type().is_symlink() {
            continue;
        }
        let Ok(canonical) = path.canonicalize() else {
            continue;
        };
        if !canonical.starts_with(&root) {
            continue;
        }
        let Ok(relative) = canonical.strip_prefix(&root) else {
            continue;
        };
        entries.push(ProjectEntry {
            name: item.file_name().to_string_lossy().into_owned(),
            relative_path: relative.to_string_lossy().replace('\\', "/"),
            is_directory: metadata.is_dir(),
        });
    }
    entries.sort_by(|a, b| {
        b.is_directory
            .cmp(&a.is_directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(entries)
}

#[tauri::command]
pub(crate) fn open_project_file(
    app: tauri::AppHandle,
    root: String,
    relative_path: String,
) -> Result<(), String> {
    let (root, path) = project_path(&root, Some(&relative_path))?;
    if !path.starts_with(&root) || !path.is_file() {
        return Err("Файл не найден в папке проекта".into());
    }
    let clean = fs_util::strip_windows_prefix(&path);
    app.opener()
        .open_path(clean.to_string_lossy(), None::<&str>)
        .map_err(|error| format!("Не удалось открыть файл: {error}"))
}

#[tauri::command]
pub(crate) fn open_project_folder(
    app: tauri::AppHandle,
    root: String,
    relative_path: Option<String>,
) -> Result<(), String> {
    let (_, directory) = project_path(&root, relative_path.as_deref())?;
    if !directory.is_dir() {
        return Err("Папка не найдена в проекте".into());
    }
    let clean = fs_util::strip_windows_prefix(&directory);
    app.opener()
        .open_path(clean.to_string_lossy(), None::<&str>)
        .map_err(|error| format!("Не удалось открыть Проводник: {error}"))
}

#[tauri::command]
pub(crate) fn open_project_terminal(root: String) -> Result<(), String> {
    let (_, directory) = project_path(&root, None)?;
    if !directory.is_dir() {
        return Err("Папка проекта не найдена".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

        // Pass the working directory separately; never interpolate it into a shell command.
        let path = directory.to_string_lossy();
        let path = path.strip_prefix(r"\\?\").unwrap_or(&path);
        if path.starts_with(r"UNC\") || path.starts_with(r"\\") {
            return Err("Командная строка требует локальную папку проекта".into());
        }
        let system_root = std::env::var_os("SystemRoot")
            .ok_or_else(|| "Не удалось найти командную строку Windows".to_owned())?;
        let executable = PathBuf::from(system_root).join("System32").join("cmd.exe");
        let wide = |value: &std::ffi::OsStr| -> Vec<u16> {
            value.encode_wide().chain(std::iter::once(0)).collect()
        };
        let executable = wide(executable.as_os_str());
        let working_directory = wide(std::ffi::OsStr::new(path));
        let parameters = wide(std::ffi::OsStr::new("/D /K"));
        let verb = wide(std::ffi::OsStr::new("open"));
        // Shell creates an independent interactive console without inheriting app pipes.
        // SAFETY: all strings are NUL-terminated and remain alive for the entire call.
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                executable.as_ptr(),
                parameters.as_ptr(),
                working_directory.as_ptr(),
                SW_SHOWNORMAL,
            )
        } as isize;
        if result <= 32 {
            return Err(format!(
                "Не удалось открыть командную строку (код Windows: {result})"
            ));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("Командная строка Windows доступна только в Windows".into())
    }
}

#[tauri::command]
pub(crate) fn open_attachment_in_default_app(
    app: tauri::AppHandle,
    name: String,
    data_url: String,
) -> Result<(), String> {
    let (_, encoded) = data_url
        .split_once(',')
        .ok_or_else(|| "Не удалось прочитать данные вложения".to_owned())?;
    let bytes = STANDARD
        .decode(encoded)
        .map_err(|error| format!("Повреждены данные вложения: {error}"))?;
    let raw_name = Path::new(&name)
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("attachment.bin");
    let safe_name: String = raw_name
        .chars()
        .filter(|character| !character.is_control() && !"<>:\"/\\|?*".contains(*character))
        .collect();
    let file_name = if safe_name.trim().is_empty() {
        "attachment.bin"
    } else {
        &safe_name
    };
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| format!("Не удалось создать имя временного файла: {error}"))?
        .as_nanos();
    let temp_dir = std::env::temp_dir()
        .join("CosmoCode")
        .join("opened-attachments");
    fs::create_dir_all(&temp_dir)
        .map_err(|error| format!("Не удалось создать временную папку: {error}"))?;
    let path = temp_dir.join(format!("{timestamp}-{file_name}"));
    let mut file = fs::File::create(&path)
        .map_err(|error| format!("Не удалось сохранить вложение: {error}"))?;
    file.write_all(&bytes)
        .map_err(|error| format!("Не удалось записать вложение: {error}"))?;
    drop(file);
    app.opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|error| format!("Не удалось открыть файл приложением Windows: {error}"))
}

#[tauri::command]
pub(crate) fn set_keep_awake(enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        const ES_CONTINUOUS: u32 = 0x80000000;
        const ES_SYSTEM_REQUIRED: u32 = 0x00000001;
        extern "system" {
            fn SetThreadExecutionState(es_flags: u32) -> u32;
        }
        let flags = if enabled {
            ES_CONTINUOUS | ES_SYSTEM_REQUIRED
        } else {
            ES_CONTINUOUS
        };
        unsafe {
            SetThreadExecutionState(flags);
        }
    }
    let _ = enabled;
    Ok(())
}

#[tauri::command]
pub(crate) fn read_dropped_file(path: String) -> Result<serde_json::Value, String> {
    let path = Path::new(&path);
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() {
        return Err("Only files can be attached".into());
    }
    const MAX: u64 = 25 * 1024 * 1024;
    if metadata.len() > MAX {
        return Err("File exceeds 25 MB".into());
    }
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Invalid file name")?;
    let mut bytes = Vec::new();
    use std::io::Read;
    (&mut file)
        .take(MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX {
        return Err("File exceeds 25 MB".into());
    }
    let mime = if name.to_ascii_lowercase().ends_with(".webm")
        && crate::video_inference::media::webm_audio_only(&bytes)
    {
        Some("audio/webm")
    } else {
        None
    };
    Ok(serde_json::json!({"name":name,"data":STANDARD.encode(bytes),"mimeType":mime}))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let nonce = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = std::env::temp_dir()
                .join(format!("cosmocode-desktop-{}-{nonce}", std::process::id()));
            fs::create_dir_all(root.join("Проект с пробелами")).unwrap();
            Self(root)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn project_directory_keeps_canonical_root_and_rejects_parent_escape() {
        let fixture = Fixture::new();
        let root = fixture.0.join("Проект с пробелами");
        fs::write(root.join("заметка.txt"), "inside").unwrap();
        fs::write(fixture.0.join("outside.txt"), "outside").unwrap();
        let entries = read_project_directory(root.to_string_lossy().into(), None).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].relative_path, "заметка.txt");
        assert!(project_path(&root.to_string_lossy(), Some("../outside.txt")).is_err());
    }

    #[test]
    fn dropped_file_preserves_bytes_and_rejects_directories_or_oversized_input() {
        let fixture = Fixture::new();
        let file = fixture.0.join("данные.bin");
        let bytes = [0, 255, 13, 10, 128];
        fs::write(&file, bytes).unwrap();
        let value = read_dropped_file(file.to_string_lossy().into()).unwrap();
        assert_eq!(
            STANDARD.decode(value["data"].as_str().unwrap()).unwrap(),
            bytes
        );
        assert_eq!(value["name"], "данные.bin");
        assert!(read_dropped_file(fixture.0.to_string_lossy().into()).is_err());
        fs::OpenOptions::new()
            .write(true)
            .open(&file)
            .unwrap()
            .set_len(25 * 1024 * 1024 + 1)
            .unwrap();
        assert!(read_dropped_file(file.to_string_lossy().into()).is_err());
    }
}
