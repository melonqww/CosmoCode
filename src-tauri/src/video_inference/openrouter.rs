use super::*;
use reqwest::Url;
pub(crate) const BASE: &str = "https://openrouter.ai/api/v1";
const PREFIX: &str = "api:openrouter:";
#[derive(Clone, Debug)]
pub(crate) struct Model {
    pub id: String,
    pub text: bool,
    pub image: bool,
    durations: Vec<u32>,
    resolutions: Vec<String>,
    aspects: Vec<String>,
    tasks: bool,
    audio: bool,
    seed: bool,
    qualities: Vec<String>,
}
fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect()
}
fn slug(id: &str) -> bool {
    id.len() <= 160
        && id.split('/').count() == 2
        && id.split('/').all(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
        })
}
fn parse_models(body: &Value) -> Vec<Model> {
    body["data"]
        .as_array()
        .into_iter()
        .flatten()
        .take(300)
        .filter_map(|m| {
            let id = m["id"].as_str()?;
            let input = |kind: &str| {
                m["input_modalities"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|x| x["type"] == kind))
            };
            let output = m["output_modalities"]
                .as_array()?
                .iter()
                .find(|v| v["type"] == "video")?;
            let required = strings(&m["required_input_modalities"]);
            let tasks = strings(&m["supported_tasks"]);
            let image = input("image")
                && strings(&m["supported_frame_images"])
                    .iter()
                    .any(|v| v == "first_frame");
            if !slug(id)
                || !input("text")
                || required.iter().any(|v| v != "text" && v != "image")
                || (!tasks.is_empty() && !tasks.iter().any(|v| v == "generate"))
                || (required.iter().any(|v| v == "image") && !image)
            {
                return None;
            }
            let durations: Vec<_> = m["supported_durations"]
                .as_array()?
                .iter()
                .filter_map(|v| v.as_u64())
                .filter(|v| (1..=30).contains(v))
                .map(|v| v as u32)
                .collect();
            let resolutions: Vec<_> = strings(&m["supported_resolutions"])
                .into_iter()
                .filter(|s| {
                    matches!(
                        s.as_str(),
                        "360p" | "480p" | "540p" | "576p" | "720p" | "768p" | "1080p"
                    )
                })
                .collect();
            let aspects: Vec<_> = strings(&m["supported_aspect_ratios"])
                .into_iter()
                .filter(|s| {
                    s.len() <= 8
                        && s.split_once(':').is_some_and(|(a, b)| {
                            a.parse::<u32>().is_ok_and(|n| n > 0)
                                && b.parse::<u32>().is_ok_and(|n| n > 0)
                        })
                })
                .collect();
            if durations.is_empty() || resolutions.is_empty() || aspects.is_empty() {
                return None;
            }
            Some(Model {
                id: id.into(),
                text: !required.iter().any(|v| v == "image"),
                image,
                durations,
                resolutions,
                aspects,
                tasks: !tasks.is_empty(),
                audio: output["supported_parameters"]["generate_audio"]["type"] == "boolean",
                seed: m["seed"] == true,
                qualities: strings(&m["supported_qualities"])
                    .into_iter()
                    .filter(|v| {
                        matches!(
                            v.as_str(),
                            "low" | "medium" | "high" | "standard" | "draft" | "hd"
                        )
                    })
                    .take(10)
                    .collect(),
            })
        })
        .collect()
}
type CatalogCache = Option<(std::time::Instant, Vec<Model>)>;
static CACHE: LazyLock<tokio::sync::Mutex<CatalogCache>> =
    LazyLock::new(|| tokio::sync::Mutex::new(None));
