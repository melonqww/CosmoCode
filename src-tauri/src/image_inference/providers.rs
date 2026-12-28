// Cloud image generation providers: OpenAI/xAI /images/generations, Google Gemini :generateContent,
// and OpenRouter /chat/completions multimodal image output.
use super::{
    storage::save_image_bytes, GeneratedImageRecord, ImageGenerationRequest, ImageGenerationResult,
    ImageSlotProgress,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use reqwest::Client;
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::ipc::Channel;
use tokio::sync::Notify;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn variant_prompt(prompt: &str, index: usize, count: usize) -> String {
    if count <= 1 {
        return prompt.to_owned();
    }
    format!("{prompt}\n\nCreate visual variant {} of {count}. Preserve the requested subject and all explicit constraints. Use a slightly different composition, viewpoint, or lighting; do not repeat an identical image.",index+1)
}

fn build_client() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(240))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

fn decode_data_url_or_b64(raw: &str) -> Result<(Vec<u8>, Option<String>), String> {
    if raw.len() > (crate::image_network::MAX_IMAGE.div_ceil(3) * 4 + 128) {
        return Err("IMAGE_RESPONSE_TOO_LARGE".into());
    }
    if let Some(rest) = raw.strip_prefix("data:") {
        let (header, b64) = rest
            .split_once(",")
            .ok_or("Invalid data URL in image response")?;
        let mime = header.split(';').next().map(str::to_owned);
        let bytes = BASE64
            .decode(b64.trim())
            .map_err(|_| "Invalid base64 image payload")?;
        return Ok((bytes, mime));
    }
    let bytes = BASE64
        .decode(raw.trim())
        .map_err(|_| "Invalid base64 image payload")?;
    Ok((bytes, None))
}

async fn fetch_image_url(_client: &Client, url: &str) -> Result<(Vec<u8>, Option<String>), String> {
    crate::image_network::fetch_public_image(url).await
}

fn build_record(
    media_dir: &Path,
    request: &ImageGenerationRequest,
    idx: usize,
    bytes: &[u8],
    hint_mime: Option<&str>,
) -> Result<GeneratedImageRecord, String> {
    let image_id = super::storage::image_id(idx);
    let (rel_path, mime_type, format_label, dims) =
        save_image_bytes(media_dir, &request.chat_id, &image_id, bytes, hint_mime)?;
    Ok(GeneratedImageRecord {
        id: image_id,
        path: rel_path,
        mime_type,
        format: format_label,
        width: dims.map(|d| d.0),
        height: dims.map(|d| d.1),
        aspect_ratio: request.aspect_ratio.clone(),
        quality: request.quality.clone(),
        resolution: request.resolution.clone(),
        size: request.size.clone(),
        model: request.model.clone(),
        prompt: request.prompt.clone(),
        created_at: now_ms(),
    })
}

fn map_aspect_to_openai_size(aspect: Option<&str>) -> Option<&'static str> {
    match aspect? {
        "1:1" => Some("1024x1024"),
        "16:9" | "3:2" | "4:3" => Some("1536x1024"),
        "9:16" | "2:3" | "3:4" => Some("1024x1536"),
        _ => None,
    }
}

pub(crate) fn extract_error_detail(body: &str, status: u16) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = v
            .pointer("/error/message")
            .and_then(Value::as_str)
            .or_else(|| v.get("message").and_then(Value::as_str))
        {
            return format!("API error (HTTP {status}): {msg}");
        }
    }
    let snippet = body.trim().chars().take(240).collect::<String>();
    if snippet.is_empty() {
        format!("API error (HTTP {status})")
    } else {
        format!("API error (HTTP {status}): {snippet}")
    }
}

