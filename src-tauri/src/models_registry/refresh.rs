// Public catalogs are fetched without provider keys and without following redirects.
use super::cache::{db, load_cached, load_cached_openrouter, now, store};
use super::modalities::parse_openrouter_public_modalities;
use super::{MODALITIES_INDEX, MODELS, OPENROUTER_FALLBACK, OPENROUTER_MODELS_URL, URL};
use std::time::Duration;
use tauri::Emitter;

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
    let Ok(text) = resp.text().await else {
        return;
    };
    if text.len() > 16 * 1024 * 1024 {
        return;
    }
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
    if updated {
        let _ = app.emit("cosmocode-thinking-registry-updated", ());
    }
    Ok(())
}
