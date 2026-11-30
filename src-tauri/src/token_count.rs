use serde::Serialize;
use std::sync::OnceLock;
use tokenizers::Tokenizer;

static QWEN: OnceLock<Result<Tokenizer, String>> = OnceLock::new();

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TokenCount {
    pub tokens: u64,
    pub estimated: bool,
    pub source: &'static str,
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
