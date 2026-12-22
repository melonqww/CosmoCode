//! Shared bounded runtime-archive and staging primitives. No archive-sized allocation.
use flate2::read::DeflateDecoder;
use std::{
    collections::HashSet,
    fs,
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
pub(crate) const MAX_UNPACKED: u64 = 2 * 1024 * 1024 * 1024;
const MAX_ARCHIVE: u64 = 1024 * 1024 * 1024;
const MAX_DIRECTORY: u64 = 1024 * 1024;
const MAX_ENTRIES: usize = 512;
pub(crate) struct TempDir {
    path: PathBuf,
    keep: bool,
}
impl TempDir {
    pub(crate) fn new(parent: &Path, prefix: &str) -> Result<Self, String> {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let id = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = parent.join(format!("{prefix}{}-{id}", std::process::id()));
        fs::create_dir(&path).map_err(|e| e.to_string())?;
        Ok(Self { path, keep: false })
    }
    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
    pub(crate) fn keep(&mut self) {
        self.keep = true;
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        if !self.keep
            && fs::symlink_metadata(&self.path)
                .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
        {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}
pub(crate) fn cleanup_stale(parent: &Path, prefix: &str) {
    if let Ok(entries) = fs::read_dir(parent) {
        for e in entries.flatten() {
            let name = e.file_name();
            let Some(tail) = name.to_str().and_then(|s| s.strip_prefix(prefix)) else {
                continue;
            };
            if tail.is_empty() || !tail.chars().all(|c| c.is_ascii_digit() || c == '-') {
                continue;
            }
            let Ok(m) = e.path().symlink_metadata() else {
                continue;
            };
            if m.is_dir()
                && !e.path().join("previous").exists()
                && !m.file_type().is_symlink()
                && m.modified()
                    .ok()
                    .and_then(|t| t.elapsed().ok())
                    .is_some_and(|d| d.as_secs() > 86400)
            {
                let _ = fs::remove_dir_all(e.path());
            }
        }
    }
}
pub(crate) fn sha256(path: &Path) -> Result<String, String> {
    crate::fs_util::file_sha256(path)
}
pub(crate) fn verify_download(path: &Path, size: u64, digest: &str) -> Result<(), String> {
    if digest.len() != 64
        || !digest.chars().all(|c| c.is_ascii_hexdigit())
        || fs::metadata(path).map_err(|e| e.to_string())?.len() != size
        || !sha256(path)?.eq_ignore_ascii_case(digest)
    {
        return Err("SD_INTEGRITY_FAILED".into());
    }
    Ok(())
}

pub(crate) async fn download_verified(
    client: &reqwest::Client,
    url: &str,
    path: &Path,
    size: u64,
    digest: &str,
    cancel: &tokio::sync::Notify,
    mut progress: impl FnMut(u64),
) -> Result<(), String> {
    if size == 0
        || size > MAX_ARCHIVE
        || digest.len() != 64
        || !digest.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("RUNTIME_MANIFEST_INVALID".into());
    }
    let mut response = tokio::select! {biased; _=cancel.notified()=>return Err("RUNTIME_CANCELLED".into()), r=client.get(url).send()=>r.map_err(|_|"RUNTIME_DOWNLOAD_FAILED")?};
    if !response.status().is_success() || response.content_length().is_some_and(|n| n != size) {
        return Err("RUNTIME_DOWNLOAD_SIZE".into());
    }
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    let mut bytes = 0u64;
    loop {
        let chunk = tokio::select! {biased; _=cancel.notified()=>return Err("RUNTIME_CANCELLED".into()), r=response.chunk()=>r.map_err(|_|"RUNTIME_DOWNLOAD_FAILED")?};
        let Some(chunk) = chunk else { break };
        bytes = bytes
            .checked_add(chunk.len() as u64)
            .filter(|n| *n <= size)
            .ok_or("RUNTIME_DOWNLOAD_SIZE")?;
        file.write_all(&chunk).map_err(|e| e.to_string())?;
        progress(bytes);
    }
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    verify_download(path, size, digest).map_err(|_| "RUNTIME_INTEGRITY_FAILED".into())
}

fn u16at(b: &[u8], i: usize) -> u16 {
    u16::from_le_bytes([b[i], b[i + 1]])
}
fn u32at(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}

fn safe_name(name: &str) -> Result<PathBuf, String> {
    if name.is_empty()
        || name.len() > 260
        || name.contains('\\')
        || name.contains(':')
        || name.starts_with('/')
    {
        return Err("Unsafe ZIP path".into());
    }
    let mut p = PathBuf::new();
    for part in name.trim_end_matches('/').split('/') {
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with(['.', ' '])
            || part
                .chars()
                .any(|c| c.is_control() || "<>\"|?*".contains(c))
            || matches!(
                stem.as_str(),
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
        {
            return Err("Unsafe ZIP filename".into());
        }
        p.push(part);
    }
    Ok(p)
}
// Only stored/deflate single-disk ZIP32. Unsupported ZIP64/encryption/symlinks fail closed.
pub(crate) fn extract_zip(zip: &Path, dest: &Path, flatten: bool) -> Result<(), String> {
    extract_zip_mode(zip, dest, if flatten { 1 } else { 0 }, MAX_UNPACKED)
}
pub(crate) fn extract_zip_strip_root(zip: &Path, dest: &Path) -> Result<(), String> {
    extract_zip_mode(zip, dest, 2, MAX_UNPACKED)
}
fn extract_zip_mode(zip: &Path, dest: &Path, mode: u8, limit: u64) -> Result<(), String> {
    let mut f = fs::File::open(zip).map_err(|e| e.to_string())?;
    let len = f.metadata().map_err(|e| e.to_string())?.len();
    if !(22..=MAX_ARCHIVE).contains(&len) {
        return Err("Invalid runtime archive size".into());
    }
    let tail_len = len.min(65557) as usize;
    f.seek(SeekFrom::End(-(tail_len as i64)))
        .map_err(|e| e.to_string())?;
    let mut tail = vec![0; tail_len];
    f.read_exact(&mut tail).map_err(|e| e.to_string())?;
    let pos = (0..=tail.len() - 22)
        .rev()
        .find(|&i| {
            tail[i..i + 4] == [0x50, 0x4b, 5, 6]
                && i + 22 + u16at(&tail, i + 20) as usize == tail.len()
        })
        .ok_or("Invalid ZIP directory")?;
    let e = &tail[pos..];
    let n = u16at(e, 10) as usize;
    let size = u32at(e, 12) as u64;
    let off = u32at(e, 16) as u64;
    if u16at(e, 4) != 0
        || u16at(e, 6) != 0
        || u16at(e, 8) as usize != n
        || n == 0
        || n > MAX_ENTRIES
        || size > MAX_DIRECTORY
        || size == u32::MAX as u64
        || off == u32::MAX as u64
        || off.checked_add(size) != Some(len - tail_len as u64 + pos as u64)
    {
        return Err("Unsupported or oversized ZIP directory".into());
    }
    f.seek(SeekFrom::Start(off)).map_err(|e| e.to_string())?;
    let mut cd = vec![0; size as usize];
    f.read_exact(&mut cd).map_err(|e| e.to_string())?;
    let mut pos = 0;
    let mut entries = Vec::new();
    let mut names = HashSet::new();
    let mut declared = 0u64;
    for _ in 0..n {
        if pos + 46 > cd.len() || cd[pos..pos + 4] != [0x50, 0x4b, 1, 2] {
            return Err("Invalid ZIP entry".into());
        }
        let h = &cd[pos..pos + 46];
        let nl = u16at(h, 28) as usize;
        let end = pos + 46 + nl + u16at(h, 30) as usize + u16at(h, 32) as usize;
        if end > cd.len() {
            return Err("Truncated ZIP name".into());
        }
        let name =
            std::str::from_utf8(&cd[pos + 46..pos + 46 + nl]).map_err(|_| "Invalid ZIP name")?;
        let relative = safe_name(name)?;
        let flags = u16at(h, 8);
        let method = u16at(h, 10);
        let compressed = u32at(h, 20) as u64;
        let unpacked = u32at(h, 24) as u64;
        let offset = u32at(h, 42) as u64;
        let file_type = (u32at(h, 38) >> 16) & 0o170000;
        if flags & !0x0808 != 0
            || !matches!(method, 0 | 8)
            || u16at(h, 34) != 0
            || compressed == u32::MAX as u64
            || unpacked == u32::MAX as u64
            || offset == u32::MAX as u64
            || !matches!(file_type, 0 | 0o100000 | 0o040000)
        {
            return Err("Unsupported ZIP entry type".into());
        }
        if !name.ends_with('/') {
            let out = if mode == 1 {
                PathBuf::from(relative.file_name().ok_or("Missing ZIP name")?)
            } else {
                relative
            };
            if !names.insert(out.to_string_lossy().to_ascii_lowercase()) {
                return Err("Duplicate ZIP destination".into());
            }
            declared = declared.checked_add(unpacked).ok_or("ZIP size overflow")?;
            if declared > limit {
                return Err("Runtime archive expansion limit".into());
            }
            entries.push((
                out,
                name.to_owned(),
                flags,
                method,
                compressed,
                unpacked,
                offset,
                u32at(h, 16),
            ));
        }
        pos = end;
    }
    if pos != cd.len() {
        return Err("ZIP directory entry count mismatch".into());
    }
    if mode == 2
        && !entries.is_empty()
        && entries
            .iter()
            .all(|entry| entry.0.components().count() >= 2)
    {
        let prefix = entries[0]
            .0
            .components()
            .next()
            .unwrap()
            .as_os_str()
            .to_os_string();
        if entries
            .iter()
            .all(|entry| entry.0.components().next().unwrap().as_os_str() == prefix)
        {
            for entry in &mut entries {
                entry.0 = entry
                    .0
                    .strip_prefix(&prefix)
                    .map_err(|_| "Invalid ZIP root")?
                    .to_path_buf();
            }
        }
    }
    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let mut actual = 0u64;
    for (relative, name, flags, method, compressed, unpacked, offset, expected_crc) in entries {
        if offset.checked_add(30).is_none_or(|end| end > off) {
            return Err("ZIP local offset out of bounds".into());
        }
        f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
        let mut h = [0; 30];
        f.read_exact(&mut h).map_err(|e| e.to_string())?;
        if h[..4] != [0x50, 0x4b, 3, 4] || u16at(&h, 6) != flags || u16at(&h, 8) != method {
            return Err("ZIP local header mismatch".into());
        }
        let nl = u16at(&h, 26) as usize;
        if nl != name.len() {
            return Err("ZIP local name mismatch".into());
        }
        let mut local_name = vec![0; nl];
        f.read_exact(&mut local_name).map_err(|e| e.to_string())?;
        if local_name != name.as_bytes() {
            return Err("ZIP local name mismatch".into());
        }
        let start = offset + 30 + nl as u64 + u16at(&h, 28) as u64;
        if start.checked_add(compressed).is_none_or(|end| end > off) {
            return Err("ZIP compressed range out of bounds".into());
        }
        if flags & 8 == 0
            && (u32at(&h, 14) != expected_crc
                || u32at(&h, 18) as u64 != compressed
                || u32at(&h, 22) as u64 != unpacked)
        {
            return Err("ZIP local sizes mismatch".into());
        }
        f.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
        let target = dest.join(relative);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let mut out = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&target)
            .map_err(|e| e.to_string())?;
        let limited = (&mut f).take(compressed);
        let mut reader: Box<dyn Read + '_> = if method == 0 {
            Box::new(limited)
        } else {
            Box::new(DeflateDecoder::new(limited))
        };
        let result = (|| {
            let mut b = [0u8; 65536];
            let mut written = 0u64;
            let mut crc = crc32fast::Hasher::new();
            loop {
                let n = reader.read(&mut b).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                written += n as u64;
                actual = actual.checked_add(n as u64).ok_or("ZIP size overflow")?;
                if written > unpacked || actual > limit {
                    return Err("ZIP actual expansion limit exceeded".to_owned());
                }
                crc.update(&b[..n]);
                out.write_all(&b[..n]).map_err(|e| e.to_string())?;
            }
            if written != unpacked || crc.finalize() != expected_crc {
                return Err("ZIP size or CRC mismatch".into());
            }
            out.sync_all().map_err(|e| e.to_string())
        })();
        drop(out);
        if let Err(e) = result {
            let _ = fs::remove_file(&target);
            return Err(e);
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn temp_cleanup_on_error() {
        let parent = std::env::temp_dir();
        let p;
        {
            let d = TempDir::new(&parent, "cosmocode-owned-test-").unwrap();
            p = d.path().to_owned();
            fs::write(p.join("partial"), b"test").unwrap();
        }
        assert!(!p.exists());
    }
    #[test]
    fn download_hash_and_size_are_required() {
        let t = TempDir::new(&std::env::temp_dir(), "cosmocode-download-pin-").unwrap();
        let file = t.path().join("synthetic.bin");
        fs::write(&file, b"abc").unwrap();
        let good = sha256(&file).unwrap();
        assert!(verify_download(&file, 3, &good).is_ok());
        assert!(verify_download(&file, 2, &good).is_err());
        assert!(verify_download(&file, 3, &"0".repeat(64)).is_err());
        fs::write(&file, b"abd").unwrap();
        assert!(verify_download(&file, 3, &good).is_err());
    }
    #[test]
    fn reject_unsafe_zip_names() {
        for n in [
            "../a",
            "C:/a",
            "a\\b",
            "/a",
            "a/../b",
            "a/CON.exe",
            "a.",
            "x:y",
            "a/NUL",
        ] {
            assert!(safe_name(n).is_err(), "{n}")
        }
        assert_eq!(
            safe_name("bin/sd-cli.exe").unwrap(),
            PathBuf::from("bin/sd-cli.exe")
        );
    }
}

#[cfg(test)]
mod transfer_tests {
    use super::*;
    #[tokio::test]
    async fn actual_transfer_checks_size_digest_and_cancellation() {
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let temp = TempDir::new(&std::env::temp_dir(), "cosmocode-verified-transfer-").unwrap();
        let digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        for (index, body, expected, hash, ok) in [
            (0, "abc", 3, digest, true),
            (1, "abd", 3, digest, false),
            (2, "abcdef", 3, digest, false),
            (3, "ab", 3, digest, false),
        ] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let server = std::thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(std::time::Duration::from_secs(3)))
                    .unwrap();
                let mut req = [0; 1024];
                let _ = socket.read(&mut req);
                let _ = write!(socket, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{body}");
            });
            let path = temp.path().join(format!("part-{index}"));
            let stop = tokio::sync::Notify::new();
            let result = download_verified(
                &client,
                &format!("http://{address}"),
                &path,
                expected,
                hash,
                &stop,
                |_| {},
            )
            .await;
            assert_eq!(result.is_ok(), ok);
            server.join().unwrap();
        }
        let stop = tokio::sync::Notify::new();
        stop.notify_one();
        assert_eq!(
            download_verified(
                &client,
                "http://127.0.0.1:9",
                &temp.path().join("cancelled"),
                3,
                digest,
                &stop,
                |_| {}
            )
            .await
            .unwrap_err(),
            "RUNTIME_CANCELLED"
        );
        assert!(!temp.path().join("cancelled").exists());
    }
}
