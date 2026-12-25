//! Bounded, read-only GGUF metadata. Never load vocabulary or tensor payloads.
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};
type Result<T> = io::Result<T>;
fn bad() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "Invalid or unsupported GGUF header",
    )
}
const LIMIT: u64 = 64 << 20;
struct Reader {
    file: BufReader<File>,
    pos: u64,
    end: u64,
}
impl Reader {
    fn advance(&mut self, n: u64) -> Result<()> {
        self.pos = self
            .pos
            .checked_add(n)
            .filter(|p| *p <= self.end)
            .ok_or_else(bad)?;
        Ok(())
    }
    fn bytes<const N: usize>(&mut self) -> Result<[u8; N]> {
        self.advance(N as u64)?;
        let mut b = [0; N];
        self.file.read_exact(&mut b)?;
        Ok(b)
    }
    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.bytes()?))
    }
    fn u64(&mut self) -> Result<u64> {
        Ok(u64::from_le_bytes(self.bytes()?))
    }
    fn skip(&mut self, n: u64) -> Result<()> {
        self.advance(n)?;
        self.file.seek_relative(n as i64)
    }
    fn string(&mut self, max: u64) -> Result<String> {
        let n = self.u64()?;
        if n > max {
            return Err(bad());
        }
        self.advance(n)?;
        let mut b = vec![0; n as usize];
        self.file.read_exact(&mut b)?;
        String::from_utf8(b).map_err(|_| bad())
    }
    fn fingerprint(&mut self, start: u64) -> Result<Option<String>> {
        use sha2::{Digest, Sha256};
        let end = self.pos;
        let Some(mut n) = end.checked_sub(start).filter(|v| *v <= 32 * 1024 * 1024) else {
            return Ok(None);
        };
        self.file.seek(SeekFrom::Start(start))?;
        let mut hash = Sha256::new();
        let mut buf = [0u8; 65536];
        while n > 0 {
            let size = n.min(buf.len() as u64) as usize;
            self.file.read_exact(&mut buf[..size])?;
            hash.update(&buf[..size]);
            n -= size as u64
        }
        self.file.seek(SeekFrom::Start(end))?;
        Ok(Some(format!("{:x}", hash.finalize())))
    }
    fn value(&mut self, t: u32, keep: bool) -> Result<Value> {
        self.value_with_arrays(t, keep, false)
    }
    fn value_with_arrays(&mut self, t: u32, keep: bool, large_arrays: bool) -> Result<Value> {
        const W: [u64; 13] = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
        let w = *W.get(t as usize).ok_or_else(bad)?;
        if t == 8 {
            if keep {
                return Ok(json!(self.string(2 << 20)?));
            }
            let n = self.u64()?;
            self.skip(n)?
        } else if t == 9 {
            let k = self.u32()?;
            let n = self.u64()?;
            if n > 4_000_000 || k == 9 {
                return Err(bad());
            }
            let max_items = if large_arrays { 500_000 } else { 4096 };
            if keep && n <= max_items && matches!(k, 0..=5 | 10 | 11) {
                return (0..n)
                    .map(|_| self.value_with_arrays(k, true, false))
                    .collect::<Result<Vec<_>>>()
                    .map(Value::Array);
            }
            if keep && large_arrays && k == 8 && n <= max_items {
                let mut items = Vec::with_capacity(n as usize);
                for _ in 0..n {
                    items.push(Value::String(self.string(65_536)?));
                }
                return Ok(Value::Array(items));
            }
            if k == 8 {
                for _ in 0..n {
                    let len = self.u64()?;
                    self.skip(len)?
                }
            } else {
                self.skip(n * W.get(k as usize).ok_or_else(bad)?)?
            }
        } else if keep && !matches!(t, 6 | 12) {
            let mut b = [0; 8];
            self.advance(w)?;
            self.file.read_exact(&mut b[..w as usize])?;
            return Ok(json!(u64::from_le_bytes(b)));
        } else {
            self.skip(w)?
        }
        Ok(Value::Null)
    }
}
#[derive(Clone, Default, Debug)]
pub struct Metadata {
    pub info: Value,
    pub bytes: u64,
    pub parameters: u64,
    pub lazy: u64,
    pub experts: BTreeMap<u32, u64>,
    pub mtp: bool,
    pub legacy_mtp: bool,
    pub tokenizer_fingerprint: Option<String>,
    pub source_repo_url: Option<String>,
    pub vision_bytes: u64,
    pub thinking: bool,
    pub thinking_always: bool,
    pub effort: bool,
    pub effort_levels: Vec<String>,
    pub effort_default: Option<String>,
    pub tools: bool,
    pub has_vision_keys: bool,
    pub has_audio_keys: bool,
    pub split_count: u64,
}

