// Public catalogs are fetched without provider keys and without following redirects.
use super::cache::{
    db, load_cached, load_cached_openrouter, load_cached_openrouter_images, now, store,
};
use super::image_params::{parse_openrouter_image_models, OPENROUTER_IMAGE_MODELS_URL};
use super::modalities::parse_openrouter_public_modalities;
use super::{
    MODALITIES_INDEX, MODELS, OPENROUTER_FALLBACK, OPENROUTER_IMAGE_MODELS, OPENROUTER_MODELS_URL,
    URL,
};
use std::time::Duration;
use tauri::Emitter;

fn append_bounded(bytes: &mut Vec<u8>, chunk: &[u8], limit: usize) -> Result<(), String> {
    if chunk.len() > limit.saturating_sub(bytes.len()) {
        return Err("Catalog response exceeds the size limit".into());
    }
    bytes.extend_from_slice(chunk);
    Ok(())
}

async fn bounded_text(mut response: reqwest::Response, limit: usize) -> Result<String, String> {
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err("Catalog response exceeds the size limit".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Catalog download failed")?
    {
        append_bounded(&mut bytes, &chunk, limit)?;
    }
    String::from_utf8(bytes).map_err(|_| "Catalog text is not valid UTF-8".into())
}

pub(super) async fn refresh_openrouter_fallback(
    app: &tauri::AppHandle,
    client: &reqwest::Client,
    force: bool,
) {
    if !force {
        let fresh = db(app)
            .ok()
            .and_then(|conn| load_cached_openrouter(&conn).ok().flatten())
            .is_some_and(|(_, checked)| checked <= now() && now() - checked < 24 * 3600);
        if fresh {
            return;
        }
    }
    let Ok(resp) = client
        .get(OPENROUTER_MODELS_URL)
        .header("User-Agent", "CosmoCode/0.2")
        .send()
        .await
    else {
        return;
    };
    if !resp.status().is_success() {
        return;
    }
    let Ok(text) = bounded_text(resp, 16 * 1024 * 1024).await else {
        return;
    };
    let Ok(parsed) = parse_openrouter_public_modalities(&text) else {
        return;
    };
    if parsed.is_empty() {
        return;
    }
    if let Ok(saved) = serde_json::to_string(&parsed) {
        if saved.len() <= 4 * 1024 * 1024 {
            if let Ok(conn) = db(app) {
                let _ = conn.execute(
                    "INSERT INTO openrouter_modalities_cache(id,data,checked_at) VALUES(1,?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data,checked_at=excluded.checked_at",
                    rusqlite::params![saved, now()],
                );
            }
        }
    }
    if let Ok(mut cache) = OPENROUTER_FALLBACK.write() {
        *cache = parsed;
    }
}

pub(super) async fn refresh_openrouter_image_models(
    app: &tauri::AppHandle,
    client: &reqwest::Client,
    force: bool,
) -> bool {
    if !force {
        let fresh = db(app)
            .ok()
            .and_then(|conn| load_cached_openrouter_images(&conn).ok().flatten())
            .is_some_and(|(_, checked)| checked <= now() && now() - checked < 24 * 3600);
        if fresh {
            return false;
        }
    }
    let Ok(resp) = client
        .get(OPENROUTER_IMAGE_MODELS_URL)
        .header("User-Agent", "CosmoCode/0.4")
        .send()
        .await
    else {
        return false;
    };
    if !resp.status().is_success() {
        return false;
    }
    let Ok(text) = bounded_text(resp, 8 * 1024 * 1024).await else {
        return false;
    };
    let Ok(parsed) = parse_openrouter_image_models(&text) else {
        return false;
    };
    if parsed.is_empty() {
        return false;
    }
    if let Ok(saved) = serde_json::to_string(&parsed) {
        if saved.len() <= 4 * 1024 * 1024 {
            if let Ok(conn) = db(app) {
                let _ = conn.execute(
                    "INSERT INTO openrouter_image_models_cache(id,data,checked_at) VALUES(1,?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data,checked_at=excluded.checked_at",
                    rusqlite::params![saved, now()],
                );
            }
        }
    }
    if let Ok(mut cache) = OPENROUTER_IMAGE_MODELS.write() {
        *cache = parsed;
    }
    true
}

#[cfg(test)]
mod bounded_tests {
    use super::*;
    #[test]
    fn overflow_chunk_is_rejected_before_mutating_accumulated_catalog() {
        let mut bytes = Vec::new();
        append_bounded(&mut bytes, b"abc", 5).unwrap();
        assert!(append_bounded(&mut bytes, b"def", 5).is_err());
        assert_eq!(bytes, b"abc");
        append_bounded(&mut bytes, b"de", 5).unwrap();
        assert!(append_bounded(&mut bytes, b"f", 5).is_err());
        assert_eq!(bytes, b"abcde");
    }

    #[tokio::test]
    async fn chunked_response_without_length_is_still_bounded() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = [0; 2048];
            stream.read(&mut request).unwrap();
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n3\r\nabc\r\n3\r\ndef\r\n0\r\n\r\n");
        });
        let response = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap()
            .get(format!("http://{address}"))
            .send()
            .await
            .unwrap();
        assert!(response.content_length().is_none());
        assert!(bounded_text(response, 5).await.is_err());
        server.join().unwrap();
    }
}

pub async fn refresh(app: &tauri::AppHandle, force: bool, cached_only: bool) -> Result<(), String> {
    if cached_only {
        return Ok(());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let mut updated = false;
    let needs_models_dev = force || {
        let conn = db(app)?;
        !matches!(
            load_cached(&conn)?,
            Some((_, _, checked)) if checked <= now() && now() - checked < 24 * 3600
        )
    };
    if needs_models_dev {
        let mut response = client
            .get(URL)
            .header("User-Agent", "CosmoCode/0.2")
            .send()
            .await
            .map_err(|_| "Не удалось подключиться к Models.dev")?
            .error_for_status()
            .map_err(|e| format!("Models.dev HTTP {}", e.status().map_or(0, |s| s.as_u16())))?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "Не удалось загрузить каталог Models.dev")?
        {
            if bytes.len() + chunk.len() > 32 * 1024 * 1024 {
                return Err("Каталог Models.dev слишком большой".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        let raw = String::from_utf8(bytes)
            .map_err(|_| "Каталог Models.dev содержит некорректный текст")?;
        let (parsed, modalities) = {
            let conn = db(app)?;
            store(&conn, &raw)?
        };
        *MODELS.write().map_err(|e| e.to_string())? = parsed;
        *MODALITIES_INDEX.write().map_err(|e| e.to_string())? = modalities;
        updated = true;
    }
    refresh_openrouter_fallback(app, &client, force).await;
    if refresh_openrouter_image_models(app, &client, force).await {
        updated = true;
    }
    if updated {
        let _ = app.emit("cosmocode-thinking-registry-updated", ());
    }
    Ok(())
}
