use serde::Serialize;
use std::{
    collections::VecDeque,
    sync::{Mutex, OnceLock},
};
use tokenizers::Tokenizer;

static QWEN: OnceLock<Result<Tokenizer, String>> = OnceLock::new();

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenCount {
    pub tokens: u64,
    pub estimated: bool,
    pub source: &'static str,
}

// Exact key bytes, bounded to 512 KiB and 64 entries; never cache errors.
pub(crate) struct TextCountCache<V> {
    items: VecDeque<(String, V)>,
    bytes: usize,
}
impl<V: Clone> Default for TextCountCache<V> {
    fn default() -> Self {
        Self {
            items: VecDeque::new(),
            bytes: 0,
        }
    }
}
impl<V: Clone> TextCountCache<V> {
    pub(crate) fn get(&mut self, key: &str) -> Option<V> {
        let index = self.items.iter().position(|(k, _)| k == key)?;
        let item = self.items.remove(index)?;
        let value = item.1.clone();
        self.items.push_back(item);
        Some(value)
    }
    pub(crate) fn insert(&mut self, key: String, value: V) {
        const BUDGET: usize = 512 * 1024;
        if key.len() > BUDGET {
            return;
        }
        if let Some(index) = self.items.iter().position(|(k, _)| k == &key) {
            if let Some((previous, _)) = self.items.remove(index) {
                self.bytes -= previous.len();
            }
        }
        self.bytes += key.len();
        self.items.push_back((key, value));
        while self.items.len() > 64 || self.bytes > BUDGET {
            if let Some((old, _)) = self.items.pop_front() {
                self.bytes -= old.len();
            }
        }
    }
}
static TOOL_COUNTS: OnceLock<Mutex<TextCountCache<TokenCount>>> = OnceLock::new();

pub(crate) fn cached_tool_count(model: &str, text: &str) -> Result<TokenCount, String> {
    let profile = crate::tokenizer_registry::profile(model);
    let tokenizer = profile.as_ref().and_then(|p| p.tokenizer.as_deref());
    // Unknown installed vocabulary identity must not be cached. A bundled or conservative
    // fallback has its own deterministic identity, distinct from installed vocabulary.
    let identity = if tokenizer.is_some() {
        profile
            .as_ref()
            .filter(|p| !p.digest.is_empty())
            .map(|p| format!("installed:{}", p.digest))
    } else {
        Some("fallback".to_owned())
    };
    let Some(identity) = identity else {
        return text_count_with_tokenizer(model, text, tokenizer);
    };
    if text.len() > 512 * 1024 {
        return text_count_with_tokenizer(model, text, tokenizer);
    }
    let key = format!(
        "{}:{}:{}:{}:{}",
        model.len(),
        model,
        identity.len(),
        identity,
        text
    );
    let cache = TOOL_COUNTS.get_or_init(Default::default);
    if let Some(hit) = cache.lock().ok().and_then(|mut c| c.get(&key)) {
        return Ok(hit);
    }
    let value = text_count_with_tokenizer(model, text, tokenizer)?;
    if let Ok(mut c) = cache.lock() {
        c.insert(key, value.clone());
    }
    Ok(value)
}

pub fn text_count(model: &str, text: &str) -> Result<TokenCount, String> {
    let profile = crate::tokenizer_registry::profile(model);
    text_count_with_tokenizer(
        model,
        text,
        profile
            .as_ref()
            .and_then(|profile| profile.tokenizer.as_deref()),
    )
}
pub fn text_count_with_tokenizer(
    model: &str,
    text: &str,
    tokenizer: Option<&Tokenizer>,
) -> Result<TokenCount, String> {
    if let Some(tokenizer) = tokenizer {
        let encoding = tokenizer
            .encode(text, false)
            .map_err(|error| error.to_string())?;
        return Ok(TokenCount {
            tokens: encoding.len() as u64,
            estimated: false,
            source: "installed_model_vocabulary",
        });
    }
    if model.starts_with("qwen3.5:") {
        let tokenizer = QWEN.get_or_init(|| {
            Tokenizer::from_bytes(include_bytes!("../resources/qwen35/tokenizer.json"))
                .map_err(|error| format!("Не удалось загрузить токенизатор Qwen: {error}"))
        });
        let tokenizer = tokenizer.as_ref().map_err(Clone::clone)?;
        let encoding = tokenizer
            .encode(text, false)
            .map_err(|error| error.to_string())?;
        Ok(TokenCount {
            tokens: encoding.len() as u64,
            estimated: false,
            source: "bundled_qwen35",
        })
    } else {
        // A conservative bound until this model has its own registered tokenizer.
        Ok(TokenCount {
            tokens: text.len() as u64,
            estimated: true,
            source: "utf8_upper_bound",
        })
    }
}

