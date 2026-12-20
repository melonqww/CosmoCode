// Manifest identifiers, safe relative paths and integrity of completed/partial files.
use super::ModelFile;
use std::{
    fs,
    path::{Path, PathBuf},
};

// Publish only a complete, synced JSON file; an interrupted write leaves the prior manifest intact.
pub(super) fn publish_manifest(
    folder: &Path,
    installed: &super::InstalledModel,
) -> Result<(), String> {
    use std::io::Write;
    let bytes = serde_json::to_vec(installed).map_err(|error| error.to_string())?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let staged = folder.join(format!(".installed-{}-{stamp}.tmp", std::process::id()));
    let result = (|| -> Result<(), String> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&staged)
            .map_err(|error| error.to_string())?;
        file.write_all(&bytes).map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        fs::rename(&staged, folder.join("installed.json")).map_err(|error| error.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&staged);
    }
    result
}

pub(super) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 96 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

pub(super) fn valid_file(path: &str) -> bool {
    !path.is_empty()
        && path.len() < 500
        && !path.contains('\\')
        && !path.contains(':')
        && path.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && !part.ends_with(['.', ' '])
                && !part
                    .chars()
                    .any(|c| c.is_control() || "<>\"|?*".contains(c))
                && !matches!(
                    part.split('.')
                        .next()
                        .unwrap_or("")
                        .to_ascii_uppercase()
                        .as_str(),
                    "CON"
                        | "PRN"
                        | "AUX"
                        | "NUL"
                        | "COM1"
                        | "COM2"
                        | "COM3"
                        | "COM4"
                        | "COM5"
                        | "COM6"
                        | "COM7"
                        | "COM8"
                        | "COM9"
                        | "LPT1"
                        | "LPT2"
                        | "LPT3"
                        | "LPT4"
                        | "LPT5"
                        | "LPT6"
                        | "LPT7"
                        | "LPT8"
                        | "LPT9"
                )
        })
}

pub(super) fn resolve_url(repo: &str, revision: &str, file: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse("https://huggingface.co").unwrap();
    url.path_segments_mut()
        .map_err(|_| "Invalid model URL")?
        .extend(repo.split('/'))
        .push("resolve")
        .push(revision)
        .extend(file.split('/'));
    Ok(url)
}

pub(super) fn partial_path(path: &Path) -> Result<PathBuf, String> {
    Ok(path.with_file_name(format!(
        "{}.part",
        path.file_name()
            .ok_or("Некорректный путь")?
            .to_string_lossy()
    )))
}

pub(super) fn file_sha256(path: &Path) -> Result<String, String> {
    crate::fs_util::file_sha256(path)
}

pub(super) async fn is_file_complete_async(
    path: PathBuf,
    expected_bytes: u64,
    expected_sha: Option<String>,
) -> bool {
    let Ok(meta) = fs::metadata(&path) else {
        return false;
    };
    if !meta.is_file() || meta.len() != expected_bytes {
        return false;
    }
    if let Some(sha) = expected_sha {
        return crate::fs_util::file_sha256_async(path)
            .await
            .is_ok_and(|actual| actual.eq_ignore_ascii_case(&sha));
    }
    true
}

#[cfg(test)]
pub(super) fn is_file_complete(path: &Path, expected: &ModelFile) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() != expected.bytes {
        return false;
    }
    if let Some(sha) = expected.sha256.as_ref() {
        return file_sha256(path).is_ok_and(|actual| actual.eq_ignore_ascii_case(sha));
    }
    true
}

pub(super) fn measure_pending_bytes(folder: &Path, files: &[ModelFile]) -> u64 {
    let mut sum = 0u64;
    for entry in files {
        let path = folder.join(&entry.path);
        if let Ok(meta) = fs::metadata(&path) {
            if meta.is_file() && meta.len() == entry.bytes {
                sum = sum.saturating_add(entry.bytes);
                continue;
            }
        }
        if let Ok(part) = partial_path(&path) {
            if let Ok(meta) = fs::metadata(&part) {
                if meta.is_file() {
                    sum = sum.saturating_add(meta.len().min(entry.bytes));
                }
            }
        }
    }
    sum
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn same_size_cached_weights_must_still_match_expected_digest() {
        use sha2::{Digest, Sha256};
        let path = std::env::temp_dir().join(format!(
            "cosmocode-integrity-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::write(&path, b"wrong").unwrap();
        let expected = format!("{:x}", Sha256::digest(b"model"));
        assert!(!is_file_complete_async(path.clone(), 5, Some(expected.clone())).await);
        fs::write(&path, b"model").unwrap();
        assert!(is_file_complete_async(path.clone(), 5, Some(expected)).await);
        fs::remove_file(&path).unwrap();
    }
    #[test]
    fn activation_replaces_complete_manifest_and_preserves_destination_on_failure() {
        let folder = std::env::temp_dir().join(format!(
            "cosmocode-manifest-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&folder).unwrap();
        let installed: super::super::InstalledModel = serde_json::from_value(serde_json::json!({"id":"fixture", "repo":"test/model", "revision":"fixed", "task":"text-generation", "bytes":5, "installedAt":1, "files":[{"path":"weights.gguf", "bytes":5}]})).unwrap();
        let target = folder.join("installed.json");
        fs::write(&target, b"old manifest").unwrap();
        publish_manifest(&folder, &installed).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&fs::read(&target).unwrap()).unwrap()["id"],
            "fixture"
        );
        fs::remove_file(&target).unwrap();
        fs::create_dir(&target).unwrap();
        fs::write(target.join("preserved"), b"keep").unwrap();
        assert!(publish_manifest(&folder, &installed).is_err());
        assert_eq!(fs::read(target.join("preserved")).unwrap(), b"keep");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        fs::remove_dir_all(&folder).unwrap();
    }
}