/// 1. OpenAI / xAI / compatible `/images/generations`
pub(crate) async fn run_images_endpoint(
    request: &ImageGenerationRequest,
    media_dir: &Path,
    on_event: &Channel<ImageSlotProgress>,
    cancel: Arc<Notify>,
) -> Result<ImageGenerationResult, String> {
    let base = request
        .base_url
        .as_deref()
        .map(|s| s.trim_end_matches('/'))
        .filter(|s| !s.is_empty())
        .ok_or("Missing API base URL for image generation")?;
    let api_key = request.api_key.as_deref().unwrap_or("").trim();
    let model_id = request
        .provider_model_id
        .as_deref()
        .unwrap_or(&request.model);
    let count = request.count.unwrap_or(1).clamp(1, 8);
    let client = build_client()?;

    for idx in 0..count {
        let _ = on_event.send(ImageSlotProgress {
            index: idx,
            status: "generating".into(),
            percent: None, // Non-streaming HTTP APIs do not emit fake percentages
            preview_data_url: None,
            image: None,
            error: None,
        });
    }

    let mut body = json!({
        "model": model_id,
        "prompt": request.prompt,
        "n": count,
    });
    if let Some(size) = request.size.as_deref().filter(|s| !s.is_empty()) {
        body["size"] = json!(size);
    } else if base.contains("api.openai.com") {
        if let Some(mapped) = map_aspect_to_openai_size(request.aspect_ratio.as_deref()) {
            body["size"] = json!(mapped);
        }
    } else if let Some(ar) = request.aspect_ratio.as_deref().filter(|s| !s.is_empty()) {
        body["aspect_ratio"] = json!(ar);
    }
    if let Some(q) = request.quality.as_deref().filter(|s| !s.is_empty()) {
        body["quality"] = json!(q);
    }
    if let Some(res) = request.resolution.as_deref().filter(|s| !s.is_empty()) {
        if !base.contains("api.openai.com") {
            body["resolution"] = json!(res);
        }
    }
    if let Some(fmt) = request.output_format.as_deref().filter(|s| !s.is_empty()) {
        let lower = fmt.to_ascii_lowercase();
        let norm = match lower.as_str() {
            "jpg" => "jpeg",
            other => other,
        };
        if matches!(norm, "png" | "jpeg" | "webp") {
            body["output_format"] = json!(norm);
        }
    }
    // Request base64 when supported (xAI/compatible) unless gpt-image already defaults to b64_json.
    if !model_id.starts_with("gpt-image-") {
        body["response_format"] = json!("b64_json");
    }

    if base == "https://openrouter.ai/api/v1" {
        let caps = crate::models_registry::discover_openrouter_images()
            .await?
            .remove(model_id)
            .ok_or("Image model is not confirmed by OpenRouter")?;
        body["response_format"] = json!("b64_json");
        for (param, field) in [
            ("aspect_ratio", "aspectRatios"),
            ("resolution", "resolutions"),
            ("size", "sizes"),
            ("quality", "qualities"),
            ("output_format", "outputFormats"),
        ] {
            if let Some(value) = body[param].as_str() {
                let allowed = caps[field].as_array().is_some_and(|a| {
                    a.iter()
                        .any(|v| v.as_str().is_some_and(|x| x.eq_ignore_ascii_case(value)))
                });
                if !allowed {
                    body.as_object_mut().unwrap().remove(param);
                }
            }
        }
        if count as u64 > caps["maxCount"].as_u64().unwrap_or(1) {
            return Err("Image count exceeds provider capability".into());
        }
        if let Some(references) = request.reference_images.as_ref().filter(|a| !a.is_empty()) {
            if references.len() as u64 > caps["maxReferences"].as_u64().unwrap_or(0) {
                return Err("Model does not support these image references".into());
            }
            let mut inputs = vec![];
            for data in references {
                let (header, encoded) = data.split_once(',').ok_or("Invalid image reference")?;
                if !matches!(
                    header,
                    "data:image/png;base64" | "data:image/jpeg;base64" | "data:image/webp;base64"
                ) || encoded.len() > 26 * 1024 * 1024
                {
                    return Err("Invalid image reference".into());
                }
                inputs.push(json!({"type":"image_url","image_url":{"url":data}}));
            }
            body["input_references"] = json!(inputs);
        }
    }
    let endpoint = if base.ends_with("/images") {
        format!("{base}/generations")
    } else {
        format!("{base}/images/generations")
    };

    let mut req = client.post(&endpoint).json(&body);
    if !api_key.is_empty() {
        req = req.bearer_auth(api_key);
    }

    let resp = tokio::select! {
        _ = cancel.notified() => return Err("IMAGE_CANCELLED".into()),
        res = req.send() => res.map_err(|e| format!("Image API request failed: {e}"))?,
    };
    let status = resp.status();
    let text = tokio::select! {
        _ = cancel.notified() => return Err("IMAGE_CANCELLED".into()),
        res = crate::image_network::read_text(resp) => res.map_err(|e| format!("Failed to read image API response: {e}"))?,
    };
    if !status.is_success() {
        return Err(extract_error_detail(&text, status.as_u16()));
    }
    let parsed: Value =
        serde_json::from_str(&text).map_err(|e| format!("Invalid JSON from image API: {e}"))?;
    let items = parsed["data"]
        .as_array()
        .ok_or("Image API response did not contain image data")?;

    let mut images = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let (bytes, hint_mime) = if let Some(b64) = item["b64_json"].as_str() {
            decode_data_url_or_b64(b64)?
        } else if let Some(url) = item["url"].as_str() {
            tokio::select! { _ = cancel.notified() => return Err("IMAGE_CANCELLED".into()), r = fetch_image_url(&client, url) => r? }
        } else {
            continue;
        };
        let rec = build_record(media_dir, request, idx, &bytes, hint_mime.as_deref())?;
        let _ = on_event.send(ImageSlotProgress {
            index: idx,
            status: "completed".into(),
            percent: Some(100.0),
            preview_data_url: None,
            image: Some(rec.clone()),
            error: None,
        });
        images.push(rec);
    }
    if images.is_empty() {
        return Err("Provider returned no images".into());
    }

    let prompt_tokens = parsed
        .pointer("/usage/input_tokens")
        .and_then(Value::as_u64);
    let output_tokens = parsed
        .pointer("/usage/output_tokens")
        .and_then(Value::as_u64);
    Ok(ImageGenerationResult {
        images,
        text: String::new(),
        prompt_tokens,
        output_tokens,
        confirmed_cost_usd: parsed
            .pointer("/usage/cost")
            .and_then(Value::as_f64)
            .filter(|n| n.is_finite() && *n >= 0.0),
    })
}

