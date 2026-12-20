//! Credential-only preference transforms and portable-export redaction.
use serde_json::{json, Value};

pub(super) const SETTINGS_KEY: &str = "photon-workspace-settings-v1";
pub(super) const PROTECTED_KEY_PREFIX: &str = "cosmocode-dpapi-v1:";

// Only the credential fields are transformed. The UI and all other settings retain their schema.
fn transform_api_keys_in_place(value: &mut Value, encrypt: bool) -> Result<(), String> {
    fn transform(entry: &mut Value, encrypt: bool) -> Result<(), String> {
        use base64::Engine;
        let Some(key) = entry.get_mut("apiKey") else {
            return Ok(());
        };
        let Some(text) = key.as_str() else {
            return Ok(());
        };
        if text.is_empty() {
            return Ok(());
        }
        let result = if encrypt {
            if text.starts_with(PROTECTED_KEY_PREFIX) {
                return Err("Некорректное значение API-ключа".into());
            }
            format!(
                "{}{}",
                PROTECTED_KEY_PREFIX,
                base64::engine::general_purpose::STANDARD
                    .encode(crate::search_settings::protect(text.as_bytes(), false)?)
            )
        } else if let Some(encoded) = text.strip_prefix(PROTECTED_KEY_PREFIX) {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .map_err(|_| "Повреждено защищённое хранилище API-ключа")?;
            String::from_utf8(crate::search_settings::protect(&bytes, true)?)
                .map_err(|_| "Повреждено защищённое хранилище API-ключа")?
        } else {
            return Ok(());
        };
        *key = Value::String(result);
        Ok(())
    }
    let Some(provider) = value.get_mut("apiProvider") else {
        return Ok(());
    };
    transform(provider, encrypt)?;
    if let Some(providers) = provider.get_mut("providers").and_then(Value::as_object_mut) {
        for entry in providers.values_mut() {
            transform(entry, encrypt)?;
        }
    }
    Ok(())
}
// Do not publish a partially decrypted preference if a later key is corrupt.
fn transform_api_keys(value: &mut Value, encrypt: bool) -> Result<(), String> {
    let mut transformed = value.clone();
    transform_api_keys_in_place(&mut transformed, encrypt)?;
    *value = transformed;
    Ok(())
}
pub(super) fn encode_preference(key: &str, value: &Value) -> Result<Value, String> {
    let mut encoded = value.clone();
    if key == SETTINGS_KEY {
        transform_api_keys(&mut encoded, true)?;
    }
    Ok(encoded)
}
pub(super) fn decode_preference(key: &str, value: &mut Value) -> Result<(), String> {
    if key == SETTINGS_KEY {
        transform_api_keys(value, false)?;
    }
    Ok(())
}
pub(super) fn clear_api_keys(value: &mut Value) {
    if let Some(provider) = value.get_mut("apiProvider") {
        if let Some(key) = provider.get_mut("apiKey") {
            *key = json!("");
        }
        if let Some(providers) = provider.get_mut("providers").and_then(Value::as_object_mut) {
            for entry in providers.values_mut() {
                if let Some(key) = entry.get_mut("apiKey") {
                    *key = json!("");
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_redacts_primary_and_custom_keys_without_changing_settings() {
        let original = json!({"apiProvider":{"apiKey":"synthetic-primary", "providers":{"custom-1":{"apiKey":"synthetic-custom","baseUrl":"http://localhost:1234/v1","model":"example"}}},"theme":"dark","temperature":0.4});
        let mut exported = original.clone();
        clear_api_keys(&mut exported);
        assert_eq!(original["apiProvider"]["apiKey"], "synthetic-primary");
        assert_eq!(exported["apiProvider"]["apiKey"], "");
        assert_eq!(
            exported["apiProvider"]["providers"]["custom-1"]["apiKey"],
            ""
        );
        assert_eq!(exported["theme"], original["theme"]);
        assert_eq!(exported["temperature"], original["temperature"]);
        assert_eq!(
            exported["apiProvider"]["providers"]["custom-1"]["model"],
            "example"
        );
        assert!(!exported.to_string().contains("synthetic-"));
    }

    #[test]
    fn corrupt_protected_value_is_rejected_without_mutating_input() {
        let mut value = json!({"theme":"dark","apiProvider":{"apiKey":"legacy-plaintext","providers":{"custom":{"apiKey":"cosmocode-dpapi-v1:%%%"}}}});
        let original = value.clone();
        assert!(decode_preference(SETTINGS_KEY, &mut value).is_err());
        assert_eq!(value, original);
        assert_eq!(
            encode_preference("photon-workspace-projects-v1", &json!([])).unwrap(),
            json!([])
        );
    }

    #[cfg(windows)]
    #[test]
    fn protected_preferences_roundtrip_and_failed_decode_is_atomic() {
        let original = json!({"theme":"dark","apiProvider":{"apiKey":"synthetic-primary","providers":{"custom":{"apiKey":"synthetic-custom","model":"sample"}}}});
        let encrypted = encode_preference(SETTINGS_KEY, &original).unwrap();
        assert!(!encrypted.to_string().contains("synthetic-"));
        let mut restored = encrypted.clone();
        decode_preference(SETTINGS_KEY, &mut restored).unwrap();
        assert_eq!(restored, original);
        let mut corrupt = encrypted;
        corrupt["apiProvider"]["providers"]["custom"]["apiKey"] = json!("cosmocode-dpapi-v1:%%%");
        let before = corrupt.clone();
        assert!(decode_preference(SETTINGS_KEY, &mut corrupt).is_err());
        assert_eq!(corrupt, before);
    }
}
