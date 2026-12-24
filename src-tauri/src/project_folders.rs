use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs::{File, OpenOptions},
    path::Path,
    sync::{Mutex, OnceLock},
};
#[derive(Default)]
struct FolderLocks {
    generation: u64,
    held: HashMap<String, File>,
}
impl FolderLocks {
    fn apply(
        &mut self,
        generation: u64,
        mut status: FolderStatus,
        acquired: HashMap<String, File>,
    ) -> FolderStatus {
        if self.generation != generation {
            status.superseded = true;
            return status;
        }
        for root in &status.missing {
            self.held.remove(root);
        }
        self.held.extend(acquired);
        status
    }
}
static OPEN_FOLDERS: OnceLock<Mutex<FolderLocks>> = OnceLock::new();

#[derive(Serialize)]
pub struct FolderStatus {
    missing: Vec<String>,
    errors: Vec<String>,
    superseded: bool,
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
        let table = OPEN_FOLDERS.get_or_init(Default::default);
        let wanted: HashSet<_> = roots.into_iter().collect();
        let (generation, already_held) = {
            let mut state = table.lock().map_err(|error| error.to_string())?;
            state.generation = state.generation.wrapping_add(1);
            state.held.retain(|path, _| wanted.contains(path));
            (
                state.generation,
                state.held.keys().cloned().collect::<HashSet<_>>(),
            )
        };
        let mut status = FolderStatus {
            missing: vec![],
            errors: vec![],
            superseded: false,
        };
        let mut acquired = HashMap::new();
        // Neither slow metadata nor Windows directory open holds the shared state lock.
        for root in wanted {
            match std::fs::metadata(&root) {
                Ok(info) if info.is_dir() => {
                    if !already_held.contains(&root) {
                        match hold_directory(Path::new(&root)) {
                            Ok(file) => {
                                acquired.insert(root, file);
                            }
                            Err(error) => status.errors.push(format!("{root}: {error}")),
                        }
                    }
                }
                Ok(_) => status.missing.push(root),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    status.missing.push(root)
                }
                Err(error) => status.errors.push(format!("{root}: {error}")),
            }
        }
        let mut state = table.lock().map_err(|error| error.to_string())?;
        // An obsolete check can never restore a detached directory or remove a new one.
        Ok(state.apply(generation, status, acquired))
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
    fn obsolete_generation_cannot_restore_detached_handle_or_remove_new_handle() {
        use super::*;
        let root = std::env::temp_dir().join(format!(
            "cosmo-folder-stale-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&root).unwrap();
        let path = root.to_string_lossy().into_owned();
        let status = || FolderStatus {
            missing: vec![],
            errors: vec![],
            superseded: false,
        };
        let mut state = FolderLocks {
            generation: 2,
            held: HashMap::new(),
        };
        let stale = HashMap::from([(path.clone(), hold_directory(&root).unwrap())]);
        assert!(state.apply(1, status(), stale).superseded);
        assert!(state.held.is_empty());
        let current = HashMap::from([(path.clone(), hold_directory(&root).unwrap())]);
        assert!(!state.apply(2, status(), current).superseded);
        let gone = FolderStatus {
            missing: vec![path.clone()],
            ..status()
        };
        assert!(state.apply(1, gone, HashMap::new()).superseded);
        assert!(state.held.contains_key(&path));
        assert!(std::fs::remove_dir(&root).is_err());
        drop(state);
        std::fs::remove_dir(root).unwrap();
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