/// 2. Google Gemini native `:generateContent` with `responseModalities: ["TEXT", "IMAGE"]`
pub(crate) async fn run_google_generate_content(
    request: &ImageGenerationRequest,
    media_dir: &Path,
    on_event: &Channel<ImageSlotProgress>,
    cancel: Arc<Notify>,
) -> Result<ImageGenerationResult, String> {
    let api_key = request
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or("Missing Google API key for image generation")?;
    let model_id = request
        .provider_model_id
        .as_deref()
        .unwrap_or(&request.model);
    let count = request.count.unwrap_or(1).clamp(1, 4);
    let client = build_client()?;

    for idx in 0..count {
        let _ = on_event.send(ImageSlotProgress {
            index: idx,
            status: "generating".into(),
            percent: None,
            preview_data_url: None,
            image: None,
            error: None,
        });
    }

    let mut contents: Vec<Value> = Vec::new();
    if let Some(history) = request.history.as_ref() {
        for msg in history {
            let role = if msg.role == "assistant" {
                "model"
            } else {
                "user"
            };
            let mut parts = Vec::new();
            if !msg.content.trim().is_empty() {
                parts.push(json!({ "text": msg.content }));
            }
            if let Some(imgs) = msg.images.as_ref() {
                for raw_img in imgs {
                    if let Ok((bytes, mime)) = decode_data_url_or_b64(raw_img) {
                        parts.push(json!({
                            "inlineData": {
                                "mimeType": mime.unwrap_or_else(|| "image/png".into()),
                                "data": BASE64.encode(&bytes)
                            }
                        }));
                    }
                }
            }
            if !parts.is_empty() {
                contents.push(json!({ "role": role, "parts": parts }));
            }
        }
    }
    if contents.is_empty() {
        let mut parts = vec![json!({ "text": request.prompt })];
        if let Some(refs) = request.reference_images.as_ref() {
            for raw_img in refs {
                if let Ok((bytes, mime)) = decode_data_url_or_b64(raw_img) {
                    parts.push(json!({
                        "inlineData": {
                            "mimeType": mime.unwrap_or_else(|| "image/png".into()),
                            "data": BASE64.encode(&bytes)
                        }
                    }));
                }
            }
        }
        contents.push(json!({ "role": "user", "parts": parts }));
    }

    let mut gen_cfg = json!({
        "responseModalities": ["TEXT", "IMAGE"]
    });
    let mut img_cfg = serde_json::Map::new();
    if let Some(ar) = request.aspect_ratio.as_deref().filter(|s| !s.is_empty()) {
        img_cfg.insert("aspectRatio".into(), json!(ar));
    }
    if let Some(res) = request.resolution.as_deref().filter(|s| !s.is_empty()) {
        img_cfg.insert("imageSize".into(), json!(res));
    }
    if !img_cfg.is_empty() {
        gen_cfg["imageConfig"] = Value::Object(img_cfg);
    }

    let base = request
        .image_base_url
        .as_deref()
        .map(|s| s.trim_end_matches('/'))
        .filter(|s| !s.is_empty())
        .unwrap_or("https://generativelanguage.googleapis.com/v1beta");
    let url = format!("{base}/models/{model_id}:generateContent");
    let payload = json!({
        "contents": contents,
        "generationConfig": gen_cfg,
    });

    let mut images = Vec::new();
    let mut text_parts = Vec::new();
    let mut prompt_tokens = 0u64;
    let mut output_tokens = 0u64;

    for idx in 0..count {
        let mut payload = payload.clone();
        if count + request.variant_offset.min(8) > 1 {
            if let Some(contents) = payload["contents"].as_array_mut() {
                contents
                    .push(json!({"role":"user","parts":[{"text":variant_prompt("",idx+request.variant_offset.min(8),count+request.variant_offset.min(8))}]}));
            }
        }
        let req = client
            .post(&url)
            .header("x-goog-api-key", api_key)
            .json(&payload);
        let resp = tokio::select! {
            _ = cancel.notified() => return Err("IMAGE_CANCELLED".into()),
            res = req.send() => res.map_err(|e| format!("Google Image API failed: {e}"))?,
        };
        let status = resp.status();
        let body = tokio::select! {
            _ = cancel.notified() => return Err("IMAGE_CANCELLED".into()),
            res = crate::image_network::read_text(resp) => res.map_err(|e| e.to_string())?,
        };
        if !status.is_success() {
            return Err(extract_error_detail(&body, status.as_u16()));
        }
        let parsed: Value = serde_json::from_str(&body)
            .map_err(|e| format!("Invalid JSON from Google API: {e}"))?;
        if let Some(pt) = parsed
            .pointer("/usageMetadata/promptTokenCount")
            .and_then(Value::as_u64)
        {
            prompt_tokens += pt;
        }
        if let Some(ot) = parsed
            .pointer("/usageMetadata/candidatesTokenCount")
            .and_then(Value::as_u64)
        {
            output_tokens += ot;
        }
        if let Some(parts) = parsed
            .pointer("/candidates/0/content/parts")
            .and_then(Value::as_array)
        {
            for part in parts {
                if let Some(txt) = part.get("text").and_then(Value::as_str) {
                    if !txt.trim().is_empty() && text_parts.is_empty() {
                        text_parts.push(txt.trim().to_owned());
                    }
                }
                let inline = part.get("inlineData").or_else(|| part.get("inline_data"));
                if let Some(data_str) = inline.and_then(|v| v.get("data")).and_then(Value::as_str) {
                    let mime = inline
                        .and_then(|v| v.get("mimeType").or_else(|| v.get("mime_type")))
                        .and_then(Value::as_str);
                    let bytes = BASE64
                        .decode(data_str.trim())
                        .map_err(|_| "Invalid base64 in Google image response")?;
                    let rec = build_record(media_dir, request, images.len(), &bytes, mime)?;
                    let _ = on_event.send(ImageSlotProgress {
                        index: idx,
                        status: "completed".into(),
                        percent: Some(100.0),
                        preview_data_url: None,
                        image: Some(rec.clone()),
                        error: None,
                    });
                    images.push(rec);
                }
            }
        }
    }

    if images.is_empty() && text_parts.is_empty() {
        return Err("Google API returned no image".into());
    }

    Ok(ImageGenerationResult {
        images,
        text: text_parts.join("\n\n"),
        prompt_tokens: (prompt_tokens > 0).then_some(prompt_tokens),
        output_tokens: (output_tokens > 0).then_some(output_tokens),
        confirmed_cost_usd: None,
    })
}

