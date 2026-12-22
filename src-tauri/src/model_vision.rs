use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ImageState {
    Supported,
    Unsupported,
    Unknown,
}
#[derive(Clone, Debug, Serialize)]
pub struct ImageSupport {
    pub state: ImageState,
    pub reason: &'static str,
}
impl ImageSupport {
    fn from(value: Option<bool>, reason: &'static str) -> Self {
        Self {
            state: match value {
                Some(true) => ImageState::Supported,
                Some(false) => ImageState::Unsupported,
                None => ImageState::Unknown,
            },
            reason,
        }
    }
}
type ProviderKey = (String, String, String);
type ProviderObservations = HashMap<ProviderKey, (Instant, Option<bool>, bool)>;
static PROVIDER: LazyLock<Mutex<ProviderObservations>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
fn key(base: &str, api_key: &str, model: &str) -> ProviderKey {
    (
        base.trim().trim_end_matches('/').to_owned(),
        format!("{:x}", Sha256::digest(api_key.trim().as_bytes())),
        model.to_owned(),
    )
}
fn is_known_modality_token(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "text"
            | "image"
            | "images"
            | "audio"
            | "speech"
            | "video"
            | "file"
            | "pdf"
            | "application/pdf"
            | "embedding"
            | "decision"
            | "reranking"
    ) || lower.starts_with("text/")
        || lower.starts_with("image/")
        || lower.starts_with("audio/")
        || lower.starts_with("video/")
}

fn is_image_modality_token(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    matches!(lower.as_str(), "image" | "images") || lower.starts_with("image/")
}

