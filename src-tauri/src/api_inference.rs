use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use reqwest::Client;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle};
use tokio::sync::Notify;

static API_CANCELS: LazyLock<Mutex<HashMap<String, Arc<Notify>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static API_CAPABILITIES: LazyLock<Mutex<HashMap<String, (Instant, Value)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelModalities {
    pub input: Vec<String>,
    pub output: Vec<String>,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub input_formats: std::collections::BTreeMap<String, Vec<String>>,
    #[serde(skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub output_formats: std::collections::BTreeMap<String, Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiTestResult {
    pub ok: bool,
    pub models: Vec<String>,
    pub model_contexts: HashMap<String, u64>,
    pub model_modalities: HashMap<String, ModelModalities>,
    pub thinking_models: Vec<String>,
    pub message: String,
}

fn normalize_base_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_owned()
}

fn build_stream_client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(90))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))
}

fn extract_api_error(body: &str) -> String {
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

fn classify_api_http_error(status: reqwest::StatusCode, body: &str) -> String {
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

fn extract_modalities(item: &Value) -> Option<ModelModalities> {
    let detailed = crate::models_registry::extract_detailed_modalities(item)?;
    let input = detailed["input"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let output = detailed["output"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    let parse_map = |val: &Value| -> std::collections::BTreeMap<String, Vec<String>> {
        let mut map = std::collections::BTreeMap::new();
        if let Some(obj) = val.as_object() {
            for (k, v) in obj {
                if let Some(arr) = v.as_array() {
                    let list: Vec<String> = arr
                        .iter()
                        .filter_map(|x| x.as_str().map(str::to_owned))
                        .collect();
                    if !list.is_empty() {
                        map.insert(k.clone(), list);
                    }
                }
            }
        }
        map
    };
    Some(ModelModalities {
        input,
        output,
        input_formats: parse_map(&detailed["inputFormats"]),
        output_formats: parse_map(&detailed["outputFormats"]),
    })
}

fn extract_context_length(item: &Value) -> Option<u64> {
    let candidates = [
        item.get("context_length"),
        item.get("context_window"),
        item.get("max_context_length"),
        item.get("input_token_limit"),
        item.get("inputTokenLimit"),
        item.get("max_model_len"),
        item.pointer("/top_provider/context_length"),
        item.pointer("/limits/context"),
    ];
    for candidate in candidates.into_iter().flatten() {
        if let Some(n) = candidate.as_u64() {
            if n > 0 {
                return Some(n);
            }
        }
    }
    None
}

async fn fetch_google_model_metadata(
    client: &Client,
    api_key: &str,
) -> (HashMap<String, u64>, Vec<String>) {
    let mut contexts = HashMap::new();
    let mut thinking_models = Vec::new();
    let key = api_key.trim();
    if key.is_empty() {
        return (contexts, thinking_models);
    }
    let mut page_token: Option<String> = None;
    for _ in 0..5 {
        let mut url =
            "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200".to_owned();
        if let Some(ref token) = page_token {
            url.push_str("&pageToken=");
            url.push_str(token);
        }
        let Ok(resp) = client.get(&url).header("x-goog-api-key", key).send().await else {
            break;
        };
        if !resp.status().is_success() {
            break;
        }
        let Ok(body) = resp.json::<Value>().await else {
            break;
        };
        if let Some(arr) = body.get("models").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                    let id = name.strip_prefix("models/").unwrap_or(name).to_owned();
                    if let Some(limit) = item.get("inputTokenLimit").and_then(|v| v.as_u64()) {
                        if limit > 0 {
                            contexts.insert(id.clone(), limit);
                        }
                    }
                    if item.get("thinking").and_then(|v| v.as_bool()) == Some(true) {
                        thinking_models.push(id);
                    }
                }
            }
        }
        page_token = body
            .get("nextPageToken")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        if page_token.is_none() {
            break;
        }
    }
    (contexts, thinking_models)
}

#[tauri::command]
pub fn api_stop_chat(request_id: String) -> Result<(), String> {
    if request_id.is_empty() {
        return Ok(());
    }
    let child_prefix = format!("{request_id}:");
    if let Ok(map) = API_CANCELS.lock() {
        for (id, notify) in map.iter() {
            if id == &request_id || id.starts_with(&child_prefix) {
                notify.notify_one();
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn api_test_connection(
    base_url: String,
    api_key: String,
) -> Result<ApiTestResult, String> {
    let base = normalize_base_url(&base_url);
    if base.is_empty() {
        return Err("Укажите Base URL провайдера".into());
    }
    let client = build_stream_client()?;
    let url = format!("{base}/models");
    let mut req = client.get(&url);
    let key = api_key.trim();
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Не удалось подключиться к API: {e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("Некорректный ответ API ({status}): {e}"))?;
    if !status.is_success() {
        return Err(classify_api_http_error(status, &text));
    }
    let body: Value =
        serde_json::from_str(&text).map_err(|e| format!("Некорректный JSON от API: {e}"))?;
    let mut models: Vec<String> = Vec::new();
    let mut model_contexts: HashMap<String, u64> = HashMap::new();
    let mut model_modalities: HashMap<String, ModelModalities> = HashMap::new();
    let mut thinking_models: Vec<String> = Vec::new();
    if let Some(arr) = body.get("data").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(raw_id) = item.get("id").and_then(|id| id.as_str()) {
                let id = raw_id.strip_prefix("models/").unwrap_or(raw_id).to_owned();
                crate::model_vision::record_provider(&base, key, &id, item);
                if let Some(ctx) = extract_context_length(item) {
                    model_contexts.insert(id.clone(), ctx);
                }
                if let Some(mods) = extract_modalities(item) {
                    model_modalities.insert(id.clone(), mods);
                }
                let supports_reasoning = item
                    .get("supported_parameters")
                    .and_then(|v| v.as_array())
                    .map(|params| {
                        params.iter().any(|p| {
                            matches!(
                                p.as_str(),
                                Some("reasoning")
                                    | Some("include_reasoning")
                                    | Some("reasoning_effort")
                            )
                        })
                    })
                    .unwrap_or(false);
                if supports_reasoning {
                    thinking_models.push(id.clone());
                }
                models.push(id);
            }
        }
    }
    if is_google_host(&base) {
        let (google_contexts, google_thinking) =
            fetch_google_model_metadata(&client, &api_key).await;
        for (id, ctx) in google_contexts {
            model_contexts.entry(id).or_insert(ctx);
        }
        thinking_models.extend(google_thinking);
    }
    models.sort();
    models.dedup();
    thinking_models.sort();
    thinking_models.dedup();
    Ok(ApiTestResult {
        ok: true,
        message: format!("Подключено · моделей: {}", models.len()),
        models,
        model_contexts,
        model_modalities,
        thinking_models,
    })
}

fn is_google_host(base: &str) -> bool {
    reqwest::Url::parse(base)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .is_some_and(|host| host.eq_ignore_ascii_case("generativelanguage.googleapis.com"))
}

struct CancelGuard(String);
impl Drop for CancelGuard {
    fn drop(&mut self) {
        if let Ok(mut map) = API_CANCELS.lock() {
            map.remove(&self.0);
        }
    }
}

#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub(crate) struct StreamedToolCall {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) args: String,
    extra_content: Option<Value>,
}

fn looks_like_complete_json_object(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.starts_with('{')
        && trimmed.ends_with('}')
        && serde_json::from_str::<Value>(trimmed).is_ok()
}

pub(crate) fn merge_streamed_tool_call(tool_calls: &mut Vec<StreamedToolCall>, call: &Value) {
    let incoming_id = call.get("id").and_then(|v| v.as_str()).unwrap_or("").trim();
    let incoming_name = call
        .pointer("/function/name")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let incoming_args = call
        .pointer("/function/arguments")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let target_idx = if let Some(raw_idx) = call.get("index").and_then(|v| v.as_u64()) {
        let idx = raw_idx as usize;
        if idx < tool_calls.len()
            && !incoming_id.is_empty()
            && !tool_calls[idx].id.is_empty()
            && tool_calls[idx].id != incoming_id
        {
            if let Some(pos) = tool_calls
                .iter()
                .position(|existing| existing.id == incoming_id)
            {
                pos
            } else {
                tool_calls.push(StreamedToolCall::default());
                tool_calls.len() - 1
            }
        } else if idx < tool_calls.len()
            && incoming_id.is_empty()
            && !incoming_name.is_empty()
            && !tool_calls[idx].name.is_empty()
            && looks_like_complete_json_object(&tool_calls[idx].args)
        {
            tool_calls.push(StreamedToolCall::default());
            tool_calls.len() - 1
        } else {
            while tool_calls.len() <= idx {
                tool_calls.push(StreamedToolCall::default());
            }
            idx
        }
    } else if !incoming_id.is_empty() {
        if let Some(pos) = tool_calls
            .iter()
            .position(|existing| existing.id == incoming_id)
        {
            pos
        } else {
            tool_calls.push(StreamedToolCall::default());
            tool_calls.len() - 1
        }
    } else if let Some(last) = tool_calls.last() {
        if !incoming_name.is_empty()
            && !last.name.is_empty()
            && looks_like_complete_json_object(&last.args)
        {
            tool_calls.push(StreamedToolCall::default());
            tool_calls.len() - 1
        } else {
            tool_calls.len() - 1
        }
    } else {
        tool_calls.push(StreamedToolCall::default());
        0
    };

    let slot = &mut tool_calls[target_idx];
    if !incoming_id.is_empty() && slot.id.is_empty() {
        slot.id = incoming_id.to_owned();
    }
    if !incoming_name.is_empty() {
        if slot.name.is_empty() {
            slot.name = incoming_name.to_owned();
        } else if slot.name != incoming_name && !slot.name.ends_with(incoming_name) {
            slot.name.push_str(incoming_name);
        }
    }
    if !incoming_args.is_empty() {
        slot.args.push_str(incoming_args);
    }
    if let Some(extra) = call.get("extra_content") {
        if !extra.is_null() {
            slot.extra_content = Some(extra.clone());
        }
    }
}

#[derive(Default)]
pub(crate) struct ThoughtTagSplitter {
    in_thought: bool,
    pending: String,
}

impl ThoughtTagSplitter {
    pub(crate) fn push(&mut self, piece: &str) -> (String, String) {
        self.pending.push_str(piece);
        let mut out_thinking = String::new();
        let mut out_content = String::new();

        loop {
            if self.in_thought {
                let close_thought = self.pending.find("</thought>");
                let close_think = self.pending.find("</think>");
                let next_close = match (close_thought, close_think) {
                    (Some(a), Some(b)) => {
                        if a <= b {
                            Some((a, 10usize))
                        } else {
                            Some((b, 8usize))
                        }
                    }
                    (Some(a), None) => Some((a, 10)),
                    (None, Some(b)) => Some((b, 8)),
                    (None, None) => None,
                };
                if let Some((idx, len)) = next_close {
                    out_thinking.push_str(&self.pending[..idx]);
                    self.pending.drain(..idx + len);
                    self.in_thought = false;
                } else {
                    let keep =
                        Self::trailing_tag_prefix(&self.pending, &["</thought>", "</think>"]);
                    let emit_len = self.pending.len() - keep;
                    if emit_len > 0 {
                        out_thinking.push_str(&self.pending[..emit_len]);
                        self.pending.drain(..emit_len);
                    }
                    break;
                }
            } else {
                let open_thought = self.pending.find("<thought>");
                let open_think = self.pending.find("<think>");
                let stray_close_thought = self.pending.find("</thought>");
                let stray_close_think = self.pending.find("</think>");

                let mut next_tag: Option<(usize, usize, bool)> = None;
                for (pos_opt, len, is_open) in [
                    (open_thought, 9usize, true),
                    (open_think, 7usize, true),
                    (stray_close_thought, 10usize, false),
                    (stray_close_think, 8usize, false),
                ] {
                    if let Some(pos) = pos_opt {
                        if next_tag.map(|(best, _, _)| pos < best).unwrap_or(true) {
                            next_tag = Some((pos, len, is_open));
                        }
                    }
                }

                if let Some((idx, len, is_open)) = next_tag {
                    out_content.push_str(&self.pending[..idx]);
                    self.pending.drain(..idx + len);
                    if is_open {
                        self.in_thought = true;
                    }
                } else {
                    let keep = Self::trailing_tag_prefix(
                        &self.pending,
                        &["<thought>", "<think>", "</thought>", "</think>"],
                    );
                    let emit_len = self.pending.len() - keep;
                    if emit_len > 0 {
                        out_content.push_str(&self.pending[..emit_len]);
                        self.pending.drain(..emit_len);
                    }
                    break;
                }
            }
        }
        (out_thinking, out_content)
    }

    pub(crate) fn flush(&mut self) -> (String, String) {
        if self.pending.is_empty() {
            return (String::new(), String::new());
        }
        let rest = std::mem::take(&mut self.pending);
        if self.in_thought {
            (rest, String::new())
        } else {
            (String::new(), rest)
        }
    }

    fn trailing_tag_prefix(s: &str, tags: &[&str]) -> usize {
        let mut best = 0;
        for tag in tags {
            let max_check = (tag.len() - 1).min(s.len());
            for len in 1..=max_check {
                if s.is_char_boundary(s.len() - len) && tag.starts_with(&s[s.len() - len..]) {
                    best = best.max(len);
                }
            }
        }
        best
    }
}

fn include_google_thoughts(
    payload: &mut Value,
    base: &str,
    model: &str,
    support: &Value,
    level: Option<&str>,
    enabled: Option<bool>,
) {
    if reqwest::Url::parse(base)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .is_some_and(|host| host.eq_ignore_ascii_case("generativelanguage.googleapis.com"))
        && model.starts_with("gemini-")
        && enabled != Some(false)
        && level != Some("none")
        && support["mode"] != "unknown"
        && support["mode"] != "none"
    {
        // Google rejects reasoning_effort together with a custom thinking_config,
        // including a config containing only include_thoughts. Use one dialect.
        if let Some(effort) = payload.as_object_mut().and_then(|object| object.remove("reasoning_effort")) {
            if let Some(effort) = effort.as_str() {
                if model.starts_with("gemini-2.5") {
                    let budget = match effort { "none" => 0, "minimal" | "low" => 1024, "medium" => 8192, "high" => 24576, _ => -1 };
                    payload["extra_body"]["google"]["thinking_config"]["thinking_budget"] = json!(budget);
                } else {
                    let level = if effort == "minimal" && model.starts_with("gemini-4") { "low" } else { effort };
                    payload["extra_body"]["google"]["thinking_config"]["thinking_level"] = json!(level);
                }
            }
        }
        payload["extra_body"]["google"]["thinking_config"]["include_thoughts"] = json!(true);
    }
}
fn api_reasoning_text(delta: &Value) -> String {
    for key in ["reasoning_content", "reasoning", "thought", "thinking"] {
        if let Some(text) = delta[key].as_str().filter(|text| !text.is_empty()) {
            return text.to_owned();
        }
    }
    delta["reasoning_details"]
        .as_array()
        .map(|details| {
            details
                .iter()
                .filter_map(|detail| match detail["type"].as_str() {
                    Some("reasoning.text") => detail["text"].as_str(),
                    Some("reasoning.summary") => detail["summary"].as_str(),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("")
        })
        .unwrap_or_default()
}
fn strip_thought_tags(raw: &str) -> String {
    raw.replace("<thought>", "")
        .replace("</thought>", "")
        .replace("<think>", "")
        .replace("</think>", "")
}

fn documented_api_thinking(base: &str, model: &str) -> Value {
    let is_google = reqwest::Url::parse(base)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .is_some_and(|host| host.eq_ignore_ascii_case("generativelanguage.googleapis.com"));
    let model = model.trim().trim_start_matches("models/");
    if is_google {
        if let Some(mut support) = crate::thinking_registry::lookup(model) {
            // The official effort table and Models.dev carry complementary information.
            if model == "gemini-2.5-flash"
                && crate::models_registry::lookup(base, model)
                    .is_some_and(|m| m["canToggle"] == true)
            {
                if let Some(values) = support["values"].as_array_mut() {
                    values.insert(0, json!("none"));
                }
            }
            return support;
        }
    }
    if let Some(support) = crate::models_registry::lookup(base, model) {
        return support;
    }
    json!({"mode":"unknown","values":[],"reason":"unconfirmed_api_capability"})
}
#[tauri::command]
pub async fn api_model_thinking_support(
    base_url: String,
    api_key: String,
    model: String,
) -> Result<Value, String> {
    let documented = documented_api_thinking(&base_url, &model);
    let official = reqwest::Url::parse(&base_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .is_some_and(|host| host.eq_ignore_ascii_case("openrouter.ai"));
    if !official {
        return Ok(documented);
    }
    let cache_key = format!("{}::{}", normalize_base_url(&base_url), model);
    if let Ok(cache) = API_CAPABILITIES.lock() {
        if let Some((time, value)) = cache.get(&cache_key) {
            if time.elapsed() < Duration::from_secs(600) {
                return Ok(value.clone());
            }
        }
    }
    let http = crate::http::external_client()?;
    let mut request = http
        .get(format!("{}/models", normalize_base_url(&base_url)))
        .timeout(Duration::from_secs(8));
    if !api_key.trim().is_empty() {
        request = request.bearer_auth(api_key.trim());
    }
    let response = match request.send().await {
        Ok(v) => v,
        Err(_) => return Ok(documented),
    };
    if !response.status().is_success() {
        return Ok(documented);
    }
    let data: Value = match response.json().await {
        Ok(v) => v,
        Err(_) => return Ok(documented),
    };
    let support = openrouter_thinking(&data, &model);
    if support["mode"] != "unknown" {
        if let Ok(mut cache) = API_CAPABILITIES.lock() {
            if cache.len() >= 64 {
                cache.clear();
            }
            cache.insert(cache_key, (Instant::now(), support.clone()));
        }
        return Ok(support);
    }
    Ok(documented)
}

fn openrouter_thinking(data: &Value, model: &str) -> Value {
    let unknown = json!({"mode":"unknown","values":[],"reason":"unconfirmed_api_capability"});
    let Some(item) = data["data"]
        .as_array()
        .and_then(|items| items.iter().find(|item| item["id"].as_str() == Some(model)))
    else {
        return unknown;
    };
    let Some(efforts) = item["reasoning"]["supported_efforts"].as_array() else {
        return unknown;
    };
    let values: Vec<&str> = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .filter(|value| efforts.iter().any(|item| item.as_str() == Some(value)))
        .collect();
    if values.is_empty() {
        return unknown;
    }
    let default = item["reasoning"]["default_effort"]
        .as_str()
        .filter(|value| values.contains(value));
    json!({"mode":"levels","values":values,"default":default,"reason":"openrouter_metadata"})
}
fn apply_api_thinking(
    payload: &mut Value,
    support: &Value,
    level: Option<&str>,
    enabled: Option<bool>,
) {
    if support["reason"] == "google_gemma_toggle" {
        if let Some(enabled) = enabled {
            payload["extra_body"] = json!({"google":{"thinking_config":{"thinking_level":if enabled {"high"} else {"minimal"}}}});
        }
    } else if support["reason"] == "openrouter_toggle" {
        if let Some(enabled) = enabled {
            payload["reasoning"] = json!({"enabled":enabled});
            payload["provider"] = json!({"require_parameters":true});
        }
    } else if support["reason"] == "google_registry" {
        let chosen = level
            .filter(|value| {
                support["values"]
                    .as_array()
                    .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(value)))
            })
            .or_else(|| support["default"].as_str());
        if let Some(chosen) = chosen {
            payload["reasoning_effort"] = json!(chosen);
        }
    } else if support["reason"] == "openrouter_metadata" {
        if let Some(chosen) = level.filter(|value| {
            support["values"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(value)))
        }) {
            payload["reasoning"] = json!({"effort":chosen});
            payload["provider"] = json!({"require_parameters":true});
        }
    } else if support["reason"] == "models_dev_metadata" {
        if let Some(chosen) = level.filter(|value| {
            support["values"]
                .as_array()
                .is_some_and(|items| items.iter().any(|item| item.as_str() == Some(value)))
        }) {
            payload["reasoning_effort"] = json!(chosen);
        }
    }
}

#[tauri::command]
pub async fn api_stream_chat(
    app: AppHandle,
    request_id: String,
    base_url: String,
    api_key: String,
    model: String,
    messages: Value,
    tools: Option<Value>,
    max_tokens: Option<u32>,
    context_limit: Option<u32>,
    purpose: Option<String>,
    effort: Option<String>,
    thinking_enabled: Option<bool>,
    thinking_level: Option<String>,
    disable_stream_options: Option<bool>,
    on_event: Channel<Value>,
) -> Result<Value, String> {
    let base = normalize_base_url(&base_url);
    if base.is_empty() || model.trim().is_empty() {
        return Err("Не настроен Base URL или модель API".into());
    }

    let cancel = Arc::new(Notify::new());
    {
        let mut map = API_CANCELS
            .lock()
            .map_err(|_| "Не удалось запустить генерацию")?;
        if map.contains_key(&request_id) {
            return Err("Этот запрос уже выполняется".into());
        }
        map.insert(request_id.clone(), cancel.clone());
    }
    let _guard = CancelGuard(request_id.clone());

    let client = build_stream_client()?;
    let url = format!("{base}/chat/completions");

    let mut payload = json!({
        "model": model.trim(),
        "messages": messages,
        "stream": true,
    });
    if !disable_stream_options.unwrap_or(false) {
        payload["stream_options"] = json!({ "include_usage": true });
    }
    if let Some(limit) = max_tokens {
        if limit > 0 {
            payload["max_tokens"] = json!(limit);
        }
    }
    if let Some(tool_list) = tools {
        if tool_list.as_array().map(|a| !a.is_empty()).unwrap_or(false) {
            payload["tools"] = tool_list;
        }
    }
    let is_compaction = purpose.as_deref() == Some("compaction");
    if is_compaction {
        let capabilities = api_model_thinking_support(base.clone(), api_key.clone(), model.clone())
            .await
            .unwrap_or_else(|_| documented_api_thinking(&base, &model));
        let mode = capabilities["mode"].as_str().unwrap_or("");
        if mode == "toggle" {
            apply_api_thinking(&mut payload, &capabilities, None, Some(false));
        } else if let Some(values) = capabilities["values"].as_array() {
            if values.iter().any(|item| item.as_str() == Some("none")) {
                apply_api_thinking(&mut payload, &capabilities, Some("none"), Some(false));
            } else if let Some(lowest) = ["minimal", "low", "medium"]
                .into_iter()
                .find(|candidate| values.iter().any(|item| item.as_str() == Some(*candidate)))
            {
                apply_api_thinking(&mut payload, &capabilities, Some(lowest), Some(true));
            }
        }
    } else {
        let capabilities = if thinking_enabled != Some(false) && thinking_level.is_some() {
            api_model_thinking_support(base.clone(), api_key.clone(), model.clone()).await?
        } else {
            documented_api_thinking(&base, &model)
        };
        apply_api_thinking(
            &mut payload,
            &capabilities,
            if thinking_enabled == Some(false) {
                None
            } else {
                thinking_level.as_deref()
            },
            thinking_enabled,
        );
        include_google_thoughts(
            &mut payload,
            &base,
            &model,
            &capabilities,
            thinking_level.as_deref(),
            thinking_enabled,
        );
    }
    let _ = effort; // Legacy output-length setting does not imply a provider reasoning level.

    let effective_ctx = context_limit.unwrap_or(0);
    let purpose_str = purpose.as_deref().unwrap_or("chat");
    let mut meter = crate::token_usage::Meter::start(
        &app,
        &request_id,
        model.trim(),
        purpose_str,
        false,
        effective_ctx,
        json!({}),
    );
    meter.mark_api(&base_url, &model);
    let started = Instant::now();

    let key = api_key.trim();
    let send_req = |body: &Value| {
        let mut req = client.post(&url).json(body);
        if !key.is_empty() {
            req = req.bearer_auth(key);
        }
        req.send()
    };

    let mut resp = tokio::select! {
        _ = cancel.notified() => return Err("Генерация остановлена".into()),
        res = send_req(&payload) => res.map_err(|e| format!("Ошибка запроса к API: {e}"))?,
    };

    let mut status = resp.status();
    if !status.is_success() {
        let text = resp.text().await.unwrap_or_default();
        if matches!(status.as_u16(), 400 | 422)
            && payload.get("stream_options").is_some()
            && (text.to_ascii_lowercase().contains("stream_options")
                || text.to_ascii_lowercase().contains("include_usage"))
        {
            if let Some(obj) = payload.as_object_mut() {
                obj.remove("stream_options");
            }
            resp = tokio::select! {
                _ = cancel.notified() => return Err("Генерация остановлена".into()),
                res = send_req(&payload) => res.map_err(|e| format!("Ошибка запроса к API: {e}"))?,
            };
            status = resp.status();
            if !status.is_success() {
                let retry_text = resp.text().await.unwrap_or_default();
                return Err(classify_api_http_error(status, &retry_text));
            }
        } else {
            return Err(classify_api_http_error(status, &text));
        }
    }

    let mut content = String::new();
    let mut thinking = String::new();
    let mut tag_splitter = ThoughtTagSplitter::default();
    let mut tool_calls: Vec<StreamedToolCall> = Vec::new();
    let mut buffer: Vec<u8> = Vec::new();
    let mut prompt_tokens: u64 = 0;
    let mut output_tokens: u64 = 0;
    let mut done_reason = String::new();
    let mut has_usage = false;
    let mut input_known = false;
    let mut output_known = false;
    let mut cached_input_tokens: Option<u64> = None;

    loop {
        let chunk_opt = tokio::select! {
            _ = cancel.notified() => return Err("Генерация остановлена".into()),
            timed = tokio::time::timeout(Duration::from_secs(90), resp.chunk()) => match timed {
                Ok(Ok(chunk)) => chunk,
                Ok(Err(e)) => {
                    let (rem_thinking, rem_content) = tag_splitter.flush();
                    if !rem_thinking.is_empty() || !rem_content.is_empty() {
                        thinking.push_str(&rem_thinking);
                        content.push_str(&rem_content);
                        let _ = on_event.send(json!({
                            "content": rem_content,
                            "thinking": rem_thinking,
                            "done": false,
                            "stage": if content.is_empty() { "thinking" } else { "answer" },
                            "resetContent": false,
                            "doneReason": "",
                            "promptTokens": prompt_tokens,
                            "outputTokens": output_tokens,
                            "contextTokens": prompt_tokens + output_tokens,
                            "effectiveContext": effective_ctx,
                        }));
                    }
                    if !content.is_empty() || !thinking.is_empty() {
                        return Err(format!("Поток ответа API оборвался ({e}). Уже полученный текст сохранён. Повторный запрос может быть тарифицирован провайдером заново."));
                    }
                    return Err(format!("Ошибка чтения потока API ({e}). Если провайдер успел обработать запрос, повторная отправка может быть тарифицирована заново."));
                }
                Err(_) => {
                    let (rem_thinking, rem_content) = tag_splitter.flush();
                    if !rem_thinking.is_empty() || !rem_content.is_empty() {
                        thinking.push_str(&rem_thinking);
                        content.push_str(&rem_content);
                        let _ = on_event.send(json!({
                            "content": rem_content,
                            "thinking": rem_thinking,
                            "done": false,
                            "stage": if content.is_empty() { "thinking" } else { "answer" },
                            "resetContent": false,
                            "doneReason": "",
                            "promptTokens": prompt_tokens,
                            "outputTokens": output_tokens,
                            "contextTokens": prompt_tokens + output_tokens,
                            "effectiveContext": effective_ctx,
                        }));
                    }
                    if !content.is_empty() || !thinking.is_empty() {
                        return Err("Превышено время ожидания потока API. Уже полученный текст сохранён. Повторный запрос может быть тарифицирован провайдером заново.".into());
                    }
                    return Err("Превышено время ожидания ответа от API (проверьте интернет). Если провайдер успел обработать запрос, повторная отправка может быть тарифицирована заново.".into());
                }
            },
        };
        let eof = match chunk_opt {
            Some(chunk) => {
                if buffer.len().saturating_add(chunk.len()) > 16 * 1024 * 1024 {
                    return Err("Ответ API слишком большой".into());
                }
                buffer.extend_from_slice(&chunk);
                false
            }
            None => {
                if !buffer.is_empty() {
                    buffer.push(b'\n');
                }
                true
            }
        };
        while let Some(pos) = buffer.iter().position(|byte| *byte == b'\n') {
            let raw_line: Vec<u8> = buffer.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&raw_line).trim().to_owned();
            let Some(data) = line.strip_prefix("data:") else {
                continue;
            };
            let data = data.trim();
            if data.is_empty() || data == "[DONE]" {
                continue;
            }
            let Ok(parsed) = serde_json::from_str::<Value>(data) else {
                continue;
            };
            if let Some(usage) = parsed.get("usage") {
                cached_input_tokens = usage
                    .pointer("/prompt_tokens_details/cached_tokens")
                    .and_then(Value::as_u64)
                    .or(cached_input_tokens);
                if let Some(p) = usage.get("prompt_tokens").and_then(|v| v.as_u64()) {
                    prompt_tokens = p;
                    input_known = true;
                    has_usage = true;
                }
                if let Some(c) = usage.get("completion_tokens").and_then(|v| v.as_u64()) {
                    output_tokens = c;
                    output_known = true;
                    has_usage = true;
                }
            }
            if let Some(reason) = parsed
                .pointer("/choices/0/finish_reason")
                .and_then(|v| v.as_str())
            {
                if !reason.is_empty() {
                    done_reason = reason.to_owned();
                }
            }
            let Some(delta) = parsed.pointer("/choices/0/delta") else {
                continue;
            };
            let mut delta_thinking = String::new();
            let mut delta_content = String::new();
            let is_google_thought = delta
                .pointer("/extra_content/google/thought")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let reasoning_piece = api_reasoning_text(delta);
            if !reasoning_piece.is_empty() {
                thinking.push_str(&reasoning_piece);
                delta_thinking.push_str(&reasoning_piece);
            }
            if let Some(piece) = delta.get("content").and_then(|v| v.as_str()) {
                if !piece.is_empty() {
                    if is_google_thought {
                        let cleaned = strip_thought_tags(piece);
                        if !cleaned.is_empty() {
                            thinking.push_str(&cleaned);
                            delta_thinking.push_str(&cleaned);
                        }
                    } else {
                        let (t_part, c_part) = tag_splitter.push(piece);
                        if !t_part.is_empty() {
                            thinking.push_str(&t_part);
                            delta_thinking.push_str(&t_part);
                        }
                        if !c_part.is_empty() {
                            content.push_str(&c_part);
                            delta_content.push_str(&c_part);
                        }
                    }
                }
            }
            if let Some(calls) = delta.get("tool_calls").and_then(|v| v.as_array()) {
                for call in calls {
                    merge_streamed_tool_call(&mut tool_calls, call);
                }
            }
            if !delta_content.is_empty() || !delta_thinking.is_empty() {
                meter.complete(&json!({
                    "done": false,
                    "message": {
                        "content": delta_content,
                        "thinking": delta_thinking,
                    }
                }));
                let stage = if !content.is_empty() {
                    "answer"
                } else {
                    "thinking"
                };
                if !delta_thinking.is_empty() {
                    let chars: Vec<char> = delta_thinking.chars().collect();
                    if chars.len() > 18 {
                        for chunk in chars.chunks(14) {
                            let piece: String = chunk.iter().collect();
                            let _ = on_event.send(json!({
                                "content": "",
                                "thinking": piece,
                                "done": false,
                                "stage": "thinking",
                                "resetContent": false,
                                "doneReason": "",
                                "promptTokens": prompt_tokens,
                                "outputTokens": output_tokens,
                                "contextTokens": prompt_tokens + output_tokens,
                                "effectiveContext": effective_ctx,
                            }));
                            tokio::select! {
                                _ = cancel.notified() => return Err("Генерация остановлена".into()),
                                _ = tokio::time::sleep(Duration::from_millis(12)) => {}
                            }
                        }
                    } else {
                        let _ = on_event.send(json!({
                            "content": "",
                            "thinking": delta_thinking,
                            "done": false,
                            "stage": "thinking",
                            "resetContent": false,
                            "doneReason": "",
                            "promptTokens": prompt_tokens,
                            "outputTokens": output_tokens,
                            "contextTokens": prompt_tokens + output_tokens,
                            "effectiveContext": effective_ctx,
                        }));
                    }
                }
                if !delta_content.is_empty() {
                    let chars: Vec<char> = delta_content.chars().collect();
                    if chars.len() > 18 {
                        for chunk in chars.chunks(12) {
                            let piece: String = chunk.iter().collect();
                            let _ = on_event.send(json!({
                                "content": piece,
                                "thinking": "",
                                "done": false,
                                "stage": stage,
                                "resetContent": false,
                                "doneReason": "",
                                "promptTokens": prompt_tokens,
                                "outputTokens": output_tokens,
                                "contextTokens": prompt_tokens + output_tokens,
                                "effectiveContext": effective_ctx,
                            }));
                            tokio::select! {
                                _ = cancel.notified() => return Err("Генерация остановлена".into()),
                                _ = tokio::time::sleep(Duration::from_millis(12)) => {}
                            }
                        }
                    } else {
                        let _ = on_event.send(json!({
                            "content": delta_content,
                            "thinking": "",
                            "done": false,
                            "stage": stage,
                            "resetContent": false,
                            "doneReason": "",
                            "promptTokens": prompt_tokens,
                            "outputTokens": output_tokens,
                            "contextTokens": prompt_tokens + output_tokens,
                            "effectiveContext": effective_ctx,
                        }));
                    }
                }
            }
        }
        if eof {
            break;
        }
    }

    let (rem_thinking, rem_content) = tag_splitter.flush();
    if !rem_thinking.is_empty() {
        thinking.push_str(&rem_thinking);
    }
    if !rem_content.is_empty() {
        content.push_str(&rem_content);
    }
    if !rem_thinking.is_empty() || !rem_content.is_empty() {
        let _ = on_event.send(json!({
            "content": rem_content,
            "thinking": rem_thinking,
            "done": false,
            "stage": if rem_content.is_empty() { "thinking" } else { "answer" },
            "resetContent": false,
            "doneReason": "",
            "promptTokens": prompt_tokens,
            "outputTokens": output_tokens,
            "contextTokens": prompt_tokens + output_tokens,
            "effectiveContext": effective_ctx,
        }));
    }

    let formatted_calls: Vec<Value> = tool_calls
        .into_iter()
        .filter(|tc| !tc.name.is_empty())
        .enumerate()
        .map(|(idx, tc)| {
            let parsed_args = serde_json::from_str::<Value>(&tc.args).unwrap_or_else(|_| json!({}));
            let mut obj = json!({
                "id": if tc.id.is_empty() { format!("call_{idx}") } else { tc.id },
                "function": {
                    "name": tc.name,
                    "arguments": parsed_args,
                }
            });
            if let Some(extra) = tc.extra_content {
                obj["extra_content"] = extra;
            }
            obj
        })
        .collect();

    let total_context = prompt_tokens + output_tokens;
    let elapsed_ns = started.elapsed().as_nanos().min(u64::MAX as u128) as u64;
    if has_usage {
        meter.complete(&json!({
            "done": true,
            "prompt_eval_count": if input_known {Some(prompt_tokens)}else{None},
            "eval_count": if output_known {Some(output_tokens)}else{None},
            "cached_input_tokens": cached_input_tokens,
            "total_duration": elapsed_ns,
            "eval_duration": elapsed_ns,
        }));
    } else {
        meter.complete(&json!({
            "done": true,
            "total_duration": elapsed_ns,
        }));
    }

    let done_event = json!({
        "content": "",
        "thinking": "",
        "done": true,
        "stage": "answer",
        "resetContent": false,
        "doneReason": done_reason,
        "promptTokens": prompt_tokens,
        "outputTokens": output_tokens,
        "contextTokens": total_context,
        "effectiveContext": effective_ctx,
        "toolCalls": formatted_calls,
    });
    let _ = on_event.send(done_event);

    Ok(json!({
        "content": content,
        "thinking": thinking,
        "done": true,
        "stage": "answer",
        "resetContent": false,
        "doneReason": done_reason,
        "promptTokens": prompt_tokens,
        "outputTokens": output_tokens,
        "contextTokens": total_context,
        "effectiveContext": effective_ctx,
        "toolCalls": formatted_calls,
    }))
}

#[tauri::command]
pub async fn api_transcribe_speech(
    base_url: String,
    api_key: String,
    model: String,
    audio: Vec<u8>,
) -> Result<String, String> {
    let base = normalize_base_url(&base_url);
    let model_id = model.trim();
    if base.is_empty() || model_id.is_empty() {
        return Err("Не настроен Base URL или модель распознавания речи".into());
    }
    if audio.is_empty() {
        return Err("speech_empty".into());
    }
    if model_id
        .chars()
        .any(|c| c.is_control() || matches!(c, '?' | '#' | '\\'))
    {
        return Err("Некорректный идентификатор модели для распознавания речи".into());
    }
    let client = build_stream_client()?;
    let key = api_key.trim();

    if is_google_host(&base) {
        if model_id.contains('/') || model_id.contains("..") {
            return Err("Некорректный идентификатор модели Google".into());
        }
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{model_id}:generateContent"
        );
        let payload = json!({
            "contents": [{
                "parts": [
                    {
                        "text": "Transcribe the following speech verbatim in its original language. Return only the transcribed text with no extra commentary or markdown."
                    },
                    {
                        "inline_data": {
                            "mime_type": "audio/wav",
                            "data": BASE64.encode(&audio)
                        }
                    }
                ]
            }]
        });
        let mut req = client.post(&url).json(&payload);
        if !key.is_empty() {
            req = req.header("x-goog-api-key", key);
        }
        let resp = req
            .send()
            .await
            .map_err(|e| format!("Ошибка запроса к API речи: {e}"))?;
        let status = resp.status();
        let text = resp
            .text()
            .await
            .map_err(|e| format!("Ошибка ответа API речи ({status}): {e}"))?;
        if !status.is_success() {
            return Err(format!("API речи ({status}): {}", extract_api_error(&text)));
        }
        let body: Value = serde_json::from_str(&text)
            .map_err(|e| format!("Некорректный JSON от API речи: {e}"))?;
        let transcript = body
            .pointer("/candidates/0/content/parts")
            .and_then(|v| v.as_array())
            .map(|parts| {
                parts
                    .iter()
                    .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
                    .collect::<Vec<_>>()
                    .join("")
            })
            .unwrap_or_default();
        let trimmed = transcript.trim().to_owned();
        if trimmed.is_empty() {
            return Err("speech_empty".into());
        }
        return Ok(trimmed);
    }

    let boundary = "----CosmoCodeAudioBoundary7MA4YWxkTrZu0gW";
    let mut body_bytes = Vec::with_capacity(audio.len() + 512);
    body_bytes.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{model_id}\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n"
        )
        .as_bytes(),
    );
    body_bytes.extend_from_slice(&audio);
    body_bytes.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());

    let url = format!("{base}/audio/transcriptions");
    let mut req = client
        .post(&url)
        .header(
            "Content-Type",
            format!("multipart/form-data; boundary={boundary}"),
        )
        .body(body_bytes);
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Ошибка запроса к API речи: {e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("Ошибка ответа API речи ({status}): {e}"))?;
    if !status.is_success() {
        return Err(format!("API речи ({status}): {}", extract_api_error(&text)));
    }
    if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
        if let Some(t) = parsed.get("text").and_then(|v| v.as_str()) {
            let trimmed = t.trim().to_owned();
            if trimmed.is_empty() {
                return Err("speech_empty".into());
            }
            return Ok(trimmed);
        }
    }
    let trimmed = text.trim().to_owned();
    if trimmed.is_empty() {
        return Err("speech_empty".into());
    }
    Ok(trimmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn google_summary_flag_preserves_effort_and_avoids_proxies() {
        let support = json!({"mode":"levels"});
        let mut payload = json!({"reasoning_effort":"high"});
        include_google_thoughts(
            &mut payload,
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-4-hydrogen",
            &support,
            Some("high"),
            Some(true),
        );
        assert_eq!(
            payload["extra_body"]["google"]["thinking_config"],
            json!({"include_thoughts":true,"thinking_level":"high"})
        );
        assert!(payload.get("reasoning_effort").is_none());
        for (base, enabled) in [
            ("https://example.com", true),
            ("https://generativelanguage.googleapis.com", false),
        ] {
            let mut p = json!({});
            include_google_thoughts(
                &mut p,
                base,
                "gemini-4-hydrogen",
                &support,
                Some("high"),
                Some(enabled),
            );
            assert!(p.get("extra_body").is_none());
        }
    }

    #[test]
    fn google_summary_converts_legacy_budget_without_conflicting_effort() {
        let mut payload=json!({"reasoning_effort":"medium"});
        include_google_thoughts(&mut payload,"https://generativelanguage.googleapis.com/v1beta/openai","gemini-2.5-pro",&json!({"mode":"levels"}),Some("medium"),Some(true));
        assert!(payload.get("reasoning_effort").is_none());
        assert_eq!(payload["extra_body"]["google"]["thinking_config"],json!({"include_thoughts":true,"thinking_budget":8192}));
    }
    #[test]
    fn structured_reasoning_is_visible_without_encrypted_data() {
        assert_eq!(
            api_reasoning_text(
                &json!({"reasoning":"","reasoning_details":[{"type":"reasoning.summary","summary":"Summary"},{"type":"reasoning.encrypted","data":"secret"}]})
            ),
            "Summary"
        );
        assert_eq!(
            api_reasoning_text(
                &json!({"reasoning":"text","reasoning_details":[{"type":"reasoning.text","text":"text"}]})
            ),
            "text"
        );
    }
    #[test]
    fn openrouter_catalog_toggle_uses_native_reasoning_control() {
        let support =
            documented_api_thinking("https://openrouter.ai/api/v1", "moonshotai/kimi-k2.5");
        assert_eq!(support["mode"], "toggle");
        for enabled in [true, false] {
            let mut payload = json!({});
            apply_api_thinking(&mut payload, &support, None, Some(enabled));
            assert_eq!(payload["reasoning"]["enabled"], enabled);
            assert_eq!(payload["provider"]["require_parameters"], true);
        }
        let mut payload = json!({});
        apply_api_thinking(&mut payload, &support, None, None);
        assert!(payload.get("reasoning").is_none());
    }

    #[test]
    fn google_levels_and_catalog_toggle_are_combined() {
        let support = documented_api_thinking(
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "gemini-2.5-flash",
        );
        assert!(support["values"]
            .as_array()
            .unwrap()
            .contains(&json!("none")));
        assert!(support["values"]
            .as_array()
            .unwrap()
            .contains(&json!("high")));
        let mut payload = json!({});
        apply_api_thinking(&mut payload, &support, Some("none"), Some(true));
        assert_eq!(payload["reasoning_effort"], "none");
    }

    #[test]
    fn gemma_toggle_sends_documented_google_thinking_config() {
        let base = "https://generativelanguage.googleapis.com/v1beta/openai";
        for model in ["gemma-4-26b-a4b-it", "gemma-4-31b-it"] {
            let controls = documented_api_thinking(base, model);
            assert_eq!(controls["mode"], "toggle");
            assert_eq!(controls["values"], json!([false, true]));
            for (enabled, level) in [(true, "high"), (false, "minimal")] {
                let mut payload = json!({});
                apply_api_thinking(&mut payload, &controls, None, Some(enabled));
                assert_eq!(
                    payload["extra_body"]["google"]["thinking_config"]["thinking_level"],
                    level
                );
                assert!(payload.get("reasoning_effort").is_none());
            }
            let mut automatic = json!({});
            apply_api_thinking(&mut automatic, &controls, None, None);
            assert!(automatic.get("extra_body").is_none());
        }
        assert_eq!(
            documented_api_thinking("https://example.com", "gemma-4-31b-it")["mode"],
            "unknown"
        );
    }

    #[test]
    fn neon_uses_documented_levels_and_rejects_stale_defaults() {
        let base = "https://generativelanguage.googleapis.com/v1beta/openai";
        let controls = documented_api_thinking(base, "gemini-4-neon");
        assert_eq!(
            controls["values"],
            json!(["low", "medium", "high", "xhigh"])
        );
        assert_eq!(controls["default"], "high");
        for level in ["low", "medium", "high", "xhigh"] {
            let mut payload = json!({});
            apply_api_thinking(&mut payload, &controls, Some(level), None);
            assert_eq!(payload["reasoning_effort"], level);
            assert!(payload.get("extra_body").is_none());
        }
        let mut payload = json!({});
        apply_api_thinking(&mut payload, &controls, Some("minimal"), None);
        assert_eq!(payload["reasoning_effort"], "high");
        assert_eq!(
            documented_api_thinking("https://example.com", "gemini-4-neon")["mode"],
            "unknown"
        );
        let mut unknown = json!({});
        apply_api_thinking(
            &mut unknown,
            &documented_api_thinking("https://example.com", "unknown"),
            Some("max"),
            None,
        );
        assert!(unknown.get("reasoning_effort").is_none());
        let metadata = json!({"data":[{"id":"vendor/new-model","reasoning":{"supported_efforts":["low","high","xhigh"]}}]});
        let found = openrouter_thinking(&metadata, "vendor/new-model");
        assert_eq!(found["values"], json!(["low", "high", "xhigh"]));
        let mut sent = json!({});
        apply_api_thinking(&mut sent, &found, Some("xhigh"), None);
        assert_eq!(sent["reasoning"]["effort"], "xhigh");
        assert_eq!(sent["provider"]["require_parameters"], true);
        let mut invalid = json!({});
        apply_api_thinking(&mut invalid, &found, Some("medium"), None);
        assert!(invalid.get("reasoning").is_none());
        assert_eq!(
            openrouter_thinking(
                &json!({"data":[{"id":"vendor/new-model","supported_parameters":["reasoning"]}]}),
                "vendor/new-model"
            )["mode"],
            "unknown"
        );
        let deepseek =
            crate::models_registry::lookup("https://api.deepseek.com/v1", "deepseek-flash")
                .unwrap();
        let mut disabled = json!({});
        apply_api_thinking(&mut disabled, &deepseek, Some("none"), None);
        assert_eq!(disabled["reasoning_effort"], "none");
        let mut maximum = json!({});
        apply_api_thinking(&mut maximum, &deepseek, Some("max"), None);
        assert_eq!(maximum["reasoning_effort"], "max");
        let openai =
            crate::models_registry::lookup("https://api.openai.com/v1", "gpt-6.2-sol").unwrap();
        let mut choice = json!({});
        apply_api_thinking(&mut choice, &openai, Some("high"), None);
        assert_eq!(choice["reasoning_effort"], "high");
    }

    #[test]
    fn extracts_context_length_from_various_provider_schemas() {
        assert_eq!(
            extract_context_length(&json!({"id": "a", "context_length": 2000000})),
            Some(2_000_000)
        );
        assert_eq!(
            extract_context_length(&json!({"id": "b", "inputTokenLimit": 1048576})),
            Some(1_048_576)
        );
        assert_eq!(
            extract_context_length(&json!({"id": "c", "top_provider": {"context_length": 131072}})),
            Some(131_072)
        );
        assert_eq!(extract_context_length(&json!({"id": "d"})), None);
    }

    #[test]
    fn splits_streaming_thought_tags_across_chunks() {
        let mut splitter = ThoughtTagSplitter::default();
        let (t1, c1) = splitter.push("<thou");
        assert!(t1.is_empty() && c1.is_empty());
        let (t2, c2) = splitter.push("ght>Step 1</tho");
        assert_eq!(t2, "Step 1");
        assert!(c2.is_empty());
        let (t3, c3) = splitter.push("ught>Answer!");
        assert!(t3.is_empty());
        assert_eq!(c3, "Answer!");
        let (tf, cf) = splitter.flush();
        assert!(tf.is_empty() && cf.is_empty());

        // Stray closing tag when opening tag was handled via is_google_thought
        let (t4, c4) = splitter.push("</thought>- Bullet 1");
        assert!(t4.is_empty());
        assert_eq!(c4, "- Bullet 1");
    }

    #[test]
    fn merges_parallel_and_repeated_tool_call_deltas_without_duplication() {
        // Case 1: Two parallel calls both sent with index 0 (or missing index) and distinct IDs
        let mut calls = Vec::new();
        merge_streamed_tool_call(
            &mut calls,
            &json!({"index": 0, "id": "call_1", "function": {"name": "read_web_page", "arguments": "{\"url\":\"https://a.test\"}"}}),
        );
        merge_streamed_tool_call(
            &mut calls,
            &json!({"index": 0, "id": "call_2", "function": {"name": "read_web_page", "arguments": "{\"url\":\"https://b.test\"}"}}),
        );
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].name, "read_web_page");
        assert_eq!(calls[1].name, "read_web_page");

        // Case 2: Repeated full name across chunks for same call never becomes read_web_pageread_web_page
        let mut repeated = Vec::new();
        merge_streamed_tool_call(
            &mut repeated,
            &json!({"index": 0, "id": "call_1", "function": {"name": "read_web_page", "arguments": "{\"url\":"}}),
        );
        merge_streamed_tool_call(
            &mut repeated,
            &json!({"index": 0, "id": "call_1", "function": {"name": "read_web_page", "arguments": "\"https://a.test\"}"}}),
        );
        assert_eq!(repeated.len(), 1);
        assert_eq!(repeated[0].name, "read_web_page");
        assert_eq!(repeated[0].args, "{\"url\":\"https://a.test\"}");

        // Case 3: Normal OpenAI split name chunks still concatenate
        let mut split = Vec::new();
        merge_streamed_tool_call(
            &mut split,
            &json!({"index": 0, "id": "call_3", "function": {"name": "web_", "arguments": ""}}),
        );
        merge_streamed_tool_call(
            &mut split,
            &json!({"index": 0, "function": {"name": "search", "arguments": "{\"query\":\"hi\"}"}}),
        );
        assert_eq!(split.len(), 1);
        assert_eq!(split[0].name, "web_search");
    }

    #[test]
    fn extracts_input_and_output_modalities_separately() {
        let openrouter_item = json!({
            "id": "google/gemini-2.5-flash-image",
            "architecture": {
                "input_modalities": ["text", "image", "audio", "video"],
                "output_modalities": ["text", "image"]
            }
        });
        let mods = extract_modalities(&openrouter_item).expect("modalities");
        assert_eq!(mods.input, vec!["text", "image", "audio", "video"]);
        assert_eq!(mods.output, vec!["text", "image"]);

        let vision_only = json!({"id": "m", "capabilities": {"vision": true}});
        let vm = extract_modalities(&vision_only).expect("vision");
        assert_eq!(vm.input, vec!["text", "image"]);
        assert_eq!(vm.output, vec!["text"]);

        let empty = json!({"id": "unknown-model"});
        assert!(extract_modalities(&empty).is_none());
    }

    #[test]
    fn classifies_distinct_api_http_errors() {
        let auth = classify_api_http_error(reqwest::StatusCode::UNAUTHORIZED, r#"{"error":{"message":"bad key"}}"#);
        assert!(auth.contains("Неверный API-ключ"));
        let pay = classify_api_http_error(reqwest::StatusCode::PAYMENT_REQUIRED, r#"{"error":{"message":"no credits"}}"#);
        assert!(pay.contains("Недостаточно средств"));
        let limit = classify_api_http_error(reqwest::StatusCode::TOO_MANY_REQUESTS, r#"{"error":{"message":"rate limit"}}"#);
        assert!(limit.contains("Превышен лимит"));
        let img = classify_api_http_error(reqwest::StatusCode::BAD_REQUEST, r#"{"error":{"message":"image input not supported"}}"#);
        assert!(img.contains("изображениями"));
        let tools = classify_api_http_error(reqwest::StatusCode::BAD_REQUEST, r#"{"error":{"message":"tools are not supported"}}"#);
        assert!(tools.contains("инструментов"));
    }
}
