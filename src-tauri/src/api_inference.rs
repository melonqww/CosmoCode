mod decoder;
pub(crate) use http::redact_api_secret;
mod http;
mod reasoning;
mod stream;

pub(crate) use decoder::{merge_streamed_tool_call, StreamedToolCall, ThoughtTagSplitter};
#[cfg(test)]
use http::classify_api_http_error;
use http::{
    authenticated_api_error, build_stream_client, classify_authenticated_api_error,
    normalize_base_url,
};
#[cfg(test)]
use reasoning::{api_reasoning_text, apply_api_thinking, include_google_thoughts};
use reasoning::{documented_api_thinking, openrouter_thinking};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use reqwest::Client;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle};
use tokio::sync::Notify;

static API_CANCELS: LazyLock<Mutex<HashMap<String, Arc<Notify>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static API_CAPABILITIES: LazyLock<Mutex<HashMap<String, (Instant, Value)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelModalities {
    pub input: Vec<String>,
    pub output: Vec<String>,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub input_formats: std::collections::BTreeMap<String, Vec<String>>,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub output_formats: std::collections::BTreeMap<String, Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiTestResult {
    pub ok: bool,
    pub models: Vec<String>,
    pub model_contexts: HashMap<String, u64>,
    pub model_modalities: HashMap<String, ModelModalities>,
    pub thinking_models: Vec<String>,
    pub message: String,
}

fn extract_modalities(item: &Value) -> Option<ModelModalities> {
    let detailed = crate::models_registry::extract_detailed_modalities(item)?;
    let input = detailed["input"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let output = detailed["output"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let parse_map = |val: &Value| -> std::collections::BTreeMap<String, Vec<String>> {
        let mut map = std::collections::BTreeMap::new();
        if let Some(obj) = val.as_object() {
            for (k, v) in obj {
                if let Some(arr) = v.as_array() {
                    let list: Vec<String> = arr
                        .iter()
                        .filter_map(|x| x.as_str().map(str::to_owned))
                        .collect();
                    if !list.is_empty() {
                        map.insert(k.clone(), list);
                    }
                }
            }
        }
        map
    };
    Some(ModelModalities {
        input,
        output,
        input_formats: parse_map(&detailed["inputFormats"]),
        output_formats: parse_map(&detailed["outputFormats"]),
    })
}

fn extract_context_length(item: &Value) -> Option<u64> {
    let candidates = [
        item.get("context_length"),
        item.get("context_window"),
        item.get("max_context_length"),
        item.get("input_token_limit"),
        item.get("inputTokenLimit"),
        item.get("max_model_len"),
        item.pointer("/top_provider/context_length"),
        item.pointer("/limits/context"),
    ];
    for candidate in candidates.into_iter().flatten() {
        if let Some(n) = candidate.as_u64() {
            if n > 0 {
                return Some(n);
            }
        }
    }
    None
}

async fn fetch_google_model_metadata(
    client: &Client,
    api_key: &str,
) -> (HashMap<String, u64>, Vec<String>) {
    let mut contexts = HashMap::new();
    let mut thinking_models = Vec::new();
    let key = api_key.trim();
    if key.is_empty() {
        return (contexts, thinking_models);
    }
    let mut page_token: Option<String> = None;
    for _ in 0..5 {
        let mut url =
            "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200".to_owned();
        if let Some(ref token) = page_token {
            url.push_str("&pageToken=");
            url.push_str(token);
        }
        let Ok(resp) = client.get(&url).header("x-goog-api-key", key).send().await else {
            break;
        };
        if !resp.status().is_success() {
            break;
        }
        let Ok(body) = resp.json::<Value>().await else {
            break;
        };
        if let Some(arr) = body.get("models").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                    let id = name.strip_prefix("models/").unwrap_or(name).to_owned();
                    if let Some(limit) = item.get("inputTokenLimit").and_then(|v| v.as_u64()) {
                        if limit > 0 {
                            contexts.insert(id.clone(), limit);
                        }
                    }
                    if item.get("thinking").and_then(|v| v.as_bool()) == Some(true) {
                        thinking_models.push(id);
                    }
                }
            }
        }
        page_token = body
            .get("nextPageToken")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        if page_token.is_none() {
            break;
        }
    }
    (contexts, thinking_models)
}

