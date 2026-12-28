use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    sync::LazyLock,
    time::{Duration, Instant},
};
const MAX_BYTES: usize = 12 * 1024 * 1024;
const OR: &str = "https://openrouter.ai/api/v1";
const GOOGLE: &str = "https://generativelanguage.googleapis.com/v1beta/openai";
pub(crate) fn validate(data: &str) -> Result<(&'static str, String, f64), String> {
    let (prefix, encoded) = data.split_once(',').ok_or("video_input_format")?;
    if encoded.len() > MAX_BYTES * 4 / 3 + 4 {
        return Err("video_input_size".into());
    }
    let b = STANDARD.decode(encoded).map_err(|_| "video_input_format")?;
    if b.len() > MAX_BYTES {
        return Err("video_input_size".into());
    }
    let (mime, _, duration) =
        super::video_inference::media::validate(&b).map_err(|_| "video_input_format")?;
    let (w, h) =
        super::video_inference::media::video_dimensions(&b).ok_or("video_input_dimensions")?;
    if w > 1920 || h > 1920 || w as u64 * h as u64 > 1920 * 1080 {
        return Err("video_input_dimensions".into());
    }
    if prefix != format!("data:{mime};base64") {
        return Err("video_input_format".into());
    }
    let duration = duration
        .filter(|d| d.is_finite() && *d > 0. && *d <= 60.)
        .ok_or("video_input_duration")?;
    Ok((mime, encoded.into(), duration))
}
#[tauri::command]
pub fn validate_video_input(data_url: String) -> Result<Value, String> {
    let (mime, _, duration) = validate(&data_url)?;
    Ok(json!({"mimeType":mime,"duration":duration}))
}
pub(crate) fn has_video(messages: &Value) -> bool {
    messages.as_array().is_some_and(|a| {
        a.iter().any(|m| {
            m["content"].as_array().is_some_and(|p| {
                p.iter()
                    .any(|v| matches!(v["type"].as_str(), Some("video_url" | "input_video")))
            })
        })
    })
}
fn id_valid(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 160
        && id.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'/' | b':' | b'~')
        })
}
fn video_text_models(v: &Value) -> HashSet<String> {
    v["data"]
        .as_array()
        .into_iter()
        .flatten()
        .take(5000)
        .filter_map(|r| {
            let id = r["id"].as_str()?;
            let a = &r["architecture"];
            let has = |p: &str, k: &str| {
                a[p].as_array()
                    .is_some_and(|v| v.iter().any(|x| x.as_str() == Some(k)))
            };
            (id_valid(id)
                && !id.ends_with(":batch")
                && id != "openrouter/auto"
                && has("input_modalities", "video")
                && has("output_modalities", "text"))
            .then(|| id.to_owned())
        })
        .collect()
}
type NativeVideoCatalog = Option<(Instant, HashSet<String>)>;
static OR_MODELS: LazyLock<tokio::sync::Mutex<NativeVideoCatalog>> =
    LazyLock::new(|| tokio::sync::Mutex::new(None));
