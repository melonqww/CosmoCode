//! Incremental tool-call and thought-tag decoding shared with local inference.
use serde_json::Value;

#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub(crate) struct StreamedToolCall {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) args: String,
    pub(super) extra_content: Option<Value>,
}

fn looks_like_complete_json_object(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.starts_with('{')
        && trimmed.ends_with('}')
        && serde_json::from_str::<Value>(trimmed).is_ok()
}

pub(crate) fn merge_streamed_tool_call(tool_calls: &mut Vec<StreamedToolCall>, call: &Value) {
    // Remote indexes must never control unbounded allocation (also used by local servers).
    const MAX_TOOL_CALLS: usize = 1024;
    if tool_calls.len() >= MAX_TOOL_CALLS
        || call.get("index").is_some_and(|value| {
            value
                .as_u64()
                .map_or(true, |index| index >= MAX_TOOL_CALLS as u64)
        })
    {
        return;
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn remote_indexes_are_bounded_and_ordinary_calls_survive() {
        let mut calls = Vec::new();
        for malformed in [json!(-1), json!("999"), json!({})] {
            merge_streamed_tool_call(
                &mut calls,
                &json!({"index":malformed,"function":{"name":"ignored"}}),
            );
            assert!(calls.is_empty());
        }
        for index in [1024, u64::MAX] {
            merge_streamed_tool_call(
                &mut calls,
                &json!({"index":index,"function":{"name":"ignored"}}),
            );
            assert!(calls.is_empty());
        }
        merge_streamed_tool_call(
            &mut calls,
            &json!({"index":0,"id":"read-1","function":{"name":"read_file","arguments":"{}"}}),
        );
        assert_eq!(calls[0].name, "read_file");
        merge_streamed_tool_call(
            &mut calls,
            &json!({"index":1023,"id":"last","function":{"name":"boundary","arguments":"{}"}}),
        );
        assert_eq!(calls.len(), 1024);
        assert_eq!(calls[1023].name, "boundary");
        merge_streamed_tool_call(
            &mut calls,
            &json!({"id":"extra","function":{"name":"overflow"}}),
        );
        assert_eq!(calls.len(), 1024);
    }
}
