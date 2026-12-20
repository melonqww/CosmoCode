//! File coordination and optimistic read-version targets; not an access-policy substitute.
use super::Session;
use serde_json::Value;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::sync::Notify;

pub(super) struct ActiveLease {
    paths: Vec<String>,
    shared: bool,
}
#[derive(Default)]
pub(super) struct FileCoordinator {
    active: Mutex<HashMap<String, ActiveLease>>,
    changed: Notify,
}
pub(super) struct FileLease {
    owner: String,
    coordinator: Arc<FileCoordinator>,
}
impl Drop for FileLease {
    fn drop(&mut self) {
        if let Ok(mut active) = self.coordinator.active.lock() {
            active.remove(&self.owner);
        }
        self.coordinator.changed.notify_waiters();
    }
}
// Lease/version comparison keys preserve POSIX case and literal backslashes.
fn comparison_path(path: &str, windows: bool) -> String {
    if !windows {
        return path.trim_end_matches('/').to_owned();
    }
    let normalized = path.replace('\\', "/");
    let stripped = normalized
        .strip_prefix("//?/UNC/")
        .map(|rest| format!("//{rest}"))
        .or_else(|| normalized.strip_prefix("//?/").map(str::to_owned))
        .unwrap_or(normalized);
    stripped.trim_end_matches('/').to_lowercase()
}
fn overlaps(left: &[String], right: &[String]) -> bool {
    left.is_empty()
        || right.is_empty()
        || left.iter().any(|a| {
            right.iter().any(|b| {
                a == b || a.starts_with(&(b.clone() + "/")) || b.starts_with(&(a.clone() + "/"))
            })
        })
}
pub(super) async fn file_lease(
    coordinator: Arc<FileCoordinator>,
    owner: String,
    paths: Vec<String>,
    cancel: Arc<Notify>,
) -> Result<FileLease, String> {
    file_lease_mode(coordinator, owner, paths, false, cancel).await
}
pub(super) async fn file_lease_mode(
    coordinator: Arc<FileCoordinator>,
    owner: String,
    paths: Vec<String>,
    shared: bool,
    cancel: Arc<Notify>,
) -> Result<FileLease, String> {
    let paths = paths
        .into_iter()
        .map(|p| comparison_path(&p, cfg!(windows)))
        .collect::<Vec<_>>();
    loop {
        let changed = coordinator.changed.notified();
        tokio::pin!(changed);
        changed.as_mut().enable();
        {
            let mut active = coordinator
                .active
                .lock()
                .map_err(|_| "Недоступна защита файлов")?;
            if !active
                .values()
                .any(|other| (!shared || !other.shared) && overlaps(&paths, &other.paths))
            {
                active.insert(owner.clone(), ActiveLease { paths, shared });
                return Ok(FileLease {
                    owner,
                    coordinator: coordinator.clone(),
                });
            }
        }
        tokio::select! {_=&mut changed=>{},_=cancel.notified()=>return Err("Ожидание файлов остановлено".into())}
    }
}
pub(super) fn file_version(path: &str) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    crate::fs_util::file_sha256(std::path::Path::new(path)).ok()
}
// Keep the target canonical when it disappeared after being read.
pub(super) fn canonical_target(path: PathBuf) -> Option<String> {
    let mut ancestor = path.as_path();
    let mut suffix = Vec::new();
    let mut resolved = loop {
        if let Ok(existing) = std::fs::canonicalize(ancestor) {
            break existing;
        }
        suffix.push(ancestor.file_name()?.to_os_string());
        ancestor = ancestor.parent()?;
    };
    for part in suffix.into_iter().rev() {
        resolved.push(part);
    }
    Some(comparison_path(
        &crate::fs_util::strip_windows_prefix(&resolved).to_string_lossy(),
        cfg!(windows),
    ))
}
pub(super) fn tool_paths(session: &Session, args: &Value) -> Vec<String> {
    let values = if let Some(paths) = args["paths"].as_array() {
        paths.iter().filter_map(Value::as_str).collect::<Vec<_>>()
    } else {
        args["path"].as_str().into_iter().collect()
    };
    values
        .into_iter()
        .filter_map(|value| {
            let mut path = PathBuf::from(value);
            if !path.is_absolute() {
                path = PathBuf::from(session.roots.first()?).join(path);
            }
            canonical_target(path)
        })
        .collect()
}

