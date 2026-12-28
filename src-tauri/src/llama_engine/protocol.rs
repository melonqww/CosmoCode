//! Chat serialization, token accounting and bounded stream decoding.
use super::{validate_template_tools, Endpoint};
use serde_json::{json, Value};

pub fn payload(local: &Value) -> Result<Value, String> {
    let mut pending = Vec::<(String, String)>::new();
    let mut messages = Vec::new();
    for (idx, m) in local["messages"]
        .as_array()
        .ok_or("Missing messages")?
        .iter()
        .enumerate()
    {
        let mut message = json!({"role":m["role"],"content":m["content"]});
        if let Some(trace) = m["thinking"].as_str() {
            message["reasoning_content"] = json!(trace)
        }
        if m["role"] == "assistant" {
            pending.clear();
            if let Some(calls) = m["tool_calls"].as_array() {
                let mut mapped = Vec::new();
                for (j, c) in calls.iter().enumerate() {
                    let id = c["id"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .unwrap_or_else(|| format!("call_{idx}_{j}"));
                    let f = &c["function"];
                    let name = f["name"].as_str().ok_or("Missing function name")?;
                    let args = match &f["arguments"] {
                        Value::String(s) => s.clone(),
                        Value::Null => "{}".to_owned(),
                        v => v.to_string(),
                    };
                    pending.push((id.clone(), name.to_owned()));
                    mapped.push(json!({"type":"function","id":id,"function":{"name":name,"arguments":args}}))
                }
                message["tool_calls"] = json!(mapped);
            }
        }
        if m["role"] == "tool" {
            let pos = pending
                .iter()
                .position(|(_, name)| m["tool_name"] == *name)
                .unwrap_or(0);
            if !pending.is_empty() {
                let (id, name) = pending.remove(pos);
                message["tool_call_id"] = json!(id);
                message["name"] = json!(name)
            } else {
                message["tool_call_id"] = json!(format!("result_{idx}"))
            }
        }
        if m["images"].as_array().is_some_and(|a| !a.is_empty())
            || m["videos"].as_array().is_some_and(|a| !a.is_empty())
        {
            let mut parts = vec![json!({"type":"text","text":m["content"]})];
            for image in m["images"].as_array().into_iter().flatten() {
                let data = image.as_str().ok_or("Invalid image payload")?;
                let mime = if data.starts_with("iVBOR") {
                    "png"
                } else if data.starts_with("/9j/") {
                    "jpeg"
                } else if data.starts_with("UklGR") {
                    "webp"
                } else {
                    return Err("Unsupported inline image".into());
                };
                parts.push(json!({"type":"image_url","image_url":{"url":format!("data:image/{mime};base64,{data}")}}));
            }
            for video in m["videos"].as_array().into_iter().flatten() {
                let (_, data, _) = crate::video_input::validate(
                    video["dataUrl"].as_str().ok_or("video_input_format")?,
                )?;
                parts.push(json!({"type":"input_video","input_video":{"data":data}}));
            }
            message["content"] = json!(parts);
        }
        messages.push(message)
    }
    let opts = &local["options"];
    let mut body = json!({"model":"local","stream":true,"stream_options":{"include_usage":true},"cache_prompt":true,"messages":messages,"max_tokens":opts["num_predict"]});
    for key in [
        "temperature",
        "top_p",
        "top_k",
        "min_p",
        "repeat_penalty",
        "repeat_last_n",
        "frequency_penalty",
        "presence_penalty",
        "seed",
        "stop",
    ] {
        if let Some(v) = opts.get(key) {
            body[key] = v.clone()
        }
    }
    if let Some(tools) = local.get("tools") {
        body["tools"] = tools.clone()
    }
    if let Some(format) = local.get("format") {
        body["response_format"] = json!({"type":"json_schema","json_schema":{"name":"result","strict":true,"schema":format}})
    }
    if !local["think"].is_null() {
        let mut kwargs = json!({"enable_thinking":local["think"]!=false});
        if let Some(effort) = local["think"].as_str() {
            kwargs["reasoning_effort"] = json!(effort)
        }
        body["chat_template_kwargs"] = kwargs;
    }
    Ok(body)
}
impl Endpoint {
    pub async fn prompt_tokens(&self, body: &Value) -> Result<u64, String> {
        validate_template_tools(&self.template_caps, body)?;
        if body["messages"]
            .as_array()
            .is_some_and(|a| a.iter().any(|m| m["content"].is_array()))
        {
            return Err("Image tokens depend on projector".into());
        }
        let template = self.json("/apply-template", body).await?;
        self.tokenize(
            template["prompt"].as_str().ok_or("No rendered prompt")?,
            true,
        )
        .await
    }
}
#[derive(Default)]
struct ControlTokenFilter {
    pending: String,
}

impl ControlTokenFilter {
    const TOKENS: [&'static str; 5] = [
        "<|im_end|>",
        "<|endoftext|>",
        "<|eot_id|>",
        "<｜end▁of▁sentence｜>",
        "<|end|>",
    ];

    fn push(&mut self, piece: &str) -> String {
        if piece.is_empty() && self.pending.is_empty() {
            return String::new();
        }
        self.pending.push_str(piece);
        let mut out = String::new();
        loop {
            let mut next_match: Option<(usize, usize)> = None;
            for tok in Self::TOKENS {
                if let Some(pos) = self.pending.find(tok) {
                    if next_match.map(|(best, _)| pos < best).unwrap_or(true) {
                        next_match = Some((pos, tok.len()));
                    }
                }
            }
            if let Some((idx, len)) = next_match {
                out.push_str(&self.pending[..idx]);
                self.pending.drain(..idx + len);
            } else {
                let keep = Self::trailing_prefix(&self.pending);
                let emit_len = self.pending.len() - keep;
                if emit_len > 0 {
                    out.push_str(&self.pending[..emit_len]);
                    self.pending.drain(..emit_len);
                }
                break;
            }
        }
        out
    }

    fn flush(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        let mut rest = std::mem::take(&mut self.pending);
        for tok in Self::TOKENS {
            if rest.contains(tok) {
                rest = rest.replace(tok, "");
            }
        }
        rest
    }

    fn trailing_prefix(s: &str) -> usize {
        let mut best = 0;
        for tok in Self::TOKENS {
            let max_check = (tok.len() - 1).min(s.len());
            for len in 1..=max_check {
                if s.is_char_boundary(s.len() - len) && tok.starts_with(&s[s.len() - len..]) {
                    best = best.max(len);
                }
            }
        }
        best
    }
}

#[derive(Default)]
pub(super) struct Decoder {
    calls: Vec<crate::api_inference::StreamedToolCall>,
    usage: Value,
    timings: Value,
    reason: Option<String>,
    first_token: Option<std::time::Instant>,
    thought_splitter: crate::api_inference::ThoughtTagSplitter,
    control_filter: ControlTokenFilter,
}
impl Decoder {
    pub(super) fn event(&mut self, line: &[u8]) -> Result<Option<Value>, String> {
        let line = std::str::from_utf8(line).map_err(|e| e.to_string())?.trim();
        let Some(data) = line.strip_prefix("data:").map(str::trim) else {
            return Ok(None);
        };
        if data == "[DONE]" {
            let reason = self
                .reason
                .take()
                .ok_or("llama-server завершил поток без finish_reason")?;
            let (flushed_thinking, flushed_raw_content) = self.thought_splitter.flush();
            let mut flushed_content = self.control_filter.push(&flushed_raw_content);
            flushed_content.push_str(&self.control_filter.flush());
            let mut calls = Vec::new();
            if reason != "length" {
                for (i, c) in self.calls.drain(..).enumerate() {
                    let args: Value = if c.args.trim().is_empty() {
                        json!({})
                    } else {
                        serde_json::from_str(&c.args)
                            .map_err(|_| "Неполные аргументы инструмента")?
                    };
                    if !args.is_object() || c.name.is_empty() {
                        return Err("Некорректный вызов инструмента".into());
                    }
                    calls.push(json!({"id":if c.id.is_empty(){format!("call_{i}")}else{c.id},"function":{"name":c.name,"arguments":args}}))
                }
            }
            let ns = |k: &str| {
                self.timings[k]
                    .as_f64()
                    .filter(|v| v.is_finite() && *v >= 0.)
                    .map(|v| (v * 1e6) as u64)
            };
            return Ok(Some(
                json!({"done":true,"done_reason":reason,"message":{"content":flushed_content,"thinking":flushed_thinking,"tool_calls":calls},
 "prompt_eval_count":self.usage["prompt_tokens"].as_u64().or_else(||self.timings["prompt_n"].as_u64().map(|n|n.saturating_add(self.timings["cache_n"].as_u64().unwrap_or(0)))),
 "eval_count":self.usage["completion_tokens"].as_u64().or_else(||self.timings["predicted_n"].as_u64()),
 "eval_duration":ns("predicted_ms"),"prompt_eval_duration":ns("prompt_ms"),"cached_input_tokens":self.timings["cache_n"].as_u64(),"new_input_tokens":self.timings["prompt_n"].as_u64(),"draft_tokens":self.timings["draft_n"].as_u64(),"accepted_draft_tokens":self.timings["draft_n_accepted"].as_u64()}),
            ));
        }
        let v: Value = serde_json::from_str(data).map_err(|e| e.to_string())?;
        if !v["error"].is_null() {
            return Err(v["error"]["message"]
                .as_str()
                .unwrap_or("llama-server stream error")
                .into());
        }
        if v["usage"].is_object() {
            self.usage = v["usage"].clone()
        }
        if v["timings"].is_object() {
            self.timings = v["timings"].clone()
        }
        let choice = &v["choices"][0];
        if let Some(reason) = choice["finish_reason"].as_str() {
            self.reason = Some(reason.to_owned())
        }
        let d = &choice["delta"];
        if let Some(calls) = d["tool_calls"].as_array() {
            for c in calls {
                if c["index"].as_u64().is_some_and(|n| n >= 128) || self.calls.len() > 128 {
                    return Err("Too many tool calls".into());
                }
                crate::api_inference::merge_streamed_tool_call(&mut self.calls, c)
            }
        }
        let structured_thinking = d["reasoning_content"]
            .as_str()
            .or_else(|| d["reasoning"].as_str())
            .or_else(|| d["thinking"].as_str())
            .unwrap_or("");
        let raw_text = d["content"].as_str().unwrap_or("");
        if self.first_token.is_none()
            && (!raw_text.is_empty()
                || !structured_thinking.is_empty()
                || d["tool_calls"]
                    .as_array()
                    .is_some_and(|calls| !calls.is_empty()))
        {
            self.first_token = Some(std::time::Instant::now());
        }
        let (inline_thinking, split_content) = if raw_text.is_empty() {
            (String::new(), String::new())
        } else {
            self.thought_splitter.push(raw_text)
        };
        let text = self.control_filter.push(&split_content);
        let mut thinking = String::with_capacity(structured_thinking.len() + inline_thinking.len());
        thinking.push_str(structured_thinking);
        thinking.push_str(&inline_thinking);
        if text.is_empty() && thinking.is_empty() {
            return Ok(None);
        }
        Ok(Some(
            json!({"done":false,"message":{"content":text,"thinking":thinking}}),
        ))
    }
}
pub struct Stream {
    response: reqwest::Response,
    buffer: Vec<u8>,
    decoder: Decoder,
    total: usize,
    started: std::time::Instant,
}
impl Stream {
    pub async fn start(ep: &Endpoint, body: &Value) -> Result<Self, String> {
        let started = std::time::Instant::now();
        Ok(Self {
            response: ep.post(body).await?,
            buffer: Vec::new(),
            decoder: Decoder::default(),
            total: 0,
            started,
        })
    }
    fn finish_metrics(&self, value: &mut Value) {
        if value["done"] == true {
            value["total_duration"] =
                json!(self.started.elapsed().as_nanos().min(u64::MAX as u128) as u64);
            value["time_to_first_token_ns"] = json!(self.decoder.first_token.map(|t| t
                .duration_since(self.started)
                .as_nanos()
                .min(u64::MAX as u128)
                as u64));
        }
    }
    pub async fn next(&mut self) -> Result<Value, String> {
        loop {
            while let Some(end) = self.buffer.iter().position(|b| *b == b'\n') {
                let line = self.buffer.drain(..=end).collect::<Vec<_>>();
                if let Some(mut v) = self.decoder.event(&line)? {
                    self.finish_metrics(&mut v);
                    return Ok(v);
                }
            }
            match self.response.chunk().await.map_err(|e| e.to_string())? {
                Some(bytes) => {
                    self.total += bytes.len();
                    if self.total > 32 * 1024 * 1024 {
                        return Err("llama-server response too large".into());
                    }
                    self.buffer.extend_from_slice(&bytes)
                }
                None => {
                    if !self.buffer.is_empty() {
                        if let Some(mut v) =
                            self.decoder.event(&std::mem::take(&mut self.buffer))?
                        {
                            self.finish_metrics(&mut v);
                            return Ok(v);
                        }
                    }
                    return Err("Поток llama-server оборвался до [DONE]".into());
                }
            }
        }
    }
}