#[tauri::command]
pub fn api_stop_chat(request_id: String) -> Result<(), String> {
    if request_id.is_empty() {
        return Ok(());
    }
    let child_prefix = format!("{request_id}:");
    if let Ok(map) = API_CANCELS.lock() {
        for (id, notify) in map.iter() {
            if id == &request_id || id.starts_with(&child_prefix) {
                notify.notify_one();
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn api_test_connection(
    app: AppHandle,
    base_url: String,
    provider_id: String,
) -> Result<ApiTestResult, String> {
    let api_key = crate::storage::provider_credential(&app, &provider_id, &base_url)?;
    test_connection_inner(base_url, api_key).await
}
pub(crate) async fn test_connection_inner(
    base_url: String,
    api_key: String,
) -> Result<ApiTestResult, String> {
    let result = async {
        let base = normalize_base_url(&base_url);
        if base.is_empty() {
            return Err("Укажите Base URL провайдера".into());
        }
        let client = build_stream_client()?;
        let url = format!("{base}/models");
        let mut req = client.get(&url);
        let key = api_key.trim();
        if !key.is_empty() {
            req = if base == "https://api.elevenlabs.io/v1" {
                req.header("xi-api-key", key)
            } else {
                req.bearer_auth(key)
            };
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("Не удалось подключиться к API: {e}"))?;
        let status = resp.status();
        let text = bounded_catalog_text(resp)
            .await
            .map_err(|e| format!("Некорректный ответ API ({status}): {e}"))?;
        if !status.is_success() {
            return Err(classify_authenticated_api_error(status, &text, key));
        }
        let body: Value =
            serde_json::from_str(&text).map_err(|e| format!("Некорректный JSON от API: {e}"))?;
        let mut models: Vec<String> = Vec::new();
        let mut model_contexts: HashMap<String, u64> = HashMap::new();
        let mut model_modalities: HashMap<String, ModelModalities> = HashMap::new();
        let mut thinking_models: Vec<String> = Vec::new();
        if let Some(arr) = body.get("data").and_then(|v| v.as_array()) {
            for item in arr.iter().take(10000) {
                if let Some(raw_id) = item
                    .get("id")
                    .and_then(|id| id.as_str())
                    .filter(|id| valid_model_id(id))
                {
                    let id = raw_id.strip_prefix("models/").unwrap_or(raw_id).to_owned();
                    crate::model_vision::record_provider(&base, key, &id, item);
                    remember_output(&base, key, &id, item);
                    if let Some(ctx) = extract_context_length(item) {
                        model_contexts.insert(id.clone(), ctx);
                    }
                    if let Some(mods) = extract_modalities(item) {
                        model_modalities.insert(id.clone(), mods);
                    }
                    let supports_reasoning = item
                        .get("supported_parameters")
                        .and_then(|v| v.as_array())
                        .map(|params| {
                            params.iter().any(|p| {
                                matches!(
                                    p.as_str(),
                                    Some("reasoning")
                                        | Some("include_reasoning")
                                        | Some("reasoning_effort")
                                )
                            })
                        })
                        .unwrap_or(false);
                    if supports_reasoning {
                        thinking_models.push(id.clone());
                    }
                    models.push(id);
                }
            }
        }
        if base != "https://api.elevenlabs.io/v1"
            && body.get("data").and_then(|v| v.as_array()).is_none()
        {
            return Err("Invalid provider model catalog".into());
        }
        if is_google_host(&base) {
            let (google_contexts, google_thinking) =
                fetch_google_model_metadata(&client, &api_key).await;
            for (id, ctx) in google_contexts {
                model_contexts.entry(id).or_insert(ctx);
            }
            thinking_models.extend(google_thinking);
        }
        let audio_models = match base.as_str() {
            "https://api.elevenlabs.io/v1" => crate::audio_inference::provider::ELEVEN_MODELS,
            "https://generativelanguage.googleapis.com/v1beta/openai" => {
                crate::audio_inference::provider::GOOGLE_MODELS
            }
            _ => &[],
        };
        for id in audio_models {
            models.push((*id).into());
            model_modalities.insert(
                (*id).into(),
                ModelModalities {
                    input: vec!["text".into()],
                    output: vec!["audio".into()],
                    ..Default::default()
                },
            );
        }
        if base == "https://generativelanguage.googleapis.com/v1beta/openai" {
            let id = "gemini-omni-1.2-flash";
            models.push(id.into());
            model_modalities.insert(
                id.into(),
                ModelModalities {
                    input: vec!["text".into(), "image".into()],
                    output: vec!["video".into()],
                    ..Default::default()
                },
            );
        }
        if base == crate::video_inference::openrouter::BASE {
            if let Ok(images) = crate::models_registry::discover_openrouter_images().await {
                for (id, params) in images {
                    models.push(id.clone());
                    let mut input = vec!["text".into()];
                    if params["imageInput"] == true {
                        input.push("image".into())
                    };
                    model_modalities
                        .entry(id)
                        .and_modify(|m| {
                            if !m.output.iter().any(|v| v == "image") {
                                m.output.push("image".into())
                            }
                            for v in &input {
                                if !m.input.contains(v) {
                                    m.input.push(v.clone())
                                }
                            }
                        })
                        .or_insert(ModelModalities {
                            input,
                            output: vec!["image".into()],
                            ..Default::default()
                        });
                }
            }
            // Dedicated capability metadata is authoritative for video-only generators.
            models.retain(|id| {
                !model_modalities.get(id).is_some_and(|m| {
                    m.output.contains(&"video".into()) && !m.output.contains(&"text".into())
                })
            });
            if let Ok(video_models) = crate::video_inference::openrouter::models().await {
                for m in video_models {
                    models.push(m.id.clone());
                    let mut input = vec!["text".into()];
                    if m.image {
                        input.push("image".into());
                    }
                    model_modalities.insert(
                        m.id,
                        ModelModalities {
                            input,
                            output: vec!["video".into()],
                            ..Default::default()
                        },
                    );
                }
            }
        }
        models.sort();
        models.dedup();
        thinking_models.sort();
        thinking_models.dedup();
        Ok(ApiTestResult {
            ok: true,
            message: format!("Подключено · моделей: {}", models.len()),
            models,
            model_contexts,
            model_modalities,
            thinking_models,
        })
    }
    .await;
    result.map_err(|error| http::redact_api_secret(error, &api_key))
}

fn is_google_host(base: &str) -> bool {
    reqwest::Url::parse(base)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .is_some_and(|host| host.eq_ignore_ascii_case("generativelanguage.googleapis.com"))
}

struct CancelGuard(String);
impl Drop for CancelGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = API_CANCELS.lock() {
            map.remove(&self.0);
        }
    }
}

#[tauri::command]
pub async fn api_model_thinking_support(
    app: AppHandle,
    base_url: String,
    provider_id: String,
    model: String,
) -> Result<Value, String> {
    let api_key = crate::storage::provider_credential(&app, &provider_id, &base_url)?;
    model_thinking_support_inner(base_url, api_key, model).await
}
pub(super) async fn model_thinking_support_inner(
    base_url: String,
    api_key: String,
    model: String,
) -> Result<Value, String> {
    let result = async {
        let documented = documented_api_thinking(&base_url, &model);
        let official = reqwest::Url::parse(&base_url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_owned))
            .is_some_and(|host| host.eq_ignore_ascii_case("openrouter.ai"));
        if !official {
            return Ok(documented);
        }
        let cache_key = format!("{}::{}", normalize_base_url(&base_url), model);
        if let Ok(cache) = API_CAPABILITIES.lock() {
            if let Some((time, value)) = cache.get(&cache_key) {
                if time.elapsed() < Duration::from_secs(600) {
                    return Ok(value.clone());
                }
            }
        }
        let http = crate::http::external_client()?;
        let mut request = http
            .get(format!("{}/models", normalize_base_url(&base_url)))
            .timeout(Duration::from_secs(8));
        if !api_key.trim().is_empty() {
            request = request.bearer_auth(api_key.trim());
        }
        let response = match request.send().await {
            Ok(v) => v,
            Err(_) => return Ok(documented),
        };
        if !response.status().is_success() {
            return Ok(documented);
        }
        let data: Value = match response.json().await {
            Ok(v) => v,
            Err(_) => return Ok(documented),
        };
        let support = openrouter_thinking(&data, &model);
        if support["mode"] != "unknown" {
            if let Ok(mut cache) = API_CAPABILITIES.lock() {
                if cache.len() >= 64 {
                    cache.clear();
                }
                cache.insert(cache_key, (Instant::now(), support.clone()));
            }
            return Ok(support);
        }
        Ok(documented)
    }
    .await;
    result.map_err(|error| http::redact_api_secret(error, &api_key))
}

#[tauri::command]
// Preserve the established IPC/runtime argument contract; callers are regression-tested.
#[allow(clippy::too_many_arguments)]
pub async fn api_stream_chat(
    app: AppHandle,
    request_id: String,
    base_url: String,
    provider_id: String,
    model: String,
    messages: Value,
    tools: Option<Value>,
    max_tokens: Option<u32>,
    context_limit: Option<u32>,
    purpose: Option<String>,
    effort: Option<String>,
    thinking_enabled: Option<bool>,
    thinking_level: Option<String>,
    disable_stream_options: Option<bool>,
    approved_video: Option<bool>,
    on_event: Channel<Value>,
) -> Result<Value, String> {
    if crate::video_input::has_video(&messages) && approved_video != Some(true) {
        return Err("video_input_approval".into());
    }
    let api_key = crate::storage::provider_model_credential(&app, &provider_id, &base_url, &model)?;
    if !chat_output_allowed(&normalize_base_url(&base_url), &api_key, &model) {
        return Err("api_model_not_chat".into());
    }
    if crate::video_input::has_video(&messages) {
        crate::video_input::check_parts(&messages)?;
    }
    stream::stream_chat(
        app,
        request_id,
        base_url,
        api_key.clone(),
        model,
        messages,
        tools,
        max_tokens,
        context_limit,
        purpose,
        effort,
        thinking_enabled,
        thinking_level,
        disable_stream_options,
        on_event,
    )
    .await
    .map_err(|error| http::redact_api_secret(error, &api_key))
}

fn decode_speech_audio(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("speech_empty".into());
    }
    if trimmed.len() > 5_200_000 {
        return Err("speech_audio".into());
    }
    let decoded = BASE64
        .decode(trimmed)
        .map_err(|_| "speech_audio".to_owned())?;
    if decoded.is_empty() {
        return Err("speech_empty".into());
    }
    if decoded.len() > 3_840_044 {
        return Err("speech_audio".into());
    }
    Ok(decoded)
}