fn client(timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
        .map_err(|_| "video_network".into())
}
async fn read_bounded(mut res: reqwest::Response, limit: usize) -> Result<Vec<u8>, String> {
    if !res.status().is_success() {
        return Err(format!("video_provider_http_{}", res.status().as_u16()));
    }
    if res.content_length().is_some_and(|n| n > limit as u64) {
        return Err("video_size".into());
    }
    let mut out = Vec::new();
    while let Some(b) = res.chunk().await.map_err(|_| "video_network")? {
        if b.len() > limit.saturating_sub(out.len()) {
            return Err("video_size".into());
        }
        out.extend_from_slice(&b)
    }
    Ok(out)
}
async fn json_response(res: reqwest::Response) -> Result<Value, String> {
    serde_json::from_slice(&read_bounded(res, 2 * 1024 * 1024).await?)
        .map_err(|_| "video_invalid_response".into())
}
pub(crate) async fn models() -> Result<Vec<Model>, String> {
    let mut guard = CACHE.lock().await;
    if let Some((at, models)) = &*guard {
        if at.elapsed() < Duration::from_secs(600) {
            return Ok(models.clone());
        }
    }
    let res = client(Duration::from_secs(15))?
        .get(format!("{BASE}/videos/models"))
        .send()
        .await
        .map_err(|_| "video_network")?;
    let data = json_response(res).await?;
    let result = parse_models(&data);
    if result.is_empty() {
        return Err("video_model_catalog_unavailable".into());
    }
    *guard = Some((std::time::Instant::now(), result.clone()));
    Ok(result)
}
async fn find(id: &str) -> Result<Model, String> {
    models()
        .await?
        .into_iter()
        .find(|m| m.id == id)
        .ok_or("video_model_unknown".into())
}
pub(crate) async fn capabilities(app: &tauri::AppHandle, model: &str) -> Value {
    let Some(id) = model.strip_prefix(PREFIX) else {
        return json!({"generator":false});
    };
    let Ok(m) = find(id).await else {
        return json!({"generator":false});
    };
    let ready = crate::storage::audio_provider_credential(app, "openrouter", BASE, id)
        .is_ok_and(|k| !k.trim().is_empty());
    json!({"generator":ready,"route":true,"timingIdentity":model,"local":false,"provider":"openrouter","remoteCancel":false,"text":m.text,"image":m.image,"resolutions":m.resolutions,"aspects":m.aspects,"durations":m.durations,"formats":["mp4"],"maxCount":1,"seedSupported":m.seed,"qualities":m.qualities})
}
fn body(m: &Model, r: &Request) -> Result<Value, String> {
    if !r.approved_cloud
        || !m.durations.contains(&r.duration.ok_or("video_settings")?)
        || !m.resolutions.contains(&r.resolution)
        || !m.aspects.contains(&r.aspect)
        || r.frames.is_some()
        || r.fps.is_some()
        || r.steps.is_some()
        || r.guidance.is_some()
        || r.threads.is_some()
        || r.seed
            .is_some_and(|seed| !m.seed || !(0..=i32::MAX as i64).contains(&seed))
        || r.quality
            .as_ref()
            .is_some_and(|quality| !m.qualities.contains(quality))
    {
        return Err("video_settings_or_approval".into());
    }
    let mut out = json!({"model":m.id,"prompt":r.prompt,"duration":r.duration,"resolution":r.resolution,"aspect_ratio":r.aspect});
    if let Some(seed) = r.seed {
        out["seed"] = json!(seed)
    }
    if let Some(quality) = &r.quality {
        out["quality"] = json!(quality)
    }
    if m.tasks {
        out["task"] = json!("generate")
    }
    if m.audio {
        out["generate_audio"] = json!(false)
    }
    if let Some(value) = &r.reference_image {
        if !m.image {
            return Err("video_image".into());
        }
        image_input(value)?;
        out["frame_images"] =
            json!([{"type":"image_url","image_url":{"url":value},"frame_type":"first_frame"}]);
    } else if !m.text {
        return Err("video_image_required".into());
    }
    Ok(out)
}
fn job_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}
fn checked_url(base: &str, value: &str, id: &str, content: bool) -> Result<Url, String> {
    if !job_id(id) {
        return Err("video_provider_job".into());
    }
    let base = Url::parse(base).map_err(|_| "video_provider_url")?;
    let url = Url::parse(value).map_err(|_| "video_provider_url")?;
    let path = format!(
        "{}/videos/{id}{}",
        base.path(),
        if content { "/content" } else { "" }
    );
    if url.scheme() != base.scheme()
        || url.host_str() != base.host_str()
        || url.port_or_known_default() != base.port_or_known_default()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.path() != path
        || if content {
            !matches!(url.query(), None | Some("index=0"))
        } else {
            url.query().is_some()
        }
    {
        return Err("video_provider_url".into());
    }
    Ok(url)
}
// The exchange is dependency-injected for real socket tests: endpoint, timeouts, cancellation and journal are independent.
#[allow(clippy::too_many_arguments)]
async fn exchange(
    client: &reqwest::Client,
    base: &str,
    key: &str,
    request_id: &str,
    body: Value,
    stop: &Notify,
    poll: Duration,
    timeout: Duration,
    mut progress: impl FnMut(Option<f64>),
    mut journal: Option<(&Path, &mut journal::Job)>,
) -> Result<(Vec<u8>, Option<f64>), String> {
    let run = async {
        let prior = journal.as_ref().and_then(|(_, j)| j.receipt.clone());
        let mut job = if let Some((id, url)) = prior {
            let url = checked_url(base, &url, &id, false)?;
            json_response(
                client
                    .get(url)
                    .bearer_auth(key)
                    .send()
                    .await
                    .map_err(|_| "video_network")?,
            )
            .await?
        } else {
            let res = client
                .post(format!("{base}/videos"))
                .bearer_auth(key)
                .header("Idempotency-Key", request_id)
                .json(&body)
                .send()
                .await
                .map_err(|_| "video_network")?;
            json_response(res).await?
        };
        let id = job["id"]
            .as_str()
            .filter(|id| job_id(id))
            .ok_or("video_provider_job")?
            .to_owned();
        let polling = if let Some((root, j)) = journal.as_mut() {
            if let Some((old, url)) = &j.receipt {
                if old != &id {
                    return Err("video_provider_job".into());
                }
                checked_url(base, url, &id, false)?
            } else {
                let url = checked_url(
                    base,
                    job["polling_url"].as_str().ok_or("video_provider_url")?,
                    &id,
                    false,
                )?;
                j.accepted(root, id.clone(), url.to_string())?;
                url
            }
        } else {
            checked_url(
                base,
                job["polling_url"].as_str().ok_or("video_provider_url")?,
                &id,
                false,
            )?
        };
        loop {
            if job["id"].as_str() != Some(&id) {
                return Err("video_provider_job".into());
            }
            match job["status"].as_str() {
                Some("completed") => {
                    let urls = job["unsigned_urls"]
                        .as_array()
                        .filter(|a| a.len() == 1)
                        .ok_or("video_provider_url")?;
                    let url = checked_url(
                        base,
                        urls[0].as_str().ok_or("video_provider_url")?,
                        &id,
                        true,
                    )?;
                    let res = client
                        .get(url)
                        .bearer_auth(key)
                        .send()
                        .await
                        .map_err(|_| "video_network")?;
                    let mime = res
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|h| h.to_str().ok())
                        .unwrap_or("")
                        .split(';')
                        .next()
                        .unwrap_or("")
                        .trim();
                    if mime != "video/mp4" {
                        return Err("video_provider_mime".into());
                    }
                    let bytes = read_bounded(res, media::MAX_BYTES).await?;
                    if media::validate(&bytes)?.0 != "video/mp4" {
                        return Err("video_provider_mime".into());
                    }
                    let cost = job["usage"]["cost"]
                        .as_f64()
                        .filter(|v| v.is_finite() && *v >= 0.);
                    return Ok((bytes, cost));
                }
                Some("pending" | "in_progress") => {}
                Some("failed" | "cancelled" | "canceled" | "expired") => {
                    if let Some((root, j)) = journal.as_mut() {
                        j.mark(root, "failed")?;
                    }
                    return Err("video_provider_failed".into());
                }
                _ => return Err("video_invalid_response".into()),
            }
            progress(
                job["progress"]
                    .as_f64()
                    .filter(|v| v.is_finite() && (0. ..=100.).contains(v))
                    .map(|v| v.min(99.)),
            );
            tokio::time::sleep(poll).await;
            job = json_response(
                client
                    .get(polling.clone())
                    .bearer_auth(key)
                    .send()
                    .await
                    .map_err(|_| "video_network")?,
            )
            .await?;
        }
    };
    tokio::select! {biased;_=stop.notified()=>Err("video_provider_may_continue".into()),r=tokio::time::timeout(timeout,run)=>r.unwrap_or_else(|_|Err("video_provider_may_continue".into()))}
}
pub(crate) async fn generate(
    app: &tauri::AppHandle,
    r: &Request,
    stop: &Notify,
) -> Result<(Vec<u8>, Option<f64>), String> {
    if !r.approved_cloud {
        return Err("video_approval_required".into());
    }
    let id = r.model.strip_prefix(PREFIX).ok_or("video_model_unknown")?;
    let m = find(id).await?;
    let body = body(&m, r)?;
    let key = crate::storage::audio_provider_credential(app, "openrouter", BASE, id)?;
    let root = crate::storage::root(app)?;
    let mut j = journal::Job::create(&root, r, &key, body.clone())?;
    exchange(
        &client(Duration::from_secs(90))?,
        BASE,
        &key,
        &r.request_id,
        body,
        stop,
        Duration::from_secs(10),
        Duration::from_secs(900),
        |p| event(app, &r.request_id, "provider", p),
        Some((&root, &mut j)),
    )
    .await
}