async fn response_json(mut r: reqwest::Response, limit: usize) -> Result<Value, String> {
    if !r.status().is_success() {
        return Err(format!("video_input_http_{}", r.status().as_u16()));
    }
    if r.content_length().is_some_and(|n| n > limit as u64) {
        return Err("video_input_response_limit".into());
    }
    let mut data = vec![];
    while let Some(c) = r.chunk().await.map_err(|_| "video_input_network")? {
        if c.len() > limit.saturating_sub(data.len()) {
            return Err("video_input_response_limit".into());
        }
        data.extend_from_slice(&c)
    }
    serde_json::from_slice(&data).map_err(|_| "video_input_response".into())
}
async fn or_models() -> Result<HashSet<String>, String> {
    let mut cache = OR_MODELS.lock().await;
    if let Some((when, rows)) = &*cache {
        if when.elapsed() < Duration::from_secs(600) {
            return Ok(rows.clone());
        }
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "video_input_network")?;
    let rows = video_text_models(
        &response_json(
            client
                .get(format!("{OR}/models?input_modalities=video"))
                .send()
                .await
                .map_err(|_| "video_input_network")?,
            8 * 1024 * 1024,
        )
        .await?,
    );
    if rows.is_empty() {
        return Err("video_input_metadata".into());
    }
    *cache = Some((Instant::now(), rows.clone()));
    Ok(rows)
}
fn google_documented(id: &str) -> bool {
    // Exact publisher model cards / exact refreshed metadata, never prefix/name inference.
    let entry = crate::models_registry::models_dev_modalities(GOOGLE.into(), Some(vec![id.into()]));
    let has = |p: &str, k: &str| {
        entry
            .get(id)
            .and_then(|m| m[p].as_array())
            .is_some_and(|a| a.iter().any(|v| v.as_str() == Some(k)))
    };
    (has("input", "video") && has("output", "text"))
        || matches!(id, "gemini-helium" | "gemini-3.8-flash")
}
pub async fn api_capability(base: &str, model: &str, key: &str) -> Result<(), String> {
    if !id_valid(model) {
        return Err("video_input_unsupported".into());
    }
    if base == OR && or_models().await?.contains(model) {
        return Ok(());
    }
    if base == GOOGLE && !model.contains('/') && !model.contains(':') && google_documented(model) {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| "video_input_network")?;
        let info = response_json(
            client
                .get(format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/{model}"
                ))
                .header("x-goog-api-key", key)
                .send()
                .await
                .map_err(|_| "video_input_network")?,
            512 * 1024,
        )
        .await?;
        if info["name"].as_str() == Some(&format!("models/{model}"))
            && info["supportedGenerationMethods"]
                .as_array()
                .is_some_and(|a| a.iter().any(|v| v == "generateContent"))
        {
            return Ok(());
        }
    }
    Err("video_input_unsupported".into())
}
pub fn check_parts(messages: &Value) -> Result<(), String> {
    let mut count = 0;
    for m in messages.as_array().ok_or("video_input_format")? {
        if let Some(parts) = m["content"].as_array() {
            for p in parts {
                if p["type"] == "video_url" {
                    if m["role"] != "user" {
                        return Err("video_input_format".into());
                    }
                    validate(p["video_url"]["url"].as_str().ok_or("video_input_format")?)?;
                    count += 1;
                } else if p["type"] == "input_video" {
                    return Err("video_input_format".into());
                }
            }
        }
    }
    if count != 1 {
        return Err("video_input_count".into());
    }
    Ok(())
}
fn google_body(messages: &Value, max_tokens: Option<u32>) -> Result<Value, String> {
    check_parts(messages)?;
    let mut contents = vec![];
    let mut system = vec![];
    for m in messages.as_array().ok_or("video_input_format")? {
        let role = m["role"].as_str().ok_or("video_input_format")?;
        if m["tool_calls"].is_array() || role == "tool" {
            return Err("video_input_google_tool_history".into());
        }
        if role == "system" {
            system.push(json!({"text":m["content"].as_str().ok_or("video_input_format")?}));
            continue;
        }
        if !matches!(role, "user" | "assistant") {
            return Err("video_input_format".into());
        }
        let mut parts = vec![];
        if let Some(text) = m["content"].as_str() {
            if !text.is_empty() {
                parts.push(json!({"text":text}))
            }
        } else if let Some(a) = m["content"].as_array() {
            for p in a {
                match p["type"].as_str() {
                    Some("text") => {
                        parts.push(json!({"text":p["text"].as_str().ok_or("video_input_format")?}))
                    }
                    Some("video_url") => {
                        let (mime, data, _) =
                            validate(p["video_url"]["url"].as_str().ok_or("video_input_format")?)?;
                        parts.push(json!({"inlineData":{"mimeType":mime,"data":data}}));
                    }
                    _ => return Err("video_input_google_mixed_media".into()),
                }
            }
        } else {
            return Err("video_input_format".into());
        }
        if !parts.is_empty() {
            contents.push(json!({"role":if role=="assistant"{"model"}else{"user"},"parts":parts}))
        }
    }
    let mut out = json!({"contents":contents,"generationConfig":{"responseModalities":["TEXT"]}});
    if !system.is_empty() {
        out["systemInstruction"] = json!({"parts":system})
    }
    if let Some(n) = max_tokens.filter(|n| *n > 0) {
        out["generationConfig"]["maxOutputTokens"] = json!(n)
    }
    if out.to_string().len() > 20 * 1024 * 1024 {
        return Err("video_input_size".into());
    }
    Ok(out)
}
pub(crate) async fn google_exchange(
    client: &reqwest::Client,
    model: &str,
    key: &str,
    messages: &Value,
    max_tokens: Option<u32>,
    stop: &tokio::sync::Notify,
) -> Result<(String, u64, u64, &'static str), String> {
    google_exchange_to(
        client,
        &format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"),
        key,
        messages,
        max_tokens,
        stop,
    )
    .await
}
async fn google_exchange_to(
    client: &reqwest::Client,
    endpoint: &str,
    key: &str,
    messages: &Value,
    max_tokens: Option<u32>,
    stop: &tokio::sync::Notify,
) -> Result<(String, u64, u64, &'static str), String> {
    let body = google_body(messages, max_tokens)?;
    let run = async {
        let response = client
            .post(endpoint)
            .header("x-goog-api-key", key)
            .json(&body)
            .send()
            .await
            .map_err(|_| "video_input_network")?;
        let result = response_json(response, 4 * 1024 * 1024).await?;
        google_result(&result)
    };
    tokio::select! {biased;_=stop.notified()=>Err("video_input_cancelled".into()),result=tokio::time::timeout(Duration::from_secs(180),run)=>result.unwrap_or_else(|_|Err("video_input_timeout".into()))}
}
fn google_result(result: &Value) -> Result<(String, u64, u64, &'static str), String> {
    let candidate = result["candidates"]
        .as_array()
        .and_then(|v| v.first())
        .ok_or("video_input_empty")?;
    let done_reason = match candidate["finishReason"].as_str() {
        Some("STOP") => "stop",
        Some("MAX_TOKENS") => "length",
        // The text-only video route cannot execute function calls or accept
        // blocked, malformed or otherwise incomplete responses as success.
        _ => return Err("video_input_response".into()),
    };
    let text = candidate["content"]["parts"]
        .as_array()
        .ok_or("video_input_response")?
        .iter()
        .filter(|p| p["thought"] != true)
        .filter_map(|p| p["text"].as_str())
        .collect::<Vec<_>>()
        .join("");
    if text.trim().is_empty() && done_reason != "length" {
        return Err("video_input_empty".into());
    }
    Ok((
        text,
        result["usageMetadata"]["promptTokenCount"]
            .as_u64()
            .unwrap_or(0),
        result["usageMetadata"]["candidatesTokenCount"]
            .as_u64()
            .unwrap_or(0),
        done_reason,
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_name_guess() {
        let rows = video_text_models(
            &json!({"data":[{"id":"newco/really-new","architecture":{"input_modalities":["text","video"],"output_modalities":["text"]}},{"id":"newco/video-looking-name","architecture":{"input_modalities":["text"],"output_modalities":["video"]}}]}),
        );
        assert!(rows.contains("newco/really-new"));
        assert!(!rows.contains("newco/video-looking-name"));
        assert!(!google_documented("gemini-video-fake"));
    }
    #[test]
    fn invalid_data_and_response() {
        assert!(validate("https://example.com/some.mp4").is_err());
        assert!(validate("data:video/mp4;base64,AAAA").is_err());
        assert!(google_result(&json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"fixture"}]}}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":2}})).is_ok());
        assert!(google_result(
            &json!({"candidates":[{"finishReason":"STOP","content":{"parts":[]}}]})
        )
        .is_err());
        assert_eq!(google_result(&json!({"candidates":[{"finishReason":"MAX_TOKENS","content":{"parts":[{"text":"partial"}]}}]})).unwrap().3, "length");
        assert!(google_result(&json!({"candidates":[{"finishReason":"SAFETY","content":{"parts":[{"text":"partial"}]}}]})).is_err());
    }
}