#[tauri::command]
pub async fn api_transcribe_speech(
    app: AppHandle,
    base_url: String,
    provider_id: String,
    model: String,
    audio: String,
) -> Result<String, String> {
    let api_key = crate::storage::provider_credential(&app, &provider_id, &base_url)?;
    let result = async {
    let base = normalize_base_url(&base_url);
    let model_id = model.trim();
    if base.is_empty() || model_id.is_empty() {
        return Err("Не настроен Base URL или модель распознавания речи".into());
    }
    let audio = decode_speech_audio(&audio)?;
    if model_id
        .chars()
        .any(|c| c.is_control() || matches!(c, '?' | '#' | '\\'))
    {
        return Err("Некорректный идентификатор модели для распознавания речи".into());
    }
    let client = build_stream_client()?;
    let key = api_key.trim();

    if is_google_host(&base) {
        if model_id.contains('/') || model_id.contains("..") {
            return Err("Некорректный идентификатор модели Google".into());
        }
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{model_id}:generateContent"
        );
        let payload = json!({
            "contents": [{
                "parts": [
                    {
                        "text": "Transcribe the following speech verbatim in its original language. Return only the transcribed text with no extra commentary or markdown."
                    },
                    {
                        "inline_data": {
                            "mime_type": "audio/wav",
                            "data": BASE64.encode(&audio)
                        }
                    }
                ]
            }]
        });
        let mut req = client.post(&url).json(&payload);
        if !key.is_empty() {
            req = req.header("x-goog-api-key", key);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("Ошибка запроса к API речи: {e}"))?;
        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("Ошибка ответа API речи ({status}): {e}"))?;
        if !status.is_success() {
            return Err(format!("API речи ({status}): {}", authenticated_api_error(&text, key)));
        }
        let body: Value = serde_json::from_str(&text)
            .map_err(|e| format!("Некорректный JSON от API речи: {e}"))?;
        let transcript = body
            .pointer("/candidates/0/content/parts")
            .and_then(|v| v.as_array())
            .map(|parts| {
                parts
                    .iter()
                    .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                    .collect::<Vec<_>>()
                    .join("")
            })
            .unwrap_or_default();
        let trimmed = transcript.trim().to_owned();
        if trimmed.is_empty() {
            return Err("speech_empty".into());
        }
        return Ok(trimmed);
    }

    let boundary = "----CosmoCodeAudioBoundary7MA4YWxkTrZu0gW";
    let mut body_bytes = Vec::with_capacity(audio.len() + 512);
    body_bytes.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{model_id}\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n"
        )
        .as_bytes(),
    );
    body_bytes.extend_from_slice(&audio);
    body_bytes.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let url = format!("{base}/audio/transcriptions");
    let mut req = client
        .post(&url)
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body_bytes);
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Ошибка запроса к API речи: {e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("Ошибка ответа API речи ({status}): {e}"))?;
    if !status.is_success() {
        return Err(format!("API речи ({status}): {}", authenticated_api_error(&text, key)));
    }
    if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
        if let Some(t) = parsed.get("text").and_then(|v| v.as_str()) {
            let trimmed = t.trim().to_owned();
            if trimmed.is_empty() {
                return Err("speech_empty".into());
            }
            return Ok(trimmed);
        }
    }
    let trimmed = text.trim().to_owned();
    if trimmed.is_empty() {
        return Err("speech_empty".into());
    }
    Ok(trimmed)

    }.await;
    result.map_err(|error| http::redact_api_secret(error, &api_key))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn google_summary_flag_preserves_effort_and_avoids_proxies() {
        let support = json!({"mode":"levels"});
        let mut payload = json!({"reasoning_effort":"high"});
        include_google_thoughts(
            &mut payload,
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-4-hydrogen",
            &support,
            Some("high"),
            Some(true),
        );
        assert_eq!(
            payload["extra_body"]["google"]["thinking_config"],
            json!({"include_thoughts":true,"thinking_level":"high"})
        );
        assert!(payload.get("reasoning_effort").is_none());
        for (base, enabled) in [
            ("https://example.com", true),
            ("https://generativelanguage.googleapis.com", false),
        ] {
            let mut p = json!({});
            include_google_thoughts(
                &mut p,
                base,
                "gemini-4-hydrogen",
                &support,
                Some("high"),
                Some(enabled),
            );
            assert!(p.get("extra_body").is_none());
        }
    }

    #[test]
    fn google_summary_converts_legacy_budget_without_conflicting_effort() {
        let mut payload = json!({"reasoning_effort":"medium"});
        include_google_thoughts(
            &mut payload,
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.5-pro",
            &json!({"mode":"levels"}),
            Some("medium"),
            Some(true),
        );
        assert!(payload.get("reasoning_effort").is_none());
        assert_eq!(
            payload["extra_body"]["google"]["thinking_config"],
            json!({"include_thoughts":true,"thinking_budget":8192})
        );
    }
    #[test]
    fn structured_reasoning_is_visible_without_encrypted_data() {
        assert_eq!(
            api_reasoning_text(
                &json!({"reasoning":"","reasoning_details":[{"type":"reasoning.summary","summary":"Summary"},{"type":"reasoning.encrypted","data":"secret"}]})
            ),
            "Summary"
        );
        assert_eq!(
            api_reasoning_text(
                &json!({"reasoning":"text","reasoning_details":[{"type":"reasoning.text","text":"text"}]})
            ),
            "text"
        );
    }
    #[test]
    fn openrouter_catalog_toggle_uses_native_reasoning_control() {
        let support =
            documented_api_thinking("https://openrouter.ai/api/v1", "moonshotai/kimi-k2.5");
        assert_eq!(support["mode"], "toggle");
        for enabled in [true, false] {
            let mut payload = json!({});
            apply_api_thinking(&mut payload, &support, None, Some(enabled));
            assert_eq!(payload["reasoning"]["enabled"], enabled);
            assert_eq!(payload["provider"]["require_parameters"], true);
        }
        let mut payload = json!({});
        apply_api_thinking(&mut payload, &support, None, None);
        assert!(payload.get("reasoning").is_none());
    }

    #[test]
    fn google_levels_and_catalog_toggle_are_combined() {
        let support = documented_api_thinking(
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.5-flash",
        );
        assert!(support["values"]
            .as_array()
            .unwrap()
            .contains(&json!("none")));
        assert!(support["values"]
            .as_array()
            .unwrap()
            .contains(&json!("high")));
        let mut payload = json!({});
        apply_api_thinking(&mut payload, &support, Some("none"), Some(true));
        assert_eq!(payload["reasoning_effort"], "none");
    }

    #[test]
    fn gemma_toggle_sends_documented_google_thinking_config() {
        let base = "https://generativelanguage.googleapis.com/v1beta/openai";
        for model in ["gemma-4-26b-a4b-it", "gemma-4-31b-it"] {
            let controls = documented_api_thinking(base, model);
            assert_eq!(controls["mode"], "toggle");
            assert_eq!(controls["values"], json!([false, true]));
            for (enabled, level) in [(true, "high"), (false, "minimal")] {
                let mut payload = json!({});
                apply_api_thinking(&mut payload, &controls, None, Some(enabled));
                assert_eq!(
                    payload["extra_body"]["google"]["thinking_config"]["thinking_level"],
                    level
                );
                assert!(payload.get("reasoning_effort").is_none());
            }
            let mut automatic = json!({});
            apply_api_thinking(&mut automatic, &controls, None, None);
            assert!(automatic.get("extra_body").is_none());
        }
        assert_eq!(
            documented_api_thinking("https://example.com", "gemma-4-31b-it")["mode"],
            "unknown"
        );
    }

    #[test]
    fn neon_uses_documented_levels_and_rejects_stale_defaults() {
        let base = "https://generativelanguage.googleapis.com/v1beta/openai";
        let controls = documented_api_thinking(base, "gemini-4-neon");
        assert_eq!(
            controls["values"],
            json!(["low", "medium", "high", "xhigh"])
        );
        assert_eq!(controls["default"], "high");
        for level in ["low", "medium", "high", "xhigh"] {
            let mut payload = json!({});
            apply_api_thinking(&mut payload, &controls, Some(level), None);
            assert_eq!(payload["reasoning_effort"], level);
            assert!(payload.get("extra_body").is_none());
        }
        let mut payload = json!({});
        apply_api_thinking(&mut payload, &controls, Some("minimal"), None);
        assert_eq!(payload["reasoning_effort"], "high");
        assert_eq!(
            documented_api_thinking("https://example.com", "gemini-4-neon")["mode"],
            "unknown"
        );
        let mut unknown = json!({});
        apply_api_thinking(
            &mut unknown,
            &documented_api_thinking("https://example.com", "unknown"),
            Some("max"),
            None,
        );
        assert!(unknown.get("reasoning_effort").is_none());
        let metadata = json!({"data":[{"id":"vendor/new-model","reasoning":{"supported_efforts":["low","high","xhigh"]}}]});
        let found = openrouter_thinking(&metadata, "vendor/new-model");
        assert_eq!(found["values"], json!(["low", "high", "xhigh"]));
        let mut sent = json!({});
        apply_api_thinking(&mut sent, &found, Some("xhigh"), None);
        assert_eq!(sent["reasoning"]["effort"], "xhigh");
        assert_eq!(sent["provider"]["require_parameters"], true);
        let mut invalid = json!({});
        apply_api_thinking(&mut invalid, &found, Some("medium"), None);
        assert!(invalid.get("reasoning").is_none());
        assert_eq!(
            openrouter_thinking(
                &json!({"data":[{"id":"vendor/new-model","supported_parameters":["reasoning"]}]}),
                "vendor/new-model"
            )["mode"],
            "unknown"
        );
        let deepseek =
            crate::models_registry::lookup("https://api.deepseek.com/v1", "deepseek-flash")
                .unwrap();
        let mut disabled = json!({});
        apply_api_thinking(&mut disabled, &deepseek, Some("none"), None);
        assert_eq!(disabled["reasoning_effort"], "none");
        let mut maximum = json!({});
        apply_api_thinking(&mut maximum, &deepseek, Some("max"), None);
        assert_eq!(maximum["reasoning_effort"], "max");
        let openai =
            crate::models_registry::lookup("https://api.openai.com/v1", "gpt-6.2-sol").unwrap();
        let mut choice = json!({});
        apply_api_thinking(&mut choice, &openai, Some("high"), None);
        assert_eq!(choice["reasoning_effort"], "high");
    }

    #[test]
    fn extracts_context_length_from_various_provider_schemas() {
        assert_eq!(
            extract_context_length(&json!({"id": "a", "context_length": 2000000})),
            Some(2_000_000)
        );
        assert_eq!(
            extract_context_length(&json!({"id": "b", "inputTokenLimit": 1048576})),
            Some(1_048_576)
        );
        assert_eq!(
            extract_context_length(&json!({"id": "c", "top_provider": {"context_length": 131072}})),
            Some(131_072)
        );
        assert_eq!(extract_context_length(&json!({"id": "d"})), None);
    }

    #[test]
    fn splits_streaming_thought_tags_across_chunks() {
        let mut splitter = ThoughtTagSplitter::default();
        let (t1, c1) = splitter.push("<thou");
        assert!(t1.is_empty() && c1.is_empty());
        let (t2, c2) = splitter.push("ght>Step 1</tho");
        assert_eq!(t2, "Step 1");
        assert!(c2.is_empty());
        let (t3, c3) = splitter.push("ught>Answer!");
        assert!(t3.is_empty());
        assert_eq!(c3, "Answer!");
        let (tf, cf) = splitter.flush();
        assert!(tf.is_empty() && cf.is_empty());

        // Stray closing tag when opening tag was handled via is_google_thought
        let (t4, c4) = splitter.push("</thought>- Bullet 1");
        assert!(t4.is_empty());
        assert_eq!(c4, "- Bullet 1");
    }

    #[test]
    fn merges_parallel_and_repeated_tool_call_deltas_without_duplication() {
        // Case 1: Two parallel calls both sent with index 0 (or missing index) and distinct IDs
        let mut calls = Vec::new();
        merge_streamed_tool_call(
            &mut calls,
            &json!({"index": 0, "id": "call_1", "function": {"name": "read_web_page", "arguments": "{\"url\":\"https://a.test\"}"}}),
        );
        merge_streamed_tool_call(
            &mut calls,
            &json!({"index": 0, "id": "call_2", "function": {"name": "read_web_page", "arguments": "{\"url\":\"https://b.test\"}"}}),
        );
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].name, "read_web_page");
        assert_eq!(calls[1].name, "read_web_page");

        // Case 2: Repeated full name across chunks for same call never becomes read_web_pageread_web_page
        let mut repeated = Vec::new();
        merge_streamed_tool_call(
            &mut repeated,
            &json!({"index": 0, "id": "call_1", "function": {"name": "read_web_page", "arguments": "{\"url\":"}}),
        );
        merge_streamed_tool_call(
            &mut repeated,
            &json!({"index": 0, "id": "call_1", "function": {"name": "read_web_page", "arguments": "\"https://a.test\"}"}}),
        );
        assert_eq!(repeated.len(), 1);
        assert_eq!(repeated[0].name, "read_web_page");
        assert_eq!(repeated[0].args, "{\"url\":\"https://a.test\"}");

        // Case 3: Normal OpenAI split name chunks still concatenate
        let mut split = Vec::new();
        merge_streamed_tool_call(
            &mut split,
            &json!({"index": 0, "id": "call_3", "function": {"name": "web_", "arguments": ""}}),
        );
        merge_streamed_tool_call(
            &mut split,
            &json!({"index": 0, "function": {"name": "search", "arguments": "{\"query\":\"hi\"}"}}),
        );
        assert_eq!(split.len(), 1);
        assert_eq!(split[0].name, "web_search");
    }

    #[test]
    fn extracts_input_and_output_modalities_separately() {
        let openrouter_item = json!({
            "id": "google/gemini-2.5-flash-image",
            "architecture": {
                "input_modalities": ["text", "image", "audio", "video"],
                "output_modalities": ["text", "image"]
            }
        });
        let mods = extract_modalities(&openrouter_item).expect("modalities");
        assert_eq!(mods.input, vec!["text", "image", "audio", "video"]);
        assert_eq!(mods.output, vec!["text", "image"]);

        let vision_only = json!({"id": "m", "capabilities": {"vision": true}});
        let vm = extract_modalities(&vision_only).expect("vision");
        assert_eq!(vm.input, vec!["text", "image"]);
        assert_eq!(vm.output, vec!["text"]);

        let empty = json!({"id": "unknown-model"});
        assert!(extract_modalities(&empty).is_none());
    }

    #[test]
    fn classifies_distinct_api_http_errors() {
        let auth = classify_api_http_error(
            reqwest::StatusCode::UNAUTHORIZED,
            r#"{"error":{"message":"bad key"}}"#,
        );
        assert!(auth.contains("Неверный API-ключ"));
        let pay = classify_api_http_error(
            reqwest::StatusCode::PAYMENT_REQUIRED,
            r#"{"error":{"message":"no credits"}}"#,
        );
        assert!(pay.contains("Недостаточно средств"));
        let limit = classify_api_http_error(
            reqwest::StatusCode::TOO_MANY_REQUESTS,
            r#"{"error":{"message":"rate limit"}}"#,
        );
        assert!(limit.contains("Превышен лимит"));
        let img = classify_api_http_error(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"image input not supported"}}"#,
        );
        assert!(img.contains("изображениями"));
        let tools = classify_api_http_error(
            reqwest::StatusCode::BAD_REQUEST,
            r#"{"error":{"message":"tools are not supported"}}"#,
        );
        assert!(tools.contains("инструментов"));
    }

    #[test]
    fn api_speech_audio_decodes_base64_and_enforces_size_bounds() {
        let wav_stub = b"RIFF\x24\x00\x00\x00WAVEfmt ";
        let encoded = BASE64.encode(wav_stub);
        assert_eq!(decode_speech_audio(&encoded).unwrap(), wav_stub);
        assert_eq!(decode_speech_audio("   ").unwrap_err(), "speech_empty");
        assert_eq!(
            decode_speech_audio("not-valid-base64!!!").unwrap_err(),
            "speech_audio"
        );
        let oversized = "A".repeat(5_200_004);
        assert_eq!(decode_speech_audio(&oversized).unwrap_err(), "speech_audio");
    }
}