#[cfg(test)]
mod audit_tests {
    use super::*;
    #[test]
    fn path_keys_are_case_sensitive_only_on_posix() {
        assert_ne!(
            comparison_path("/tmp/Abc", false),
            comparison_path("/tmp/abc", false)
        );
        assert_eq!(comparison_path("/tmp/a\\b", false), "/tmp/a\\b");
        assert_eq!(
            comparison_path("C:\\Abc\\", true),
            comparison_path("c:/abc", true)
        );
    }
    #[cfg(not(windows))]
    #[test]
    fn actual_mixed_case_file_retains_read_version_on_posix() {
        let root = std::env::temp_dir().join(format!("cosmocode-Case-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("MixedCase.txt");
        std::fs::write(&file, "marker").unwrap();
        let canonical = canonical_target(file.clone()).unwrap();
        assert!(canonical.ends_with("/MixedCase.txt"));
        assert!(file_version(&canonical).is_some());
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
    #[test]
    fn missing_file_retains_the_read_target() {
        let root =
            std::env::temp_dir().join(format!("cosmocode-path-audit-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("read.txt");
        std::fs::write(&file, "original").unwrap();
        let before = canonical_target(file.clone()).unwrap();
        let version = file_version(&before).unwrap();
        std::fs::remove_file(&file).unwrap();
        assert_eq!(canonical_target(file), Some(before.clone()));
        assert_ne!(file_version(&before), Some(version));
        std::fs::remove_dir(&root).unwrap();
    }
    #[test]
    fn locks_respect_directory_boundaries() {
        let paths = |p: &str| vec![p.to_owned()];
        assert!(overlaps(&paths("d:/project"), &paths("d:/project/src")));
        assert!(!overlaps(&paths("d:/project"), &paths("d:/project-other")));
        assert!(overlaps(&[], &paths("d:/other")));
    }
    #[tokio::test]
    async fn canceled_waiter_does_not_take_a_file_lock() {
        let coordinator = Arc::new(FileCoordinator::default());
        let first = file_lease(
            coordinator.clone(),
            "first".into(),
            vec!["d:/project".into()],
            Arc::new(Notify::new()),
        )
        .await
        .unwrap();
        let cancel = Arc::new(Notify::new());
        let waiting = cancel.clone();
        let shared = coordinator.clone();
        let second = tokio::spawn(async move {
            file_lease(shared, "second".into(), vec!["d:/project".into()], waiting).await
        });
        tokio::task::yield_now().await;
        cancel.notify_one();
        assert!(second.await.unwrap().is_err());
        drop(first);
        assert!(coordinator.active.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn shared_read_leases_run_in_parallel_and_block_exclusive_writes() {
        let coordinator = Arc::new(FileCoordinator::default());
        let r1 = file_lease_mode(
            coordinator.clone(),
            "read-1".into(),
            vec!["d:/project".into()],
            true,
            Arc::new(Notify::new()),
        )
        .await
        .unwrap();
        let r2 = file_lease_mode(
            coordinator.clone(),
            "read-2".into(),
            vec!["d:/project/src".into()],
            true,
            Arc::new(Notify::new()),
        )
        .await
        .unwrap();
        assert_eq!(coordinator.active.lock().unwrap().len(), 2);
        let cancel = Arc::new(Notify::new());
        let waiting = cancel.clone();
        let coord = coordinator.clone();
        let write = tokio::spawn(async move {
            file_lease(coord, "write-1".into(), vec!["d:/project".into()], waiting).await
        });
        tokio::task::yield_now().await;
        assert!(!write.is_finished());
        drop(r1);
        tokio::task::yield_now().await;
        assert!(!write.is_finished());
        drop(r2);
        let lease = write.await.unwrap().unwrap();
        assert_eq!(coordinator.active.lock().unwrap().len(), 1);
        drop(lease);
        assert!(coordinator.active.lock().unwrap().is_empty());
    }
}
