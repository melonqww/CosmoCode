//! Bounded, read-only GGUF metadata. Never load vocabulary or tensor payloads.
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, BufReader, Read},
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
    fn value(&mut self, t: u32, keep: bool) -> Result<Value> {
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
            if keep && n <= 4096 && matches!(k, 0..=5 | 10 | 11) {
                return (0..n)
                    .map(|_| self.value(k, true))
                    .collect::<Result<Vec<_>>>()
                    .map(Value::Array);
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
    pub thinking: bool,
    pub effort: bool,
    pub effort_levels: Vec<String>,
    pub effort_default: Option<String>,
    pub tools: bool,
}

fn parse_effort_from_template(template: &str) -> (Vec<String>, Option<String>) {
    if !template.contains("reasoning_effort") {
        return (Vec::new(), None);
    }
    // Extract canonical effort level literals actually referenced in the Jinja template.
    let canonical = ["minimal", "low", "medium", "high", "xhigh", "max"];
    let mut found: Vec<String> = canonical
        .iter()
        .filter(|lvl| {
            template.contains(&format!("'{lvl}'")) || template.contains(&format!("\"{lvl}\""))
        })
        .map(|lvl| (*lvl).to_string())
        .collect();
    if found.is_empty() {
        found = vec!["low".into(), "medium".into(), "high".into()];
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
    pub fn kv_bytes(&self) -> Option<u64> {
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
        heads
            .checked_mul(k.checked_add(v)?)?
            .checked_mul(2)
            .filter(|n| *n > 0)
    }
    pub fn show(&self, vision: bool) -> Value {
        let mut caps = vec!["completion"];
        if vision {
            caps.push("vision")
        }
        if self.thinking || self.effort {
            caps.push("thinking")
        }
        if self.tools {
            caps.push("tools")
        }
        let thinking = if self.effort {
            let mut levels: Vec<Value> = if self.effort_levels.is_empty() {
                vec![json!("low"), json!("medium"), json!("high")]
            } else {
                self.effort_levels.iter().map(|v| json!(v)).collect()
            };
            if self.thinking {
                levels.push(json!(false));
            }
            let default = self
                .effort_default
                .as_deref()
                .unwrap_or("medium");
            json!({"values":levels,"default":default})
        } else if self.thinking {
            json!({"values":[false,true],"default":true})
        } else {
            Value::Null
        };
        json!({"capabilities":caps,"thinking":thinking,"info":self.info,"sizeBytes":self.bytes,"details":{"format":"gguf","family":self.arch(),"parameter_size":format!("{:.2}B",self.parameters as f64/1e9)}})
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
        let keep = matches!(
            key.as_str(),
            "general.architecture"
                | "general.name"
                | "general.file_type"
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
            "pooling_type",
        ]
        .iter()
        .any(|s| key.ends_with(s));
        let v = r.value(kind, keep)?;
        if key == "tokenizer.chat_template" {
            let t = v.as_str().unwrap_or_default();
            out.thinking = t.contains("enable_thinking");
            out.effort = t.contains("reasoning_effort");
            let (levels, default) = parse_effort_from_template(t);
            out.effort_levels = levels;
            out.effort_default = default;
            out.tools = t.contains("tools");
        } else if keep && !v.is_null() {
            out.info[key] = v
        }
    }
    let mut offsets = Vec::new();
    for _ in 0..tensors {
        let name = r.string(4096)?;
        let rank = r.u32()?;
        if !(1..=4).contains(&rank) {
            return Err(bad());
        }
        let mut n = 1u64;
        for _ in 0..rank {
            n = n.checked_mul(r.u64()?).filter(|x| *x > 0).ok_or_else(bad)?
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
        out.mtp |= name.contains(".nextn.");
        offsets.push((offset, layer, name.ends_with("per_layer_token_embd.weight")));
    }
    let a = out.info["general.alignment"].as_u64().unwrap_or(32);
    if !a.is_power_of_two() || a > 65536 {
        return Err(bad());
    }
    let mut end = size.checked_sub(r.pos.div_ceil(a) * a).ok_or_else(bad)?;
    offsets.sort_unstable();
    for (offset, layer, lazy) in offsets.into_iter().rev() {
        let bytes = end.checked_sub(offset).filter(|n| *n > 0).ok_or_else(bad)?;
        if let Some(i) = layer {
            *out.experts.entry(i).or_default() += bytes
        }
        if lazy {
            out.lazy += bytes
        }
        end = offset;
    }
    Ok(out)
}
pub fn inspect(files: &[PathBuf]) -> Result<Metadata> {
    let mut combined = Metadata::default();
    if files.is_empty() || files.len() > 512 {
        return Err(bad());
    }
    for (i, path) in files.iter().enumerate() {
        let m = part(path)?;
        if m.info["split.count"].as_u64().unwrap_or(1) != files.len() as u64
            || m.info["split.no"].as_u64().unwrap_or(0) != i as u64
        {
            return Err(bad());
        }
        if i == 0 {
            combined = m;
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
        for (k, v) in m.experts {
            *combined.experts.entry(k).or_default() += v
        }
    }
    if combined.arch().is_empty() {
        return Err(bad());
    }
    Ok(combined)
}
#[cfg(test)]
mod tests {
    use super::*;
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
}
