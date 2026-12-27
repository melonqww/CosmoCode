//! Explicit music/SFX transport contracts. No generic chat, URL retrieval, or automatic retries.
use super::{library, AudioRequest};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::Emitter;
use tokio::sync::Notify;

const ELEVEN: &str = "https://api.elevenlabs.io/v1";
const GOOGLE: &str = "https://generativelanguage.googleapis.com/v1beta/openai";
pub(crate) const ELEVEN_MODELS: &[&str] = &[
    "music_v1",
    "music_v2",
    "music_v2_5",
    "eleven_text_to_sound_v2",
    "eleven_text_to_sound_v3",
];
pub(crate) const GOOGLE_MODELS: &[&str] = &["lyria-4", "lyria-3.5", "lyria-3-clip-preview"];
#[derive(Debug, Clone, Copy, PartialEq)]
enum Route {
    ElevenMusic,
    ElevenSound,
    Google,
}
fn route(model: &str) -> Option<(Route, &str, &str, &str)> {
    let (provider, id) = model.strip_prefix("api:")?.split_once(':')?;
    match provider {
        "elevenlabs" if ELEVEN_MODELS.contains(&id) => Some((
            if id.starts_with("music_") {
                Route::ElevenMusic
            } else {
                Route::ElevenSound
            },
            provider,
            id,
            ELEVEN,
        )),
        "google" if GOOGLE_MODELS.contains(&id) => Some((Route::Google, provider, id, GOOGLE)),
        _ => None,
    }
}
pub fn supported(model: &str) -> bool {
    route(model).is_some()
}
pub fn capabilities(app: &tauri::AppHandle, model: &str) -> Value {
    let Some((r, p, id, base)) = route(model) else {
        return json!({"generator":false,"kind":"none"});
    };
    if !crate::storage::audio_provider_credential(app, p, base, id)
        .is_ok_and(|v| !v.trim().is_empty())
    {
        return json!({"generator":false,"kind":"none"});
    }
    json!({"generator":true,"kind":if r==Route::ElevenSound{"sound"}else{"music"},"formats":["mp3"],"duration":r!=Route::Google,"maxCount":1,"timingIdentity":format!("api:{p}:{id}:v1"),"progressKind":"indeterminate","minDuration":if r==Route::ElevenMusic{3.0}else{0.5},"durationStep":if r==Route::ElevenSound{0.5}else{1.0},"maxDuration":if r==Route::ElevenSound{30}else{120},"defaultDuration":if r==Route::ElevenSound{8}else{30},"source":if r==Route::Google{"Google Lyria"}else{"ElevenLabs"},"runtimeReady":true})
}
fn contract(r: Route, id: &str, request: &AudioRequest) -> Result<(&'static str, Value), String> {
    if request.lyrics.is_some() || request.output_format.as_deref().is_some_and(|v| v != "mp3") {
        return Err("audio_format".into());
    }
    let duration = request
        .duration
        .unwrap_or(if r == Route::ElevenSound { 8. } else { 30. });
    match r {
        Route::ElevenMusic => {
            if !(3. ..=120.).contains(&duration) || request.prompt.chars().count() > 4100 {
                return Err("audio_request".into());
            }
            Ok((
                "https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128",
                json!({"model_id":id,"prompt":request.prompt,"music_length_ms":(duration*1000.).round() as u64}),
            ))
        }
        Route::ElevenSound => {
            if !(0.5..=30.).contains(&duration) {
                return Err("audio_request".into());
            }
            Ok((
                "https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128",
                json!({"model_id":id,"text":request.prompt,"duration_seconds":duration}),
            ))
        }
        Route::Google => {
            if request.duration.is_some() {
                return Err("audio_request".into());
            }
            Ok((
                "https://generativelanguage.googleapis.com/v1beta/interactions",
                json!({"model":id,"input":request.prompt,"store":false}),
            ))
        }
    }
}
// Require at least two consecutive valid MPEG Layer III frames; reject header-only/HTML/JSON payloads.
fn mp3_frame(bytes: &[u8], p: usize) -> Option<(usize, f64)> {
    let h = bytes.get(p..p + 4)?;
    if h[0] != 255 || h[1] & 0xe0 != 0xe0 || h[1] & 6 != 2 {
        return None;
    }
    let version = (h[1] >> 3) & 3;
    let idx = (h[2] >> 4) as usize;
    let rate = ((h[2] >> 2) & 3) as usize;
    if version == 1 || idx == 0 || idx == 15 || rate == 3 {
        return None;
    }
    let rates = [44100, 48000, 32000];
    let sample_rate = rates[rate]
        / if version == 3 {
            1
        } else if version == 2 {
            2
        } else {
            4
        };
    let bitrate = if version == 3 {
        [
            0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
        ][idx]
    } else {
        [
            0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
        ][idx]
    };
    let size = (if version == 3 { 144000 } else { 72000 }) * bitrate / sample_rate
        + ((h[2] >> 1) & 1) as usize;
    if size < 4 || p.checked_add(size)? > bytes.len() {
        return None;
    }
    Some((
        p + size,
        (if version == 3 { 1152.0 } else { 576.0 }) / sample_rate as f64,
    ))
}
fn valid_mp3(bytes: &[u8], max_seconds: f64) -> bool {
    mp3_duration(bytes, max_seconds).is_some()
}
pub(super) fn mp3_duration(bytes: &[u8], max_seconds: f64) -> Option<f64> {
    let mut start = 0;
    if bytes.starts_with(b"ID3") {
        let h = bytes.get(6..10)?;
        if h.iter().any(|b| b & 128 != 0) {
            return None;
        }
        start = 10 + h.iter().fold(0usize, |a, b| (a << 7) | *b as usize);
        if bytes.get(5).is_some_and(|v| v & 16 != 0) {
            start += 10
        }
    }
    let mut cursor = start;
    let mut frames = 0;
    let mut duration = 0.;
    while cursor < bytes.len() {
        if bytes.len() - cursor == 128 && bytes[cursor..].starts_with(b"TAG") {
            cursor = bytes.len();
            break;
        }
        let (next, seconds) = mp3_frame(bytes, cursor)?;
        cursor = next;
        frames += 1;
        duration += seconds;
        if frames > 32000 || duration > max_seconds {
            return None;
        }
    }
    (cursor == bytes.len()
        && frames >= 2
        && library::sniff(bytes).is_ok_and(|(_, ext)| ext == "mp3"))
    .then_some(duration)
}
fn decode(r: Route, mime: &str, bytes: &[u8]) -> Result<Vec<u8>, String> {
    let data = if r == Route::Google {
        if mime != "application/json" {
            return Err("audio_invalid_format".into());
        }
        let body: Value = serde_json::from_slice(bytes).map_err(|_| "audio_invalid_format")?;
        if body.get("status").is_some_and(|v| v != "completed") {
            return Err("audio_provider_failed".into());
        }
        let mut blocks = body["steps"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|s| s["type"] == "model_output")
            .flat_map(|s| s["content"].as_array().into_iter().flatten())
            .filter(|c| c["type"] == "audio");
        let b = blocks.next().ok_or("audio_provider_empty")?;
        if blocks.next().is_some() {
            return Err("audio_invalid_format".into());
        }
        if b.get("mime_type").is_some_and(|v| v != "audio/mpeg") {
            return Err("audio_invalid_format".into());
        }
        STANDARD
            .decode(b["data"].as_str().ok_or("audio_provider_empty")?)
            .map_err(|_| "audio_invalid_format")?
    } else {
        if mime != "audio/mpeg" && mime != "audio/mp3" {
            return Err("audio_invalid_format".into());
        }
        bytes.to_vec()
    };
    if data.len() > library::MAX_BYTES
        || !valid_mp3(
            &data,
            match r {
                Route::ElevenSound => 32.,
                Route::ElevenMusic => 130.,
                Route::Google => 360.,
            },
        )
    {
        return Err("audio_invalid_format".into());
    }
    Ok(data)
}
async fn transport(
    client: &reqwest::Client,
    url: &str,
    key: &str,
    r: Route,
    payload: Value,
    stop: &Notify,
) -> Result<Vec<u8>, String> {
    let mut req = client.post(url).json(&payload);
    req = if r == Route::Google {
        req.header("x-goog-api-key", key)
            .header("Api-Revision", "2026-05-20")
    } else {
        req.header("xi-api-key", key).header("Accept", "audio/mpeg")
    };
    let mut resp = tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),v=req.send()=>v.map_err(|_|"audio_provider_failed")?};
    if resp.status() != reqwest::StatusCode::OK {
        return Err(format!("Audio provider HTTP {}", resp.status().as_u16()));
    }
    let mime = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let max = if r == Route::Google {
        library::MAX_BYTES * 4 / 3 + 1024 * 1024
    } else {
        library::MAX_BYTES
    };
    let mut bytes = Vec::new();
    if resp.content_length().is_some_and(|n| n > max as u64) {
        return Err("audio_size".into());
    }
    while let Some(chunk) = tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),v=resp.chunk()=>v.map_err(|_|"audio_provider_failed")?}
    {
        if bytes.len().saturating_add(chunk.len()) > max {
            return Err("audio_size".into());
        }
        bytes.extend_from_slice(&chunk)
    }
    decode(r, &mime, &bytes)
}
pub async fn generate(
    app: &tauri::AppHandle,
    request: &AudioRequest,
    stop: &Notify,
) -> Result<Vec<u8>, String> {
    let (r, provider, id, base) = route(&request.model).ok_or("audio_protocol_unsupported")?;
    let key = crate::storage::audio_provider_credential(app, provider, base, id)?;
    if key.trim().is_empty() {
        return Err("audio_provider_credential".into());
    }
    let (url, payload) = contract(r, id, request)?;
    // Debug verification only: a loopback fixture may replace transport, never credentials.
    // The verification profile marker is enforced by storage::setup. Release builds omit this block.
    #[cfg(debug_assertions)]
    let fixture_url = if crate::verification_mode() && key == "cosmocode-synthetic-audio-fixture" {
        std::env::var("COSMOCODE_VERIFY_AUDIO_API_PORT")
            .ok()
            .and_then(|p| p.parse::<u16>().ok())
            .filter(|p| *p > 1024)
            .map(|p| {
                format!(
                    "http://127.0.0.1:{p}/{}",
                    if r == Route::Google {
                        "interactions"
                    } else if r == Route::ElevenMusic {
                        "music"
                    } else {
                        "sound-generation"
                    }
                )
            })
    } else {
        None
    };
    #[cfg(debug_assertions)]
    let url = if crate::verification_mode() {
        fixture_url.as_deref().ok_or("audio_provider_credential")?
    } else {
        url
    };
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|_| "audio_provider_failed")?;
    let _ = app.emit(
        "audio-generation-progress",
        json!({"requestId":request.request_id,"jobToken":request.job_token,"stage":"generating"}),
    );
    transport(&client, url, &key, r, payload, stop).await
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };
    fn req(model: &str) -> AudioRequest {
        AudioRequest {
            job_token: None,
            batch_count: None,
            request_id: "test".into(),
            chat_id: "chat".into(),
            model: model.into(),
            prompt: "Original quiet sound".into(),
            output_format: Some("mp3".into()),
            duration: None,
            lyrics: None,
        }
    }
    fn sample() -> Vec<u8> {
        let mut bytes = vec![0u8; 417 * 2];
        for p in [0, 417] {
            bytes[p..p + 4].copy_from_slice(&[0xff, 0xfb, 0x90, 0x00]);
        }
        bytes
    }
    fn serve(status: &str, mime: &str, body: Vec<u8>) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/fixture", listener.local_addr().unwrap());
        let status = status.to_owned();
        let mime = mime.to_owned();
        let h = thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut data = Vec::new();
            let mut buf = [0u8; 4096];
            loop {
                let n = s.read(&mut buf).unwrap();
                data.extend_from_slice(&buf[..n]);
                if let Some(p) = data.windows(4).position(|b| b == b"\r\n\r\n") {
                    let header = String::from_utf8_lossy(&data[..p]);
                    let length = header
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .and_then(|v| v.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if data.len() >= p + 4 + length {
                        break;
                    }
                }
                if n == 0 {
                    break;
                }
            }
            write!(s,"HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len()).unwrap();
            s.write_all(&body).unwrap();
            String::from_utf8_lossy(&data).into_owned()
        });
        (url, h)
    }
    #[test]
    fn mp3_length_and_truncation_are_validated() {
        let bytes = sample();
        assert!(valid_mp3(&bytes, 1.));
        assert!(!valid_mp3(&bytes, 0.01));
        assert!(!valid_mp3(&bytes[..bytes.len() - 1], 1.));
        let mut corrupt = bytes;
        corrupt.push(0);
        assert!(!valid_mp3(&corrupt, 1.));
    }
    #[test]
    fn explicit_contracts() {
        assert!(route("api:openai:tts-1").is_none());
        assert!(route("api:custom:lyria-4").is_none());
        assert!(route("api:google:lyria-realtime-exp").is_none());
        let (u, p) = contract(
            Route::ElevenMusic,
            "music_v2",
            &req("api:elevenlabs:music_v2"),
        )
        .unwrap();
        assert!(u.ends_with("/music?output_format=mp3_44100_128"));
        assert_eq!(p["music_length_ms"], 30000);
        let (u, p) = contract(
            Route::ElevenSound,
            "eleven_text_to_sound_v2",
            &req("api:elevenlabs:eleven_text_to_sound_v2"),
        )
        .unwrap();
        assert!(u.contains("/sound-generation?"));
        assert_eq!(p["duration_seconds"], 8.);
        let (u, p) = contract(Route::Google, "lyria-4", &req("api:google:lyria-4")).unwrap();
        assert!(u.ends_with("/interactions"));
        assert_eq!(p["store"], false);
    }
    #[tokio::test]
    async fn native_binary_and_base64_mock_http() {
        let bytes = sample();
        let c = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        for route in [Route::ElevenMusic, Route::ElevenSound, Route::Google] {
            let mime = if route == Route::Google {
                "application/json"
            } else {
                "audio/mpeg"
            };
            let body = if route == Route::Google {
                serde_json::to_vec(&json!({"status":"completed","steps":[{"type":"model_output","content":[{"type":"text","text":"fixture"},{"type":"audio","mime_type":"audio/mpeg","data":STANDARD.encode(&bytes)}]}]})).unwrap()
            } else {
                bytes.clone()
            };
            let (url, h) = serve("200 OK", mime, body);
            assert_eq!(
                transport(
                    &c,
                    &url,
                    "synthetic-key",
                    route,
                    json!({"prompt":"fixture"}),
                    &Notify::new()
                )
                .await
                .unwrap(),
                bytes
            );
            let sent = h.join().unwrap().to_lowercase();
            assert!(sent.contains(if route == Route::Google {
                "x-goog-api-key: synthetic-key"
            } else {
                "xi-api-key: synthetic-key"
            }));
            assert!(!sent.contains("authorization:"));
        }
    }
    #[tokio::test]
    async fn native_rejects_missing_invalid_job_url_and_errors() {
        let c = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        for (status, mime, body) in [
            ("200 OK", "audio/mpeg", b"ID3garbage".to_vec()),
            (
                "200 OK",
                "application/json",
                b"{\"audio_url\":\"http://127.0.0.1/private\"}".to_vec(),
            ),
            (
                "202 Accepted",
                "application/json",
                b"{\"id\":\"job\"}".to_vec(),
            ),
            (
                "401 Unauthorized",
                "application/json",
                b"{\"error\":\"synthetic-key\"}".to_vec(),
            ),
            ("200 OK", "application/octet-stream", sample()),
        ] {
            let (url, h) = serve(status, mime, body);
            let err = transport(
                &c,
                &url,
                "synthetic-key",
                Route::ElevenMusic,
                json!({}),
                &Notify::new(),
            )
            .await
            .unwrap_err();
            assert!(!err.contains("synthetic-key"));
            h.join().unwrap();
        }
        let stop = Notify::new();
        stop.notify_one();
        assert_eq!(
            transport(
                &c,
                "http://127.0.0.1:1",
                "synthetic-key",
                Route::Google,
                json!({}),
                &stop
            )
            .await
            .unwrap_err(),
            "audio_cancelled"
        );
    }
}
