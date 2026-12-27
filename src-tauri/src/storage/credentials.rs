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

// Only native code may decrypt keys. IPC receives metadata, never protected/plaintext values.
pub(super) fn public_settings(value: &mut Value) {
    fn redact(entry: &mut Value) {
        if let Some(fields) = entry.as_object_mut() {
            let has = fields
                .get("apiKey")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty());
            fields.remove("apiKey");
            fields.insert("hasCredential".into(), json!(has));
            fields.remove("credentialBaseUrl");
        }
    }
    if let Some(provider) = value.get_mut("apiProvider") {
        redact(provider);
        if let Some(entries) = provider.get_mut("providers").and_then(Value::as_object_mut) {
            for entry in entries.values_mut() {
                redact(entry);
            }
        }
    }
}
pub(super) fn bind_legacy_keys(value: &mut Value) {
    fn bind(entry: &mut Value) {
        if entry["apiKey"].as_str().is_some_and(|s| !s.is_empty())
            && !entry["credentialBaseUrl"].is_string()
        {
            entry["credentialBaseUrl"] = entry["baseUrl"].clone();
        }
    }
    if let Some(provider) = value.get_mut("apiProvider") {
        bind(provider);
        let root_key = provider["apiKey"].clone();
        let root_url = provider["baseUrl"].clone();
        let preset = provider["preset"].as_str().unwrap_or("").to_owned();
        if let Some(entries) = provider.get_mut("providers").and_then(Value::as_object_mut) {
            if let Some(entry) = entries.get_mut(&preset) {
                if entry.get("apiKey").is_none()
                    && root_key.as_str().is_some_and(|s| !s.is_empty())
                    && entry["baseUrl"] == root_url
                {
                    entry["apiKey"] = root_key;
                }
            }
            for entry in entries.values_mut() {
                bind(entry);
            }
        }
    }
}
pub(super) fn merge_public_settings(value: &mut Value, old: &Value) -> Result<(), String> {
    fn merge(entry: &mut Value, old: &Value) -> Result<(), String> {
        if entry.get("apiKey").is_some() || entry.get("credentialBaseUrl").is_some() {
            return Err("CREDENTIAL_WRITE_ONLY".into());
        }
        if let Some(fields) = entry.as_object_mut() {
            fields.remove("hasCredential");
            for key in ["apiKey", "credentialBaseUrl", "credentialRevision"] {
                if let Some(v) = old.get(key) {
                    fields.insert(key.into(), v.clone());
                }
            }
        }
        Ok(())
    }
    if let Some(provider) = value.get_mut("apiProvider") {
        // Root duplicates the selected provider; never copy the previous preset's key.
        let preset = provider["preset"].as_str().unwrap_or("").to_owned();
        let old_provider = &old["apiProvider"];
        let source = if old_provider["preset"] == preset {
            old_provider
        } else {
            &old_provider["providers"][&preset]
        };
        merge(provider, source)?;
        if let Some(entries) = provider.get_mut("providers").and_then(Value::as_object_mut) {
            for (id, entry) in entries {
                let source = old_provider["providers"]
                    .get(id)
                    .or_else(|| (old_provider["preset"] == id.as_str()).then_some(old_provider))
                    .unwrap_or(&Value::Null);
                merge(entry, source)?;
            }
        }
    }
    Ok(())
}
#[cfg(test)]
#[test]
fn disabled_models_are_provider_scoped() {
    let settings = serde_json::json!({"apiProvider":{"preset":"google","providers":{"google":{"disabledModels":["lyria-4"]},"elevenlabs":{"disabledModels":[]}}}});
    assert!(model_disabled(&settings, "google", "lyria-4"));
    assert!(!model_disabled(&settings, "google", "lyria-3-clip-preview"));
    assert!(!model_disabled(&settings, "elevenlabs", "lyria-4"));
}
pub(super) fn model_disabled(settings: &Value, provider_id: &str, model_id: &str) -> bool {
    let provider = &settings["apiProvider"];
    provider["providers"]
        .get(provider_id)
        .or_else(|| (provider["preset"] == provider_id).then_some(provider))
        .and_then(|entry| entry["disabledModels"].as_array())
        .is_some_and(|list| list.iter().any(|id| id.as_str() == Some(model_id)))
}
pub(super) fn credential_from_settings(
    settings: &Value,
    provider_id: &str,
    base_url: &str,
) -> Result<String, String> {
    let provider = &settings["apiProvider"];
    let entry = provider["providers"]
        .get(provider_id)
        .or_else(|| (provider["preset"] == provider_id).then_some(provider))
        .ok_or("CREDENTIAL_PROVIDER_MISSING")?;
    let canonical = |raw: &str| -> Result<String, String> {
        let mut url = reqwest::Url::parse(raw.trim()).map_err(|_| "CREDENTIAL_ENDPOINT_INVALID")?;
        if !matches!(url.scheme(), "https" | "http")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err("CREDENTIAL_ENDPOINT_INVALID".into());
        }
        url.set_path(url.path().trim_end_matches('/').to_owned().as_str());
        Ok(url.to_string())
    };
    let requested = canonical(base_url)?;
    if canonical(entry["baseUrl"].as_str().unwrap_or(""))? != requested {
        return Err("CREDENTIAL_ENDPOINT_CHANGED".into());
    }
    let key = entry["apiKey"].as_str().unwrap_or("");
    if !key.is_empty() && canonical(entry["credentialBaseUrl"].as_str().unwrap_or(""))? != requested
    {
        return Err("CREDENTIAL_ENDPOINT_CHANGED".into());
    }
    Ok(key.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_projection_and_merge_never_return_or_erase_stored_credentials() {
        let mut raw = json!({"apiProvider":{"preset":"openai","baseUrl":"https://api.openai.com/v1","apiKey":"synthetic-key","providers":{"openai":{"baseUrl":"https://api.openai.com/v1","apiKey":"synthetic-key","model":"m"},"custom":{"baseUrl":"http://localhost:1234/v1","apiKey":""}}}});
        bind_legacy_keys(&mut raw);
        let mut public = raw.clone();
        public_settings(&mut public);
        assert!(!public.to_string().contains("synthetic-key"));
        assert!(public["apiProvider"]["providers"]["openai"]["hasCredential"] == true);
        public["apiProvider"]["providers"]["openai"]["model"] = json!("m2");
        merge_public_settings(&mut public, &raw).unwrap();
        assert_eq!(
            credential_from_settings(&public, "openai", "https://api.openai.com/v1/").unwrap(),
            "synthetic-key"
        );
        assert!(credential_from_settings(&public, "openai", "https://example.invalid/v1").is_err());
        assert!(
            credential_from_settings(&public, "openai", "https://api.openai.com/v1?key=bad")
                .is_err()
        );
        public["apiProvider"]["providers"]["openai"]["baseUrl"] =
            json!("https://example.invalid/v1");
        assert!(credential_from_settings(&public, "openai", "https://example.invalid/v1").is_err());
        let mut tampered = json!({"apiProvider":{"preset":"openai","apiKey":"new-plaintext"}});
        assert!(merge_public_settings(&mut tampered, &raw).is_err());
        assert_eq!(
            credential_from_settings(&raw, "custom", "http://localhost:1234/v1").unwrap(),
            ""
        );
        assert!(credential_from_settings(&raw, "missing", "http://localhost:1234/v1").is_err());
    }

    #[test]
    fn materializing_legacy_root_provider_does_not_drop_its_key() {
        let mut old = json!({"apiProvider":{"preset":"openai","baseUrl":"https://api.openai.com/v1","apiKey":"legacy-synthetic"}});
        bind_legacy_keys(&mut old);
        let mut public = old.clone();
        public_settings(&mut public);
        public["apiProvider"]["providers"] = json!({"openai":{"baseUrl":"https://api.openai.com/v1","model":"m","hasCredential":true}});
        merge_public_settings(&mut public, &old).unwrap();
        assert_eq!(
            credential_from_settings(&public, "openai", "https://api.openai.com/v1").unwrap(),
            "legacy-synthetic"
        );
        public_settings(&mut public);
        assert!(!public.to_string().contains("legacy-synthetic"));
    }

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
