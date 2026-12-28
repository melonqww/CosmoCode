//! Streaming request lifecycle: cancellation, bounded retry, decoding and usage reporting.
use super::decoder::{merge_streamed_tool_call, StreamedToolCall, ThoughtTagSplitter};
use super::http::{build_stream_client, classify_authenticated_api_error, normalize_base_url};
use super::reasoning::{
    api_reasoning_text, apply_api_thinking, documented_api_thinking, include_google_thoughts,
    strip_thought_tags,
};
use super::{model_thinking_support_inner, CancelGuard, API_CANCELS};
use serde_json::{json, Value};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle};
use tokio::sync::Notify;

// Preserve the established IPC/runtime argument contract; callers are regression-tested.
#[allow(clippy::too_many_arguments)]
pub(super) async fn stream_chat(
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

    let has_video = crate::video_input::has_video(&messages);
    if has_video {
        tokio::select! {biased;_=cancel.notified()=>return Err("video_input_cancelled".into()),r=crate::video_input::api_capability(&base,&model,&api_key)=>r?};
    }
    let client = build_stream_client()?;
    if base == "https://generativelanguage.googleapis.com/v1beta/openai"
        && crate::video_input::has_video(&messages)
    {
        let mut meter = crate::token_usage::Meter::start(
            &app,
            &request_id,
            model.trim(),
            purpose.as_deref().unwrap_or("chat"),
            false,
            context_limit.unwrap_or(0),
            json!({}),
        );
        meter.mark_api(&base_url, &model);
        let start = Instant::now();
        let (text, input, output, done_reason) = crate::video_input::google_exchange(
            &client,
            &model,
            &api_key,
            &messages,
            max_tokens,
            cancel.as_ref(),
        )
        .await?;
        let elapsed = start.elapsed().as_nanos().min(u64::MAX as u128) as u64;
        meter.complete(&json!({"done":true,"prompt_eval_count":if input>0{Some(input)}else{None},"eval_count":if output>0{Some(output)}else{None},"total_duration":elapsed}));
        let result = json!({"content":text,"thinking":"","done":true,"stage":"answer","resetContent":false,"doneReason":done_reason,"promptTokens":input,"outputTokens":output,"contextTokens":input+output,"toolCalls":[]});
        let _=on_event.send(json!({"content":text,"thinking":"","done":false,"stage":"answer","resetContent":false,"doneReason":"","promptTokens":input,"outputTokens":output,"contextTokens":input+output}));
        let _=on_event.send(json!({"content":"","thinking":"","done":true,"stage":"answer","resetContent":false,"doneReason":done_reason,"promptTokens":input,"outputTokens":output,"contextTokens":input+output,"toolCalls":[]}));
        return Ok(result);
    }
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
        let capabilities =
            model_thinking_support_inner(base.clone(), api_key.clone(), model.clone())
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
            model_thinking_support_inner(base.clone(), api_key.clone(), model.clone()).await?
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
        if has_video {
            return Err(format!("video_input_http_{}", status.as_u16()));
        }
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
                return Err(classify_authenticated_api_error(status, &retry_text, key));
            }
        } else {
            return Err(classify_authenticated_api_error(status, &text, key));
        }
    }

    if resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("audio/"))
    {
        return Err("audio_protocol_unsupported".into());
    }
    let mut content = String::new();
    let mut thinking = String::new();
    let mut tag_splitter = ThoughtTagSplitter::default();
    let mut tool_calls: Vec<StreamedToolCall> = Vec::new();
    let mut buffer: Vec<u8> = Vec::new();
    let mut prompt_tokens: u64 = 0;
    let mut output_tokens: u64 = 0;
    let mut done_reason = String::new();
    let mut seen_done = false;
    let mut unsupported_audio = false;
    let mut has_usage = false;
    let mut input_known = false;
    let mut output_known = false;
    let mut cached_input_tokens: Option<u64> = None;
    let mut confirmed_cost_usd: Option<f64> = None;

    'response: loop {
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
            if data.is_empty() {
                continue;
            }
            if data == "[DONE]" {
                seen_done = true;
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
                confirmed_cost_usd = usage
                    .get("cost")
                    .or_else(|| usage.get("total_cost"))
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite() && *v >= 0.0)
                    .or(confirmed_cost_usd);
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
            // HTTP 200 only means the SSE connection opened. Providers can fail after
            // having delivered partial text. Stop before executing any partial tool calls;
            // the ordinary error path preserves text already delivered to the UI.
            if provider_stream_failed(&parsed) {
                done_reason = "error".into();
                break 'response;
            }
            let Some(delta) = parsed.pointer("/choices/0/delta") else {
                continue;
            };
            if contains_unsupported_audio(delta) {
                unsupported_audio = true;
            }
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

    ensure_stream_completed(
        seen_done,
        &done_reason,
        !content.is_empty() || !thinking.is_empty(),
    )?;

    if unsupported_audio {
        return Err("audio_protocol_unsupported".into());
    }
    let formatted_calls = finalize_tool_calls(tool_calls, &done_reason)?;

    let total_context = prompt_tokens + output_tokens;
    let elapsed_ns = started.elapsed().as_nanos().min(u64::MAX as u128) as u64;
    if has_usage || confirmed_cost_usd.is_some() {
        meter.complete(&json!({
            "done": true,
            "prompt_eval_count": if input_known {Some(prompt_tokens)}else{None},
            "eval_count": if output_known {Some(output_tokens)}else{None},
            "cached_input_tokens": cached_input_tokens,
            "confirmed_cost_usd": confirmed_cost_usd,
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

fn contains_unsupported_audio(delta: &Value) -> bool {
    delta.get("audio").is_some_and(|v| !v.is_null())
        || delta
            .get("content")
            .and_then(Value::as_array)
            .is_some_and(|parts| {
                parts.iter().any(|p| {
                    matches!(
                        p["type"].as_str(),
                        Some("audio" | "output_audio" | "audio_url")
                    )
                })
            })
}
fn provider_stream_failed(parsed: &Value) -> bool {
    parsed.get("error").is_some_and(|v| !v.is_null())
        || parsed
            .pointer("/choices/0/error")
            .is_some_and(|v| !v.is_null())
        || matches!(
            parsed
                .pointer("/choices/0/finish_reason")
                .and_then(Value::as_str),
            Some("error" | "content_filter")
        )
}

fn ensure_stream_completed(
    seen_done: bool,
    done_reason: &str,
    has_partial: bool,
) -> Result<(), String> {
    if !done_reason.is_empty()
        && !matches!(
            done_reason,
            "stop" | "length" | "tool_calls" | "function_call"
        )
    {
        return Err(if has_partial {
            "Провайдер API прервал ответ. Уже полученный текст сохранён. Повторный запрос может быть тарифицирован провайдером заново."
        } else {
            "Провайдер API завершил запрос с ошибкой. Повторный запрос может быть тарифицирован провайдером заново."
        }.into());
    }
    if seen_done || !done_reason.is_empty() {
        return Ok(());
    }
    if has_partial {
        return Err("Поток ответа API завершился неожиданно. Уже полученный текст сохранён. Повторный запрос может быть тарифицирован провайдером заново.".into());
    }
    Err("Поток ответа API завершился без ответа. Если провайдер успел обработать запрос, повторная отправка может быть тарифицирована заново.".into())
}

fn finalize_tool_calls(
    tool_calls: Vec<StreamedToolCall>,
    done_reason: &str,
) -> Result<Vec<Value>, String> {
    if done_reason == "length" {
        return Ok(Vec::new());
    }
    let mut formatted_calls = Vec::new();
    for (idx, tc) in tool_calls
        .into_iter()
        .filter(|tc| !tc.name.is_empty())
        .enumerate()
    {
        let parsed_args: Value = if tc.args.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str::<Value>(&tc.args)
                .map_err(|_| "Неполные аргументы инструмента".to_owned())?
        };
        if !parsed_args.is_object() {
            return Err("Некорректный вызов инструмента".into());
        }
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
        formatted_calls.push(obj);
    }
    Ok(formatted_calls)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audio_delta_is_not_a_successful_empty_text_or_tool_response() {
        assert!(contains_unsupported_audio(
            &json!({"audio":{"data":"fixture","transcript":"text"}})
        ));
        assert!(contains_unsupported_audio(
            &json!({"content":[{"type":"output_audio","data":"fixture"}]})
        ));
        assert!(!contains_unsupported_audio(
            &json!({"content":"ordinary text"})
        ));
        assert!(!contains_unsupported_audio(
            &json!({"tool_calls":[{"index":0,"function":{"name":"fixture"}}],"audio":null})
        ));
        assert!(!contains_unsupported_audio(&json!({})));
    }
    #[test]
    fn premature_stream_eof_is_rejected_while_done_or_finish_reason_succeeds() {
        assert!(ensure_stream_completed(true, "", false).is_ok());
        assert!(ensure_stream_completed(false, "stop", false).is_ok());
        let partial_err = ensure_stream_completed(false, "", true).unwrap_err();
        assert!(partial_err.contains("сохранён"));
        let empty_err = ensure_stream_completed(false, "", false).unwrap_err();
        assert!(empty_err.contains("без ответа"));
    }

    #[test]
    fn provider_errors_are_never_success_even_with_done_or_partial_text() {
        assert!(provider_stream_failed(
            &json!({"error":{"code":429},"choices":[{"finish_reason":"error","delta":{"content":""}}]})
        ));
        assert!(provider_stream_failed(&json!({"error":{"code":502}})));
        assert!(provider_stream_failed(
            &json!({"choices":[{"error":{"code":502}}]})
        ));
        assert!(provider_stream_failed(
            &json!({"choices":[{"finish_reason":"content_filter"}]})
        ));
        assert!(!provider_stream_failed(
            &json!({"choices":[{"finish_reason":"length"}],"error":null})
        ));
        for reason in ["error", "content_filter", "unknown"] {
            assert!(ensure_stream_completed(true, reason, true)
                .unwrap_err()
                .contains("сохранён"));
            assert!(ensure_stream_completed(false, reason, false).is_err());
        }
    }

    #[test]
    fn api_tool_calls_reject_malformed_json_and_drop_length_truncated_calls() {
        let truncated = vec![StreamedToolCall {
            id: "call_1".into(),
            name: "write_file".into(),
            args: "{\"path\":\"a.txt\"".into(),
            extra_content: None,
        }];
        assert_eq!(
            finalize_tool_calls(truncated.clone(), "length").unwrap(),
            Vec::<Value>::new()
        );
        assert!(finalize_tool_calls(truncated, "tool_calls").is_err());

        let non_object = vec![StreamedToolCall {
            id: "call_2".into(),
            name: "write_file".into(),
            args: "[1,2,3]".into(),
            extra_content: None,
        }];
        assert!(finalize_tool_calls(non_object, "tool_calls").is_err());

        let valid = vec![
            StreamedToolCall {
                id: "".into(),
                name: "list_directory".into(),
                args: "".into(),
                extra_content: None,
            },
            StreamedToolCall {
                id: "call_ok".into(),
                name: "read_text_file".into(),
                args: r#"{"path":"README.md"}"#.into(),
                extra_content: Some(json!({"sig":"abc"})),
            },
        ];
        let out = finalize_tool_calls(valid, "tool_calls").unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(out[0]["id"], "call_0");
        assert_eq!(out[0]["function"]["arguments"], json!({}));
        assert_eq!(out[1]["id"], "call_ok");
        assert_eq!(out[1]["function"]["arguments"]["path"], "README.md");
        assert_eq!(out[1]["extra_content"]["sig"], "abc");
    }
}