// Ollama's legacy dense Qwen3.5 layout has one complete draft block with
// model-specific tensor dimensions. A stray `mtp.*` name is not enough.
fn legacy_qwen_mtp(meta: &Metadata, tensors: &BTreeMap<String, Vec<u64>>) -> bool {
    let e = meta.number("embedding_length");
    if meta.arch() != "qwen35"
        || meta.number("block_count") != 32
        || !matches!(e, 2560 | 4096)
        || tensors.len() != 15
    {
        return false;
    }
    let ff = if e == 2560 { 9216 } else { 12288 };
    let expected: [(&str, Vec<u64>); 15] = [
        ("mtp.fc.weight", vec![2 * e, e]),
        ("mtp.pre_fc_norm_embedding.weight", vec![e]),
        ("mtp.pre_fc_norm_hidden.weight", vec![e]),
        ("mtp.norm.weight", vec![e]),
        ("mtp.layers.0.attn_k.weight", vec![e, 1024]),
        ("mtp.layers.0.attn_v.weight", vec![e, 1024]),
        ("mtp.layers.0.attn_q.weight", vec![e, 8192]),
        ("mtp.layers.0.attn_output.weight", vec![4096, e]),
        ("mtp.layers.0.attn_k_norm.weight", vec![256]),
        ("mtp.layers.0.attn_q_norm.weight", vec![256]),
        ("mtp.layers.0.attn_norm.weight", vec![e]),
        ("mtp.layers.0.post_attention_norm.weight", vec![e]),
        ("mtp.layers.0.ffn_down.weight", vec![ff, e]),
        ("mtp.layers.0.ffn_gate.weight", vec![e, ff]),
        ("mtp.layers.0.ffn_up.weight", vec![e, ff]),
    ];
    expected
        .into_iter()
        .all(|(name, dims)| tensors.get(name) == Some(&dims))
}

