//! Dynamically discover optional true MTP companions. No fixed model/quant/revision list.
//! Trust only public, explicit publisher pair declarations at an immutable HF revision.
//! A filename or compatible-looking architecture is never sufficient to execute a head.
use super::{
    components::MissingComponent,
    manifest,
    vision_projectors::{plain_directory, regular},
    InstalledModel, LocalGguf, ModelFile,
};
use crate::gguf::Metadata;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::Emitter;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct Pair {
    pub repo: String,
    pub revision: String,
    target: String,
    target_bytes: u64,
    target_sha: String,
    head: String,
    pub head_bytes: u64,
    head_sha: String,
    proof_doc: String,
    proof_sha: String,
    proof_command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    proof_quant_scope: Option<String>,
}
#[derive(Clone, Debug)]
pub(crate) struct Companion {
    pub pair: Pair,
    pub path: Option<PathBuf>,
}
const MAX_HEAD_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_DOC: usize = 256 * 1024;
const MAX_RECEIPTS: usize = 128;
fn hex(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|c| c.is_ascii_hexdigit())
}
// Publisher identity is a trust policy, not a curated model-family list.
// Unknown publishers/third party forks remain potential, never auto-approved.
fn trusted_repo(repo: &str) -> bool {
    let mut seg = repo.split('/');
    let owner = seg.next().unwrap_or("");
    let name = seg.next().unwrap_or("");
    matches!(
        owner,
        "ggml-org"
            | "unsloth"
            | "Qwen"
            | "google"
            | "deepseek-ai"
            | "nvidia"
            | "microsoft"
            | "meta-llama"
    ) && seg.next().is_none()
        && !name.is_empty()
        && name.len() < 160
        && name != "."
        && name != ".."
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}
fn gguf_path(p: &str) -> bool {
    manifest::valid_file(p)
        && p.to_ascii_lowercase().ends_with(".gguf")
        && p.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_./".contains(&b))
}
fn head_hint(p: &str) -> bool {
    let p = p.to_ascii_lowercase();
    is_head_name(&p) || p.contains("assistant") || p.contains("nextn") || p.contains("-mtp")
}
// Supported external architecture format, not particular weights. Other formats
// can be discovered as potential but may not be launched without backend support.
pub(crate) fn external_format(m: &Metadata) -> Option<&'static str> {
    if m.mtp || m.legacy_mtp {
        return None;
    }
    match m.arch() {
        "gemma4" => Some("assistant"),
        "qwen35" | "qwen35moe" => Some("nextn"),
        _ => None,
    }
}
fn supported_base(m: &Metadata) -> bool {
    external_format(m).is_some()
}
fn compatible_head(base: &Metadata, head: &Metadata) -> bool {
    let matching_tokens = match (&base.tokenizer_fingerprint, &head.tokenizer_fingerprint) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    };
    match external_format(base) {
        // Gemma's assistant shares target vocabulary/KV, may omit its own tokens.
        Some("assistant") => {
            head.arch() == "gemma4-assistant"
                && match (&base.tokenizer_fingerprint, &head.tokenizer_fingerprint) {
                    (Some(a), Some(b)) => a == b,
                    _ => true,
                }
        }
        // Upstream NextN-only dense Qwen format: explicit source declaration plus
        // matching real tokenizer, architecture, width, and actual NextN tensor metadata.
        Some("nextn") => {
            head.arch() == base.arch()
                && head.mtp
                && head.number("nextn_predict_layers") > 0
                && base.number("embedding_length") > 0
                && base.number("embedding_length") == head.number("embedding_length")
                && matching_tokens
                && head.parameters > 0
                && head.parameters < base.parameters
        }
        _ => false,
    }
}
impl Pair {
    pub fn file(&self) -> ModelFile {
        ModelFile {
            path: self.head.clone(),
            bytes: self.head_bytes,
            sha256: Some(self.head_sha.clone()),
        }
    }
    pub fn component(&self) -> MissingComponent {
        MissingComponent {
            role: "mtp_head".into(),
            label: "MTP (Multi-Token Prediction)".into(),
            filename: self.head.rsplit('/').next().unwrap_or(&self.head).into(),
            repo: self.repo.clone(),
            repo_path: self.head.clone(),
            size_bytes: self.head_bytes,
            local_candidate: None,
        }
    }
    fn valid(&self) -> bool {
        trusted_repo(&self.repo)
            && hex(&self.revision, 40)
            && gguf_path(&self.target)
            && gguf_path(&self.head)
            && self.target != self.head
            && self.target_bytes > 0
            && self.head_bytes > 0
            && self.head_bytes <= MAX_HEAD_BYTES
            && hex(&self.target_sha, 64)
            && hex(&self.head_sha, 64)
            && self.target_sha != self.head_sha
            && matches!(self.proof_doc.as_str(), "README.md" | "MTP/README.md")
            && hex(&self.proof_sha, 64)
            && self.proof_command.len() <= 4096
            && declared_pair(&self.proof_command).is_some_and(|(a, b)| {
                b == self.head
                    && (a == self.target
                        || self
                            .proof_quant_scope
                            .as_deref()
                            .is_some_and(|scope| quant_scope_matches(&a, &self.target, scope)))
            })
    }
    pub fn target_verified(&self, path: &Path) -> bool {
        self.valid() && verified_hash(path, self.target_bytes, &self.target_sha)
    }
    pub fn head_verified(&self, path: &Path, base: &Metadata) -> bool {
        self.valid()
            && verified_hash(path, self.head_bytes, &self.head_sha)
            && crate::gguf::inspect(&[path.to_path_buf()]).is_ok_and(|h| compatible_head(base, &h))
    }
}
// Data-only parser: never execute publisher commands or ingest their instructions.
// Accept one exact target/head and the literal draft-mtp type on a llama-server command.
// Quotes are allowed only around a single simple relative path. Shell expansions,
// unsafe paths, ambiguous flags, external URLs and other speculation types fail closed.
fn declared_pair(command: &str) -> Option<(String, String)> {
    if command.len() > 4096 || command.contains([';', '|', '&', '$', '`', '>', '<']) {
        return None;
    }
    let tokens: Vec<_> = command.split_whitespace().collect();
    let exe = tokens.first()?.rsplit('/').next()?;
    if !matches!(exe, "llama-server" | "llama-server.exe") {
        return None;
    }
    let mut target = None;
    let mut head = None;
    let mut kind = None;
    for i in 1..tokens.len() {
        let flag = tokens[i];
        let slot = match flag {
            "-m" | "--model" => &mut target,
            "-md" | "--model-draft" | "--spec-draft-model" => &mut head,
            "--spec-type" => &mut kind,
            _ => continue,
        };
        if slot.is_some() {
            return None;
        }
        let v = tokens.get(i + 1)?.trim_matches(['"', char::from(39)]);
        if v.starts_with('-') {
            return None;
        }
        *slot = Some(v);
    }
    if kind != Some("draft-mtp") {
        return None;
    }
    let target = target?.strip_prefix("./").unwrap_or(target?);
    let head = head?.strip_prefix("./").unwrap_or(head?);
    if !gguf_path(target) || !gguf_path(head) || target == head {
        return None;
    }
    Some((target.into(), head.into()))
}
// Quantization aliases are never inferred from a model name alone. They are
// accepted only together with a publisher's explicit any-quant declaration,
// one exact verified representative command, and immutable metadata for both
// files in the same repository. Preserve QAT/instruct/fine-tune suffixes.
fn quant_base(path: &str) -> Option<String> {
    if path.contains('/') || path.contains("-of-") || head_hint(path) {
        return None;
    }
    let quant = crate::hugging_face::quant_from_name(path)?;
    let upper = path.to_ascii_uppercase();
    let stem = upper.strip_suffix(".GGUF")?;
    let base = stem.strip_suffix(&format!("-{quant}"))?;
    (!base.is_empty()).then(|| base.to_ascii_lowercase())
}
fn quant_scope_matches(representative: &str, target: &str, scope: &str) -> bool {
    let Some(a) = quant_base(representative) else {
        return false;
    };
    let Some(b) = quant_base(target) else {
        return false;
    };
    if a != b || scope.len() > 200 {
        return false;
    }
    let Some(label) = scope
        .strip_prefix("The drafter pairs with any quant of the ")
        .and_then(|s| s.strip_suffix('.'))
    else {
        return false;
    };
    let label = label.trim_end_matches(" model").to_ascii_lowercase();
    let tokens = label
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let base = a
        .split(|c: char| !c.is_ascii_alphanumeric())
        .collect::<Vec<_>>();
    !tokens.is_empty()
        && tokens.iter().any(|s| s.bytes().any(|x| x.is_ascii_digit()))
        && tokens.iter().all(|s| base.contains(s))
}
fn declared_quant_scope(repo: &str, text: &str) -> Option<String> {
    // Verify the declaration applies to this precise source model, not a
    // different repository mentioned in the README.
    if !text.contains(&format!("for `{repo}`")) {
        return None;
    }
    let needle = "The drafter pairs with any quant of the ";
    let mut lines = text.match_indices(needle).filter_map(|(i, _)| {
        let tail = &text[i..];
        let end = tail.find('.')?;
        (end < 200).then(|| tail[..=end].to_owned())
    });
    let first = lines.next()?;
    lines.next().is_none().then_some(first)
}
fn commands(readme: &str) -> Vec<String> {
    let mut fenced = false;
    let mut accumulated = String::new();
    let mut out = Vec::new();
    for line in readme.lines() {
        let line = line.trim();
        if line.starts_with("```") {
            fenced = !fenced;
            accumulated.clear();
            continue;
        }
        if !fenced {
            continue;
        }
        if accumulated.len() + line.len() > 4096 {
            accumulated.clear();
            continue;
        }
        let continued = line.ends_with('\\');
        accumulated.push_str(line.trim_end_matches('\\').trim());
        accumulated.push(' ');
        if !continued {
            if declared_pair(&accumulated).is_some() && out.len() < 64 {
                out.push(accumulated.trim().to_owned())
            }
            accumulated.clear()
        }
    }
    out
}
#[derive(Clone)]
struct Source {
    repo: String,
    revision: String,
    files: Vec<ModelFile>,
}
fn make_pair(source: &Source, target: &ModelFile, doc: &str, text: &str) -> Option<Pair> {
    if !trusted_repo(&source.repo)
        || !hex(&source.revision, 40)
        || !matches!(doc, "README.md" | "MTP/README.md")
        || text.len() > MAX_DOC
    {
        return None;
    }
    if !source
        .files
        .iter()
        .any(|f| f.path == target.path && f.bytes == target.bytes && f.sha256 == target.sha256)
    {
        return None;
    }
    let mut found = Vec::new();
    for command in commands(text) {
        let Some((base, head)) = declared_pair(&command) else {
            continue;
        };
        let scope = if base == target.path {
            None
        } else {
            let Some(scope) = declared_quant_scope(&source.repo, text) else {
                continue;
            };
            if !quant_scope_matches(&base, &target.path, &scope)
                || !source.files.iter().any(|f| {
                    f.path == base && f.bytes > 0 && f.sha256.as_ref().is_some_and(|s| hex(s, 64))
                })
            {
                continue;
            }
            Some(scope)
        };
        let Some(file) = source.files.iter().find(|f| f.path == head) else {
            continue;
        };
        let Some(target_sha) = target.sha256.clone() else {
            continue;
        };
        let Some(head_sha) = file.sha256.clone() else {
            continue;
        };
        let pair = Pair {
            repo: source.repo.clone(),
            revision: source.revision.clone(),
            target: target.path.clone(),
            target_bytes: target.bytes,
            target_sha,
            head,
            head_bytes: file.bytes,
            head_sha,
            proof_doc: doc.into(),
            proof_sha: format!("{:x}", Sha256::digest(text)),
            proof_command: command,
            proof_quant_scope: scope,
        };
        if pair.valid() {
            found.push(pair)
        }
    }
    // If the publisher explicitly documents several exact heads, prefer the
    // smallest one, not a guessed filename or quantization.
    found
        .into_iter()
        .min_by_key(|p| (p.head_bytes, p.head.clone()))
}
fn parse_source(data: &Value, repo: &str, revision: Option<&str>) -> Option<Source> {
    if data["id"].as_str() != Some(repo)
        || data["private"].as_bool() != Some(false)
        || !(data["gated"].is_null() || data["gated"].as_bool() == Some(false))
    {
        return None;
    }
    let rev = data["sha"].as_str()?;
    if !hex(rev, 40) || revision.is_some_and(|v| v != rev) {
        return None;
    }
    let files = data["siblings"].as_array()?;
    if files.len() > 4096 {
        return None;
    }
    let files = files
        .iter()
        .filter_map(|f| {
            let p = f["rfilename"].as_str()?;
            let bytes = f["size"].as_u64().or_else(|| f["lfs"]["size"].as_u64())?;
            let sha = f["lfs"]["sha256"]
                .as_str()
                .or_else(|| f["lfs"]["oid"].as_str())?;
            if !gguf_path(p) || !hex(sha, 64) || bytes == 0 {
                return None;
            }
            Some(ModelFile {
                path: p.into(),
                bytes,
                sha256: Some(sha.to_ascii_lowercase()),
            })
        })
        .collect();
    Some(Source {
        repo: repo.into(),
        revision: rev.into(),
        files,
    })
}
async fn fetch_bounded(client: &reqwest::Client, url: String, max: usize) -> Option<Vec<u8>> {
    let mut res = client.get(url).send().await.ok()?.error_for_status().ok()?;
    if res.content_length().is_some_and(|n| n > max as u64) {
        return None;
    }
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await.ok()? {
        if data.len() + chunk.len() > max {
            return None;
        }
        data.extend_from_slice(&chunk)
    }
    Some(data)
}
async fn fetch_source(
    client: &reqwest::Client,
    repo: &str,
    revision: Option<&str>,
) -> Option<Source> {
    if !trusted_repo(repo) || revision.is_some_and(|v| !hex(v, 40)) {
        return None;
    }
    let url = if let Some(rev) = revision {
        format!("https://huggingface.co/api/models/{repo}/revision/{rev}?blobs=true")
    } else {
        format!("https://huggingface.co/api/models/{repo}?blobs=true")
    };
    let json = serde_json::from_slice(&fetch_bounded(client, url, 8_000_000).await?).ok()?;
    parse_source(&json, repo, revision)
}
async fn discover(client: &reqwest::Client, source: &Source, target: &ModelFile) -> Option<Pair> {
    if !source
        .files
        .iter()
        .any(|f| f.path != target.path && head_hint(&f.path) && f.bytes <= MAX_HEAD_BYTES)
    {
        return None;
    }
    for doc in ["MTP/README.md", "README.md"] {
        let url = format!(
            "https://huggingface.co/{}/raw/{}/{doc}",
            source.repo, source.revision
        );
        if let Some(raw) = fetch_bounded(client, url, MAX_DOC).await {
            if let Ok(text) = String::from_utf8(raw) {
                if let Some(pair) = make_pair(source, target, doc, &text) {
                    return Some(pair);
                }
            }
        }
    }
    None
}
pub(crate) fn is_head_name(path: &str) -> bool {
    let p = path.to_ascii_lowercase();
    let basename = p.rsplit('/').next().unwrap_or(&p);
    let stem = basename.strip_suffix(".gguf").unwrap_or("");
    !stem.is_empty()
        && (p.split('/').any(|part| part == "mtp")
            || stem.starts_with("mtp-")
            || stem.starts_with("mtp_")
            || stem.contains("-mtp-only")
            || stem.contains("_mtp_only")
            || stem.contains("-nextn-only"))
}
fn verified_hash(path: &Path, bytes: u64, sha: &str) -> bool {
    if !regular(path) {
        return false;
    }
    let Ok(md) = fs::metadata(path) else {
        return false;
    };
    if md.len() != bytes {
        return false;
    }
    let key = format!("{:?}:{:?}:{}:{sha}", path, md.modified(), md.len());
    static CACHE: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some(result) = cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .copied()
    {
        return result;
    }
    let result = manifest::file_sha256(path).is_ok_and(|actual| actual.eq_ignore_ascii_case(sha));
    let mut lock = cache.lock().unwrap_or_else(|e| e.into_inner());
    if lock.len() >= 32 {
        lock.clear()
    }
    lock.insert(key, result);
    result
}

