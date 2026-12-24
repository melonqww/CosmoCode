//! Stable IPC errors for new image/runtime operations; legacy commands remain compatible.
use serde::Serialize;
use serde_json::{json, Value};
#[derive(Debug, Serialize)]
pub struct CommandError {
    pub code: String,
    pub params: Value,
}
impl CommandError {
    pub(crate) fn from_detail(detail: String, secret: &str) -> Self {
        let detail = crate::api_inference::redact_api_secret(detail, secret);
        if let Some(files) = detail.strip_prefix("IMAGE_COMPONENTS_REQUIRED:") {
            return Self {
                code: "IMAGE_COMPONENTS_REQUIRED".into(),
                params: json!({"files":files.trim().chars().take(500).collect::<String>()}),
            };
        }
        let known = detail.len() < 100
            && detail
                .chars()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
            && [
                "SD_",
                "IMAGE_",
                "CREDENTIAL_",
                "RUNTIME_",
                "UPDATE_",
                "COMPONENT_",
            ]
            .iter()
            .any(|prefix| detail.starts_with(prefix));
        if known {
            Self {
                code: detail,
                params: json!({}),
            }
        } else {
            Self {
                code: "IMAGE_OPERATION_FAILED".into(),
                params: json!({"detail":detail.chars().take(500).collect::<String>()}),
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn machine_error_redacts_synthetic_secret() {
        let e = CommandError::from_detail(
            "Request failed: synthetic-secret".into(),
            "synthetic-secret",
        );
        let s = serde_json::to_string(&e).unwrap();
        assert!(!s.contains("synthetic-secret"));
        assert_eq!(e.code, "IMAGE_OPERATION_FAILED");
        assert_eq!(
            CommandError::from_detail("SD_INTEGRITY_FAILED".into(), "").code,
            "SD_INTEGRITY_FAILED"
        );
    }
}
