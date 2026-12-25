//! Short-lived, authenticated pinned sd-server session. One request/seed per image.
//! No user model discovery, auto-download, browser, external URL or shared idle process.
use super::ImageSlotProgress;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use std::{
    ffi::OsString,
    path::Path,
    process::Stdio,
    time::{Duration, Instant},
};
use tauri::ipc::Channel;
use tokio::{
    process::{Child, Command},
    sync::Notify,
};

pub(super) struct ImageJob<'a> {
    pub prompt: &'a str,
    pub width: u32,
    pub height: u32,
    pub steps: u32,
    pub seed: i64,
    pub index: usize,
}

pub(super) struct Session {
    child: Child,
    base: String,
    key: String,
    #[cfg(windows)]
    _job: crate::tools::AdapterJob,
}
impl Session {
    pub(super) async fn start(
        executable: &Path,
        dir: &Path,
        args: &[OsString],
        cancel: &Notify,
    ) -> Result<Self, String> {
        let executable = executable
            .canonicalize()
            .map_err(|_| "SD_SESSION_MISSING")?;
        // Do not launch the earlier uncapped resident strategy. Confirm exact
        // bounded memory and phase-parameter support before accepting a job.
        let mut help = Command::new(&executable);
        help.arg("--help").kill_on_drop(true).stdin(Stdio::null());
        #[cfg(windows)]
        help.creation_flags(0x08000000);
        let output = tokio::select! {biased; _=cancel.notified()=>return Err("IMAGE_CANCELLED".into()), result=tokio::time::timeout(Duration::from_secs(8),help.output())=>result.map_err(|_|"SD_SESSION_CAPABILITY_TIMEOUT")?.map_err(|_|"SD_SESSION_CAPABILITY")?};
        let help = String::from_utf8_lossy(&output.stdout).to_string()
            + &String::from_utf8_lossy(&output.stderr);
        if !output.status.success() || !bounded_residency_supported(&help) {
            return Err("SD_SESSION_CAPABILITY".into());
        }
        let socket = std::net::TcpListener::bind("127.0.0.1:0").map_err(|_| "SD_SESSION_BIND")?;
        let port = socket.local_addr().map_err(|_| "SD_SESSION_BIND")?.port();
        let key = crate::llama_engine::secret()?;
        let key_path = dir.join("session.key");
        std::fs::write(&key_path, &key).map_err(|_| "SD_SESSION_KEY")?;
        let model_dir = dir.join("empty-models");
        let dgl_dir = dir.join("empty-dgl");
        let out_dir = dir.join("server-output");
        for path in [&model_dir, &dgl_dir, &out_dir] {
            std::fs::create_dir(path).map_err(|_| "SD_SESSION_DIRECTORY")?;
        }
        let mut command = Command::new(executable);
        command
            .args(args)
            .args([
                "--max-ram",
                "1",
                "--max-vram",
                "6",
                "--params-backend",
                "te=disk,vae=disk",
            ])
            .args([
                "--listen-ip",
                "127.0.0.1",
                "--listen-port",
                &port.to_string(),
                "--max-pending-jobs",
                "1",
                "--completed-ttl-seconds",
                "10",
                "--autodl",
                "off",
                "--no-media-view",
                "--api-key-file",
            ])
            .arg(&key_path)
            .arg("--model-dir")
            .arg(model_dir)
            .arg("--dgl-dir")
            .arg(dgl_dir)
            .arg("--output-dir")
            .arg(out_dir)
            .current_dir(dir)
            .env_remove("HF_TOKEN")
            .env_remove("HUGGING_FACE_HUB_TOKEN")
            .env_remove("HUGGINGFACE_TOKEN")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        drop(socket);
        let child = command.spawn().map_err(|_| "SD_SESSION_LAUNCH")?;
        #[cfg(windows)]
        let job = crate::tools::adapter_job(child.id().ok_or("SD_SESSION_PID")?)?;
        let mut session = Self {
            child,
            #[cfg(windows)]
            _job: job,
            base: format!("http://127.0.0.1:{port}"),
            key,
        };
        let ready = tokio::select! {biased; _=cancel.notified()=>Err("IMAGE_CANCELLED".into()),result=session.ready()=>result};
        if let Err(error) = ready {
            session.stop().await;
            return Err(error);
        }
        // Startup has consumed the secret file. Keep only the in-memory key.
        let _ = std::fs::remove_file(key_path);
        Ok(session)
    }
    async fn ready(&mut self) -> Result<(), String> {
        let client = crate::http::local_client()?;
        let url = format!("{}/sdcpp/v1/capabilities", self.base);
        let until = Instant::now() + Duration::from_secs(25);
        while Instant::now() < until {
            if self
                .child
                .try_wait()
                .map_err(|_| "SD_SESSION_PROCESS")?
                .is_some()
            {
                return Err("SD_SESSION_EXITED".into());
            }
            if let Ok(r) = client
                .get(&url)
                .timeout(Duration::from_secs(2))
                .send()
                .await
            {
                if r.status() != reqwest::StatusCode::UNAUTHORIZED {
                    return Err("SD_SESSION_AUTH_REQUIRED".into());
                }
                let auth = client
                    .get(&url)
                    .bearer_auth(&self.key)
                    .timeout(Duration::from_secs(3))
                    .send()
                    .await
                    .map_err(|_| "SD_SESSION_AUTH_FAILED")?;
                if !auth.status().is_success() {
                    return Err("SD_SESSION_AUTH_FAILED".into());
                }
                let _: Value = serde_json::from_slice(
                    &crate::image_network::read_bounded(auth, 1024 * 1024).await?,
                )
                .map_err(|_| "SD_SESSION_PROTOCOL")?;
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        Err("SD_SESSION_TIMEOUT".into())
    }
    async fn json(
        &mut self,
        method: reqwest::Method,
        path: &str,
        body: Option<Value>,
        limit: usize,
    ) -> Result<Value, String> {
        let client = crate::http::local_client()?;
        let mut request = client
            .request(method, format!("{}{}", self.base, path))
            .bearer_auth(&self.key)
            .timeout(Duration::from_secs(12));
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|_| "SD_SESSION_REQUEST")?;
        if !response.status().is_success() {
            return Err(format!("SD_SESSION_HTTP_{}", response.status().as_u16()));
        }
        serde_json::from_slice(&crate::image_network::read_bounded(response, limit).await?)
            .map_err(|_| "SD_SESSION_PROTOCOL".into())
    }
    pub(super) async fn generate(
        &mut self,
        job: ImageJob<'_>,
        on_event: &Channel<ImageSlotProgress>,
        cancel: &Notify,
    ) -> Result<Vec<u8>, String> {
        let result = tokio::select! {biased; _=cancel.notified()=>Err("IMAGE_CANCELLED".into()),result=self.generate_inner(job,on_event)=>result};
        if result.is_err() {
            self.stop().await;
        }
        result
    }
    async fn generate_inner(
        &mut self,
        job: ImageJob<'_>,
        on_event: &Channel<ImageSlotProgress>,
    ) -> Result<Vec<u8>, String> {
        let ImageJob {
            prompt,
            width,
            height,
            steps,
            seed,
            index,
        } = job;
        let request = json!({"prompt":prompt,"width":width,"height":height,"seed":seed,"batch_count":1,"sample_params":{"sample_steps":steps},"preview":"none","cache_mode":"disabled","output_format":"png"});
        let job = self
            .json(
                reqwest::Method::POST,
                "/sdcpp/v1/img_gen",
                Some(request),
                65536,
            )
            .await?;
        let id = job["id"]
            .as_str()
            .filter(|id| safe_job_id(id))
            .ok_or("SD_SESSION_JOB_ID")?;
        let path = format!("/sdcpp/v1/jobs/{id}");
        let until = Instant::now() + Duration::from_secs(1800);
        let mut last = -1.0;
        while Instant::now() < until {
            if self
                .child
                .try_wait()
                .map_err(|_| "SD_SESSION_PROCESS")?
                .is_some()
            {
                return Err("SD_SESSION_EXITED".into());
            }
            let status = self
                .json(
                    reqwest::Method::GET,
                    &path,
                    None,
                    crate::image_network::MAX_JSON,
                )
                .await?;
            if status["id"].as_str() != Some(id) || status["kind"] != "img_gen" {
                return Err("SD_SESSION_JOB_MISMATCH".into());
            }
            match status["status"].as_str() {
                Some("completed") => return completed_png(&status),
                Some("failed") => return Err("SD_SESSION_GENERATION_FAILED".into()),
                Some("cancelled") => return Err("IMAGE_CANCELLED".into()),
                Some("queued" | "generating") => {}
                _ => return Err("SD_SESSION_PROTOCOL".into()),
            }
            if let Some(percent) = sampling_progress(&status["progress"]).filter(|p| *p > last) {
                last = percent;
                let _ = on_event.send(ImageSlotProgress {
                    index,
                    status: "generating".into(),
                    percent: Some(percent),
                    preview_data_url: None,
                    image: None,
                    error: None,
                });
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
        Err("SD_SESSION_GENERATION_TIMEOUT".into())
    }
    pub(super) async fn stop(&mut self) {
        let _ = self.child.kill().await;
        let _ = tokio::time::timeout(Duration::from_secs(5), self.child.wait()).await;
    }
}
fn bounded_residency_supported(help: &str) -> bool {
    ["--max-ram", "--max-vram", "--params-backend"]
        .iter()
        .all(|flag| {
            help.lines().any(|line| {
                line.trim_start().starts_with(flag)
                    && line
                        .trim_start()
                        .strip_prefix(flag)
                        .is_some_and(|tail| tail.starts_with(char::is_whitespace))
            })
        })
}
fn safe_job_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
fn sampling_progress(progress: &Value) -> Option<f64> {
    if progress["stage"] != "sampling" || progress["unit"] != "steps" {
        return None;
    }
    let done = progress["completed"].as_u64()?;
    let total = progress["total"].as_u64()?;
    if total == 0 || done > total {
        return None;
    }
    Some((100.0 * done as f64 / total as f64).min(99.0))
}
fn completed_png(status: &Value) -> Result<Vec<u8>, String> {
    let result = &status["result"];
    if result["output_format"] != "png" {
        return Err("SD_SESSION_FORMAT".into());
    }
    let rows = result["images"]
        .as_array()
        .filter(|r| r.len() == 1)
        .ok_or("SD_SESSION_IMAGE_COUNT")?;
    let b64 = rows[0]["b64_json"]
        .as_str()
        .filter(|s| s.len() <= crate::image_network::MAX_IMAGE.div_ceil(3) * 4 + 4)
        .ok_or("SD_SESSION_IMAGE_SIZE")?;
    let bytes = STANDARD
        .decode(b64)
        .map_err(|_| "SD_SESSION_IMAGE_ENCODING")?;
    if bytes.len() > crate::image_network::MAX_IMAGE || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("SD_SESSION_IMAGE_FORMAT".into());
    }
    Ok(bytes)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resident_requires_all_actual_budget_flags() {
        assert!(bounded_residency_supported(
            "  --max-ram <GiB>\n  --max-vram <GiB>\n  --params-backend <string>"
        ));
        assert!(!bounded_residency_supported(
            "--max-ram <GiB>\n--max-vram <GiB>"
        ));
        assert!(!bounded_residency_supported(
            "--max-ram-fake <GiB>\n--max-vram <GiB>\n--params-backend <string>"
        ));
    }
    #[test]
    fn scoped_job_and_progress() {
        assert!(safe_job_id("job_123-a"));
        assert!(!safe_job_id("../other"));
        assert!(!safe_job_id("https://x"));
        assert_eq!(
            sampling_progress(&json!({"stage":"sampling","unit":"steps","completed":3,"total":4})),
            Some(75.0)
        );
        assert_eq!(
            sampling_progress(&json!({"stage":"sampling","unit":"steps","completed":4,"total":4})),
            Some(99.0)
        );
        assert_eq!(
            sampling_progress(&json!({"stage":"encoding","unit":"images","completed":1,"total":1})),
            None
        );
        assert!(completed_png(
            &json!({"result":{"output_format":"png","images":[{"b64_json":"aGVsbG8="}]}})
        )
        .is_err());
    }
}