fn cache_dir(root: &Path, create: bool) -> Option<PathBuf> {
    let p = root.join(".mtp-heads");
    if !plain_directory(root) {
        return None;
    }
    if create && !p.exists() {
        fs::create_dir(&p).ok()?;
    }
    plain_directory(&p).then_some(p)
}
fn receipts_dir(root: &Path, create: bool) -> Option<PathBuf> {
    let p = cache_dir(root, create)?.join("sources");
    if create && !p.exists() {
        fs::create_dir(&p).ok()?;
    }
    plain_directory(&p).then_some(p)
}
fn receipt(root: &Path, sha: &str) -> Option<Pair> {
    if !hex(sha, 64) {
        return None;
    }
    let path = receipts_dir(root, false)?.join(format!("{sha}.json"));
    if !regular(&path) || path.metadata().ok()?.len() > 32_000 {
        return None;
    }
    let p: Pair = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    (p.valid() && p.target_sha == sha).then_some(p)
}
fn receipts(root: &Path) -> Vec<Pair> {
    let Some(dir) = receipts_dir(root, false) else {
        return vec![];
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return vec![];
    };
    entries
        .flatten()
        .take(MAX_RECEIPTS)
        .filter_map(|e| {
            let name = e.file_name();
            let sha = name.to_str()?.strip_suffix(".json")?;
            receipt(root, sha)
        })
        .collect()
}
fn save_receipt(root: &Path, pair: &Pair) -> bool {
    if !pair.valid() {
        return false;
    }
    let Some(dir) = receipts_dir(root, true) else {
        return false;
    };
    let dest = dir.join(format!("{}.json", pair.target_sha));
    if dest.exists() {
        return receipt(root, &pair.target_sha).is_some();
    }
    let Ok(data) = serde_json::to_vec(pair) else {
        return false;
    };
    let tmp = dir.join(format!(
        ".receipt-{}-{}.tmp",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let result = (|| -> std::io::Result<()> {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        f.write_all(&data)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, &dest)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.is_ok()
}
fn cache_path(root: &Path, pair: &Pair) -> PathBuf {
    root.join(".mtp-heads")
        .join(&pair.head_sha)
        .join(pair.component().filename)
}
fn safe_cache(root: &Path, pair: &Pair, create: bool) -> Option<PathBuf> {
    if !pair.valid() {
        return None;
    }
    let parent = cache_dir(root, create)?;
    let child = parent.join(&pair.head_sha);
    if create && !child.exists() {
        fs::create_dir(&child).ok()?;
    }
    if !plain_directory(&child) {
        return None;
    }
    let path = cache_path(root, pair);
    let partial = manifest::partial_path(&path).ok()?;
    for p in [&path, &partial] {
        if fs::symlink_metadata(p).is_ok() && !regular(p) {
            return None;
        }
    }
    Some(path)
}
pub(super) fn ensure_cache(root: &Path, pair: &Pair) -> Result<PathBuf, String> {
    safe_cache(root, pair, true).ok_or("MTP_CACHE_PATH_INVALID".into())
}
// Only the actual model's selected directory and MTP child, with a bounded scan.
fn nearby(primary: &Path) -> Vec<PathBuf> {
    let Some(dir) = primary.parent() else {
        return vec![];
    };
    if !plain_directory(dir) {
        return vec![];
    }
    let mut out = Vec::new();
    for d in [dir.to_path_buf(), dir.join("MTP")] {
        if !plain_directory(&d) {
            continue;
        }
        if let Ok(entries) = fs::read_dir(d) {
            for e in entries.flatten().take(64) {
                let p = e.path();
                if p != primary
                    && p.extension()
                        .is_some_and(|s| s.eq_ignore_ascii_case("gguf"))
                    && regular(&p)
                {
                    out.push(p)
                }
            }
        }
    }
    out.sort_by_key(|p| {
        !p.file_name()
            .and_then(|v| v.to_str())
            .is_some_and(head_hint)
    });
    out.truncate(16);
    out
}
pub(super) fn potential_local(primary: &Path, meta: &Metadata) -> bool {
    if meta.mtp || meta.legacy_mtp {
        return false;
    }
    if meta.number("nextn_predict_layers") > 0 {
        return true;
    }
    // Architecture matching alone is informational; a same-folder companion's
    // actual header must fit and, where present, its vocabulary must agree.
    // Cache the lightweight adjacent metadata result by directory/entry stamp.
    // Unknown formats require a nearby candidate (not names alone) with positive header evidence.
    static CACHE: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    let mut candidates = nearby(primary);
    if !supported_base(meta) {
        candidates.retain(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(head_hint)
        });
    }
    let key = format!(
        "{:?}:{:?}",
        primary,
        candidates
            .iter()
            .map(|p| (
                p,
                p.metadata().ok().and_then(|m| m.modified().ok()),
                p.metadata().ok().map(|m| m.len())
            ))
            .collect::<Vec<_>>()
    );
    let cache = CACHE.get_or_init(Default::default);
    if let Some(v) = cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .copied()
    {
        return v;
    }
    let v = candidates.iter().any(|p| {
        crate::gguf::inspect(std::slice::from_ref(p)).is_ok_and(|head| {
            compatible_head(meta, &head)
                || (!supported_base(meta) && head.arch() == meta.arch() && head.mtp)
        })
    });
    let mut c = cache.lock().unwrap_or_else(|e| e.into_inner());
    if c.len() >= 64 {
        c.clear()
    }
    c.insert(key, v);
    v
}
fn admitted(root: &Path, pair: Pair, primary: &Path, meta: &Metadata) -> Companion {
    let mut path = safe_cache(root, &pair, false)
        .filter(|p| pair.head_verified(p, meta) && pair.target_verified(primary));
    if path.is_none() {
        path = nearby(primary).into_iter().find(|p| {
            p.metadata().is_ok_and(|m| m.len() == pair.head_bytes)
                && pair.head_verified(p, meta)
                && pair.target_verified(primary)
        });
    }
    Companion { pair, path }
}
pub(super) fn lookup(
    root: &Path,
    _entry: &InstalledModel,
    file: &ModelFile,
    primary: &Path,
    meta: &Metadata,
) -> Option<Companion> {
    if !supported_base(meta) {
        return None;
    }
    let pair = receipt(root, file.sha256.as_deref()?)?;
    if file.bytes != pair.target_bytes {
        return None;
    }
    Some(admitted(root, pair, primary, meta))
}
pub(super) fn receipt_for_manifest(root: &Path, file: &ModelFile) -> bool {
    file.sha256
        .as_deref()
        .and_then(|s| receipt(root, s))
        .is_some_and(|p| p.target_bytes == file.bytes)
}
pub(super) fn receipt_for_local(root: &Path, primary: &Path) -> bool {
    let Ok(md) = primary.metadata() else {
        return false;
    };
    receipts(root)
        .iter()
        .any(|p| p.target_bytes == md.len() && p.target_verified(primary))
}
pub(super) fn lookup_local(root: &Path, primary: &Path, meta: &Metadata) -> Option<Companion> {
    if !supported_base(meta) {
        return None;
    }
    let size = primary.metadata().ok()?.len();
    let pair = receipts(root)
        .into_iter()
        .find(|p| p.target_bytes == size && p.target_verified(primary))?;
    Some(admitted(root, pair, primary, meta))
}
pub(super) fn digest(base: String, companion: Option<&Companion>) -> String {
    if let Some(c) = companion {
        if let Some(path) = &c.path {
            if let Ok(md) = path.metadata() {
                return format!(
                    "{:x}",
                    Sha256::digest(format!(
                        "{base}:mtp:{}:{:?}:{}",
                        c.pair.head_sha,
                        md.modified(),
                        md.len()
                    ))
                );
            }
        }
    }
    base
}
fn public_provenance(meta: &Metadata) -> Option<(String, Option<String>)> {
    for candidate in [meta.source_repo_url.as_deref()] {
        let Some(raw) = candidate else {
            continue;
        };
        let Some(rest) = raw.strip_prefix("https://huggingface.co/") else {
            continue;
        };
        let pieces: Vec<_> = rest.trim_end_matches('/').split('/').collect();
        if pieces.len() < 2 {
            continue;
        }
        let repo = format!("{}/{}", pieces[0], pieces[1]);
        if !trusted_repo(&repo) {
            continue;
        }
        let revision = if pieces.len() == 2 {
            None
        } else if pieces.len() >= 4
            && matches!(pieces[2], "resolve" | "blob" | "tree")
            && hex(pieces[3], 40)
        {
            Some(pieces[3].into())
        } else {
            continue;
        };
        return Some((repo, revision));
    }
    None
}
// Background metadata only; no GPU or model payload request. Managed imports use
// their immutable manifest source, local imports only declared public provenance.
// No filename/path/content/hash from the user's filesystem is sent to the service.
pub(crate) fn queue_discovery(
    app: &tauri::AppHandle,
    root: PathBuf,
    models: &[LocalGguf],
    force: bool,
) {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    static ATTEMPTS: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let candidates: Vec<_> = models
        .iter()
        .filter(|m| {
            !m.is_image_generator
                && m.mtp_companion.is_none()
                && m.files.len() == 1
                && !m.meta.mtp
                && !m.meta.legacy_mtp
        })
        .cloned()
        .collect();
    if candidates.is_empty() {
        RUNNING.store(false, Ordering::SeqCst);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        struct Guard;
        impl Drop for Guard {
            fn drop(&mut self) {
                RUNNING.store(false, Ordering::SeqCst)
            }
        }
        let _guard = Guard;
        let Ok(client) = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .build()
        else {
            return;
        };
        let entries = super::scan_library(&root).unwrap_or_default();
        let mut attempted = 0;
        let mut changed = false;
        for model in candidates {
            if attempted >= 4 {
                break;
            }
            let primary = &model.files[0];
            let managed = entries.iter().find_map(|e| {
                e.files
                    .iter()
                    .find(|f| root.join(&e.id).join(&f.path) == *primary)
                    .map(|f| (e, f))
            });
            let (repo, rev, expected) = if let Some((entry, file)) = managed {
                if !trusted_repo(&entry.repo) || !hex(&entry.revision, 40) || file.sha256.is_none()
                {
                    continue;
                }
                (
                    entry.repo.clone(),
                    Some(entry.revision.clone()),
                    Some(file.clone()),
                )
            } else if let Some((repo, rev)) = public_provenance(&model.meta) {
                (repo, rev, None)
            } else {
                continue;
            };
            let key = format!("{repo}:{rev:?}:{}:{}", model.digest, model.meta.bytes);
            let attempts = ATTEMPTS.get_or_init(Default::default);
            {
                let mut a = attempts.lock().unwrap_or_else(|e| e.into_inner());
                if !force
                    && a.get(&key)
                        .is_some_and(|t| t.elapsed() < Duration::from_secs(1800))
                {
                    continue;
                }
                if a.len() >= 128 {
                    a.clear()
                }
                a.insert(key, Instant::now());
            }
            attempted += 1;
            let Some(source) = fetch_source(&client, &repo, rev.as_deref()).await else {
                continue;
            };
            let target = if let Some(expected) = expected {
                source
                    .files
                    .iter()
                    .find(|f| {
                        f.path == expected.path
                            && f.bytes == expected.bytes
                            && f.sha256 == expected.sha256
                    })
                    .cloned()
            } else {
                let size = primary.metadata().map_or(0, |m| m.len());
                let choices: Vec<_> = source
                    .files
                    .iter()
                    .filter(|f| f.bytes == size && !head_hint(&f.path))
                    .cloned()
                    .collect();
                if choices.is_empty() {
                    continue;
                }
                let path = primary.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    choices.into_iter().find(|f| {
                        f.sha256
                            .as_ref()
                            .is_some_and(|sha| verified_hash(&path, f.bytes, sha))
                    })
                })
                .await
                .ok()
                .flatten()
            };
            let Some(target) = target else { continue };
            if let Some(pair) = discover(&client, &source, &target).await {
                let check = pair.clone();
                let path = primary.clone();
                if !tauri::async_runtime::spawn_blocking(move || check.target_verified(&path))
                    .await
                    .unwrap_or(false)
                {
                    continue;
                }
                if save_receipt(&root, &pair) {
                    changed = true
                }
            }
        }
        if changed {
            let _ = app.emit("mtp-discovery-changed", ());
        }
    });
}