fn openrouter_image_messages(
    history: Option<&Vec<super::ImageHistoryMessage>>,
    reference_images: Option<&Vec<String>>,
    prompt: &str,
) -> Vec<Value> {
    let mut messages: Vec<Value> = Vec::new();
    if let Some(history) = history {
        for msg in history {
            let mut parts = vec![json!({ "type": "text", "text": msg.content })];
            for image in msg.images.iter().flatten() {
                let url = if image.starts_with("data:") {
                    image.clone()
                } else {
                    format!("data:image/png;base64,{image}")
                };
                parts.push(json!({ "type": "image_url", "image_url": { "url": url } }));
            }
            messages.push(json!({ "role": msg.role, "content": parts }));
        }
    }
    if messages.is_empty() {
        if let Some(refs) = reference_images.filter(|r| !r.is_empty()) {
            let mut parts = vec![json!({ "type": "text", "text": prompt })];
            for r in refs {
                let url = if r.starts_with("data:") {
                    r.clone()
                } else {
                    format!("data:image/png;base64,{r}")
                };
                parts.push(json!({ "type": "image_url", "image_url": { "url": url } }));
            }
            messages.push(json!({ "role": "user", "content": parts }));
        } else {
            messages.push(json!({ "role": "user", "content": prompt }));
        }
    }

    messages
}