fn valid_model_id(id: &str) -> bool {
    !id.trim().is_empty()
        && id.len() <= 256
        && id == id.trim()
        && !id.chars().any(|c| c.is_control())
}
async fn bounded_catalog_text(mut response: reqwest::Response) -> Result<String, String> {
    let max = 16 * 1024 * 1024;
    if response.content_length().is_some_and(|v| v > max as u64) {
        return Err("Model catalog too large".into());
    }
    let mut data = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Model catalog network error")?
    {
        if chunk.len() > max - data.len() {
            return Err("Model catalog too large".into());
        }
        data.extend_from_slice(&chunk)
    }
    String::from_utf8(data).map_err(|_| "Invalid model catalog encoding".into())
}

// Provider observations are exact endpoint + credential fingerprint + model, not name guesses.
// Unspecified capabilities preserve the generic OpenAI-compatible chat protocol; explicit non-text is rejected.
type ApiOutputObservations = HashMap<(String, String, String), (std::time::Instant, bool)>;
static API_OUTPUTS: std::sync::LazyLock<std::sync::Mutex<ApiOutputObservations>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(HashMap::new()));
fn output_key(base: &str, key: &str, id: &str) -> (String, String, String) {
    use sha2::{Digest, Sha256};
    (
        base.into(),
        format!("{:x}", Sha256::digest(key.as_bytes())),
        id.into(),
    )
}
fn remember_output(base: &str, key: &str, id: &str, item: &Value) {
    let output = item
        .pointer("/modalities/output")
        .or_else(|| item.pointer("/architecture/output_modalities"))
        .or_else(|| item.pointer("/output_modalities"));
    if let Some(values) = output.and_then(Value::as_array).filter(|a| !a.is_empty()) {
        if let Ok(mut cache) = API_OUTPUTS.lock() {
            cache.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(600));
            if cache.len() > 10000 {
                cache.clear()
            }
            let text = values.iter().any(|v| {
                v.as_str()
                    .or_else(|| v["type"].as_str())
                    .is_some_and(|s| s == "text" || s.starts_with("text/"))
            });
            cache.insert(output_key(base, key, id), (std::time::Instant::now(), text));
        }
    }
}
fn chat_output_allowed(base: &str, key: &str, id: &str) -> bool {
    if base == "https://api.elevenlabs.io/v1" {
        return false;
    }
    let provider = match base {
        "https://generativelanguage.googleapis.com/v1beta/openai" => "google",
        "https://api.elevenlabs.io/v1" => "elevenlabs",
        _ => "",
    };
    if crate::audio_inference::provider::supported(&format!("api:{provider}:{id}"))
        || base == "https://generativelanguage.googleapis.com/v1beta/openai"
            && id == "gemini-omni-1.2-flash"
    {
        return false;
    }
    if let Some((at, allowed)) = API_OUTPUTS
        .lock()
        .ok()
        .and_then(|m| m.get(&output_key(base, key, id)).cloned())
    {
        if at.elapsed() < Duration::from_secs(600) {
            return allowed;
        }
    }
    let row = crate::models_registry::lookup(base, id);
    !row.as_ref()
        .and_then(|v| v.pointer("/modalities/output"))
        .and_then(Value::as_array)
        .is_some_and(|a| !a.is_empty() && !a.iter().any(|v| v.as_str() == Some("text")))
}
#[cfg(test)]
mod future_compat_tests {
    use super::*;
    #[test]
    fn future_model_ids_use_exact_metadata_and_never_cross_provider() {
        let base = "https://new-provider.example/v1";
        for (id, output, ok) in [
            ("random/new-text", json!(["text"]), true),
            ("random/new-image", json!(["image"]), false),
            ("random/new-audio", json!(["audio"]), false),
            ("random/new-video", json!(["video"]), false),
            ("random/new-embedding", json!(["embedding"]), false),
        ] {
            remember_output(
                base,
                "fixture-key",
                id,
                &json!({"architecture":{"output_modalities":output}}),
            );
            assert_eq!(chat_output_allowed(base, "fixture-key", id), ok);
            assert!(chat_output_allowed(
                "https://other-provider.example/v1",
                "fixture-key",
                id
            ));
            assert!(chat_output_allowed(base, "other-key", id));
        }
        assert!(chat_output_allowed(
            base,
            "fixture-key",
            "random/new-video-preview"
        ));
        assert!(valid_model_id("foo/model-v999"));
        assert!(!valid_model_id("foo\nbar"));
    }
}
