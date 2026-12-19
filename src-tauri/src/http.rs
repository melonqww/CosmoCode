//! Shared HTTP clients for local llama-server and external HTTPS APIs.
//! Reusing `reqwest::Client` avoids rebuilding TLS contexts and connection pools per request.

use std::sync::OnceLock;
use std::time::Duration;

static LOCAL_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
static EXTERNAL_CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();

/// Shared client for local services (llama-server on 127.0.0.1): no proxy, no redirects.
/// Callers should attach per-request `.timeout(...)` as needed.
pub(crate) fn local_client() -> Result<&'static reqwest::Client, String> {
    LOCAL_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(5))
                .build()
                .map_err(|e| format!("Не удалось инициализировать локальный HTTP-клиент: {e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

/// Shared client for external HTTPS APIs and downloads.
/// Callers should attach per-request `.timeout(...)` as needed.
pub(crate) fn external_client() -> Result<&'static reqwest::Client, String> {
    EXTERNAL_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                .build()
                .map_err(|e| format!("Не удалось инициализировать HTTP-клиент: {e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}
