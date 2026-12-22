use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs::{File, OpenOptions},
    path::Path,
    sync::{Mutex, OnceLock},
};
static OPEN_FOLDERS: OnceLock<Mutex<HashMap<String, File>>> = OnceLock::new();

#[derive(Serialize)]
pub struct FolderStatus {
    missing: Vec<String>,
    errors: Vec<String>,
}

fn hold_directory(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Permit ordinary readers/writers, but deny deletion/rename of the root.
        options.share_mode(1 | 2).custom_flags(0x02000000); // FILE_FLAG_BACKUP_SEMANTICS
    }
    options.open(path)
}

#[tauri::command]
pub async fn sync_project_folders(roots: Vec<String>) -> Result<FolderStatus, String> {
    if roots.len() > 1024
        || roots
            .iter()
            .any(|root| root.len() > 32768 || !Path::new(root).is_absolute())
    {
        return Err("Invalid project folders".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut held = OPEN_FOLDERS
            .get_or_init(Default::default)
            .lock()
            .map_err(|error| error.to_string())?;
        let wanted: HashSet<_> = roots.iter().cloned().collect();
        held.retain(|path, _| wanted.contains(path));
        let mut status = FolderStatus {
            missing: vec![],
            errors: vec![],
        };
        for root in wanted {
            match std::fs::metadata(&root) {
                Ok(info) if info.is_dir() => {
                    if let std::collections::hash_map::Entry::Vacant(entry) = held.entry(root) {
                        match hold_directory(Path::new(entry.key())) {
                            Ok(file) => {
                                entry.insert(file);
                            }
                            Err(error) => status.errors.push(format!("{}: {error}", entry.key())),
                        }
                    }
                }
                Ok(_) => {
                    held.remove(&root);
                    status.missing.push(root);
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    held.remove(&root);
                    status.missing.push(root);
                }
                Err(error) => status.errors.push(format!("{root}: {error}")),
            }
        }
        Ok(status)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn missing_folders_are_reported_and_disconnection_releases_the_lock() {
        let root = std::env::temp_dir().join(format!(
            "cosmo-folder-sync-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let path = root.to_string_lossy().into_owned();
        let status =
            tauri::async_runtime::block_on(super::sync_project_folders(vec![path.clone()]))
                .unwrap();
        assert!(status.missing.is_empty());
        assert!(status.errors.is_empty());
        assert!(std::fs::remove_dir(&root).is_err());
        tauri::async_runtime::block_on(super::sync_project_folders(vec![])).unwrap();
        std::fs::remove_dir(&root).unwrap();
        let status =
            tauri::async_runtime::block_on(super::sync_project_folders(vec![path.clone()]))
                .unwrap();
        assert_eq!(status.missing, vec![path]);
        assert!(status.errors.is_empty());
    }
    #[test]
    fn attached_root_cannot_be_renamed_until_released() {
        let root = std::env::temp_dir().join(format!(
            "cosmo-folder-lock-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let renamed = root.with_extension("renamed");
        std::fs::create_dir(&root).unwrap();
        let guard = super::hold_directory(&root).unwrap();
        std::fs::write(root.join("test.txt"), "writable").unwrap();
        assert!(std::fs::rename(&root, &renamed).is_err());
        std::fs::remove_file(root.join("test.txt")).unwrap();
        assert!(std::fs::remove_dir(&root).is_err());
        drop(guard);
        std::fs::rename(&root, &renamed).unwrap();
        std::fs::remove_dir(&renamed).unwrap();
    }
}
