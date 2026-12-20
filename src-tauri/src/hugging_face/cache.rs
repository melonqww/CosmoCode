//! Bounded metadata fetching, trusted-origin pagination and stale-cache fallback.
use super::{allowed_url, now, Cached};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{sync::OnceLock, time::Duration};

pub(super) fn next_link(header: &str) -> Option<String> {
    header
        .split(',')
        .find(|link| link.contains("rel=\"next\""))
        .and_then(|part| {
            part.split_once('<')?
                .1
                .split_once('>')
                .map(|(url, _)| url.to_string())
        })
        .filter(|url| allowed_url(url))
}
pub(super) async fn fetch(root: &std::path::Path, url: &str) -> Result<(Cached, bool), String> {
    if !allowed_url(url) {
        return Err("hf_invalid_cursor".into());
    }
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    let client = CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(25))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("CosmoCode/0.1 HuggingFaceCatalog")
            .build()
            .expect("HTTP client")
    });
    let folder = root.join("hf-catalog-v1");
    let file = folder.join(format!("{:x}.json", Sha256::digest(url.as_bytes())));
    let cached = std::fs::metadata(&file)
        .ok()
        .filter(|m| m.len() < 8_000_000)
        .and_then(|_| std::fs::read(&file).ok())
        .and_then(|bytes| serde_json::from_slice::<Cached>(&bytes).ok());
    if let Some(ref saved) = cached {
        if now().saturating_sub(saved.at) < 600 {
            return Ok((saved.clone(), false));
        }
    }
    let request = async {
        let mut response = client.get(url).send().await.map_err(|_| "hf_network")?;
        if response.status().as_u16() == 429 {
            return Err("hf_rate_limit");
        }
        if !response.status().is_success() {
            return Err(
                if response.status().as_u16() == 401 || response.status().as_u16() == 403 {
                    "hf_access"
                } else {
                    "hf_response"
                },
            );
        }
        let next = response
            .headers()
            .get("link")
            .and_then(|v| v.to_str().ok())
            .and_then(next_link);
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "hf_network")? {
            if bytes.len() + chunk.len() > 8_000_000 {
                return Err("hf_response");
            };
            bytes.extend_from_slice(&chunk);
        }
        let mut data: Value = serde_json::from_slice(&bytes).map_err(|_| "hf_response")?;
        // Templates are repository data, not executable instructions for the app. Do not cache them.
        if let Some(rows) = data.as_array_mut() {
            for row in rows {
                if let Some(gguf) = row["gguf"].as_object_mut() {
                    gguf.retain(|key, _| key == "total" || key == "architecture");
                }
            }
        } else if let Some(gguf) = data["gguf"].as_object_mut() {
            gguf.retain(|key, _| key == "total" || key == "architecture");
        }
        Ok(Cached {
            at: now(),
            data,
            next,
        })
    }
    .await;
    match request {
        Ok(saved) => {
            let _ = std::fs::create_dir_all(&folder);
            // Bound generated cache files; no profile data is stored in this directory.
            if let Ok(entries) = std::fs::read_dir(&folder) {
                let mut entries: Vec<_> = entries
                    .flatten()
                    .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
                    .collect();
                entries.sort_by_key(|entry| entry.metadata().and_then(|m| m.modified()).ok());
                let excess = entries.len().saturating_sub(63);
                for entry in entries.into_iter().take(excess) {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
            if let Ok(bytes) = serde_json::to_vec(&saved) {
                let _ = std::fs::write(file, bytes);
            }
            Ok((saved, false))
        }
        Err(error) => cached
            .map(|saved| (saved, true))
            .ok_or_else(|| error.to_string()),
    }
}
