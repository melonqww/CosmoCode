//! HTTP client policy and provider error classification; no credential persistence.
use reqwest::Client;
use serde_json::Value;
use std::time::Duration;

pub(super) fn normalize_base_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_owned()
}

pub(super) fn build_stream_client() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(90))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

pub(super) fn extract_api_error(body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = v
            .pointer("/error/message")
            .or_else(|| v.pointer("/0/error/message"))
            .and_then(|m| m.as_str())
        {
            return msg.to_owned();
        }
    }
    body.chars().take(240).collect()
}

pub(super) fn classify_api_http_error(status: reqwest::StatusCode, body: &str) -> String {
    let code = status.as_u16();
    let detail = extract_api_error(body);
    let lower = detail.to_ascii_lowercase();
    match code {
        401 | 403 => format!(
            "Неверный API-ключ или нет доступа к модели (HTTP {code}): {detail}. Проверьте ключ и права в настройках API."
        ),
        402 => format!(
            "Недостаточно средств на балансе провайдера (HTTP 402): {detail}. Пополните счёт и повторите запрос."
        ),
        429 => {
            if lower.contains("quota") || lower.contains("insufficient") || lower.contains("balance") || lower.contains("credit") {
                format!("Исчерпана квота или баланс провайдера (HTTP 429): {detail}. Проверьте лимиты и баланс в кабинете провайдера.")
            } else {
                format!("Превышен лимит частоты запросов API (HTTP 429): {detail}. Подождите немного и повторите запрос.")
            }
        }
        404 => format!(
            "Модель или конечная точка API не найдены (HTTP 404): {detail}. Проверьте Base URL и ID модели."
        ),
        400 | 422 => {
            if lower.contains("image") || lower.contains("vision") || lower.contains("multimodal") {
                format!("Модель или провайдер не поддерживает вложения с изображениями (HTTP {code}): {detail}")
            } else if lower.contains("tool") || lower.contains("function") {
                format!("Модель или сервер не поддерживает вызов инструментов (HTTP {code}): {detail}")
            } else if lower.contains("reasoning") || lower.contains("thinking") {
                format!("Модель или сервер не поддерживает переданный параметр рассуждений (HTTP {code}): {detail}")
            } else if lower.contains("context") || lower.contains("maximum context") || lower.contains("too many tokens") || lower.contains("max_tokens") {
                format!("Превышен лимит контекста или длины ответа модели (HTTP {code}): {detail}")
            } else {
                format!("Сервер API отклонил параметры запроса (HTTP {code}): {detail}")
            }
        }
        500..=599 => format!(
            "Ошибка на стороне сервера API (HTTP {code}): {detail}. Если запрос был принят, повторная отправка может быть тарифицирована заново."
        ),
        _ => format!("API ошибка ({status}): {detail}"),
    }
}

// Provider error messages may echo Authorization values. Successful model output is untouched.
pub(crate) fn redact_api_secret(message: String, key: &str) -> String {
    let key = key.trim();
    if key.is_empty() {
        return message;
    }
    let mut clean = message.replace(key, "[redacted]");
    if let Ok(encoded) = serde_json::to_string(key) {
        let escaped = &encoded[1..encoded.len() - 1];
        if escaped != key {
            clean = clean.replace(escaped, "[redacted]");
        }
    }
    clean
}

pub(super) fn authenticated_api_error(body: &str, key: &str) -> String {
    // Redact before the fallback truncates a non-JSON body, otherwise a long
    // echoed credential could survive as an unmatched prefix.
    extract_api_error(&redact_api_secret(body.to_owned(), key))
}

pub(super) fn classify_authenticated_api_error(
    status: reqwest::StatusCode,
    body: &str,
    key: &str,
) -> String {
    classify_api_http_error(status, &redact_api_secret(body.to_owned(), key))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn echoed_key_is_redacted_without_hiding_status_or_explanation() {
        let key = "fixture-secret-key";
        let error = classify_api_http_error(
            reqwest::StatusCode::UNAUTHORIZED,
            r#"{"error":{"message":"Invalid Authorization Bearer fixture-secret-key"}}"#,
        );
        let safe = redact_api_secret(error, key);
        assert!(!safe.contains(key));
        assert!(
            safe.contains("401")
                && safe.contains("Invalid Authorization")
                && safe.contains("[redacted]")
        );
        assert_eq!(redact_api_secret("unchanged".into(), ""), "unchanged");
    }

    #[test]
    fn echoed_secret_is_removed_before_non_json_error_truncation() {
        let key = "synthetic-credential-part-".repeat(20);
        let body = format!("Invalid Authorization Bearer {key}; access denied");
        let detail = authenticated_api_error(&body, &key);
        assert!(detail.contains("[redacted]"));
        assert!(!detail.contains("synthetic-credential-part-"));
        let classified =
            classify_authenticated_api_error(reqwest::StatusCode::UNAUTHORIZED, &body, &key);
        assert!(classified.contains("401") && classified.contains("access denied"));
        assert!(!classified.contains("synthetic-credential-part-"));
    }
}
