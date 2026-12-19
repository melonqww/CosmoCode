//! Vocab-only metadata loaded directly from local GGUF headers. No inference or weight download.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tokenizers::Tokenizer;
#[derive(Clone)]
pub struct Profile {
    pub tokenizer: Option<Arc<Tokenizer>>,
    pub framing: Framing,
    pub digest: String,
    pub checked: Instant,
}
#[derive(Clone, Copy, PartialEq)]
pub enum Framing {
    ChatMl,
    Llama3,
    Deepseek,
    Generic,
}
static PROFILES: OnceLock<Mutex<HashMap<String, Profile>>> = OnceLock::new();
static LOADING: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
fn profiles() -> &'static Mutex<HashMap<String, Profile>> {
    PROFILES.get_or_init(Default::default)
}
pub fn profile(model: &str) -> Option<Profile> {
    profiles().lock().ok()?.get(model).cloned()
}
pub fn from_metadata(show: &Value) -> Result<(Option<Arc<Tokenizer>>, Framing), String> {
    let info = &show["model_info"];
    let pre = info["tokenizer.ggml.pre"].as_str().unwrap_or("");
    let template = show["template"].as_str().unwrap_or("");
    let framing = if template.contains("<|im_start|>") {
        Framing::ChatMl
    } else if template.contains("<|start_header_id|>") {
        Framing::Llama3
    } else if template.contains("<｜User｜>") && template.contains("<｜Assistant｜>") {
        Framing::Deepseek
    } else {
        Framing::Generic
    };
    if info["tokenizer.ggml.model"] != "gpt2"
        || !matches!(
            pre,
            "qwen2" | "deepseek-r1-qwen" | "qwen35" | "llama-bpe" | "llama3" | "llama-v3"
        )
    {
        return Ok((None, framing));
    }
    let tokens = info["tokenizer.ggml.tokens"]
        .as_array()
        .ok_or("Missing vocabulary")?;
    let merges = info["tokenizer.ggml.merges"]
        .as_array()
        .ok_or("Missing merges")?;
    if tokens.len() > 300_000 || merges.len() > 500_000 {
        return Err("Tokenizer metadata exceeds limits".into());
    }
    let mut data: Value =
        serde_json::from_slice(include_bytes!("../resources/qwen35/tokenizer.json"))
            .map_err(|e| e.to_string())?;
    let mut vocab = serde_json::Map::new();
    let mut added = vec![];
    for (id, token) in tokens.iter().enumerate() {
        let text = token.as_str().ok_or("Invalid vocabulary")?;
        if vocab.insert(text.into(), json!(id)).is_some() {
            return Err("Duplicate vocabulary entry".into());
        }
        if matches!(
            info["tokenizer.ggml.token_type"]
                .get(id)
                .and_then(Value::as_u64),
            Some(3 | 4)
        ) {
            added.push(json!({"id":id,"content":text,"single_word":false,"lstrip":false,"rstrip":false,"normalized":false,"special":true}));
        }
    }
    let llama = matches!(pre, "llama-bpe" | "llama3" | "llama-v3");
    let pattern = if pre == "qwen35" {
        data["pre_tokenizer"]["pretokenizers"][0]["pattern"]["Regex"]
            .as_str()
            .unwrap_or("")
            .to_owned()
    } else {
        format!(
            r"(?i:'s|'t|'re|'ve|'m|'ll|'d)|[^\r\n\p{{L}}\p{{N}}]?\p{{L}}+|\p{{N}}{}| ?[^\s\p{{L}}\p{{N}}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+",
            if llama { "{1,3}" } else { "" }
        )
    };
    data["normalizer"] = Value::Null;
    data["post_processor"] = Value::Null;
    data["added_tokens"] = json!(added);
    data["pre_tokenizer"]["pretokenizers"][0]["pattern"]["Regex"] = json!(pattern);
    data["model"]["vocab"] = Value::Object(vocab);
    data["model"]["ignore_merges"] = json!(llama);
    data["model"]["merges"] = json!(merges
        .iter()
        .map(|m| m
            .as_str()
            .and_then(|m| m.split_once(' '))
            .map(|(a, b)| json!([a, b]))
            .ok_or("Invalid merge"))
        .collect::<Result<Vec<_>, _>>()?);
    let tokenizer = Tokenizer::from_bytes(serde_json::to_vec(&data).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    Ok((Some(Arc::new(tokenizer)), framing))
}
pub async fn prepare_from_gguf(model: &str, path: PathBuf, digest: String) {
    if profile(model).is_some_and(|p| {
        p.digest == digest && !digest.is_empty() && p.checked.elapsed() < Duration::from_secs(300)
    }) {
        return;
    }
    let _loading = LOADING.get_or_init(Default::default).lock().await;
    if profile(model).is_some_and(|p| {
        p.digest == digest && !digest.is_empty() && p.checked.elapsed() < Duration::from_secs(300)
    }) {
        return;
    }
    let old = profile(model);
    if let Some(old) = old
        .as_ref()
        .filter(|old| !digest.is_empty() && old.digest == digest)
    {
        if let Ok(mut entries) = profiles().lock() {
            entries.insert(
                model.to_owned(),
                Profile {
                    checked: Instant::now(),
                    ..old.clone()
                },
            );
        }
        return;
    }
    let model = model.to_owned();
    let digest_clone = digest.clone();
    let fetched = tokio::task::spawn_blocking(move || {
        let show = crate::gguf::read_tokenizer_metadata(&path).map_err(|e| e.to_string())?;
        let (tokenizer, framing) = from_metadata(&show)?;
        Ok::<Profile, String>(Profile {
            tokenizer,
            framing,
            digest: digest_clone,
            checked: Instant::now(),
        })
    })
    .await
    .map_err(|e| e.to_string())
    .and_then(|res| res);
    let next = fetched.unwrap_or(Profile {
        tokenizer: None,
        framing: Framing::Generic,
        digest,
        checked: Instant::now(),
    });
    if let Ok(mut entries) = profiles().lock() {
        if entries.len() >= 4 {
            if let Some(oldest) = entries
                .iter()
                .min_by_key(|(_, p)| p.checked)
                .map(|(name, _)| name.clone())
            {
                entries.remove(&oldest);
            }
        }
        entries.insert(model, next);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn push_str(buf: &mut Vec<u8>, s: &str) {
        buf.extend_from_slice(&(s.len() as u64).to_le_bytes());
        buf.extend_from_slice(s.as_bytes());
    }
    fn write_synthetic_gguf(path: &std::path::Path) {
        let mut buf = Vec::new();
        buf.extend_from_slice(b"GGUF");
        buf.extend_from_slice(&3u32.to_le_bytes()); // version 3
        buf.extend_from_slice(&1u64.to_le_bytes()); // tensor_count = 1
        buf.extend_from_slice(&6u64.to_le_bytes()); // kv_count = 6

        // 1. tokenizer.chat_template (string = 8)
        push_str(&mut buf, "tokenizer.chat_template");
        buf.extend_from_slice(&8u32.to_le_bytes());
        push_str(&mut buf, "<|im_start|>user\n{{ content }}<|im_end|>");

        // 2. tokenizer.ggml.model (string = 8)
        push_str(&mut buf, "tokenizer.ggml.model");
        buf.extend_from_slice(&8u32.to_le_bytes());
        push_str(&mut buf, "gpt2");

        // 3. tokenizer.ggml.pre (string = 8)
        push_str(&mut buf, "tokenizer.ggml.pre");
        buf.extend_from_slice(&8u32.to_le_bytes());
        push_str(&mut buf, "qwen2");

        // 4. tokenizer.ggml.tokens (array = 9 of string = 8)
        let tokens = ["a", "b", "ab", "c", "<|im_start|>"];
        push_str(&mut buf, "tokenizer.ggml.tokens");
        buf.extend_from_slice(&9u32.to_le_bytes());
        buf.extend_from_slice(&8u32.to_le_bytes());
        buf.extend_from_slice(&(tokens.len() as u64).to_le_bytes());
        for t in tokens {
            push_str(&mut buf, t);
        }

        // 5. tokenizer.ggml.merges (array = 9 of string = 8)
        let merges = ["a b"];
        push_str(&mut buf, "tokenizer.ggml.merges");
        buf.extend_from_slice(&9u32.to_le_bytes());
        buf.extend_from_slice(&8u32.to_le_bytes());
        buf.extend_from_slice(&(merges.len() as u64).to_le_bytes());
        for m in merges {
            push_str(&mut buf, m);
        }

        // 6. tokenizer.ggml.token_type (array = 9 of i32 = 5)
        let types: [i32; 5] = [1, 1, 1, 1, 3];
        push_str(&mut buf, "tokenizer.ggml.token_type");
        buf.extend_from_slice(&9u32.to_le_bytes());
        buf.extend_from_slice(&5u32.to_le_bytes());
        buf.extend_from_slice(&(types.len() as u64).to_le_bytes());
        for ty in types {
            buf.extend_from_slice(&ty.to_le_bytes());
        }

        std::fs::write(path, buf).unwrap();
    }
    #[test]
    fn unsupported_tokenizers_remain_explicit_estimates() {
        assert!(from_metadata(
            &json!({"model_info":{"tokenizer.ggml.model":"llama","tokenizer.ggml.pre":"unknown"}})
        )
        .unwrap()
        .0
        .is_none());
        assert!(from_metadata(&json!({"model_info":{"tokenizer.ggml.model":"gpt2","tokenizer.ggml.pre":"qwen2","tokenizer.ggml.tokens":["duplicate","duplicate"],"tokenizer.ggml.merges":[]}})).is_err());
    }
    #[tokio::test]
    async fn prepares_tokenizer_directly_from_gguf_without_ollama() {
        let dir = std::env::temp_dir().join(format!(
            "cosmocode-gguf-tok-test-{}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("synthetic.gguf");
        write_synthetic_gguf(&path);

        let model = "synthetic-local:test";
        prepare_from_gguf(model, path.clone(), "digest-v1".into()).await;
        let registered = profile(model).expect("GGUF tokenizer profile should register");
        assert!(registered.tokenizer.is_some());
        assert!(registered.framing == Framing::ChatMl);
        let count = crate::token_count::text_count(model, "ab<|im_start|>").unwrap();
        assert!(!count.estimated);
        assert_eq!(count.source, "installed_model_vocabulary");
        assert_eq!(count.tokens, 2);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
