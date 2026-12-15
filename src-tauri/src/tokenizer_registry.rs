//! Vocab-only metadata from the installed Ollama model. No inference or weight download.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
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
pub async fn prepare(model: &str) {
    if crate::inference::LocalBackend::for_model(model) == crate::inference::LocalBackend::Llama {
        return;
    }
    if profile(model).is_some_and(|p| p.checked.elapsed() < Duration::from_secs(60)) {
        return;
    }
    let _loading = LOADING.get_or_init(Default::default).lock().await;
    if profile(model).is_some_and(|p| p.checked.elapsed() < Duration::from_secs(60)) {
        return;
    }
    let old = profile(model);
    let model = model.to_owned();
    let fetched = async {
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .build()
            .map_err(|e| e.to_string())?;
        let tags = http
            .get("http://127.0.0.1:11434/api/tags")
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?
            .json::<Value>()
            .await
            .map_err(|e| e.to_string())?;
        let digest = tags["models"]
            .as_array()
            .and_then(|items| {
                items
                    .iter()
                    .find(|item| item["name"] == model || item["model"] == model)
            })
            .and_then(|item| item["digest"].as_str())
            .ok_or("Model not installed")?
            .to_owned();
        if let Some(old) = old.as_ref().filter(|old| old.digest == digest) {
            return Ok::<_, String>(Profile {
                checked: Instant::now(),
                ..old.clone()
            });
        }
        let response = http
            .post("http://127.0.0.1:11434/api/show")
            .json(&json!({"model":model,"verbose":true}))
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?;
        if response
            .content_length()
            .is_some_and(|size| size > 32 * 1024 * 1024)
        {
            return Err("Metadata too large".into());
        }
        let bytes = response.bytes().await.map_err(|e| e.to_string())?;
        if bytes.len() > 32 * 1024 * 1024 {
            return Err("Metadata too large".into());
        }
        tauri::async_runtime::spawn_blocking(move || {
            let show: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
            let (tokenizer, framing) = from_metadata(&show)?;
            Ok(Profile {
                tokenizer,
                framing,
                digest,
                checked: Instant::now(),
            })
        })
        .await
        .map_err(|e| e.to_string())?
    }
    .await;
    let next = fetched.unwrap_or(Profile {
        tokenizer: None,
        framing: Framing::Generic,
        digest: String::new(),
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
    #[ignore]
    async fn installed_vocabularies_load_without_inference() {
        for model in ["deepseek-r1:8b", "qwen3.5:2b"] {
            prepare(model).await;
            let registered = profile(model).expect("Model profile");
            assert!(registered.tokenizer.is_some(), "{model}");
            let count =
                crate::token_count::text_count(model, "Привет, мир! Hello world! 123456789")
                    .unwrap();
            assert!(!count.estimated);
            assert_eq!(count.source, "installed_model_vocabulary");
            assert!(count.tokens < 45);
            assert_eq!(
                crate::token_count::text_count(model, "<|im_start|>")
                    .unwrap()
                    .tokens,
                1
            );
            println!(
                "{model}: {} text tokens, framing {}",
                count.tokens,
                match registered.framing {
                    Framing::ChatMl => "ChatML",
                    Framing::Llama3 => "Llama3",
                    Framing::Deepseek => "DeepSeek",
                    Framing::Generic => "generic estimate",
                }
            );
        }
    }
    #[tokio::test]
    #[ignore]
    async fn installed_text_counts_match_engine() {
        let text = "Привет, мир! Hello world! 123456789";
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(45))
            .build()
            .unwrap();
        for model in ["deepseek-r1:8b", "qwen3.5:2b"] {
            prepare(model).await;
            let predicted = crate::token_count::text_count(model, text).unwrap();
            assert_eq!(predicted.source, "installed_model_vocabulary");
            let response=client.post("http://127.0.0.1:11434/api/generate").json(&json!({"model":model,"prompt":text,"raw":true,"stream":false,"options":{"num_ctx":4096,"num_predict":1,"num_thread":2}})).send().await.unwrap().error_for_status().unwrap().json::<Value>().await.unwrap();
            let actual = response["prompt_eval_count"].as_u64().unwrap();
            assert!(
                actual.abs_diff(predicted.tokens) <= 2,
                "{model}: vocab {}, engine {actual}",
                predicted.tokens
            );
            println!("{model}: vocab {}, raw engine {actual}", predicted.tokens);
        }
    }
}