#[cfg(test)]
mod transport_tests {
    use super::*;
    use std::io::{Read, Write};
    fn box_atom(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut b = ((data.len() + 8) as u32).to_be_bytes().to_vec();
        b.extend(kind);
        b.extend(data);
        b
    }
    pub fn clip() -> String {
        let mut duration = vec![0; 12];
        duration.extend(1000u32.to_be_bytes());
        duration.extend(500u32.to_be_bytes());
        let mut moov = box_atom(b"mvhd", &duration);
        let mut tkhd = vec![0; 76];
        tkhd.extend((256u32 << 16).to_be_bytes());
        tkhd.extend((256u32 << 16).to_be_bytes());
        let mut trak = box_atom(b"tkhd", &tkhd);
        trak.extend(box_atom(
            b"mdia",
            &box_atom(b"hdlr", &[0, 0, 0, 0, 0, 0, 0, 0, b'v', b'i', b'd', b'e']),
        ));
        moov.extend(box_atom(b"trak", &trak));
        let mut b = box_atom(b"ftyp", b"isom0000");
        b.extend(box_atom(b"moov", &moov));
        b.extend(box_atom(b"mdat", b"bounded synthetic samples"));
        format!("data:video/mp4;base64,{}", STANDARD.encode(b))
    }
    #[tokio::test]
    async fn raw_video_native_google_mock_and_cancel() {
        let data = clip();
        assert_eq!(validate(&data).unwrap().2, 0.5);
        let messages = json!([{"role":"user","content":[{"type":"text","text":"Describe the original scene"},{"type":"video_url","video_url":{"url":data}}]}]);
        assert_eq!(
            google_body(&messages, Some(100)).unwrap()["contents"][0]["parts"][1]["inlineData"]
                ["mimeType"],
            "video/mp4"
        );
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "http://{}/v1beta/models/future:generateContent",
            listener.local_addr().unwrap()
        );
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut buf = vec![];
            let mut tmp = [0; 8192];
            loop {
                let n = stream.read(&mut tmp).unwrap();
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
                if let Some(i) = buf.windows(4).position(|x| x == b"\r\n\r\n") {
                    let hdr = String::from_utf8_lossy(&buf[..i]);
                    let len = hdr
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .and_then(|s| s.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if buf.len() >= i + 4 + len {
                        assert!(hdr
                            .to_ascii_lowercase()
                            .contains("x-goog-api-key: fake-only"));
                        let b: Value = serde_json::from_slice(&buf[i + 4..i + 4 + len]).unwrap();
                        assert_eq!(
                            b["contents"][0]["parts"][1]["inlineData"]["mimeType"],
                            "video/mp4"
                        );
                        assert!(
                            b["contents"][0]["parts"][1]["inlineData"]["data"]
                                .as_str()
                                .unwrap()
                                .len()
                                > 32
                        );
                        break;
                    }
                }
            }
            let response=json!({"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"synthetic response"}]}}],"usageMetadata":{"promptTokenCount":17,"candidatesTokenCount":3}}).to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",response.len(),response).unwrap();
        });
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        assert_eq!(
            google_exchange_to(
                &client,
                &url,
                "fake-only",
                &messages,
                None,
                &tokio::sync::Notify::new()
            )
            .await
            .unwrap(),
            ("synthetic response".into(), 17, 3, "stop")
        );
        thread.join().unwrap();
        let stop = tokio::sync::Notify::new();
        stop.notify_one();
        assert_eq!(
            google_exchange_to(&client, &url, "fake-only", &messages, None, &stop)
                .await
                .unwrap_err(),
            "video_input_cancelled"
        );
        let local=crate::llama_engine::payload(&json!({"messages":[{"role":"user","content":"scene","videos":[{"name":"clip.mp4","dataUrl":clip()}]}],"options":{"num_predict":256}})).unwrap();
        assert_eq!(local["messages"][0]["content"][1]["type"], "input_video");
        assert_eq!(
            local["messages"][0]["content"][1]["input_video"]["data"],
            clip().split_once(',').unwrap().1
        );
    }
}
