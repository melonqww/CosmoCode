//! Pure normalization of untrusted repository metadata; no network or disk access.
use super::{valid_repo, Model, Variant};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::BTreeMap, sync::OnceLock};

#[derive(Deserialize)]
pub(super) struct Family {
    pub(super) name: String,
    pub(super) search: Option<String>,
    pub(super) aliases: Vec<String>,
}
pub(super) fn families() -> &'static Vec<Family> {
    static DATA: OnceLock<Vec<Family>> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("../../../src/lib/modelFamilies.json"))
            .expect("Bundled family catalog")
    })
}
pub(super) fn alias_matches(haystack: &str, alias: &str) -> bool {
    haystack.match_indices(alias).any(|(index, _)| {
        let before = index == 0 || !haystack.as_bytes()[index - 1].is_ascii_alphabetic();
        let end = index + alias.len();
        let after = end == haystack.len() || !haystack.as_bytes()[end].is_ascii_alphabetic();
        before && after
    })
}
pub(super) fn named_family(value: &str) -> Option<String> {
    let value = value.to_lowercase();
    families()
        .iter()
        .find(|family| {
            family
                .aliases
                .iter()
                .any(|alias| alias_matches(&value, alias))
        })
        .map(|family| family.name.clone())
}
pub(super) fn family(data: &Value, id: &str) -> String {
    let name = id.split('/').next_back().unwrap_or(id);
    // DeepSeek distillations retain their published family as well as their backbone membership.
    if alias_matches(&name.to_lowercase(), "deepseek") {
        return "DeepSeek".into();
    }
    let architecture = data["gguf"]["architecture"].as_str().unwrap_or("");
    if let Some(value) = named_family(architecture) {
        return value;
    }
    for tag in data["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|tag| tag.starts_with("base_model:"))
    {
        if let Some(value) = named_family(tag) {
            return value;
        }
    }
    named_family(name).unwrap_or_else(|| {
        if architecture.is_empty() {
            "Другие".into()
        } else {
            architecture.into()
        }
    })
}
pub(super) fn matches_family(data: &Value, model: &Model, selected: &[String]) -> bool {
    selected.is_empty()
        || selected.contains(&model.family)
        || named_family(data["gguf"]["architecture"].as_str().unwrap_or(""))
            .is_some_and(|family| selected.contains(&family))
        || selected.iter().any(|name| name == "Другие")
            && !families().iter().any(|family| family.name == model.family)
}
pub(super) fn censorship(data: &Value, id: &str) -> String {
    let tags = data["tags"]
        .as_array()
        .map(|tags| {
            tags.iter()
                .filter_map(Value::as_str)
                .filter(|tag| !tag.starts_with("base_model:"))
                .collect::<Vec<_>>()
                .join(" ")
        })
        .unwrap_or_default();
    let text = format!("{id} {tags}").to_lowercase();
    if [
        "uncensored",
        "abliterated",
        "unfiltered",
        "no-guardrails",
        "no_guardrails",
    ]
    .iter()
    .any(|word| alias_matches(&text, word))
    {
        return "uncensored".into();
    }
    if ["censored", "moderated", "safety-aligned", "safety-trained"]
        .iter()
        .any(|word| alias_matches(&text, word))
    {
        return "censored".into();
    }
    "unknown".into()
}
pub(super) fn language_codes() -> &'static Vec<String> {
    static DATA: OnceLock<Vec<String>> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str::<Vec<Value>>(include_str!("../../../src/lib/modelLanguages.json"))
            .expect("Bundled languages")
            .iter()
            .filter_map(|language| language["code"].as_str().map(str::to_owned))
            .collect()
    })
}
pub(super) fn languages(data: &Value) -> Vec<String> {
    let mut found = Vec::new();
    for tag in data["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        let code = tag.strip_prefix("language:").unwrap_or(tag);
        if language_codes().iter().any(|language| language == code)
            && !found.iter().any(|language| language == code)
        {
            found.push(code.to_string());
        }
    }
    found
}
pub fn quant_from_name(name: &str) -> Option<String> {
    let upper = name.to_ascii_uppercase();
    if !upper.ends_with(".GGUF")
        || upper.contains("MMPROJ")
        || upper.contains("PROJECTOR")
        || crate::model_library::mtp_companions::is_head_name(name)
    {
        return None;
    }
    let stem = upper.trim_end_matches(".GGUF");
    for (index, _) in stem.char_indices().rev() {
        if index > 0 && stem.as_bytes()[index - 1].is_ascii_alphanumeric() {
            continue;
        }
        let token = stem[index..]
            .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
            .next()
            .unwrap_or("");
        let numeric = token
            .strip_prefix("IQ")
            .or_else(|| token.strip_prefix("TQ"))
            .or_else(|| token.strip_prefix('Q'))
            .is_some_and(|rest| rest.as_bytes().first().is_some_and(u8::is_ascii_digit));
        if matches!(token, "F16" | "F32" | "BF16" | "FP16" | "FP32") || numeric && token.len() <= 24
        {
            return Some(
                if index >= 3 && stem.as_bytes().get(index - 3..index) == Some(b"UD-") {
                    format!("UD-{token}")
                } else {
                    token.to_string()
                },
            );
        }
    }
    None
}
pub(super) fn shard(name: &str) -> Option<(usize, usize)> {
    let stem = name
        .strip_suffix(".gguf")
        .or_else(|| name.strip_suffix(".GGUF"))?;
    let (before, total) = stem.rsplit_once("-of-")?;
    let (_, index) = before.rsplit_once('-')?;
    Some((index.parse().ok()?, total.parse().ok()?))
}
pub(crate) fn normalize(data: &Value) -> Option<Model> {
    let id = data["id"].as_str()?;
    if !valid_repo(id) || data["gguf"]["architecture"].as_str() == Some("gemma4-assistant") {
        return None;
    }
    let mut grouped: BTreeMap<String, Vec<(&str, Option<u64>)>> = BTreeMap::new();
    for file in data["siblings"].as_array().into_iter().flatten() {
        let Some(name) = file["rfilename"].as_str() else {
            continue;
        };
        if let Some(quant) = quant_from_name(name) {
            grouped.entry(quant).or_default().push((
                name,
                file["size"]
                    .as_u64()
                    .or_else(|| file["lfs"]["size"].as_u64()),
            ));
        }
    }
    let variants = grouped
        .into_iter()
        .map(|(quant, files)| {
            // Ambiguous repositories (several independent models per quant) are browsable but not downloadable.
            let mut indices = std::collections::BTreeSet::new();
            let shards: Vec<_> = files.iter().filter_map(|(name, _)| shard(name)).collect();
            let complete = if files.len() == 1 {
                shards.is_empty() || shards[0] == (1, 1)
            } else {
                shards.len() == files.len()
                    && shards.iter().all(|(index, total)| {
                        *total == files.len()
                            && *index > 0
                            && *index <= *total
                            && indices.insert(*index)
                    })
                    && files
                        .iter()
                        .map(|(name, _)| {
                            name.rsplit_once("-of-").and_then(|(prefix, _)| {
                                prefix.rsplit_once('-').map(|(base, _)| base)
                            })
                        })
                        .collect::<std::collections::BTreeSet<_>>()
                        .len()
                        == 1
            };
            Variant {
                quant,
                bytes: files.iter().map(|(_, bytes)| *bytes).sum(),
                files: files.iter().map(|(name, _)| name.to_string()).collect(),
                complete,
            }
        })
        .collect::<Vec<_>>();

    let total = data["gguf"]["total"]
        .as_f64()
        .or_else(|| data["safetensors"]["total"].as_f64())
        .unwrap_or(0.0);
    let format = if !variants.is_empty() {
        "GGUF"
    } else if data["siblings"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|file| {
            file["rfilename"]
                .as_str()
                .is_some_and(|name| name.ends_with(".safetensors"))
        })
    {
        "Safetensors"
    } else {
        ""
    };
    let speech_files = if id.to_lowercase().contains("whisper") {
        data["siblings"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|file| file["rfilename"].as_str())
            .filter(|file| crate::speech::compatible_file(file))
            .map(str::to_owned)
            .collect()
    } else {
        vec![]
    };
    Some(Model {
        speech_files,
        languages: languages(data),
        censorship: censorship(data, id),
        format: format.into(),
        id: id.into(),
        name: id
            .split('/')
            .next_back()
            .unwrap_or(id)
            .trim_end_matches("-GGUF")
            .trim_end_matches("-gguf")
            .into(),
        family: family(data, id),
        billions: total / 1e9,
        variants,
        task: data["pipeline_tag"].as_str().unwrap_or("").into(),
        downloads: data["downloads"].as_u64().unwrap_or(0),
        gated: data["gated"].as_bool() == Some(true) || data["gated"].is_string(),
        license: data["cardData"]["license"]
            .as_str()
            .or_else(|| {
                data["tags"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .find_map(|tag| tag.strip_prefix("license:"))
            })
            .unwrap_or("")
            .chars()
            .take(100)
            .collect(),
        image_companion_bytes: None,
        image_recipe_verified: false,
        image_companions_required: false,
    })
}
