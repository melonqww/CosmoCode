// Persistent local storage for generated images with strict path confinement and lightweight header sniffing.
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use std::{
    fs,
    path::{Component, Path, PathBuf},
};

const MAX_IMAGE_BYTES: usize = 40 * 1024 * 1024;

pub(crate) fn image_id(index: usize) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let time = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!(
        "img-{time:x}-{:x}-{index}",
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

pub(crate) fn media_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = crate::storage::root(app)?.join("generated-images");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create image directory: {e}"))?;
    Ok(dir)
}

pub(crate) fn sanitize_segment(raw: &str, fallback: &str) -> String {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(64)
        .collect();
    if clean.is_empty() {
        fallback.to_owned()
    } else {
        clean
    }
}

pub(crate) fn sniff_mime_and_ext(
    bytes: &[u8],
    hint_mime: Option<&str>,
) -> (&'static str, &'static str, &'static str) {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return ("image/png", "png", "PNG");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return ("image/jpeg", "jpg", "JPEG");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return ("image/webp", "webp", "WebP");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return ("image/gif", "gif", "GIF");
    }
    let _ = hint_mime;
    ("application/octet-stream", "bin", "Unsupported")
}

pub(crate) fn sniff_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    // PNG IHDR
    if bytes.len() >= 24 && bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // GIF
    if bytes.len() >= 10 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // JPEG SOF0/SOF2
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xFF {
                i += 1;
                continue;
            }
            while i < bytes.len() && bytes[i] == 0xFF {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let marker = bytes[i];
            i += 1;
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
            if seg_len < 2 || i + seg_len > bytes.len() {
                break;
            }
            if matches!(marker, 0xC0..=0xC3) && seg_len >= 7 {
                let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                if w > 0 && h > 0 {
                    return Some((w, h));
                }
            }
            i += seg_len;
        }
    }
    // WebP VP8 / VP8L / VP8X
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        let chunk = &bytes[12..16];
        if chunk == b"VP8X" && bytes.len() >= 30 {
            let w = 1 + (bytes[24] as u32 | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16));
            let h = 1 + (bytes[27] as u32 | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16));
            return Some((w, h));
        }
        if chunk == b"VP8 " && bytes.len() >= 30 {
            let w = u16::from_le_bytes([bytes[26], bytes[27]]) as u32 & 0x3FFF;
            let h = u16::from_le_bytes([bytes[28], bytes[29]]) as u32 & 0x3FFF;
            if w > 0 && h > 0 {
                return Some((w, h));
            }
        }
        if chunk == b"VP8L" && bytes.len() >= 25 {
            let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
            let w = (bits & 0x3FFF) + 1;
            let h = ((bits >> 14) & 0x3FFF) + 1;
            return Some((w, h));
        }
    }
    None
}

type SavedImage = (String, String, String, Option<(u32, u32)>);
pub(crate) fn save_image_bytes(
    root: &Path,
    chat_id: &str,
    image_id: &str,
    bytes: &[u8],
    hint_mime: Option<&str>,
) -> Result<SavedImage, String> {
    if bytes.is_empty() {
        return Err("Empty image payload".into());
    }
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err("Generated image exceeds 40 MB limit".into());
    }
    let (mime, ext, format_label) = sniff_mime_and_ext(bytes, hint_mime);
    if ext == "bin" {
        return Err("IMAGE_UNSUPPORTED_FORMAT".into());
    }
    let dims = sniff_dimensions(bytes);
    let safe_chat = sanitize_segment(chat_id, "chat");
    let safe_id = sanitize_segment(image_id, "img");
    let folder = root.join(&safe_chat);
    fs::create_dir_all(&folder).map_err(|e| format!("Failed to prepare image folder: {e}"))?;
    let filename = format!("{safe_id}.{ext}");
    let target = folder.join(&filename);
    fs::write(&target, bytes).map_err(|e| format!("Failed to save generated image: {e}"))?;
    Ok((
        format!("{safe_chat}/{filename}"),
        mime.to_owned(),
        format_label.to_owned(),
        dims,
    ))
}

pub(crate) fn resolve_confined_image(root: &Path, relative_path: &str) -> Result<PathBuf, String> {
    let rel = Path::new(relative_path);
    if rel.is_absolute() {
        return Err("Invalid image path".into());
    }
    for comp in rel.components() {
        match comp {
            Component::Normal(_) => {}
            _ => return Err("Invalid image path".into()),
        }
    }
    let joined = root.join(rel);
    let canonical_root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let canonical_target =
        fs::canonicalize(&joined).map_err(|_| "Generated image not found".to_owned())?;
    if !canonical_target.starts_with(&canonical_root) || !canonical_target.is_file() {
        return Err("Image path outside storage boundary".into());
    }
    Ok(canonical_target)
}

pub(crate) fn read_image_data_url(root: &Path, relative_path: &str) -> Result<String, String> {
    let path = resolve_confined_image(root, relative_path)?;
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() as usize > MAX_IMAGE_BYTES {
        return Err("Image file too large".into());
    }
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    let (mime, ext, _) = sniff_mime_and_ext(&bytes, None);
    if ext == "bin" {
        return Err("IMAGE_UNSUPPORTED_FORMAT".into());
    }
    Ok(format!("data:{mime};base64,{}", BASE64.encode(&bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parallel_slots_never_share_storage_ids() {
        let ids = (0..1000)
            .map(|_| image_id(0))
            .collect::<std::collections::HashSet<_>>();
        assert_eq!(ids.len(), 1000);
        assert!(ids.iter().all(|id| id.len() <= 64));
    }

    #[test]
    fn saves_sniffs_and_confines_generated_png() {
        let tmp = std::env::temp_dir().join(format!("cosmocode-img-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        // Minimal valid PNG header with 1280x720 IHDR
        let mut png = vec![
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, // signature
            0, 0, 0, 13, b'I', b'H', b'D', b'R', // IHDR
            0, 0, 0x05, 0x00, // width = 1280
            0, 0, 0x02, 0xD0, // height = 720
        ];
        png.extend_from_slice(&[8, 2, 0, 0, 0]);
        let (rel, mime, fmt, dims) = save_image_bytes(&tmp, "chat-1", "img-1", &png, None).unwrap();
        assert_eq!(rel, "chat-1/img-1.png");
        assert_eq!(mime, "image/png");
        assert_eq!(fmt, "PNG");
        assert_eq!(dims, Some((1280, 720)));
        let url = read_image_data_url(&tmp, &rel).unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
        // Reject path traversal
        assert!(resolve_confined_image(&tmp, "../secret.png").is_err());
        let _ = fs::remove_dir_all(&tmp);
    }
}

#[cfg(test)]
mod security_tests {
    use super::*;
    #[test]
    fn svg_and_spoofed_mime_never_enter_storage() {
        let t =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmocode-svg-").unwrap();
        for bytes in [
            b"<svg onload=\"test\"></svg>".as_slice(),
            b"<?xml version=\"1.0\"?><svg/>".as_slice(),
            b"<html>not a PNG</html>".as_slice(),
        ] {
            assert!(save_image_bytes(t.path(), "c", "i", bytes, Some("image/png")).is_err());
        }
        assert_eq!(fs::read_dir(t.path()).unwrap().count(), 0);
    }
}
