//! Shared filesystem helpers: UNC-safe Windows prefix stripping and streaming SHA-256.

use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

/// Removes Windows extended-length prefixes (`\\?\` and `\\?\UNC\`) safely for UI and shell tools.
pub(crate) fn strip_windows_prefix(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

/// Computes lowercase hex SHA-256 of a file using a 64 KiB streaming buffer.
pub(crate) fn file_sha256(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut digest = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let count = file.read(&mut buf).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        digest.update(&buf[..count]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

/// Runs `file_sha256` on a blocking worker thread so multi-GB hashes never stall Tokio async tasks.
pub(crate) async fn file_sha256_async(path: PathBuf) -> Result<String, String> {
    tokio::task::spawn_blocking(move || file_sha256(&path))
        .await
        .map_err(|e| format!("Ошибка фонового расчёта SHA-256: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_windows_extended_and_unc_prefixes() {
        assert_eq!(
            strip_windows_prefix(Path::new(r"\\?\D:\Projects\CosmoCode")),
            PathBuf::from(r"D:\Projects\CosmoCode")
        );
        assert_eq!(
            strip_windows_prefix(Path::new(r"\\?\UNC\server\share\vault")),
            PathBuf::from(r"\\server\share\vault")
        );
        assert_eq!(
            strip_windows_prefix(Path::new(r"D:\Normal\Path")),
            PathBuf::from(r"D:\Normal\Path")
        );
    }
}