pub fn prompt_count(
    model: &str,
    messages: &[serde_json::Value],
    think: bool,
) -> Result<TokenCount, String> {
    let profile = crate::tokenizer_registry::profile(model);
    prompt_count_with_profile(model, messages, think, profile.as_ref())
}
pub fn prompt_count_with_profile(
    model: &str,
    messages: &[serde_json::Value],
    think: bool,
    profile: Option<&crate::tokenizer_registry::Profile>,
) -> Result<TokenCount, String> {
    use crate::tokenizer_registry::Framing;
    let framing =
        profile
            .map(|profile| profile.framing)
            .unwrap_or(if model.starts_with("qwen3.5:") {
                Framing::ChatMl
            } else {
                Framing::Generic
            });
    let mut prompt = String::new();
    let mut images = 0u64;
    if framing == Framing::Llama3 {
        prompt.push_str("<|begin_of_text|>");
    }
    if framing == Framing::Deepseek {
        prompt.push_str("<｜begin▁of▁sentence｜>");
    }
    for message in messages {
        let role = message["role"].as_str().unwrap_or("user");
        prompt.push_str(&match framing {
            Framing::ChatMl => format!("<|im_start|>{role}\n"),
            Framing::Llama3 => format!("<|start_header_id|>{role}<|end_header_id|>\n\n"),
            Framing::Deepseek => match role {
                "user" => "<｜User｜>".into(),
                "assistant" => "<｜Assistant｜>".into(),
                _ => format!("\n{role}\n"),
            },
            Framing::Generic => format!("\n{role}\n"),
        });
        if let Some(thinking) = message["thinking"].as_str().filter(|s| !s.is_empty()) {
            prompt.push_str(&format!("<think>\n{thinking}\n</think>\n"));
        }
        prompt.push_str(message["content"].as_str().unwrap_or(""));
        if message["tool_calls"]
            .as_array()
            .is_some_and(|items| !items.is_empty())
        {
            prompt.push_str(&message["tool_calls"].to_string());
        }
        if let Some(name) = message["tool_name"].as_str() {
            prompt.push_str(name);
        }
        prompt.push_str(match framing {
            Framing::ChatMl => "<|im_end|>\n",
            Framing::Llama3 => "<|eot_id|>",
            Framing::Deepseek => {
                if role == "assistant" {
                    "<｜end▁of▁sentence｜>"
                } else {
                    "\n"
                }
            }
            Framing::Generic => "\n",
        });
        images += message["images"]
            .as_array()
            .map_or(0, |items| items.len() as u64);
    }
    prompt.push_str(match framing {
        Framing::ChatMl => "<|im_start|>assistant\n",
        Framing::Llama3 => "<|start_header_id|>assistant<|end_header_id|>\n\n",
        Framing::Deepseek => "<｜Assistant｜>",
        Framing::Generic => "\nassistant\n",
    });
    if framing == Framing::ChatMl {
        prompt.push_str(if think {
            "<think>\n"
        } else {
            "<think>\n\n</think>\n\n"
        });
    }
    let mut count = text_count_with_tokenizer(
        model,
        &prompt,
        profile.and_then(|profile| profile.tokenizer.as_deref()),
    )?;
    if framing == Framing::Generic {
        count.tokens += messages.len() as u64 * 24 + 64;
    }
    count.tokens += images * 4096;
    count.estimated = true;
    Ok(count)
}

#[cfg(test)]
mod schema_count_cache_tests {
    use super::*;
    #[test]
    fn exact_schema_cache_bounds_and_order() {
        let mut cache = TextCountCache::default();
        cache.insert("[a,b]".into(), 7);
        assert_eq!(cache.get("[b,a]"), None);
        assert_eq!(cache.get("[a,b]"), Some(7));
        cache.insert("[a,b]".into(), 9);
        assert_eq!(cache.get("[a,b]"), Some(9));
        for i in 0..80 {
            cache.insert(format!("schema-{i}"), i);
        }
        assert_eq!(cache.items.len(), 64);
        assert_eq!(cache.get("[a,b]"), None);
        cache.insert("x".repeat(600_000), 1);
        assert!(cache.bytes <= 512 * 1024);
        assert_eq!(cache.get("schema-79"), Some(79));
    }
    #[test]
    fn identical_counts_and_fallback_source_with_real_tokenizer() {
        let model = "qwen3.5:context-estimate";
        let tools=serde_json::to_string(&(0..40).map(|i|serde_json::json!({"type":"function","function":{"name":format!("test_schema_{i}"),"description":"Read the selected document and return its exact contents.","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}})).collect::<Vec<_>>()).unwrap();
        let expected = text_count(model, &tools).unwrap();
        let start = std::time::Instant::now();
        for _ in 0..30 {
            let value = text_count(model, &tools).unwrap();
            assert_eq!(value.tokens, expected.tokens);
        }
        let baseline = start.elapsed();
        let start = std::time::Instant::now();
        for _ in 0..30 {
            let value = cached_tool_count(model, &tools).unwrap();
            assert_eq!(
                (value.tokens, value.source, value.estimated),
                (expected.tokens, expected.source, expected.estimated)
            );
        }
        println!(
            "SCHEMA_COUNT_BENCH 30 counts uncached={:.3}ms cached={:.3}ms",
            baseline.as_secs_f64() * 1000.0,
            start.elapsed().as_secs_f64() * 1000.0
        );
        let other = cached_tool_count("unregistered-model", &tools).unwrap();
        assert!(other.estimated);
        assert_eq!(other.tokens, tools.len() as u64);
        let changed = tools.replace("test_schema_0", "changed_definition_for_permission");
        let value = cached_tool_count(model, &changed).unwrap();
        assert_eq!(value.tokens, text_count(model, &changed).unwrap().tokens);
    }
}