/** Absence of image metadata is unknown; model names and parameter counts are not evidence. */
pub fn metadata_image_input(item: &Value) -> Option<bool> {
    let mut observations = Vec::new();
    for path in [
        "/capabilities/vision/supported",
        "/capabilities/vision",
        "/vision",
    ] {
        if let Some(value) = item.pointer(path).and_then(Value::as_bool) {
            observations.push(value);
        }
    }
    for path in [
        "/architecture/input_modalities",
        "/input_modalities",
        "/modalities/input",
    ] {
        if let Some(items) = item
            .pointer(path)
            .and_then(Value::as_array)
            .filter(|items| {
                !items.is_empty()
                    && items
                        .iter()
                        .all(|v| v.as_str().is_some_and(is_known_modality_token))
            })
        {
            observations.push(
                items
                    .iter()
                    .any(|v| v.as_str().is_some_and(is_image_modality_token)),
            );
        }
    }
    let first = *observations.first()?;
    observations
        .iter()
        .all(|value| *value == first)
        .then_some(first)
}
pub fn record_provider(base: &str, api_key: &str, model: &str, item: &Value) {
    if let Ok(mut cache) = PROVIDER.lock() {
        cache.retain(|_, (time, _, _)| time.elapsed() < Duration::from_secs(600));
        if cache.len() >= 10000 {
            cache.clear();
        }
        cache.insert(
            key(base, api_key, model),
            (
                Instant::now(),
                metadata_image_input(item),
                [
                    "/capabilities/vision",
                    "/vision",
                    "/architecture/input_modalities",
                    "/input_modalities",
                    "/modalities/input",
                ]
                .iter()
                .any(|path| item.pointer(path).is_some_and(|value| !value.is_null())),
            ),
        );
    }
}
fn api_support(base: &str, api_key: &str, model: &str) -> ImageSupport {
    if let Some((time, value, explicit)) = PROVIDER
        .lock()
        .ok()
        .and_then(|cache| cache.get(&key(base, api_key, model)).cloned())
    {
        if time.elapsed() < Duration::from_secs(600) {
            if value.is_some() {
                return ImageSupport::from(value, "provider_metadata");
            }
            if explicit {
                return ImageSupport::from(None, "unrecognized_provider_metadata");
            }
        }
    }
    let catalog =
        crate::models_registry::lookup(base, model).and_then(|item| item["imageInput"].as_bool());
    ImageSupport::from(
        catalog,
        if catalog.is_some() {
            "catalog_metadata"
        } else {
            "missing_metadata"
        },
    )
}
fn local_support(body: &Value) -> ImageSupport {
    let value = body["capabilities"]
        .as_array()
        .filter(|items| !items.is_empty() && items.iter().all(Value::is_string))
        .map(|items| items.iter().any(|v| v == "vision"));
    if value == Some(true) {
        return ImageSupport::from(Some(true), "local_metadata");
    }
    if body["readiness"].as_str() == Some("text_only_missing_mmproj") {
        return ImageSupport::from(Some(false), "missing_mmproj");
    }
    ImageSupport::from(value, "local_metadata")
}
#[tauri::command]
pub async fn model_image_support(
    app: tauri::AppHandle,
    model: String,
    base_url: Option<String>,
    provider_id: Option<String>,
) -> ImageSupport {
    if let Some(base) = base_url {
        return match crate::storage::provider_credential(
            &app,
            provider_id.as_deref().unwrap_or(""),
            &base,
        ) {
            Ok(key) => api_support(&base, &key, &model),
            Err(_) => ImageSupport::from(None, "provider_unconfigured"),
        };
    }
    match crate::model_library::gguf(&app, &model).await {
        Ok(m) => local_support(&m.details()),
        Err(_) => ImageSupport::from(None, "metadata_unavailable"),
    }
}
#[cfg(test)]
async fn lookup(model: String, base_url: Option<String>, api_key: Option<String>) -> ImageSupport {
    // API lookup is cache-only: never contact a provider or issue a generation probe here.
    if let Some(base) = base_url {
        return api_support(&base, api_key.as_deref().unwrap_or(""), &model);
    }
    ImageSupport::from(None, "metadata_unavailable")
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn explicit_modalities_and_unknown_are_distinct() {
        assert_eq!(
            metadata_image_input(&json!({"architecture":{"input_modalities":["text","image"]}})),
            Some(true)
        );
        assert_eq!(
            metadata_image_input(
                &json!({"modalities":{"input":["text","image/png","image/jpeg","audio/wav","video/mp4","application/pdf"]}})
            ),
            Some(true)
        );
        assert_eq!(
            metadata_image_input(&json!({"modalities":{"input":["text","audio/wav"]}})),
            Some(false)
        );
        assert_eq!(
            metadata_image_input(&json!({"modalities":{"input":["text"]}})),
            Some(false)
        );
        for item in [
            json!({"id":"vision-giant-400b"}),
            json!({"input_modalities":[]}),
            json!({"input_modalities":[null]}),
            json!({"modalities":{"output":["image"]}}),
            json!({"vision":true,"input_modalities":["text"]}),
        ] {
            assert_eq!(metadata_image_input(&item), None);
        }
        assert_eq!(
            local_support(&json!({"capabilities":["completion","vision"]})).state,
            ImageState::Supported
        );
        assert_eq!(
            local_support(&json!({"capabilities":["completion"]})).state,
            ImageState::Unsupported
        );
        let missing_proj = local_support(&json!({
            "capabilities": ["completion", "thinking"],
            "readiness": "text_only_missing_mmproj"
        }));
        assert_eq!(missing_proj.state, ImageState::Unsupported);
        assert_eq!(missing_proj.reason, "missing_mmproj");
        assert_eq!(local_support(&json!({})).state, ImageState::Unknown);
    }
    #[test]
    fn provider_metadata_is_scoped_to_endpoint_key_and_model() {
        record_provider(
            "https://vision-fixture.example/v1",
            "key-a",
            "same-name",
            &json!({"input_modalities":["text","image"]}),
        );
        assert_eq!(
            api_support("https://vision-fixture.example/v1/", "key-a", "same-name").state,
            ImageState::Supported
        );
        for (base, key, model) in [
            ("https://other-fixture.example/v1", "key-a", "same-name"),
            ("https://vision-fixture.example/v1", "key-b", "same-name"),
            ("https://vision-fixture.example/v1", "key-a", "other-model"),
        ] {
            assert_eq!(api_support(base, key, model).state, ImageState::Unknown);
        }
        record_provider(
            "https://vision-fixture.example/v1",
            "key-a",
            "same-name",
            &json!({}),
        );
        assert_eq!(
            api_support("https://vision-fixture.example/v1", "key-a", "same-name").state,
            ImageState::Unknown
        );
        record_provider(
            "https://vision-fixture.example/v1",
            "key-a",
            "same-name",
            &json!({"input_modalities":[]}),
        );
        assert_eq!(
            api_support("https://vision-fixture.example/v1", "key-a", "same-name").reason,
            "unrecognized_provider_metadata"
        );
    }
    #[tokio::test]
    async fn models_response_populates_cache_without_generation_or_further_provider_calls() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut buffer = [0u8; 4096];
            let mut request = String::new();
            while !request.contains("\r\n\r\n") {
                let n = socket.read(&mut buffer).unwrap();
                assert!(n > 0);
                request.push_str(&String::from_utf8_lossy(&buffer[..n]));
            }
            assert!(request.starts_with("GET /v1/models "));
            let body=json!({"data":[{"id":"visual","architecture":{"input_modalities":["text","image"]}},{"id":"text-only","input_modalities":["text"]},{"id":"unknown-vision-999b"}]}).to_string();
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
        });
        let result =
            crate::api_inference::test_connection_inner(base.clone(), "fixture-token".into())
                .await
                .unwrap();
        assert_eq!(result.models.len(), 3);
        server.join().unwrap();
        for (model, expected) in [
            ("visual", ImageState::Supported),
            ("text-only", ImageState::Unsupported),
            ("unknown-vision-999b", ImageState::Unknown),
        ] {
            assert_eq!(
                lookup(
                    model.into(),
                    Some(base.clone()),
                    Some("fixture-token".into())
                )
                .await
                .state,
                expected
            );
        }
    }
}