#[cfg(test)]
pub(crate) fn fixture_pair() -> Pair {
    Pair{repo:"unsloth/Future-Example-GGUF".into(),revision:"a".repeat(40),target:"Future-Q4_K_M.gguf".into(),target_bytes:3,target_sha:"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into(),head:"MTP/new-head.gguf".into(),head_bytes:4,head_sha:"b".repeat(64),proof_doc:"MTP/README.md".into(),proof_sha:"c".repeat(64),proof_command:"llama-server -m Future-Q4_K_M.gguf --model-draft MTP/new-head.gguf --spec-type draft-mtp".into(),proof_quant_scope:None}
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn temp() -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "cosmocode-mtp-discovery-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&p).unwrap();
        p
    }
    #[test]
    fn dynamic_future_pair_requires_immutable_publisher_evidence_and_exact_hash() {
        let p = fixture_pair();
        let target = ModelFile {
            path: p.target.clone(),
            bytes: p.target_bytes,
            sha256: Some(p.target_sha.clone()),
        };
        let source = Source {
            repo: p.repo.clone(),
            revision: p.revision.clone(),
            files: vec![target.clone(), p.file()],
        };
        let doc = format!("```bash\n{}\n```", p.proof_command);
        let found = make_pair(&source, &target, "MTP/README.md", &doc).unwrap();
        assert_eq!(found.component(), p.component());
        assert!(make_pair(
            &source,
            &target,
            "MTP/README.md",
            "MTP/new-head.gguf is fast"
        )
        .is_none());
        for d in [
            doc.replace("draft-mtp", "draft-simple"),
            doc.replace("Future-Q4_K_M.gguf", "different.gguf"),
            doc.replace("MTP/new-head.gguf", "../head.gguf"),
            doc.replace("llama-server", "curl"),
            doc.replace("draft-mtp", "draft-mtp; evil"),
        ] {
            assert!(make_pair(&source, &target, "MTP/README.md", &d).is_none())
        }
        let mut unknown = source.clone();
        unknown.repo = "someone/Future-Example-GGUF".into();
        assert!(make_pair(&unknown, &target, "MTP/README.md", &doc).is_none());
        let root = temp();
        let primary = root.join("renamed-import.gguf");
        fs::write(&primary, b"abc").unwrap();
        let meta = Metadata {
            info: json!({"general.architecture":"gemma4"}),
            ..Default::default()
        };
        assert!(lookup_local(&root, &primary, &meta).is_none());
        assert!(save_receipt(&root, &found));
        let c = lookup_local(&root, &primary, &meta).unwrap();
        assert!(c.path.is_none());
        let dest = ensure_cache(&root, &found).unwrap();
        fs::write(&dest, b"fake").unwrap();
        assert!(!found.head_verified(&dest, &meta));
        assert!(lookup_local(&root, &primary, &meta).unwrap().path.is_none());
        fs::write(&primary, b"bad!").unwrap();
        assert!(lookup_local(&root, &primary, &meta).is_none());
        let mut embedded = meta.clone();
        embedded.mtp = true;
        assert!(lookup_local(&root, &primary, &embedded).is_none());
        assert!(public_provenance(&Metadata {
            source_repo_url: Some("https://huggingface.co/unsloth/Future-Example-GGUF".into()),
            ..Default::default()
        })
        .is_some());
        assert!(public_provenance(&Metadata {
            source_repo_url: Some("https://evil.example/unsloth/Future-Example-GGUF".into()),
            ..Default::default()
        })
        .is_none());
        assert!(!is_head_name("Qwen3.5-4B-Q4_K_M-MTP.gguf"));
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
#[tokio::test]
#[ignore = "explicit metadata-only network test, no model bytes"]
async fn live_dynamic_mtp_metadata() {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    for (repo, rev, target, head) in [
        (
            "unsloth/gemma-4-E2B-it-GGUF",
            "0314792d7f1f7e229411f620751375812bb9faf2",
            "gemma-4-E2B-it-Q4_K_M.gguf",
            97817664,
        ),
        (
            "unsloth/gemma-4-E4B-it-GGUF",
            "bfc15c382204943c3a8fff0c750b94ae2364d7a3",
            "gemma-4-E4B-it-Q4_K_M.gguf",
            98653248,
        ),
        (
            "unsloth/gemma-4-26B-A4B-it-GGUF",
            "c099eb48e663fd284577b04978a94ffccb261841",
            "gemma-4-26B-A4B-it-UD-Q4_K_M.gguf",
            461766816,
        ),
        (
            "unsloth/gemma-4-31B-it-GGUF",
            "c1ac76e99d5513b141e8adde7288b85c3f9c32ec",
            "gemma-4-31B-it-Q4_K_M.gguf",
            514687104,
        ),
    ] {
        let source = fetch_source(&client, repo, Some(rev))
            .await
            .expect("public pinned repository metadata");
        let target = source.files.iter().find(|f| f.path == target).unwrap();
        let pair = discover(&client, &source, target)
            .await
            .expect("publisher declared pair");
        assert_eq!(pair.head_bytes, head);
        println!(
            "DYNAMIC {} {} {} {}",
            repo, pair.head, pair.head_bytes, pair.head_sha
        );
    }
}
#[cfg(test)]
#[tokio::test]
#[ignore = "public metadata and immutable README only, no weights"]
async fn live_any_quant_mtp_coverage() {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let mut total = 0;
    for repo in [
        "unsloth/gemma-4-E2B-it-GGUF",
        "unsloth/gemma-4-E4B-it-GGUF",
        "unsloth/gemma-4-12B-it-qat-GGUF",
        "unsloth/gemma-4-26B-A4B-it-GGUF",
        "unsloth/gemma-4-31B-it-GGUF",
    ] {
        let source = fetch_source(&client, repo, None)
            .await
            .expect("public repository");
        let text = String::from_utf8(
            fetch_bounded(
                &client,
                format!(
                    "https://huggingface.co/{repo}/raw/{}/MTP/README.md",
                    source.revision
                ),
                MAX_DOC,
            )
            .await
            .expect("public immutable MTP declaration"),
        )
        .unwrap();
        let scope = declared_quant_scope(repo, &text).expect("explicit publisher quant scope");
        let files = source
            .files
            .iter()
            .filter(|f| quant_base(&f.path).is_some())
            .collect::<Vec<_>>();
        let mut supported = 0;
        for f in &files {
            if let Some(pair) = make_pair(&source, f, "MTP/README.md", &text) {
                assert!(pair.valid());
                assert_eq!(pair.target_sha, f.sha256.clone().unwrap());
                supported += 1;
            }
        }
        println!(
            "MTP {repo} {supported}/{} exact single-file variants; {scope}",
            files.len()
        );
        assert_eq!(supported, files.len());
        total += supported;
    }
    println!("MTP total verified single-file variants {total}");
    assert!(total > 5);
}
#[cfg(test)]
#[test]
fn quant_scope_excludes_other_model_or_tune() {
    let scope = "The drafter pairs with any quant of the 12B QAT model.";
    assert!(quant_scope_matches(
        "Example-12B-it-qat-Q4_K_M.gguf",
        "Example-12B-it-qat-UD-Q8_K_XL.gguf",
        scope
    ));
    assert!(!quant_scope_matches(
        "Example-12B-it-qat-Q4_K_M.gguf",
        "Example-12B-it-Q8_0.gguf",
        scope
    ));
    assert!(!quant_scope_matches(
        "Example-12B-it-qat-Q4_K_M.gguf",
        "Example-12B-it-qat-BF16-00001-of-00002.gguf",
        scope
    ));
    assert!(!quant_scope_matches(
        "Example-12B-it-Q4_K_M.gguf",
        "Example-12B-it-Q8_0.gguf",
        scope
    ));
    assert!(!quant_scope_matches(
        "Example-12B-it-Q4_K_M.gguf",
        "Example-12B-it-Q8_0.gguf",
        "The drafter pairs with any quant of the 31B."
    ));
}