pub(crate) async fn resume(
    app: &tauri::AppHandle,
    root: &Path,
    j: &mut journal::Job,
    stop: &Notify,
) -> Result<(Vec<u8>, Option<f64>), String> {
    let model = j.model.strip_prefix(PREFIX).ok_or("video_model_unknown")?;
    let key = crate::storage::audio_provider_credential(app, "openrouter", BASE, model)?;
    j.authorize(&key)?;
    let body = if j.receipt.is_none() {
        j.retry_body(&key)?
    } else {
        Value::Null
    };
    let id = j.id.clone();
    exchange(
        &client(Duration::from_secs(90))?,
        BASE,
        &key,
        &id,
        body,
        stop,
        Duration::from_secs(10),
        Duration::from_secs(900),
        |p| event(app, &id, "provider", p),
        Some((root, j)),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    fn fixture_model() -> Value {
        json!({"id":"example/video","input_modalities":[{"type":"text"},{"type":"image"}],"output_modalities":[{"type":"video","supported_parameters":{"generate_audio":{"type":"boolean"}}}],"required_input_modalities":["text"],"supported_tasks":["generate","edit"],"supported_frame_images":["first_frame"],"supported_durations":[-1,3,5,60],"supported_resolutions":["720p","4K"],"supported_aspect_ratios":["16:9"]})
    }
    #[test]
    fn provider_video_tuning_requires_explicit_metadata() {
        let mut source = fixture_model();
        source["seed"] = json!(true);
        source["supported_qualities"] = json!(["low", "high", "unknown"]);
        let m = parse_models(&json!({"data":[source.clone()]}))
            .pop()
            .unwrap();
        let (root, mut r) =
            journal::tests::fixture("or-video-tuning", "api:openrouter:example/video");
        r.seed = Some(45);
        r.quality = Some("high".into());
        let accepted = body(&m, &r).unwrap();
        assert_eq!(accepted["seed"], 45);
        assert_eq!(accepted["quality"], "high");
        r.steps = Some(20);
        assert!(body(&m, &r).is_err());
        r.steps = None;
        r.seed = Some(-1);
        assert!(body(&m, &r).is_err());
        r.seed = Some(45);
        source["seed"] = Value::Null;
        let unknown = parse_models(&json!({"data":[source]})).pop().unwrap();
        assert!(body(&unknown, &r).is_err());
        r.seed = None;
        r.quality = Some("unknown".into());
        assert!(body(&unknown, &r).is_err());
        r.quality = None;
        assert!(body(&unknown, &r).unwrap().get("seed").is_none());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn capability_filter_and_urls() {
        let good = fixture_model();
        let mut bad = good.clone();
        bad["required_input_modalities"] = json!(["video"]);
        let mut edit = good.clone();
        edit["supported_tasks"] = json!(["edit"]);
        let rows = parse_models(&json!({"data":[good,bad,edit]}));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].durations, vec![3, 5]);
        assert_eq!(rows[0].resolutions, vec!["720p"]);
        assert!(rows[0].image);
        let id = "abc123";
        let base = BASE;
        assert!(checked_url(
            base,
            &format!("{base}/videos/{id}/content?index=0"),
            id,
            true
        )
        .is_ok());
        for url in [
            "https://example.org/api/v1/videos/abc123",
            "https://openrouter.ai.evil.test/api/v1/videos/abc123",
            "https://secret@openrouter.ai/api/v1/videos/abc123",
            "https://openrouter.ai:789/api/v1/videos/abc123",
            "https://openrouter.ai/api/v1/videos/abc123?token=1",
            "https://openrouter.ai/api/v1/videos/abc124",
        ] {
            assert!(checked_url(base, url, id, false).is_err());
        }
    }
    fn atom(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = ((data.len() + 8) as u32).to_be_bytes().to_vec();
        out.extend(kind);
        out.extend(data);
        out
    }
    fn clip() -> Vec<u8> {
        let h = atom(b"hdlr", &[0, 0, 0, 0, 0, 0, 0, 0, b'v', b'i', b'd', b'e']);
        let mut b = atom(b"ftyp", b"isom0000");
        b.extend(atom(b"moov", &atom(b"trak", &atom(b"mdia", &h))));
        b.extend(atom(b"mdat", b"some samples"));
        b
    }

    #[tokio::test]
    async fn crash_lost_receipt_replays_identical_then_get_only() {
        let (root, r) = journal::tests::fixture("crash-fixture", "api:openrouter:test/video");
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/api/v1", listener.local_addr().unwrap());
        let endpoint = base.clone();
        let body = json!({"model":"test/video","prompt":"silent abstract sphere","duration":3});
        let expect = body.clone();
        let server = std::thread::spawn(move || {
            for i in 0..4 {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut raw = Vec::new();
                let mut buf = [0u8; 4096];
                loop {
                    let n = socket.read(&mut buf).unwrap();
                    if n == 0 {
                        break;
                    }
                    raw.extend_from_slice(&buf[..n]);
                    if let Some(end) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        let header = String::from_utf8_lossy(&raw[..end]);
                        let len = header
                            .lines()
                            .find_map(|l| {
                                l.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|n| n.trim().parse::<usize>().unwrap())
                            })
                            .unwrap_or(0);
                        if raw.len() >= end + 4 + len {
                            break;
                        }
                    }
                }
                let req = String::from_utf8_lossy(&raw);
                if i <= 1 {
                    assert!(req.starts_with("POST /api/v1/videos "));
                    assert!(req
                        .to_ascii_lowercase()
                        .contains("idempotency-key: crash-fixture"));
                    let b = req.split_once("\r\n\r\n").unwrap().1;
                    assert_eq!(serde_json::from_str::<Value>(b).unwrap(), expect);
                }
                if i == 0 {
                    continue;
                } // accepted upstream but socket vanished before receipt
                if i == 2 {
                    assert!(req.starts_with("GET /api/v1/videos/job1 "));
                }
                if i == 3 {
                    assert!(req.starts_with("GET /api/v1/videos/job1/content?index=0 "));
                }
                let (mime,out)=match i{
                    1=>("application/json",json!({"id":"job1","polling_url":format!("{endpoint}/videos/job1"),"status":"pending","progress":10}).to_string().into_bytes()),
                    2=>("application/json",json!({"id":"job1","status":"completed","unsigned_urls":[format!("{endpoint}/videos/job1/content?index=0")],"usage":{"cost":0.25}}).to_string().into_bytes()),
                    _=>("video/mp4",clip())
                };
                write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",out.len()).unwrap();
                socket.write_all(&out).unwrap();
            }
        });
        let mut j = journal::Job::create(&root, &r, "fake-key", body.clone()).unwrap();
        let c = client(Duration::from_secs(2)).unwrap();
        assert!(exchange(
            &c,
            &base,
            "fake-key",
            &r.request_id,
            body,
            &Notify::new(),
            Duration::from_millis(1),
            Duration::from_secs(3),
            |_| {},
            Some((&root, &mut j))
        )
        .await
        .is_err());
        drop(j);
        let mut j = journal::Job::load(&root, &r.request_id).unwrap();
        let retry = j.retry_body("fake-key").unwrap();
        let stop = Notify::new();
        let result = exchange(
            &c,
            &base,
            "fake-key",
            &r.request_id,
            retry,
            &stop,
            Duration::from_millis(1),
            Duration::from_secs(3),
            |_| stop.notify_one(),
            Some((&root, &mut j)),
        )
        .await;
        assert!(result.is_err());
        drop(j);
        let mut j = journal::Job::load(&root, &r.request_id).unwrap();
        assert_eq!(j.receipt.as_ref().unwrap().0, "job1");
        let (_, cost) = exchange(
            &c,
            &base,
            "fake-key",
            &r.request_id,
            Value::Null,
            &Notify::new(),
            Duration::from_millis(1),
            Duration::from_secs(3),
            |_| {},
            Some((&root, &mut j)),
        )
        .await
        .unwrap();
        assert_eq!(cost, Some(0.25));
        server.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn native_submit_poll_binary_cost_and_cancel() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/api/v1", listener.local_addr().unwrap());
        let endpoint = base.clone();
        let bytes = clip();
        let expect = bytes.clone();
        let server = std::thread::spawn(move || {
            for idx in 0..3 {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut raw = [0; 8192];
                let n = socket.read(&mut raw).unwrap();
                let request = String::from_utf8_lossy(&raw[..n]).to_lowercase();
                assert!(request.contains("authorization: bearer fake-test-only"));
                let (status, mime, out) = match idx {
                    0 => {
                        assert!(request.starts_with("post /api/v1/videos "));
                        assert!(request.contains("idempotency-key: fixture"));
                        ("202 Accepted","application/json",json!({"id":"abc123","polling_url":format!("{endpoint}/videos/abc123"),"status":"pending","progress":12}).to_string().into_bytes())
                    }
                    1 => {
                        assert!(request.starts_with("get /api/v1/videos/abc123 "));
                        ("200 OK","application/json",json!({"id":"abc123","status":"completed","unsigned_urls":[format!("{endpoint}/videos/abc123/content?index=0")],"usage":{"cost":0.25}}).to_string().into_bytes())
                    }
                    _ => {
                        assert!(request.starts_with("get /api/v1/videos/abc123/content?index=0 "));
                        ("200 OK", "video/mp4", bytes.clone())
                    }
                };
                write!(socket,"HTTP/1.1 {status}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",out.len()).unwrap();
                socket.write_all(&out).unwrap();
            }
        });
        let mut progress = vec![];
        let c = client(Duration::from_secs(2)).unwrap();
        let (result, cost) = exchange(
            &c,
            &base,
            "fake-test-only",
            "fixture",
            json!({"model":"example/video"}),
            &Notify::new(),
            Duration::from_millis(1),
            Duration::from_secs(3),
            |p| progress.push(p),
            None,
        )
        .await
        .unwrap();
        server.join().unwrap();
        assert_eq!(result, expect);
        assert_eq!(cost, Some(0.25));
        assert_eq!(progress, vec![Some(12.)]);
        let stop = Notify::new();
        stop.notify_one();
        assert_eq!(
            exchange(
                &c,
                &base,
                "fake-test-only",
                "fixture",
                json!({}),
                &stop,
                Duration::from_millis(1),
                Duration::from_secs(1),
                |_| {},
                None,
            )
            .await
            .unwrap_err(),
            "video_provider_may_continue"
        );
    }
}
