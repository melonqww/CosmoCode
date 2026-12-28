// Unified image-generation IPC layer for API providers and local stable-diffusion.cpp engines.
pub mod library;
pub(crate) mod local_sd;
pub mod materials;
pub(crate) mod providers;
mod sd_session;
pub(crate) mod storage;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{ipc::Channel, State};
use tokio::sync::Notify;

#[derive(Default)]
pub struct ImageInferenceState(pub Mutex<HashMap<String, Arc<Notify>>>);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageHistoryMessage {
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub images: Option<Vec<String>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageGenerationRequest {
    pub request_id: String,
    pub chat_id: String,
    pub model: String,
    #[serde(default)]
    pub provider_model_id: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub image_base_url: Option<String>,
    #[serde(default)]
    pub provider_id: Option<String>,
    // Never deserialize/serialize credential material over IPC.
    #[serde(skip)]
    pub api_key: Option<String>,
    pub api_protocol: String,
    pub prompt: String,
    #[serde(default)]
    pub aspect_ratio: Option<String>,
    #[serde(default)]
    pub resolution: Option<String>,
    #[serde(default)]
    pub size: Option<String>,
    #[serde(default)]
    pub quality: Option<String>,
    #[serde(default)]
    pub output_format: Option<String>,
    #[serde(default)]
    pub count: Option<usize>,
    #[serde(default)]
    pub variant_offset: usize,
    #[serde(default)]
    pub reference_images: Option<Vec<String>>,
    #[serde(default)]
    pub history: Option<Vec<ImageHistoryMessage>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedImageRecord {
    pub id: String,
    pub path: String,
    pub mime_type: String,
    pub format: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub aspect_ratio: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quality: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolution: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<String>,
    pub model: String,
    pub prompt: String,
    pub created_at: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSlotProgress {
    pub index: usize,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percent: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<GeneratedImageRecord>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageGenerationResult {
    pub images: Vec<GeneratedImageRecord>,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prompt_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirmed_cost_usd: Option<f64>,
}

struct ActiveImageGuard<'a>(&'a ImageInferenceState, String);
impl Drop for ActiveImageGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.0 .0.lock() {
            map.remove(&self.1);
        }
    }
}

async fn generate_images_inner(
    app: tauri::AppHandle,
    request: ImageGenerationRequest,
    on_event: Channel<ImageSlotProgress>,
    state: State<'_, ImageInferenceState>,
) -> Result<ImageGenerationResult, String> {
    if request.request_id.trim().is_empty() || request.prompt.trim().is_empty() {
        return Err("Empty image generation prompt or request ID".into());
    }
    let cancel = Arc::new(Notify::new());
    {
        let mut map = state
            .0
            .lock()
            .map_err(|_| "Image generation state unavailable")?;
        if map.contains_key(&request.request_id) {
            return Err("This image generation request is already running".into());
        }
        map.insert(request.request_id.clone(), cancel.clone());
    }
    let _guard = ActiveImageGuard(&state, request.request_id.clone());
    let media_dir = storage::media_root(&app)?;

    let mut meter = crate::token_usage::Meter::start(
        &app,
        &request.request_id,
        &request.model,
        "image_generation",
        false,
        0,
        json!({}),
    );
    if request.api_protocol != "local-sd" {
        meter.mark_image_api();
    }
    let result = match request.api_protocol.as_str() {
        "local-sd" => {
            let images =
                local_sd::run_local_sd_generation(&app, &request, &media_dir, &on_event, cancel)
                    .await?;
            ImageGenerationResult {
                images,
                text: String::new(),
                prompt_tokens: None,
                output_tokens: None,
                confirmed_cost_usd: None,
            }
        }
        "generate-content" => {
            providers::run_google_generate_content(&request, &media_dir, &on_event, cancel).await?
        }
        "chat-completions" => {
            providers::run_openrouter_chat_image(&request, &media_dir, &on_event, cancel).await?
        }
        _ => providers::run_images_endpoint(&request, &media_dir, &on_event, cancel).await?,
    };

    meter.complete(&json!({
        "done": true, "prompt_eval_count": result.prompt_tokens,
        "eval_count": result.output_tokens, "confirmed_cost_usd": result.confirmed_cost_usd,
    }));

    Ok(result)
}

#[tauri::command]
pub fn stop_image_generation(
    request_id: String,
    state: State<'_, ImageInferenceState>,
) -> Result<(), String> {
    if request_id.is_empty() {
        return Ok(());
    }
    let prefix = format!("{request_id}:");
    let map = state
        .0
        .lock()
        .map_err(|_| "Image generation state unavailable")?;
    for (id, notify) in map.iter() {
        if id == &request_id || id.starts_with(&prefix) {
            notify.notify_one();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn read_generated_image(app: tauri::AppHandle, path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || library::read(&app, &path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn list_local_image_engines(app: tauri::AppHandle) -> Value {
    let sd = local_sd::find_sd_cli(&app);
    json!({
        "sdCliAvailable": sd.is_some(),
        "sdCliPath": sd.map(|p| p.to_string_lossy().into_owned()),
    })
}

#[tauri::command]
pub fn reveal_generated_image(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let file = library::resolve(&app, &path)?;
    let file = crate::storage::shell_path(&file)?;
    tauri_plugin_opener::reveal_item_in_dir(file).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn generate_images(
    app: tauri::AppHandle,
    mut request: ImageGenerationRequest,
    on_event: Channel<ImageSlotProgress>,
    state: State<'_, ImageInferenceState>,
) -> Result<ImageGenerationResult, crate::native_error::CommandError> {
    let secret = if request.model.starts_with("api:") {
        crate::storage::provider_model_credential(
            &app,
            request.provider_id.as_deref().unwrap_or(""),
            request.base_url.as_deref().unwrap_or(""),
            request.provider_model_id.as_deref().unwrap_or(""),
        )
        .map_err(|e| crate::native_error::CommandError::from_detail(e, ""))?
    } else {
        String::new()
    };
    if request.api_protocol == "generate-content" {
        request.image_base_url = Some(
            native_image_endpoint(
                request.base_url.as_deref().unwrap_or(""),
                request.image_base_url.as_deref(),
            )
            .map_err(|e| crate::native_error::CommandError::from_detail(e, ""))?,
        );
    } else {
        request.image_base_url = None;
    }
    if request.model.starts_with("api:")
        && request
            .base_url
            .as_deref()
            .is_some_and(|b| b.trim_end_matches('/') == "https://openrouter.ai/api/v1")
    {
        let id = request.provider_model_id.as_deref().ok_or_else(|| {
            crate::native_error::CommandError::from_detail("Image model ID missing".into(), "")
        })?;
        let caps = crate::models_registry::models_image_capabilities(
            "https://openrouter.ai/api/v1".into(),
            id.into(),
        )
        .await;
        let protocol = caps["apiProtocol"]
            .as_str()
            .filter(|p| matches!(*p, "images" | "chat-completions"));
        if caps["isImageGenerator"] != true || protocol.is_none() {
            return Err(crate::native_error::CommandError::from_detail(
                "Image model is not confirmed by OpenRouter".into(),
                "",
            ));
        }
        request.api_protocol = protocol.unwrap().into();
    }
    request.api_key = Some(secret.clone());
    generate_images_inner(app, request, on_event, state)
        .await
        .map_err(|e| crate::native_error::CommandError::from_detail(e, &secret))
}

fn native_image_endpoint(base: &str, requested: Option<&str>) -> Result<String, String> {
    let configured = reqwest::Url::parse(base).map_err(|_| "CREDENTIAL_ENDPOINT_INVALID")?;
    let fallback = if configured.host_str() == Some("generativelanguage.googleapis.com") {
        "https://generativelanguage.googleapis.com/v1beta".to_owned()
    } else {
        base.trim_end_matches('/')
            .strip_suffix("/openai")
            .unwrap_or(base.trim_end_matches('/'))
            .to_owned()
    };
    let target = reqwest::Url::parse(
        requested
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&fallback),
    )
    .map_err(|_| "CREDENTIAL_ENDPOINT_INVALID")?;
    if target.origin() != configured.origin()
        || !target.username().is_empty()
        || target.password().is_some()
        || target.query().is_some()
        || target.fragment().is_some()
    {
        return Err("CREDENTIAL_ENDPOINT_CHANGED".into());
    }
    Ok(target.to_string().trim_end_matches('/').to_owned())
}
#[cfg(test)]
mod credential_ipc_tests {
    use super::*;
    #[test]
    fn deserialization_cannot_inject_plaintext_and_serialization_cannot_export_it() {
        let mut request:ImageGenerationRequest=serde_json::from_value(json!({"requestId":"r","chatId":"c","model":"api:custom:m","providerId":"custom","apiProtocol":"images","prompt":"test","apiKey":"injected-secret"})).unwrap();
        assert!(request.api_key.is_none());
        request.api_key = Some("native-synthetic-secret".into());
        let serialized = serde_json::to_string(&request).unwrap();
        assert!(!serialized.contains("secret"));
        assert!(!serialized.contains("apiKey"));
        assert!(serialized.contains("providerId"));
    }
    #[test]
    fn same_origin_custom_image_routes_work_but_credential_exfiltration_does_not() {
        assert_eq!(
            native_image_endpoint(
                "https://generativelanguage.googleapis.com/v1beta/openai",
                None
            )
            .unwrap(),
            "https://generativelanguage.googleapis.com/v1beta"
        );
        assert!(native_image_endpoint(
            "http://localhost:9123/v1/openai",
            Some("http://localhost:9123/v1/native")
        )
        .is_ok());
        for bad in [
            "https://example.invalid/v1beta",
            "http://localhost:9999/v1",
            "http://user:pw@localhost:9123/v1",
        ] {
            assert!(native_image_endpoint("http://localhost:9123/v1/openai", Some(bad)).is_err());
        }
    }
}
