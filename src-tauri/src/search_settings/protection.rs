//! Platform secret storage. Unsupported systems fail closed; no plaintext fallback.
#[cfg(windows)]
pub(crate) fn protect(bytes: &[u8], decrypt: bool) -> Result<Vec<u8>, String> {
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    // DPAPI output belongs to LocalAlloc; copy it and release on every successful call.
    unsafe {
        let success = if decrypt {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if success == 0 {
            return Err("Не удалось использовать защищённое хранилище Windows".into());
        }
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        if decrypt {
            std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        }
        LocalFree(output.pbData as *mut _);
        Ok(result)
    }
}
#[cfg(not(windows))]
pub(crate) fn protect(_: &[u8], _: bool) -> Result<Vec<u8>, String> {
    Err("Защищённое хранение ключей поиска пока доступно в Windows".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn synthetic_secret_roundtrip_and_invalid_blob_rejection() {
        let secret = b"synthetic-secret-only";
        let protected = protect(secret, false).unwrap();
        assert_ne!(protected.as_slice(), secret);
        assert_eq!(protect(&protected, true).unwrap(), secret);
        assert!(protect(b"not-a-protected-blob", true).is_err());
    }
    #[cfg(not(windows))]
    #[test]
    fn unsupported_platform_never_returns_plaintext() {
        assert!(protect(b"synthetic-secret", false).is_err());
        assert!(protect(b"synthetic-secret", true).is_err());
    }
}