/// 3. OpenRouter `/chat/completions` with `modalities: ["image", "text"]`
pub(crate) async fn run_openrouter_chat_image(
    request: &ImageGenerationRequest,
    media_dir: &Path,
    on_event: &Channel<ImageSlotProgress>,
    cancel: Arc<Notify>,
) -> Result<ImageGenerationResult, String> {
    let base = request
        .base_url
        .as_deref()
        .map(|s| s.trim_end_matches('/'))
        .filter(|s| !s.is_empty())
        .unwrap_or("https://openrouter.ai/api/v1");
    let api_key = request.api_key.as_deref().unwrap_or("").trim();
    let model_id = request
        .provider_model_id
        .as_deref()
        .unwrap_or(&request.model);
    let count = request.count.unwrap_or(1).clamp(1, 4);
    let client = build_client()?;

    for idx in 0..count {
        let _ = on_event.send(ImageSlotProgress {
            index: idx,
            status: "generating".into(),
            percent: None,
            preview_data_url: None,
            image: None,
            error: None,
        });
    }

    let messages = openrouter_image_messages(
        request.history.as_ref(),
        request.reference_images.as_ref(),
        &request.prompt,
    );

    let mut body = json!({
        "model": model_id,
        "messages": messages,
        "modalities": ["image", "text"],
    });
    let mut img_cfg = serde_json::Map::new();
    if let Some(ar) = request.aspect_ratio.as_deref().filter(|s| !s.is_empty()) {
        img_cfg.insert("aspect_ratio".into(), json!(ar));
    }
    if let Some(res) = request.resolution.as_deref().filter(|s| !s.is_empty()) {
        img_cfg.insert("image_size".into(), json!(res));
    }
    if !img_cfg.is_empty() {
        body["image_config"] = Value::Object(img_cfg);
    }

    let url = format!("{base}/chat/completions");
    let mut images = Vec::new();
    let mut reply_text = String::new();
    let mut prompt_tokens = 0u64;
    let mut output_tokens = 0u64;
    let mut confirmed_cost = Some(0.0f64);

    for idx in 0..count {
        let mut body = body.clone();
        body["messages"] = json!(openrouter_image_messages(
            request.history.as_ref(),
            request.reference_images.as_ref(),
            &variant_prompt(
                &request.prompt,
                idx + request.variant_offset.min(8),
                count + request.variant_offset.min(8)
            )
        ));
        let mut req = client.post(&url).json(&body);
        if !api_key.is_empty() {
            req = req.bearer_auth(api_key);
        }
        let resp = tokio::select! {
            _ = cancel.notified() => return Err("IMAGE_CANCELLED".into()),
            res = req.send() => res.map_err(|e| format!("OpenRouter image request failed: {e}"))?,
        };
        let status = resp.status();
        let raw = tokio::select! {
            _ = cancel.notified() => return Err("IMAGE_CANCELLED".into()),
            res = crate::image_network::read_text(resp) => res.map_err(|e| e.to_string())?,
        };
        if !status.is_success() {
            return Err(extract_error_detail(&raw, status.as_u16()));
        }
        let parsed: Value =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON from OpenRouter: {e}"))?;
        if let Some(pt) = parsed
            .pointer("/usage/prompt_tokens")
            .and_then(Value::as_u64)
        {
            prompt_tokens += pt;
        }
        if let Some(ot) = parsed
            .pointer("/usage/completion_tokens")
            .and_then(Value::as_u64)
        {
            output_tokens += ot;
        }
        confirmed_cost = match (
            confirmed_cost,
            parsed
                .pointer("/usage/cost")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite() && *n >= 0.0),
        ) {
            (Some(total), Some(cost)) => Some(total + cost),
            _ => None,
        };
        let msg = &parsed["choices"][0]["message"];
        if reply_text.is_empty() {
            if let Some(s) = msg["content"].as_str() {
                reply_text = s.trim().to_owned();
            }
        }
        if let Some(arr) = msg["images"].as_array() {
            for item in arr {
                let raw_url = item
                    .pointer("/image_url/url")
                    .and_then(Value::as_str)
                    .or_else(|| item.get("url").and_then(Value::as_str))
                    .or_else(|| item.get("b64_json").and_then(Value::as_str));
                let Some(src) = raw_url else { continue };
                let (bytes, hint_mime) = if src.starts_with("http://")
                    || src.starts_with("https://")
                {
                    tokio::select! { _ = cancel.notified() => return Err("IMAGE_CANCELLED".into()), r = fetch_image_url(&client, src) => r? }
                } else {
                    decode_data_url_or_b64(src)?
                };
                let rec = build_record(
                    media_dir,
                    request,
                    images.len(),
                    &bytes,
                    hint_mime.as_deref(),
                )?;
                let _ = on_event.send(ImageSlotProgress {
                    index: idx,
                    status: "completed".into(),
                    percent: Some(100.0),
                    preview_data_url: None,
                    image: Some(rec.clone()),
                    error: None,
                });
                images.push(rec);
            }
        }
    }

    if images.is_empty() && reply_text.is_empty() {
        return Err("Provider returned no images".into());
    }

    Ok(ImageGenerationResult {
        images,
        text: reply_text,
        prompt_tokens: (prompt_tokens > 0).then_some(prompt_tokens),
        output_tokens: (output_tokens > 0).then_some(output_tokens),
        confirmed_cost_usd: confirmed_cost,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_openai_sizes_and_extracts_error_messages() {
        assert_eq!(map_aspect_to_openai_size(Some("16:9")), Some("1536x1024"));
        assert_eq!(map_aspect_to_openai_size(Some("9:16")), Some("1024x1536"));
        assert_eq!(map_aspect_to_openai_size(Some("1:1")), Some("1024x1024"));
        assert_eq!(map_aspect_to_openai_size(Some("21:9")), None);
        assert_eq!(
            extract_error_detail(r#"{"error":{"message":"Invalid aspect_ratio"}}"#, 400),
            "API error (HTTP 400): Invalid aspect_ratio"
        );
    }

    #[tokio::test]
    async fn images_endpoint_handles_local_http_mock_and_saves_png() {
        use std::io::{Read, Write};
        let mut png = vec![
            0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, b'I', b'H', b'D', b'R', 0,
            0, 0x04, 0x00, 0, 0, 0x04, 0x00, 8, 2, 0, 0, 0,
        ];
        let b64 = BASE64.encode(&png);
        let resp_body = json!({
            "data": [{ "b64_json": b64 }],
            "usage": { "input_tokens": 12, "output_tokens": 256 }
        })
        .to_string();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0u8; 4096];
            let _ = stream.read(&mut buf);
            let http = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                resp_body.len(),
                resp_body
            );
            let _ = stream.write_all(http.as_bytes());
        });

        let tmp = std::env::temp_dir().join(format!("cosmocode-img-http-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let req = ImageGenerationRequest {
            request_id: "req-1".into(),
            chat_id: "chat-test".into(),
            model: "api:openai:gpt-image-2".into(),
            provider_model_id: Some("gpt-image-2".into()),
            base_url: Some(format!("http://{addr}/v1")),
            image_base_url: None,
            provider_id: Some("openai".into()),
            api_key: Some("test-key".into()),
            api_protocol: "images".into(),
            prompt: "a red apple".into(),
            aspect_ratio: Some("1:1".into()),
            resolution: None,
            size: None,
            quality: Some("medium".into()),
            output_format: Some("PNG".into()),
            count: Some(1),
            variant_offset: 0,
            reference_images: None,
            history: None,
        };
        let events = Arc::new(std::sync::Mutex::new(Vec::<ImageSlotProgress>::new()));
        let events_cb = events.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(s) = body {
                if let Ok(ev) = serde_json::from_str::<ImageSlotProgress>(&s) {
                    events_cb.lock().unwrap().push(ev);
                }
            }
            Ok(())
        });

        let result = run_images_endpoint(&req, &tmp, &channel, Arc::new(Notify::new()))
            .await
            .unwrap();
        server.join().unwrap();
        assert_eq!(result.images.len(), 1);
        assert_eq!(result.images[0].format, "PNG");
        assert_eq!(result.images[0].width, Some(1024));
        assert_eq!(result.images[0].height, Some(1024));
        assert_eq!(result.prompt_tokens, Some(12));
        assert_eq!(result.output_tokens, Some(256));
        let seen = events.lock().unwrap();
        assert!(seen
            .iter()
            .any(|e| e.status == "generating" && e.percent.is_none()));
        assert!(seen
            .iter()
            .any(|e| e.status == "completed" && e.image.is_some()));
        let _ = std::fs::remove_dir_all(&tmp);
        png.clear();
    }
    #[test]
    fn visual_variants_preserve_subject_constraints_but_use_distinct_instructions() {
        assert_eq!(variant_prompt("Subject", 0, 1), "Subject");
        let variants = (0..3)
            .map(|i| variant_prompt("Two cats on a windowsill", i, 3))
            .collect::<std::collections::HashSet<_>>();
        assert_eq!(variants.len(), 3);
        assert!(variants
            .iter()
            .all(|prompt| prompt.starts_with("Two cats on a windowsill")
                && prompt.contains("all explicit constraints")));
    }
    #[test]
    fn openrouter_keeps_current_and_previous_image_inputs() {
        let history = vec![
            super::super::ImageHistoryMessage {
                role: "assistant".into(),
                content: String::new(),
                images: Some(vec!["data:image/png;base64,PREVIOUS".into()]),
            },
            super::super::ImageHistoryMessage {
                role: "user".into(),
                content: "Change background".into(),
                images: Some(vec!["data:image/jpeg;base64,CURRENT".into()]),
            },
        ];
        let messages = openrouter_image_messages(Some(&history), None, "Change background");
        assert_eq!(
            messages[0]["content"][1]["image_url"]["url"],
            "data:image/png;base64,PREVIOUS"
        );
        assert_eq!(
            messages[1]["content"][1]["image_url"]["url"],
            "data:image/jpeg;base64,CURRENT"
        );
        let refs = vec!["data:image/webp;base64,REFERENCE".into()];
        let first = openrouter_image_messages(None, Some(&refs), "Describe");
        assert_eq!(first[0]["content"][1]["image_url"]["url"], refs[0]);
    }
}