fn parse_effort_from_template(template: &str) -> (Vec<String>, Option<String>) {
    if !template.contains("reasoning_effort") {
        return (Vec::new(), None);
    }
    // Extract canonical effort level literals actually referenced in the Jinja template.
    let canonical = ["minimal", "low", "medium", "high", "xhigh", "max"];
    let found: Vec<String> = canonical
        .iter()
        .filter(|lvl| {
            template.contains(&format!("'{lvl}'")) || template.contains(&format!("\"{lvl}\""))
        })
        .map(|lvl| (*lvl).to_string())
        .collect();
    if found.is_empty() {
        return (Vec::new(), None);
    }
    let default = canonical
        .iter()
        .find(|lvl| {
            found.iter().any(|f| f == *lvl)
                && (template.contains(&format!("else '{lvl}'"))
                    || template.contains(&format!("else \"{lvl}\""))
                    || template.contains(&format!("default('{lvl}')"))
                    || template.contains(&format!("default(\"{lvl}\")")))
        })
        .map(|lvl| (*lvl).to_string())
        .or_else(|| {
            if found.iter().any(|f| f == "medium") {
                Some("medium".into())
            } else if found.iter().any(|f| f == "high") {
                Some("high".into())
            } else {
                found.first().cloned()
            }
        });
    (found, default)
}
impl Metadata {
    pub fn arch(&self) -> &str {
        self.info["general.architecture"]
            .as_str()
            .unwrap_or_default()
    }
    pub fn field(&self, name: &str) -> &Value {
        &self.info[format!("{}.{name}", self.arch())]
    }
    pub fn number(&self, name: &str) -> u64 {
        self.field(name).as_u64().unwrap_or_default()
    }
    pub fn kv_bytes_split(&self) -> Option<(u64, u64)> {
        let full = self.number("full_attention_interval").max(1);
        let blocks = self.number("block_count");
        let heads = match self.field("attention.head_count_kv") {
            Value::Array(v) if v.len() as u64 == blocks => {
                v.iter().try_fold(0u64, |a, b| a.checked_add(b.as_u64()?))?
            }
            v => v
                .as_u64()
                .unwrap_or(self.number("attention.head_count"))
                .checked_mul(blocks.div_ceil(full))?,
        };
        let k = self
            .field("attention.key_length")
            .as_u64()
            .unwrap_or_else(|| {
                self.number("embedding_length") / self.number("attention.head_count").max(1)
            });
        let v = self.field("attention.value_length").as_u64().unwrap_or(k);
        let key = heads.checked_mul(k)?.checked_mul(2)?;
        let value = heads.checked_mul(v)?.checked_mul(2)?;
        (key > 0 && value > 0).then_some((key, value))
    }
    pub fn kv_bytes(&self) -> Option<u64> {
        let (key, value) = self.kv_bytes_split()?;
        key.checked_add(value)
    }
    pub fn expects_vision_projector(&self) -> bool {
        if self.has_vision_keys {
            return true;
        }
        matches!(
            self.arch().to_ascii_lowercase().as_str(),
            "qwen2vl"
                | "qwen25vl"
                | "qwen3vl"
                | "qwen35"
                | "qwen35moe"
                | "gemma3"
                | "gemma3n"
                | "llava"
                | "minicpmv"
                | "pixtral"
                | "internvl"
                | "mllama"
                | "smolvlm"
                | "idefics3"
                | "paligemma"
                | "glm4v"
        )
    }
    pub fn expects_audio_projector(&self) -> bool {
        if self.has_audio_keys {
            return true;
        }
        matches!(
            self.arch().to_ascii_lowercase().as_str(),
            "gemma3n" | "qwen2audio" | "qwen25omni" | "ultravox"
        )
    }
    pub fn show(&self, vision: bool) -> Value {
        let mut caps = vec!["completion"];
        if vision {
            caps.push("vision")
        }
        if self.thinking || self.thinking_always || self.effort {
            caps.push("thinking")
        }
        if self.tools {
            caps.push("tools")
        }
        let needs_projector = self.expects_vision_projector();
        let readiness = if needs_projector && !vision {
            "text_only_missing_mmproj"
        } else {
            "ready"
        };
        let mut input_modalities = vec!["text"];
        if vision {
            input_modalities.push("image");
        }
        let output_modalities = vec!["text"];
        let expected_shards = self.split_count.max(1);
        let thinking = if self.effort && !self.effort_levels.is_empty() {
            let mut levels: Vec<Value> = self.effort_levels.iter().map(|v| json!(v)).collect();
            if self.thinking {
                levels.push(json!(false));
            }
            let default = self.effort_default.as_deref().unwrap_or("medium");
            json!({"values":levels,"default":default})
        } else if self.thinking {
            json!({"values":[false,true],"default":true})
        } else if self.thinking_always {
            json!({"values":[true],"default":true})
        } else {
            Value::Null
        };
        json!({
            "capabilities": caps,
            "thinking": thinking,
            "inputModalities": input_modalities,
            "outputModalities": output_modalities,
            "readiness": readiness,
            "hasProjector": vision,
            "needsProjector": needs_projector,
            "needsAudioProjector": self.expects_audio_projector(),
            "shards": {"found": expected_shards, "expected": expected_shards},
            "engine": "llama.cpp",
            "info": self.info,
            "sizeBytes": self.bytes,
            "details": {
                "format": "gguf",
                "family": self.arch(),
                "parameter_size": format!("{:.2}B", self.parameters as f64 / 1e9)
            }
        })
    }
}
fn part(path: &Path) -> Result<Metadata> {
    let f = File::open(path)?;
    let size = f.metadata()?.len();
    let mut r = Reader {
        file: BufReader::new(f),
        pos: 0,
        end: LIMIT.min(size),
    };
    if &r.bytes::<4>()? != b"GGUF" || !matches!(r.u32()?, 2 | 3) {
        return Err(bad());
    }
    let tensors = r.u64()?;
    let pairs = r.u64()?;
    if tensors == 0 || tensors > 1_000_000 || pairs > 100_000 {
        return Err(bad());
    }
    let mut out = Metadata {
        bytes: size,
        info: json!({}),
        ..Default::default()
    };
    for _ in 0..pairs {
        let key = r.string(4096)?;
        let kind = r.u32()?;
        if key.contains(".vision.") || key.starts_with("clip.vision.") {
            out.has_vision_keys = true;
        }
        if key.contains(".audio.") || key.starts_with("clip.audio.") {
            out.has_audio_keys = true;
        }
        let keep = matches!(
            key.as_str(),
            "general.architecture"
                | "general.name"
                | "general.source.repo_url"
                | "general.source.url"
                | "general.file_type"
                | "clip.vision.projection_dim"
                | "general.alignment"
                | "tokenizer.chat_template"
                | "split.count"
                | "split.no"
        ) || [
            "block_count",
            "context_length",
            "embedding_length",
            "attention.head_count",
            "attention.head_count_kv",
            "attention.key_length",
            "attention.value_length",
            "full_attention_interval",
            "expert_count",
            "expert_used_count",
            "nextn_predict_layers",
            "pooling_type",
        ]
        .iter()
        .any(|s| key.ends_with(s));
        let start = r.pos;
        let v = r.value(kind, keep)?;
        if key == "tokenizer.ggml.tokens" && kind == 9 {
            out.tokenizer_fingerprint = r.fingerprint(start)?;
        }
        if matches!(
            key.as_str(),
            "general.source.repo_url" | "general.source.url"
        ) {
            if let Some(url) = v
                .as_str()
                .filter(|s| s.len() <= 512 && s.starts_with("https://huggingface.co/"))
            {
                if out.source_repo_url.is_none() || key == "general.source.repo_url" {
                    out.source_repo_url = Some(url.into())
                }
            }
        } else if key == "tokenizer.chat_template" {
            let t = v.as_str().unwrap_or_default();
            out.thinking = t.contains("enable_thinking");
            out.effort = t.contains("reasoning_effort");
            out.thinking_always = !out.thinking
                && !out.effort
                && (t.contains("<think>") || t.contains("</think>") || t.contains("<thought>"));
            let (levels, default) = parse_effort_from_template(t);
            out.effort_levels = levels;
            out.effort_default = default;
            out.tools = t.contains("tools");
        } else if keep && !v.is_null() {
            out.info[key] = v
        }
    }
    let mut offsets = Vec::new();
    let mut legacy = BTreeMap::new();
    let mut legacy_invalid = false;
    for _ in 0..tensors {
        let name = r.string(4096)?;
        let rank = r.u32()?;
        if !(1..=4).contains(&rank) {
            return Err(bad());
        }
        let mut n = 1u64;
        let mut dims = Vec::with_capacity(rank as usize);
        for _ in 0..rank {
            let dim = r.u64()?;
            dims.push(dim);
            n = n.checked_mul(dim).filter(|x| *x > 0).ok_or_else(bad)?
        }
        if out.arch() == "qwen35" && name.starts_with("mtp.") {
            if legacy.len() >= 15 || legacy.contains_key(&name) {
                legacy_invalid = true;
            } else {
                legacy.insert(name.clone(), dims);
            }
        }
        out.parameters = out.parameters.checked_add(n).ok_or_else(bad)?;
        r.u32()?;
        let offset = r.u64()?;
        let layer = if name.contains("_exps.") {
            name.strip_prefix("blk.")
                .and_then(|s| s.split('.').next()?.parse::<u32>().ok())
        } else {
            None
        };
        out.mtp |= out.number("nextn_predict_layers") > 0 && name.contains(".nextn.");
        offsets.push((
            offset,
            layer,
            name.ends_with("per_layer_token_embd.weight"),
            name.starts_with("v.") || name.starts_with("mm."),
        ));
    }
    let a = out.info["general.alignment"].as_u64().unwrap_or(32);
    if !a.is_power_of_two() || a > 65536 {
        return Err(bad());
    }
    let mut end = size.checked_sub(r.pos.div_ceil(a) * a).ok_or_else(bad)?;
    offsets.sort_unstable();
    for (offset, layer, lazy, vision) in offsets.into_iter().rev() {
        let bytes = end.checked_sub(offset).filter(|n| *n > 0).ok_or_else(bad)?;
        if let Some(i) = layer {
            *out.experts.entry(i).or_default() += bytes
        }
        if lazy {
            out.lazy += bytes
        }
        if vision {
            out.vision_bytes += bytes;
        }
        end = offset;
    }
    out.legacy_mtp = !legacy_invalid && legacy_qwen_mtp(&out, &legacy);
    Ok(out)
}
pub fn inspect(files: &[PathBuf]) -> Result<Metadata> {
    let mut combined = Metadata::default();
    if files.is_empty() || files.len() > 512 {
        return Err(bad());
    }
    for (i, path) in files.iter().enumerate() {
        let m = part(path)?;
        let expected_splits = m.info["split.count"].as_u64().unwrap_or(1);
        let split_no = m.info["split.no"].as_u64().unwrap_or(0);
        if expected_splits != files.len() as u64 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "Incomplete GGUF shards: found {} of {} shards",
                    files.len(),
                    expected_splits
                ),
            ));
        }
        if split_no != i as u64 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!("Out-of-order GGUF shard: expected index {i}, found {split_no}"),
            ));
        }
        if i == 0 {
            combined = m;
            combined.split_count = expected_splits;
            continue;
        }
        if !m.arch().is_empty() && m.arch() != combined.arch() {
            return Err(bad());
        }
        combined.bytes = combined.bytes.checked_add(m.bytes).ok_or_else(bad)?;
        combined.parameters = combined
            .parameters
            .checked_add(m.parameters)
            .ok_or_else(bad)?;
        combined.lazy += m.lazy;
        combined.mtp |= m.mtp;
        combined.vision_bytes = combined
            .vision_bytes
            .checked_add(m.vision_bytes)
            .ok_or_else(bad)?;
        // Legacy compatibility is currently proven only for monolithic inputs.
        combined.legacy_mtp = false;
        combined.has_vision_keys |= m.has_vision_keys;
        combined.has_audio_keys |= m.has_audio_keys;
        for (k, v) in m.experts {
            *combined.experts.entry(k).or_default() += v
        }
    }
    if combined.arch().is_empty() {
        return Err(bad());
    }
    Ok(combined)
}

/// Read only tokenizer KV metadata (vocab, merges, token types, chat template) from shard 0
/// of a local GGUF file without reading tensor weights or spawning an engine process.
pub fn read_tokenizer_metadata(path: &Path) -> Result<Value> {
    let f = File::open(path)?;
    let size = f.metadata()?.len();
    let mut r = Reader {
        file: BufReader::new(f),
        pos: 0,
        end: (96 << 20).min(size),
    };
    if &r.bytes::<4>()? != b"GGUF" || !matches!(r.u32()?, 2 | 3) {
        return Err(bad());
    }
    let tensors = r.u64()?;
    let pairs = r.u64()?;
    if tensors == 0 || tensors > 1_000_000 || pairs > 100_000 {
        return Err(bad());
    }
    let mut model_info = serde_json::Map::new();
    let mut template = String::new();
    for _ in 0..pairs {
        let key = r.string(4096)?;
        let kind = r.u32()?;
        let keep = matches!(
            key.as_str(),
            "tokenizer.chat_template"
                | "tokenizer.ggml.model"
                | "tokenizer.ggml.pre"
                | "tokenizer.ggml.tokens"
                | "tokenizer.ggml.merges"
                | "tokenizer.ggml.token_type"
        );
        let v = r.value_with_arrays(kind, keep, true)?;
        if key == "tokenizer.chat_template" {
            if let Some(s) = v.as_str() {
                template = s.to_owned();
            }
        } else if keep && !v.is_null() {
            model_info.insert(key, v);
        }
    }
    Ok(json!({
        "template": template,
        "model_info": Value::Object(model_info),
    }))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_mtp_checks_complete_exact_shapes() {
        let meta = Metadata {
            info: json!({"general.architecture":"qwen35","qwen35.block_count":32,"qwen35.embedding_length":2560}),
            ..Default::default()
        };
        let mut ts = BTreeMap::from([("mtp.fc.weight".into(), vec![5120, 2560])]);
        assert!(!legacy_qwen_mtp(&meta, &ts));
        for (suffix, dims) in [
            ("pre_fc_norm_embedding.weight", vec![2560]),
            ("pre_fc_norm_hidden.weight", vec![2560]),
            ("norm.weight", vec![2560]),
            ("layers.0.attn_k.weight", vec![2560, 1024]),
            ("layers.0.attn_v.weight", vec![2560, 1024]),
            ("layers.0.attn_q.weight", vec![2560, 8192]),
            ("layers.0.attn_output.weight", vec![4096, 2560]),
            ("layers.0.attn_k_norm.weight", vec![256]),
            ("layers.0.attn_q_norm.weight", vec![256]),
            ("layers.0.attn_norm.weight", vec![2560]),
            ("layers.0.post_attention_norm.weight", vec![2560]),
            ("layers.0.ffn_down.weight", vec![9216, 2560]),
            ("layers.0.ffn_gate.weight", vec![2560, 9216]),
            ("layers.0.ffn_up.weight", vec![2560, 9216]),
        ] {
            ts.insert(format!("mtp.{suffix}"), dims);
        }
        assert!(legacy_qwen_mtp(&meta, &ts));
        ts.insert("mtp.fc.weight".into(), vec![5120, 1024]);
        assert!(!legacy_qwen_mtp(&meta, &ts));
    }
    #[test]
    fn hybrid_cache() {
        let mut m = Metadata {
            info: json!({"general.architecture":"x","x.block_count":4,"x.attention.head_count_kv":[0,0,0,2],"x.attention.key_length":256}),
            ..Default::default()
        };
        assert_eq!(m.kv_bytes(), Some(2048));
        m.info["x.attention.head_count_kv"] = json!(2);
        m.info["x.full_attention_interval"] = json!(4);
        assert_eq!(m.kv_bytes(), Some(2048));
    }
    #[test]
    fn malformed() {
        assert!(inspect(&[]).is_err());
        assert!(inspect(&[PathBuf::from("Cargo.toml")]).is_err());
    }
    #[test]
    fn parses_qwen4_effort_levels_from_chat_template() {
        let tpl = r#"{%- if reasoning_effort is not none and reasoning_effort not in ('xhigh', 'high', 'low', 'off') -%}
{%- set effort = reasoning_effort if reasoning_effort is not none else 'high' -%}"#;
        let (levels, default) = parse_effort_from_template(tpl);
        assert_eq!(levels, vec!["low", "high", "xhigh"]);
        assert_eq!(default.as_deref(), Some("high"));
    }
    #[test]
    fn unknown_effort_levels_are_not_invented_for_new_families() {
        assert_eq!(
            parse_effort_from_template("{{ reasoning_effort }}"),
            (vec![], None)
        );
        let model = Metadata {
            effort: true,
            ..Default::default()
        };
        assert!(model.show(false)["thinking"].is_null());
        let (levels,default)=parse_effort_from_template("{% set level = reasoning_effort | default(\"max\") %}{% if level in [\"minimal\", \"max\"] %}{% endif %}");
        assert_eq!(levels, vec!["minimal", "max"]);
        assert_eq!(default.as_deref(), Some("max"));
    }
    #[test]
    fn capability_passport_distinguishes_missing_mmproj_and_ready() {
        let vl = Metadata {
            info: json!({"general.architecture": "qwen35"}),
            thinking: true,
            tools: true,
            split_count: 2,
            ..Default::default()
        };
        let without_proj = vl.show(false);
        assert_eq!(without_proj["readiness"], "text_only_missing_mmproj");
        assert_eq!(without_proj["needsProjector"], true);
        assert_eq!(without_proj["hasProjector"], false);
        assert_eq!(without_proj["inputModalities"], json!(["text"]));
        assert_eq!(without_proj["outputModalities"], json!(["text"]));
        assert_eq!(without_proj["shards"], json!({"found": 2, "expected": 2}));
        let with_proj = vl.show(true);
        assert_eq!(with_proj["readiness"], "ready");
        assert_eq!(with_proj["inputModalities"], json!(["text", "image"]));
        assert!(with_proj["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "vision"));

        let text_only = Metadata {
            info: json!({"general.architecture": "llama"}),
            ..Default::default()
        };
        let text_show = text_only.show(false);
        assert_eq!(text_show["readiness"], "ready");
        assert_eq!(text_show["needsProjector"], false);

        let r1 = Metadata {
            info: json!({"general.architecture": "llama"}),
            thinking_always: true,
            ..Default::default()
        };
        let r1_show = r1.show(false);
        assert_eq!(
            r1_show["thinking"],
            json!({"values": [true], "default": true})
        );
        assert!(r1_show["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v == "thinking"));
    }
}
