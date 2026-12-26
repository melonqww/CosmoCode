//! Runtime-discovered auxiliary weights, independent of model-name lists.
//! The pinned engine's public documentation is the image compatibility authority;
//! same-repository vision declarations use immutable HF metadata. No commands execute.
use super::{
    components::MissingComponent,
    manifest,
    vision_projectors::{plain_directory, regular},
    InstalledModel, LocalGguf, ModelFile,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::Emitter;
const SD_REV: &str = "96eeca11791fd14f30ef355706e9f9221aa99b4d";
const MAX_DOC: usize = 128 * 1024;
const MAX_METADATA: usize = 8_000_000;
const MAX_RECEIPTS: usize = 128;
const ROLES: &[&str] = &[
    "vae",
    "clip_l",
    "clip_g",
    "t5xxl",
    "llm",
    "vision_projector",
];
fn hex(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn repo_valid(s: &str) -> bool {
    let p: Vec<_> = s.split('/').collect();
    p.len() == 2
        && p.iter().all(|v| {
            !v.is_empty()
                && v.len() < 160
                && *v != "."
                && *v != ".."
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        })
}
pub(super) fn trusted_publisher(s: &str) -> bool {
    repo_valid(s)
        && matches!(
            s.split('/').next().unwrap_or(""),
            "ggml-org"
                | "unsloth"
                | "Qwen"
                | "google"
                | "leejet"
                | "Comfy-Org"
                | "comfyanonymous"
                | "black-forest-labs"
                | "stabilityai"
                | "QuantStack"
                | "city96"
                | "deepseek-ai"
                | "nvidia"
                | "microsoft"
                | "meta-llama"
        )
}
fn weight(p: &str) -> bool {
    manifest::valid_file(p)
        && p.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_./".contains(&c))
        && [".gguf", ".safetensors"]
            .iter()
            .any(|e| p.to_ascii_lowercase().ends_with(e))
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Asset {
    role: String,
    repo: String,
    revision: String,
    path: String,
    bytes: u64,
    sha: String,
}
impl Asset {
    fn valid(&self) -> bool {
        ROLES.contains(&self.role.as_str())
            && repo_valid(&self.repo)
            && hex(&self.revision, 40)
            && weight(&self.path)
            && self.bytes > 0
            && self.bytes <= 128 * 1024 * 1024 * 1024
            && hex(&self.sha, 64)
    }
    pub(super) fn component(&self) -> MissingComponent {
        MissingComponent {
            role: self.role.clone(),
            label: self.role.to_uppercase(),
            filename: self.path.rsplit('/').next().unwrap_or(&self.path).into(),
            repo: self.repo.clone(),
            repo_path: self.path.clone(),
            size_bytes: self.bytes,
            local_candidate: None,
        }
    }
    fn file(&self) -> ModelFile {
        ModelFile {
            path: self.path.clone(),
            bytes: self.bytes,
            sha256: Some(self.sha.clone()),
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Receipt {
    base_repo: String,
    base_revision: String,
    base_path: String,
    base_bytes: u64,
    base_sha: String,
    proof: String,
    assets: Vec<Asset>,
}
impl Receipt {
    fn valid(&self) -> bool {
        repo_valid(&self.base_repo)
            && hex(&self.base_revision, 40)
            && manifest::valid_file(&self.base_path)
            && self.base_bytes > 0
            && hex(&self.base_sha, 64)
            && self.assets.len() <= ROLES.len()
            && !self.assets.is_empty()
            && self.assets.iter().all(Asset::valid)
            && self
                .assets
                .iter()
                .map(|a| a.role.as_str())
                .collect::<std::collections::HashSet<_>>()
                .len()
                == self.assets.len()
            && self.proof.len() <= 512
            && (self.proof.starts_with("sd-doc:") || self.proof.starts_with("publisher:"))
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Link {
    repo: String,
    revision: Option<String>,
    relative: Option<String>,
    exact: bool,
}
fn link(url: &str) -> Option<Link> {
    let rest = url.strip_prefix("https://huggingface.co/")?;
    let items: Vec<_> = rest.trim_end_matches('/').split('/').collect();
    if items.len() < 2 {
        return None;
    }
    let repo = format!("{}/{}", items[0], items[1]);
    if !repo_valid(&repo) {
        return None;
    }
    if items.len() == 2 {
        return Some(Link {
            repo,
            revision: None,
            relative: None,
            exact: false,
        });
    }
    if items.len() < 4 || !matches!(items[2], "tree" | "blob" | "resolve") {
        return None;
    }
    let rev = items[3];
    if rev != "main" && !hex(rev, 40) {
        return None;
    }
    let relative = if items.len() > 4 {
        Some(items[4..].join("/"))
    } else {
        None
    };
    if relative.as_ref().is_some_and(|p| {
        !manifest::valid_file(p)
            || !p
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-_./".contains(&c))
    }) {
        return None;
    }
    Some(Link {
        repo,
        revision: (rev != "main").then(|| rev.into()),
        relative,
        exact: matches!(items[2], "blob" | "resolve"),
    })
}
fn links(s: &str) -> Vec<Link> {
    let mut out = Vec::new();
    for part in s.split("https://huggingface.co/").skip(1) {
        let end = part
            .find(|c: char| {
                c.is_whitespace() || matches!(c, ')' | ']' | '>' | '<' | '"' | '\'' | '`')
            })
            .unwrap_or(part.len());
        if let Some(l) = link(&format!("https://huggingface.co/{}", &part[..end])) {
            if !out.contains(&l) {
                out.push(l)
            }
        }
    }
    out
}
fn base_match(l: &Link, repo: &str, path: &str) -> bool {
    l.repo.eq_ignore_ascii_case(repo)
        && match &l.relative {
            Some(p) if l.exact => p == path,
            Some(p) => path.starts_with(&format!("{p}/")),
            None => true,
        }
}
#[derive(Clone, Debug)]
struct Table {
    bases: Vec<Link>,
    roles: BTreeMap<String, Vec<Link>>,
}
fn tables(doc: &str) -> Vec<Table> {
    let mut out = Vec::new();
    let mut t = Table {
        bases: vec![],
        roles: BTreeMap::new(),
    };
    for line in doc.lines().chain(std::iter::once("")) {
        let line = line.trim();
        if !line.starts_with('|') {
            if !t.bases.is_empty() && !t.roles.is_empty() {
                out.push(t.clone())
            }
            t.bases.clear();
            t.roles.clear();
            continue;
        }
        let cells: Vec<_> = line.trim_matches('|').split('|').map(str::trim).collect();
        if cells.len() < 3 {
            continue;
        }
        let option = cells[2].trim_matches('`');
        let l = links(cells[1]);
        if matches!(option, "--diffusion-model" | "--model" | "-m") {
            t.bases.extend(l)
        } else {
            let role = option.trim_start_matches("--");
            if ROLES.contains(&role) && role != "vision_projector" && !l.is_empty() {
                t.roles.entry(role.into()).or_default().extend(l)
            }
        }
    }
    out
}
fn role_hints(doc: &str, role: &str) -> Vec<String> {
    let mut out = Vec::new();
    let flag = format!("--{role}");
    for line in doc.lines() {
        let mut words = line.split_whitespace();
        while let Some(w) = words.next() {
            if w == flag {
                if let Some(v) = words.next() {
                    let s = v.trim_matches(['"', '\'', '`']).replace('\\', "/");
                    let f = s.rsplit('/').next().unwrap_or("");
                    if weight(f) && !out.iter().any(|x| x == f) {
                        out.push(f.into());
                    }
                }
            }
        }
    }
    out
}
#[derive(Clone)]
struct Source {
    repo: String,
    revision: String,
    files: Vec<ModelFile>,
    model_arch: Option<String>,
    base_model: Option<String>,
}
fn parse_source(data: &Value, repo: &str, rev: Option<&str>) -> Option<Source> {
    if !data["id"].as_str()?.eq_ignore_ascii_case(repo)
        || data["private"].as_bool() != Some(false)
        || !(data["gated"].is_null() || data["gated"].as_bool() == Some(false))
    {
        return None;
    }
    let r = data["sha"].as_str()?;
    if !hex(r, 40) || rev.is_some_and(|v| v != r) {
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
            if !weight(p) || bytes == 0 || !hex(sha, 64) {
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
        repo: data["id"].as_str()?.into(),
        revision: r.into(),
        files,
        model_arch: data["gguf"]["architecture"].as_str().map(str::to_owned),
        base_model: data["cardData"]["base_model"]
            .as_str()
            .map(str::to_owned)
            .or_else(|| {
                data["cardData"]["base_model"]
                    .as_array()
                    .filter(|v| v.len() == 1)
                    .and_then(|v| v[0].as_str())
                    .map(str::to_owned)
            })
            .filter(|s| repo_valid(s))
            .or_else(|| {
                let mut bases = data["tags"]
                    .as_array()?
                    .iter()
                    .filter_map(|v| v.as_str())
                    .filter_map(|v| v.strip_prefix("base_model:"))
                    .filter(|v| repo_valid(v))
                    .collect::<Vec<_>>();
                bases.sort_unstable();
                bases.dedup();
                (bases.len() == 1).then(|| bases[0].to_owned())
            }),
    })
}
async fn bounded(client: &reqwest::Client, url: String, max: usize) -> Option<Vec<u8>> {
    let mut r = client.get(url).send().await.ok()?.error_for_status().ok()?;
    if r.content_length().is_some_and(|n| n > max as u64) {
        return None;
    }
    let mut data = Vec::new();
    while let Some(c) = r.chunk().await.ok()? {
        if data.len() + c.len() > max {
            return None;
        }
        data.extend_from_slice(&c)
    }
    Some(data)
}
/// Hugging Face has renamed some repositories. Follow only a verified same-owner
/// redirect within its public metadata API, never a weight/CDN or arbitrary URL.
async fn source(client: &reqwest::Client, repo: &str, rev: Option<&str>) -> Option<Source> {
    if !repo_valid(repo) || rev.is_some_and(|r| !hex(r, 40)) {
        return None;
    }
    let owner = repo.split('/').next()?.to_ascii_lowercase();
    let mut current = repo.to_owned();
    for _ in 0..3 {
        let url = if let Some(r) = rev {
            format!("https://huggingface.co/api/models/{current}/revision/{r}?blobs=true")
        } else {
            format!("https://huggingface.co/api/models/{current}?blobs=true")
        };
        let mut response = client.get(&url).send().await.ok()?;
        if response.status().is_redirection() {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)?
                .to_str()
                .ok()?;
            let next = reqwest::Url::parse(&url).ok()?.join(location).ok()?;
            if next.scheme() != "https"
                || next.host_str() != Some("huggingface.co")
                || next.port().is_some()
                || !next.username().is_empty()
                || next.password().is_some()
                || next.fragment().is_some()
            {
                return None;
            }
            let path = next.path().strip_prefix("/api/models/")?;
            let candidate = if let Some(r) = rev {
                path.strip_suffix(&format!("/revision/{r}"))?
            } else {
                path
            };
            if !repo_valid(candidate)
                || candidate.split('/').next()?.to_ascii_lowercase() != owner
                || candidate == current
            {
                return None;
            }
            current = candidate.into();
            continue;
        }
        if !response.status().is_success()
            || response
                .content_length()
                .is_some_and(|n| n > MAX_METADATA as u64)
        {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(c) = response.chunk().await.ok()? {
            if bytes.len() + c.len() > MAX_METADATA {
                return None;
            }
            bytes.extend_from_slice(&c)
        }
        let d: Value = serde_json::from_slice(&bytes).ok()?;
        return parse_source(&d, &current, rev);
    }
    None
}
fn select(source: &Source, l: &Link, role: &str, hints: &[String]) -> Option<Asset> {
    let files: Vec<_> = source
        .files
        .iter()
        .filter(|f| match &l.relative {
            Some(p) if l.exact => f.path == *p,
            Some(p) => f.path.starts_with(&format!("{p}/")),
            None => true,
        })
        .filter(|f| f.bytes <= 128 * 1024 * 1024 * 1024)
        .collect();
    // A linked exact artifact or a uniquely identified role file is proof. Repo-only
    // alternative encoder quants: use explicit filename from the engine example;
    // otherwise accept one quant only when the repository has one candidate at that quant.
    let chosen = if files.len() == 1 {
        files.first().copied()
    } else {
        let named: Vec<_> = files
            .iter()
            .copied()
            .filter(|f| hints.iter().any(|h| f.path.rsplit('/').next() == Some(h)))
            .collect();
        if named.len() == 1 {
            named.first().copied()
        } else if role == "vae" {
            // Use an exact root VAE alias or a uniquely named VAE folder; never
            // choose a diffusion transformer from a repo-wide link.
            let candidates: Vec<_> = files
                .iter()
                .copied()
                .filter(|f| {
                    let p = f.path.to_ascii_lowercase();
                    let name = p.rsplit('/').next().unwrap_or("");
                    p == "ae.safetensors"
                        || p.starts_with("vae/")
                        || p.contains("/vae/")
                        || hints.iter().any(|h| {
                            let normalize = |v: &str| {
                                v.trim_end_matches(".safetensors")
                                    .trim_end_matches(".gguf")
                                    .chars()
                                    .filter(|c| c.is_ascii_alphanumeric())
                                    .collect::<String>()
                                    .to_ascii_lowercase()
                            };
                            let a = normalize(name);
                            let b = normalize(h);
                            a.len() >= 6 && b.starts_with(&a)
                        })
                })
                .collect();
            if !candidates.is_empty()
                && candidates
                    .iter()
                    .all(|f| f.sha256 == candidates[0].sha256 && f.bytes == candidates[0].bytes)
            {
                candidates.first().copied()
            } else {
                None
            }
        } else if matches!(role, "llm" | "t5xxl") {
            let q: Vec<_> = files
                .iter()
                .copied()
                .filter(|f| f.path.to_ascii_lowercase().ends_with("q4_k_m.gguf"))
                .collect();
            if q.len() == 1 {
                q.first().copied()
            } else {
                None
            }
        } else {
            None
        }
    }?;
    let a = Asset {
        role: role.into(),
        repo: source.repo.clone(),
        revision: source.revision.clone(),
        path: chosen.path.clone(),
        bytes: chosen.bytes,
        sha: chosen.sha256.clone()?,
    };
    a.valid().then_some(a)
}
fn doc_relevant(name: &str, identity: &str) -> bool {
    let flat = |v: &str| {
        v.to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
    };
    let n = flat(name.trim_end_matches(".md"));
    let id = flat(identity);
    let no_digits = |s: &str| {
        s.chars()
            .filter(|c| !c.is_ascii_digit())
            .collect::<String>()
    };
    n.len() > 1
        && (id.contains(&n)
            || n.len() > 5 && no_digits(&id).contains(&n)
            || n == "sd3" && id.contains("stablediffusion3")
            || n == "sd"
                && (id.contains("stablediffusion")
                    || id.contains("sdxl")
                    || id.contains("sdturbo")))
}
async fn docs_for(client: &reqwest::Client, identity: &str) -> Vec<(String, String)> {
    static TREE: OnceLock<Mutex<Option<Vec<String>>>> = OnceLock::new();
    static DOCS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    let tree = TREE.get_or_init(Default::default);
    let cached = tree.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let paths = if let Some(v) = cached {
        v
    } else {
        // The upstream pinned model index avoids GitHub API quota dependence;
        // both the index and each model table come from the same engine revision.
        let mut p = Vec::new();
        let index_url=format!("https://raw.githubusercontent.com/leejet/stable-diffusion.cpp/{SD_REV}/docs/models/README.md");
        if let Some(raw) = bounded(client, index_url, MAX_DOC).await {
            if let Ok(doc) = String::from_utf8(raw) {
                for part in doc.split('(').skip(1) {
                    let n = part
                        .split(')')
                        .next()
                        .unwrap_or("")
                        .trim_start_matches("./");
                    if !n.contains('/')
                        && n.ends_with(".md")
                        && n.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                    {
                        p.push(n.to_owned());
                    }
                }
            }
        }
        if p.is_empty() {
            let url=format!("https://api.github.com/repos/leejet/stable-diffusion.cpp/git/trees/{SD_REV}?recursive=1");
            if let Some(bytes) = bounded(client, url, MAX_METADATA).await {
                if let Ok(data) = serde_json::from_slice::<Value>(&bytes) {
                    p = data["tree"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|v| v["path"].as_str())
                        .filter_map(|v| v.strip_prefix("docs/models/"))
                        .filter(|v| {
                            !v.contains('/')
                                && v.ends_with(".md")
                                && v.bytes()
                                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
                        })
                        .take(96)
                        .map(str::to_owned)
                        .collect();
                }
            }
        }
        p.sort();
        p.dedup();
        p.truncate(96);
        if p.is_empty() {
            return vec![];
        }
        *tree.lock().unwrap_or_else(|e| e.into_inner()) = Some(p.clone());
        p
    };
    let mut names: Vec<_> = paths
        .into_iter()
        .filter(|n| doc_relevant(n, identity))
        .collect();
    names.sort_by_key(|n| std::cmp::Reverse(n.len()));
    names.truncate(8);
    let cache = DOCS.get_or_init(Default::default);
    let mut out = Vec::new();
    for n in names {
        let cached = cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&n)
            .cloned();
        if let Some(s) = cached {
            out.push((n, s));
            continue;
        }
        let url=format!("https://raw.githubusercontent.com/leejet/stable-diffusion.cpp/{SD_REV}/docs/models/{n}");
        if let Some(bytes) = bounded(client, url, MAX_DOC).await {
            if let Ok(s) = String::from_utf8(bytes) {
                cache
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(n.clone(), s.clone());
                out.push((n, s));
            }
        }
    }
    out
}

async fn upstream_image_assets(
    client: &reqwest::Client,
    repo: &str,
    target: &ModelFile,
    identity: &str,
    roles: &[&str],
    revision: Option<&str>,
) -> Option<(Vec<Asset>, String)> {
    if roles.is_empty() {
        return None;
    }
    for (name, doc) in docs_for(client, identity).await {
        for table in tables(&doc) {
            let direct = table
                .bases
                .iter()
                .any(|l| base_match(l, repo, &target.path));
            let declared_base = if direct {
                false
            } else if let Some(s) = source(client, repo, revision).await {
                s.files.iter().any(|f| {
                    f.path == target.path && f.bytes == target.bytes && f.sha256 == target.sha256
                }) && s.base_model.as_ref().is_some_and(|base| {
                    table
                        .bases
                        .iter()
                        .any(|l| l.repo.eq_ignore_ascii_case(base))
                })
            } else {
                false
            };
            if !direct && !declared_base {
                continue;
            }
            let mut assets = Vec::new();
            for role in roles {
                let Some(ls) = table.roles.get(*role) else {
                    continue;
                };
                let hints = role_hints(&doc, role);
                let mut candidates = Vec::new();
                // Model-specific alternatives (e.g. two VAE latent spaces) must
                // prefer a role declared for this very base repository.
                let scoped: Vec<_> = ls
                    .iter()
                    .filter(|l| l.repo.eq_ignore_ascii_case(repo))
                    .collect();
                let selected_links = if scoped.is_empty() {
                    ls.iter().collect::<Vec<_>>()
                } else {
                    scoped
                };
                for l in selected_links.into_iter().take(4) {
                    if let Some(s) = source(client, &l.repo, l.revision.as_deref()).await {
                        if let Some(a) = select(&s, l, role, &hints) {
                            candidates.push(a)
                        }
                    }
                }
                // Upstream explicitly links the full original pipeline and the GGUF conversion in one base row.
                // If the declared direct dependency is gated, the original pipeline's structured role folder
                // may provide the same model-specific asset; require unique verified metadata in that folder.
                if candidates.is_empty() && matches!(*role, "vae" | "llm") {
                    for l in table.bases.iter().filter(|l| {
                        l.relative.as_deref().is_some_and(|p| {
                            p == "diffusion_models" || p.ends_with("/diffusion_models")
                        })
                    }) {
                        let dir = l
                            .relative
                            .as_ref()
                            .unwrap()
                            .trim_end_matches("diffusion_models")
                            .trim_end_matches('/');
                        let role_dir = if *role == "vae" {
                            "vae"
                        } else {
                            "text_encoders"
                        };
                        let fallback = Link {
                            repo: l.repo.clone(),
                            revision: l.revision.clone(),
                            relative: Some(if dir.is_empty() {
                                role_dir.into()
                            } else {
                                format!("{dir}/{role_dir}")
                            }),
                            exact: false,
                        };
                        if let Some(s) =
                            source(client, &fallback.repo, fallback.revision.as_deref()).await
                        {
                            if let Some(a) = select(&s, &fallback, role, &hints) {
                                candidates.push(a)
                            }
                        }
                    }
                }
                if let Some(a) = candidates.into_iter().min_by_key(|a| a.bytes) {
                    assets.push(a)
                }
            }
            if !assets.is_empty() {
                return Some((
                    assets,
                    format!(
                        "sd-doc:{SD_REV}:{name}:{}",
                        format_args!("{:x}", Sha256::digest(&doc))
                    ),
                ));
            }
        }
    }
    None
}

fn publisher_commands(text: &str, target: &str, roles: &[&str]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut fenced = false;
    let mut line = String::new();
    for raw in text.lines() {
        let raw = raw.trim();
        if raw.starts_with("\x60\x60\x60") {
            fenced = !fenced;
            line.clear();
            continue;
        }
        if !fenced {
            continue;
        }
        if line.len() + raw.len() > 8192 {
            line.clear();
            continue;
        }
        let continued = raw.ends_with('\\');
        line.push_str(raw.trim_end_matches('\\'));
        line.push(' ');
        if continued {
            continue;
        }
        let words: Vec<_> = line.split_whitespace().collect();
        if words.first().is_some_and(|w| {
            w.rsplit('/').next().is_some_and(|a| {
                matches!(
                    a,
                    "sd-cli" | "sd-cli.exe" | "sd" | "sd.exe" | "llama-server" | "llama-server.exe"
                )
            })
        }) {
            let base: Vec<_> = words
                .windows(2)
                .filter(|w| matches!(w[0], "--diffusion-model" | "--model" | "-m"))
                .map(|w| w[1].trim_matches(['"', '\'']).trim_start_matches("./"))
                .collect();
            if base.len() == 1 && base[0] == target {
                for role in roles {
                    let flag = if *role == "vision_projector" {
                        "--mmproj".into()
                    } else {
                        format!("--{role}")
                    };
                    let matched: Vec<_> = words
                        .windows(2)
                        .filter(|w| w[0] == flag)
                        .map(|w| w[1].trim_matches(['"', '\'']).trim_start_matches("./"))
                        .filter(|w| weight(w))
                        .collect();
                    if matched.len() == 1 {
                        out.push(((*role).into(), matched[0].into()))
                    }
                }
            }
        }
        line.clear();
    }
    out
}
fn asset_exact(s: &Source, role: &str, path: &str) -> Option<Asset> {
    let f = s.files.iter().find(|f| f.path == path)?;
    let a = Asset {
        role: role.into(),
        repo: s.repo.clone(),
        revision: s.revision.clone(),
        path: f.path.clone(),
        bytes: f.bytes,
        sha: f.sha256.clone()?,
    };
    a.valid().then_some(a)
}
async fn publisher_assets(
    client: &reqwest::Client,
    repo: &str,
    revision: &str,
    target: &ModelFile,
    roles: &[&str],
) -> Vec<Asset> {
    if !trusted_publisher(repo) || !hex(revision, 40) {
        return vec![];
    }
    let Some(s) = source(client, repo, Some(revision)).await else {
        return vec![];
    };
    if !s
        .files
        .iter()
        .any(|f| f.path == target.path && f.bytes == target.bytes && f.sha256 == target.sha256)
    {
        return vec![];
    }
    let mut pairs = Vec::new();
    // A publisher may ship a machine-readable dependency declaration. Exact path,
    // base SHA and component SHA (the immutable tree corroborates both) are mandatory.
    let url = format!("https://huggingface.co/{repo}/raw/{revision}/companion_manifest.json");
    if let Some(data) = bounded(client, url, MAX_DOC)
        .await
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
    {
        if data["base"]["path"].as_str() == Some(&target.path)
            && data["base"]["sha256"].as_str() == target.sha256.as_deref()
        {
            for c in data["components"].as_array().into_iter().flatten().take(16) {
                if let (Some(role), Some(path), Some(sha)) =
                    (c["role"].as_str(), c["path"].as_str(), c["sha256"].as_str())
                {
                    if roles.contains(&role)
                        && asset_exact(&s, role, path).is_some_and(|a| a.sha == sha)
                    {
                        pairs.push((role.to_owned(), path.to_owned()))
                    }
                }
            }
        }
    }
    // Also accept exact documented CLI pair(s) in the immutable README. Commands
    // are parsed as data and never executed. Ordinary --model-draft is not a role.
    let url = format!("https://huggingface.co/{repo}/raw/{revision}/README.md");
    if let Some(doc) = bounded(client, url, MAX_DOC)
        .await
        .and_then(|b| String::from_utf8(b).ok())
    {
        pairs.extend(publisher_commands(&doc, &target.path, roles));
    }
    let mut assets = Vec::new();
    for role in roles {
        let mut paths: Vec<_> = pairs
            .iter()
            .filter(|(r, _)| r == role)
            .map(|(_, p)| p)
            .collect();
        paths.sort();
        paths.dedup();
        if paths.len() == 1 {
            if let Some(a) = asset_exact(&s, role, paths[0]) {
                assets.push(a)
            }
        }
    }
    assets
}
async fn image_assets(
    client: &reqwest::Client,
    repo: &str,
    target: &ModelFile,
    identity: &str,
    roles: &[&str],
    revision: Option<&str>,
) -> Option<(Vec<Asset>, String)> {
    let mut result = upstream_image_assets(client, repo, target, identity, roles, revision).await;
    let missing: Vec<_> = roles
        .iter()
        .copied()
        .filter(|r| {
            result
                .as_ref()
                .is_none_or(|(assets, _)| !assets.iter().any(|a| a.role == *r))
        })
        .collect();
    if !missing.is_empty() {
        if let Some(revision) = revision {
            let assets = publisher_assets(client, repo, revision, target, &missing).await;
            if !assets.is_empty() {
                if let Some((old, _)) = &mut result {
                    old.extend(assets)
                } else {
                    result = Some((assets, format!("publisher:{repo}:{revision}")))
                }
            }
        }
    }
    result
}
fn receipt_dir(root: &Path, create: bool) -> Option<PathBuf> {
    if !plain_directory(root) {
        return None;
    }
    let p = root.join(".companion-sources");
    if create && !p.exists() {
        fs::create_dir(&p).ok()?;
    }
    plain_directory(&p).then_some(p)
}
fn read_receipt(root: &Path, sha: &str) -> Option<Receipt> {
    if !hex(sha, 64) {
        return None;
    }
    let p = receipt_dir(root, false)?.join(format!("{sha}.json"));
    if !regular(&p) || p.metadata().ok()?.len() > 65536 {
        return None;
    }
    let r: Receipt = serde_json::from_slice(&fs::read(p).ok()?).ok()?;
    (r.valid() && r.base_sha == sha).then_some(r)
}
fn receipts(root: &Path) -> Vec<Receipt> {
    let Some(dir) = receipt_dir(root, false) else {
        return vec![];
    };
    let Ok(e) = fs::read_dir(dir) else {
        return vec![];
    };
    e.flatten()
        .take(MAX_RECEIPTS)
        .filter_map(|e| read_receipt(root, e.file_name().to_str()?.strip_suffix(".json")?))
        .collect()
}
fn verified(path: &Path, size: u64, sha: &str) -> bool {
    if !regular(path) {
        return false;
    }
    let Ok(md) = path.metadata() else {
        return false;
    };
    if md.len() != size {
        return false;
    }
    let key = format!("{:?}:{:?}:{size}:{sha}", path, md.modified());
    static CACHE: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    let c = CACHE.get_or_init(Default::default);
    if let Some(v) = c
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .copied()
    {
        return v;
    }
    let v = manifest::file_sha256(path).is_ok_and(|v| v == sha);
    let mut c = c.lock().unwrap_or_else(|e| e.into_inner());
    if c.len() >= 64 {
        c.clear()
    }
    c.insert(key, v);
    v
}
fn save(root: &Path, r: &Receipt) -> bool {
    if !r.valid() {
        return false;
    }
    let Some(dir) = receipt_dir(root, true) else {
        return false;
    };
    let dest = dir.join(format!("{}.json", r.base_sha));
    let mut merged = r.clone();
    if dest.exists() {
        let Some(old) = read_receipt(root, &r.base_sha) else {
            return false;
        };
        if old.base_bytes != r.base_bytes
            || old.base_repo != r.base_repo
            || old.base_revision != r.base_revision
        {
            return false;
        }
        if r.assets
            .iter()
            .all(|a| old.assets.iter().any(|v| v.role == a.role))
        {
            return false;
        }
        for a in old.assets {
            if !merged.assets.iter().any(|v| v.role == a.role) {
                merged.assets.push(a)
            }
        }
    }
    let Ok(data) = serde_json::to_vec(&merged) else {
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
            .create_new(true)
            .write(true)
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
fn managed(path: &Path) -> Option<(PathBuf, InstalledModel, ModelFile)> {
    for folder in path.ancestors().skip(1).take(5) {
        if !plain_directory(folder) {
            return None;
        }
        let p = folder.join("installed.json");
        if !p.exists() {
            continue;
        }
        if !regular(&p) || p.metadata().ok()?.len() > 512000 {
            return None;
        }
        let e: InstalledModel = serde_json::from_slice(&fs::read(p).ok()?).ok()?;
        let rel = path
            .strip_prefix(folder)
            .ok()?
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        let f = e.files.iter().find(|f| f.path == rel)?.clone();
        return Some((folder.parent()?.to_path_buf(), e, f));
    }
    None
}
fn for_path(root: &Path, path: &Path) -> Option<Receipt> {
    if let Some((_, _, f)) = managed(path) {
        let r = read_receipt(root, f.sha256.as_deref()?)?;
        if r.base_bytes == f.bytes {
            return Some(r);
        }
    }
    let size = path.metadata().ok()?.len();
    receipts(root)
        .into_iter()
        .find(|r| r.base_bytes == size && verified(path, size, &r.base_sha))
}
fn cache_path(root: &Path, a: &Asset, create: bool) -> Option<PathBuf> {
    if !a.valid() || !plain_directory(root) {
        return None;
    }
    let parent = root.join(".companion-cache");
    let child = parent.join(&a.sha);
    for d in [&parent, &child] {
        if create && !d.exists() {
            fs::create_dir(d).ok()?;
        }
        if !plain_directory(d) {
            return None;
        }
    }
    let p = child.join(a.component().filename);
    let partial = manifest::partial_path(&p).ok()?;
    for x in [&p, &partial] {
        if fs::symlink_metadata(x).is_ok() && !regular(x) {
            return None;
        }
    }
    Some(p)
}
// Header validation is independent of filename. A streamed download must also
// match the full publisher digest. No tensor payload is loaded by these checks.
fn role_header(p: &Path, role: &str, base: &crate::gguf::Metadata) -> bool {
    let Ok(md) = p.metadata() else { return false };
    if !regular(p) {
        return false;
    }
    let key = format!(
        "{:?}:{:?}:{}:{role}:{}:{}",
        p,
        md.modified(),
        md.len(),
        base.arch(),
        base.number("embedding_length")
    );
    static CACHE: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    let c = CACHE.get_or_init(Default::default);
    if let Some(v) = c
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .copied()
    {
        return v;
    }
    let v = inspect_role_header(p, role, base);
    let mut c = c.lock().unwrap_or_else(|e| e.into_inner());
    if c.len() >= 128 {
        c.clear()
    }
    c.insert(key, v);
    v
}
fn inspect_role_header(p: &Path, role: &str, base: &crate::gguf::Metadata) -> bool {
    let ext = p.extension().and_then(|v| v.to_str()).unwrap_or("");
    if ext.eq_ignore_ascii_case("gguf") {
        return crate::gguf::inspect(&[p.to_path_buf()]).is_ok_and(|m| match role {
            "vision_projector" => {
                matches!(m.arch(), "clip" | "mmproj")
                    && base.number("embedding_length") > 0
                    && m.info["clip.vision.projection_dim"].as_u64()
                        == Some(base.number("embedding_length"))
            }
            "llm" => {
                m.number("block_count") > 0
                    && !matches!(m.arch(), "clip" | "mmproj" | "gemma4-assistant")
            }
            "t5xxl" => m.arch().starts_with("t5"),
            "clip_l" | "clip_g" => m.arch().starts_with("clip"),
            "vae" => m.arch().contains("vae") || m.arch().contains("autoencoder"),
            _ => false,
        });
    }
    if !ext.eq_ignore_ascii_case("safetensors") {
        return false;
    }
    let Ok(mut f) = fs::File::open(p) else {
        return false;
    };
    let mut b = [0; 8];
    if f.read_exact(&mut b).is_err() {
        return false;
    }
    let n = u64::from_le_bytes(b);
    if n == 0 || n > 16 * 1024 * 1024 || f.metadata().map_or(true, |m| m.len() < n + 8) {
        return false;
    }
    let mut b = vec![0; n as usize];
    if f.read_exact(&mut b).is_err() {
        return false;
    }
    let Ok(Value::Object(keys)) = serde_json::from_slice::<Value>(&b) else {
        return false;
    };
    let payload = f.metadata().map_or(0, |m| m.len().saturating_sub(n + 8));
    if keys
        .iter()
        .filter(|(k, _)| k.as_str() != "__metadata__")
        .any(|(_, v)| {
            let Some(o) = v["data_offsets"].as_array() else {
                return true;
            };
            if o.len() != 2 {
                return true;
            }
            let (Some(start), Some(end)) = (o[0].as_u64(), o[1].as_u64()) else {
                return true;
            };
            start > end
                || end > payload
                || !v["shape"]
                    .as_array()
                    .is_some_and(|s| s.iter().all(|d| d.as_u64().is_some()))
                || !v["dtype"].is_string()
        })
    {
        return false;
    }
    let has = |s: &str| keys.keys().any(|k| k.contains(s));
    match role {
        "vae" => has("encoder.") && has("decoder."),
        "clip_l" | "clip_g" => {
            let width = if role == "clip_l" { 768 } else { 1280 };
            keys.iter().any(|(k, v)| {
                k.contains("token_embedding")
                    && v["shape"].as_array().is_some_and(|dims| {
                        dims.len() == 2 && dims.iter().any(|d| d.as_u64() == Some(width))
                    })
            }) && (has("text_model.") || has("transformer.resblocks"))
        }
        "t5xxl" => has("encoder.block.") || has("encoder.layers."),
        "llm" => has("layers.") && (has("embed_tokens") || has("token_embedding")),
        _ => false,
    }
}
fn resolved(root: &Path, model: &Path, a: &Asset, meta: &crate::gguf::Metadata) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(p) = cache_path(root, a, false) {
        candidates.push(p)
    }
    if a.role == "vision_projector" {
        let dir = root.join(".vision-projectors").join(&a.sha);
        if plain_directory(&root.join(".vision-projectors")) && plain_directory(&dir) {
            candidates.push(dir.join("mmproj-BF16.gguf"));
        }
    }
    for dir in [
        root.to_path_buf(),
        root.join("images"),
        root.join("vae"),
        root.join("text_encoders"),
        root.join("clip"),
    ] {
        if plain_directory(&dir) {
            candidates.push(dir.join(a.component().filename));
            if let Ok(e) = fs::read_dir(dir) {
                candidates.extend(
                    e.flatten()
                        .take(64)
                        .map(|v| v.path())
                        .filter(|p| p != model && p.metadata().is_ok_and(|m| m.len() == a.bytes)),
                );
            }
        }
    }
    if let Some(parent) = model.parent() {
        if plain_directory(parent) {
            candidates.push(parent.join(a.component().filename));
            if let Ok(entries) = fs::read_dir(parent) {
                candidates.extend(
                    entries
                        .flatten()
                        .take(64)
                        .map(|e| e.path())
                        .filter(|p| *p != model && p.metadata().is_ok_and(|m| m.len() == a.bytes)),
                )
            }
        }
    }
    candidates
        .into_iter()
        .find(|p| verified(p, a.bytes, &a.sha) && role_header(p, &a.role, meta))
}
#[derive(Clone, Serialize, Deserialize)]
struct Manual {
    base_sha: String,
    base_bytes: u64,
    role: String,
    path: PathBuf,
    file_sha: String,
    file_bytes: u64,
}
fn manual_dir(root: &Path, create: bool) -> Option<PathBuf> {
    let parent = receipt_dir(root, create)?;
    let dir = parent.join("manual");
    if create && !dir.exists() {
        fs::create_dir(&dir).ok()?;
    }
    plain_directory(&dir).then_some(dir)
}
fn manual_records(root: &Path) -> Vec<Manual> {
    let Some(dir) = manual_dir(root, false) else {
        return vec![];
    };
    let Ok(entries) = fs::read_dir(dir) else {
        return vec![];
    };
    entries
        .flatten()
        .take(MAX_RECEIPTS)
        .filter_map(|e| {
            let p = e.path();
            if !regular(&p) || p.metadata().ok()?.len() > 16_000 {
                return None;
            }
            let b: Manual = serde_json::from_slice(&fs::read(p).ok()?).ok()?;
            if !hex(&b.base_sha, 64)
                || !hex(&b.file_sha, 64)
                || !ROLES.contains(&b.role.as_str())
                || !b.path.is_absolute()
                || b.base_bytes == 0
                || b.file_bytes == 0
            {
                return None;
            }
            Some(b)
        })
        .collect()
}
fn manual_path(
    root: &Path,
    model: &Path,
    role: &str,
    meta: &crate::gguf::Metadata,
) -> Option<PathBuf> {
    let bytes = model.metadata().ok()?.len();
    manual_records(root)
        .into_iter()
        .filter(|m| m.role == role && m.base_bytes == bytes)
        .find(|m| {
            verified(model, bytes, &m.base_sha)
                && verified(&m.path, m.file_bytes, &m.file_sha)
                && role_header(&m.path, role, meta)
        })
        .map(|m| m.path)
}
fn local_candidate(model: &Path, role: &str, meta: &crate::gguf::Metadata) -> Option<PathBuf> {
    let dir = model.parent()?;
    if !plain_directory(dir) {
        return None;
    }
    let mut found = Vec::new();
    for d in [
        dir.to_path_buf(),
        dir.join("vae"),
        dir.join("text_encoders"),
        dir.join("clip"),
    ] {
        if !plain_directory(&d) {
            continue;
        }
        let Ok(entries) = fs::read_dir(d) else {
            continue;
        };
        for e in entries.flatten().take(32) {
            let p = e.path();
            if p != model && regular(&p) && role_header(&p, role, meta) {
                found.push(p);
                if found.len() > 1 {
                    return None;
                }
            }
        }
    }
    found.pop()
}
pub(super) fn bind_local(
    root: &Path,
    model: &Path,
    role: &str,
    path: Option<PathBuf>,
    meta: &crate::gguf::Metadata,
) -> Result<(), String> {
    if !ROLES.contains(&role) {
        return Err("COMPONENT_ROLE_INVALID".into());
    }
    let path = path
        .or_else(|| local_candidate(model, role, meta))
        .ok_or("COMPONENT_LOCAL_AMBIGUOUS")?;
    if !regular(&path) || !regular(model) || !role_header(&path, role, meta) {
        return Err("COMPONENT_LOCAL_INCOMPATIBLE".into());
    }
    let path = fs::canonicalize(&path).map_err(|e| e.to_string())?;
    let base = fs::canonicalize(model).map_err(|e| e.to_string())?;
    if path == base {
        return Err("COMPONENT_LOCAL_INCOMPATIBLE".into());
    }
    let base_sha = manifest::file_sha256(&base)?;
    let file_sha = manifest::file_sha256(&path)?;
    let binding = Manual {
        base_sha: base_sha.clone(),
        base_bytes: base.metadata().map_err(|e| e.to_string())?.len(),
        role: role.into(),
        path: crate::fs_util::strip_windows_prefix(&path),
        file_sha,
        file_bytes: path.metadata().map_err(|e| e.to_string())?.len(),
    };
    let dir = manual_dir(root, true).ok_or("COMPONENT_LOCAL_CACHE_INVALID")?;
    let dest = dir.join(format!("{base_sha}-{role}.json"));
    if fs::symlink_metadata(&dest).is_ok() && !regular(&dest) {
        return Err("COMPONENT_LOCAL_CACHE_INVALID".into());
    }
    let data = serde_json::to_vec(&binding).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(
        ".manual-{}-{}.tmp",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let result = (|| -> std::io::Result<()> {
        let mut f = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&tmp)?;
        f.write_all(&data)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, &dest)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(|e| e.to_string())
}
pub(super) fn unresolved(role: &str) -> MissingComponent {
    MissingComponent {
        role: role.into(),
        label: role.to_uppercase(),
        filename: role.into(),
        repo: String::new(),
        repo_path: String::new(),
        size_bytes: 0,
        local_candidate: None,
    }
}
pub(super) fn missing(
    root: &Path,
    model: &Path,
    roles: &[&str],
    meta: &crate::gguf::Metadata,
) -> Vec<MissingComponent> {
    let receipt = for_path(root, model);
    roles
        .iter()
        .filter_map(|role| {
            if manual_path(root, model, role, meta).is_some() {
                return None;
            }
            if let Some(a) = receipt
                .as_ref()
                .and_then(|r| r.assets.iter().find(|a| a.role == *role))
            {
                if resolved(root, model, a, meta).is_none()
                    || !receipt
                        .as_ref()
                        .is_some_and(|r| verified(model, r.base_bytes, &r.base_sha))
                {
                    Some(a.component())
                } else {
                    None
                }
            } else {
                let mut c = unresolved(role);
                c.local_candidate = local_candidate(model, role, meta)
                    .and_then(|p| p.file_name().and_then(|n| n.to_str()).map(str::to_owned));
                Some(c)
            }
        })
        .collect()
}
pub(super) fn paths<const N: usize>(
    root: &Path,
    model: &Path,
    roles: [&str; N],
    meta: &crate::gguf::Metadata,
) -> [Option<PathBuf>; N] {
    let receipt = for_path(root, model);
    std::array::from_fn(|i| {
        if let Some(p) = manual_path(root, model, roles[i], meta) {
            return Some(p);
        }
        receipt
            .as_ref()
            .filter(|r| verified(model, r.base_bytes, &r.base_sha))
            .and_then(|r| r.assets.iter().find(|a| a.role == roles[i]))
            .and_then(|a| resolved(root, model, a, meta))
    })
}
pub(super) fn resolve_download(
    root: &Path,
    model: &Path,
    c: &MissingComponent,
) -> Option<(PathBuf, ModelFile, reqwest::Url)> {
    let receipt = for_path(root, model)?;
    if !verified(model, receipt.base_bytes, &receipt.base_sha) {
        return None;
    }
    let a = receipt.assets.iter().find(|a| a.component() == *c)?;
    let dest = cache_path(root, a, true)?;
    Some((
        dest,
        a.file(),
        manifest::resolve_url(&a.repo, &a.revision, &a.path).ok()?,
    ))
}
pub(super) fn check_download(path: &Path, role: &str, meta: &crate::gguf::Metadata) -> bool {
    role_header(path, role, meta)
}
// Vision: same trusted publisher repo, exactly one declared mmproj across
// quantizations of one base model, explicit source metadata and target SHA.
fn vision_asset(
    source: &Source,
    target: &ModelFile,
    meta: &crate::gguf::Metadata,
) -> Option<Asset> {
    if !trusted_publisher(&source.repo)
        || !meta.expects_vision_projector()
        || !source
            .files
            .iter()
            .any(|f| f.path == target.path && f.sha256 == target.sha256)
    {
        return None;
    }
    let heads: Vec<_> = source
        .files
        .iter()
        .filter(|f| {
            f.path.to_ascii_lowercase().contains("mmproj")
                && f.path.ends_with(".gguf")
                && f.bytes <= 4 * 1024 * 1024 * 1024
        })
        .collect();
    let stem = target.path.strip_suffix(".gguf")?;
    let exact: Vec<_> = heads
        .iter()
        .copied()
        .filter(|h| {
            h.path == format!("{stem}.mmproj.gguf") || h.path == format!("{stem}-mmproj.gguf")
        })
        .collect();
    let f = if exact.len() == 1 {
        exact[0]
    } else if heads.len() == 1
        && source.base_model.is_some()
        && source.model_arch.as_deref() == Some(meta.arch())
    {
        heads[0]
    } else if source.base_model.is_some() && source.model_arch.as_deref() == Some(meta.arch()) {
        // One declared base-model identity and one generic projector family
        // spanning only documented precision variants. Prefer BF16 (existing
        // compatible cache), F16, then F32. Never choose among different heads.
        let precision = |path: &str| match path.to_ascii_lowercase().as_str() {
            "mmproj-bf16.gguf" => Some(0),
            "mmproj-f16.gguf" => Some(1),
            "mmproj-f32.gguf" => Some(2),
            _ => None,
        };
        if !heads.iter().all(|h| precision(&h.path).is_some()) {
            return None;
        }
        *heads.iter().min_by_key(|h| precision(&h.path))?
    } else {
        return None;
    };
    Some(Asset {
        role: "vision_projector".into(),
        repo: source.repo.clone(),
        revision: source.revision.clone(),
        path: f.path.clone(),
        bytes: f.bytes,
        sha: f.sha256.clone()?,
    })
}
fn provenance(meta: &crate::gguf::Metadata) -> Option<Link> {
    meta.source_repo_url
        .as_deref()
        .and_then(link)
        .filter(|l| trusted_publisher(&l.repo))
}
pub(crate) fn queue(app: &tauri::AppHandle, root: PathBuf, models: &[LocalGguf], force: bool) {
    static BUSY: AtomicBool = AtomicBool::new(false);
    static ATTEMPTS: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let models: Vec<_> = models
        .iter()
        .filter(|m| {
            m.files.len() == 1
                && (m.is_image_generator
                    || m.projector.is_none() && m.meta.expects_vision_projector())
        })
        .cloned()
        .collect();
    if models.is_empty() {
        BUSY.store(false, Ordering::SeqCst);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        struct Guard;
        impl Drop for Guard {
            fn drop(&mut self) {
                BUSY.store(false, Ordering::SeqCst)
            }
        }
        let _g = Guard;
        let Ok(client) = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(8))
            .redirect(reqwest::redirect::Policy::none())
            .user_agent("CosmoCode/0.6 companion metadata")
            .build()
        else {
            return;
        };
        let mut n = 0;
        let mut changed = false;
        for model in models {
            if n >= 3 {
                break;
            }
            let p = &model.files[0];
            let roles = if model.is_image_generator {
                super::components::required_roles(&model.name, model.meta.arch(), p)
            } else {
                vec!["vision_projector"]
            };
            if roles.is_empty() {
                continue;
            }
            if let Some(r) = for_path(&root, p) {
                if roles
                    .iter()
                    .all(|role| r.assets.iter().any(|a| a.role == *role))
                {
                    continue;
                }
            }
            let (repo, rev, target, identity) = if let Some((_, entry, file)) = managed(p) {
                (
                    entry.repo.clone(),
                    Some(entry.revision.clone()),
                    Some(file),
                    format!("{} {} {}", entry.family, entry.repo, model.meta.arch()),
                )
            } else if let Some(l) = provenance(&model.meta) {
                (
                    l.repo.clone(),
                    l.revision,
                    None,
                    format!("{} {}", l.repo, model.meta.arch()),
                )
            } else {
                continue;
            };
            if !repo_valid(&repo) {
                continue;
            }
            let key = format!("{repo}:{rev:?}:{}", model.digest);
            {
                let mut a = ATTEMPTS
                    .get_or_init(Default::default)
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if !force
                    && a.get(&key)
                        .is_some_and(|t| t.elapsed() < Duration::from_secs(1800))
                {
                    continue;
                }
                if a.len() >= 64 {
                    a.clear()
                }
                a.insert(key, Instant::now());
            }
            n += 1;
            let (base_repo, base_revision, target) = if let Some(t) = target {
                if t.sha256.is_none() || rev.as_ref().is_none_or(|r| !hex(r, 40)) {
                    continue;
                }
                (repo.clone(), rev.clone().unwrap(), t)
            } else {
                let Some(s) = source(&client, &repo, rev.as_deref()).await else {
                    continue;
                };
                let size = p.metadata().map_or(0, |m| m.len());
                let files: Vec<_> = s
                    .files
                    .iter()
                    .filter(|f| f.bytes == size)
                    .cloned()
                    .collect();
                let path = p.clone();
                let Some(t) = tauri::async_runtime::spawn_blocking(move || {
                    files.into_iter().find(|f| {
                        f.sha256
                            .as_ref()
                            .is_some_and(|s| verified(&path, f.bytes, s))
                    })
                })
                .await
                .ok()
                .flatten() else {
                    continue;
                };
                (s.repo, s.revision, t)
            };
            let result = if model.is_image_generator {
                image_assets(
                    &client,
                    &base_repo,
                    &target,
                    &identity,
                    &roles,
                    Some(&base_revision),
                )
                .await
            } else {
                let exact = source(&client, &base_repo, Some(&base_revision))
                    .await
                    .and_then(|s| vision_asset(&s, &target, &model.meta));
                let assets = if let Some(a) = exact {
                    vec![a]
                } else {
                    publisher_assets(
                        &client,
                        &base_repo,
                        &base_revision,
                        &target,
                        &["vision_projector"],
                    )
                    .await
                };
                (!assets.is_empty())
                    .then(|| (assets, format!("publisher:{base_repo}:{base_revision}")))
            };
            let Some((assets, proof)) = result else {
                continue;
            };
            let Some(sha) = target.sha256 else { continue };
            let receipt = Receipt {
                base_repo,
                base_revision,
                base_path: target.path,
                base_bytes: target.bytes,
                base_sha: sha,
                assets,
                proof,
            };
            let check = receipt.clone();
            let path = p.clone();
            if !tauri::async_runtime::spawn_blocking(move || {
                verified(&path, check.base_bytes, &check.base_sha)
            })
            .await
            .unwrap_or(false)
            {
                continue;
            }
            if save(&root, &receipt) {
                changed = true
            }
        }
        if changed {
            let _ = app.emit("mtp-discovery-changed", ());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dynamic_table_requires_exact_repo_and_explicit_role() {
        let doc="| Model | Weights | CLI | Requirement |\n|---|---|---|---|\n| Future | [GGUF](https://huggingface.co/author/Future-GGUF/tree/main) | `--diffusion-model` | Required |\n| Encoder | [GGUF](https://huggingface.co/author/Encoder/blob/main/encoder-Q4_K_M.gguf) | `--llm` | Required |\n| VAE | [weights](https://huggingface.co/author/VAE/tree/main/vae) | `--vae` | Required |";
        let t = tables(doc).pop().unwrap();
        assert!(t
            .bases
            .iter()
            .any(|l| base_match(l, "author/Future-GGUF", "new-quant.gguf")));
        assert!(!t
            .bases
            .iter()
            .any(|l| base_match(l, "attacker/Future-GGUF", "new-quant.gguf")));
        let l = &t.roles["llm"][0];
        let s = Source {
            repo: l.repo.clone(),
            revision: "a".repeat(40),
            model_arch: None,
            base_model: None,
            files: vec![ModelFile {
                path: "encoder-Q4_K_M.gguf".into(),
                bytes: 32,
                sha256: Some("b".repeat(64)),
            }],
        };
        assert_eq!(
            select(&s, l, "llm", &[]).unwrap().component().repo_path,
            "encoder-Q4_K_M.gguf"
        );
        assert!(link("https://evil.example/author/VAE").is_none());
        assert!(link("https://huggingface.co/author/VAE/blob/main/../bad.gguf").is_none());
        assert!(tables("VAE download https://huggingface.co/author/VAE").is_empty());
        assert!(doc_relevant("flux2.md", "FLUX.2 Dev"));
    }
}

#[cfg(test)]
#[tokio::test]
#[ignore = "explicit metadata-only network calls, no model bytes"]
async fn live_dynamic_image_vision_metadata() {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("CosmoCode companion metadata test")
        .build()
        .unwrap();
    for (repo, identity) in [
        ("QuantStack/Qwen-Image-GGUF", "Qwen Image"),
        ("leejet/Z-Image-Turbo-GGUF", "Z-Image Turbo"),
        ("leejet/Qwen-Image-2.1-GGUF", "Qwen Image 2.1"),
    ] {
        let r = super::image_catalog::repository(repo).unwrap();
        let docs = docs_for(&client, identity).await;
        println!(
            "DOCS {repo}: {:?}",
            docs.iter()
                .map(|(n, d)| (n, tables(d).len()))
                .collect::<Vec<_>>()
        );
        let (assets, proof) = image_assets(
            &client,
            repo,
            &r.files[0],
            identity,
            &["vae", "llm"],
            Some(&r.revision),
        )
        .await
        .expect("upstream role table");
        println!("DYNAMIC IMAGE {} {} {:?}", repo, proof, assets);
        assert_eq!(
            assets.len(),
            2,
            "all explicitly documented roles should resolve: {repo}"
        );
    }
    let s = source(&client, "unsloth/Qwen3.5-4B-GGUF", None)
        .await
        .expect("public source metadata");
    let f = s
        .files
        .iter()
        .find(|f| f.path.ends_with("Q4_K_M.gguf") && !f.path.contains("mmproj"))
        .unwrap();
    let meta = crate::gguf::Metadata {
        info: serde_json::json!({"general.architecture":"qwen35","qwen35.embedding_length":2560,"qwen35.block_count":32}),
        has_vision_keys: true,
        ..Default::default()
    };
    let a = vision_asset(&s, f, &meta).expect("declared exact single projector");
    println!("DYNAMIC VISION {:?}", a);
}

#[cfg(test)]
#[tokio::test]
#[ignore = "explicit metadata-only audit, no model weights"]
async fn live_all_catalog_image_roles() {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(18))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("CosmoCode catalog metadata coverage")
        .build()
        .unwrap();
    let models = super::image_catalog::coverage_examples();
    let limit = std::sync::Arc::new(tokio::sync::Semaphore::new(4));
    let mut workers = tokio::task::JoinSet::new();
    for (repo, rev, name, model, roles) in models {
        let client = client.clone();
        let limit = limit.clone();
        workers.spawn(async move {
            let _permit = limit.acquire().await.unwrap();
            let found = if roles.is_empty() {
                vec![]
            } else {
                image_assets(&client, repo, &model, name, &roles, Some(rev))
                    .await
                    .map(|v| v.0)
                    .unwrap_or_default()
            };
            let missing = roles
                .iter()
                .filter(|r| !found.iter().any(|a| a.role == **r))
                .copied()
                .collect::<Vec<_>>();
            println!(
                "CATALOG IMAGE {repo} {name} found={:?} missing={:?}",
                found
                    .iter()
                    .map(|a| format!(
                        "{}:{}/{}@{}:{}",
                        a.role, a.repo, a.path, a.revision, a.bytes
                    ))
                    .collect::<Vec<_>>(),
                missing
            );
            (
                roles.len(),
                roles.len() - missing.len(),
                repo.to_string(),
                missing,
            )
        });
    }
    let mut totals = (0, 0);
    let mut incomplete = vec![];
    while let Some(v) = workers.join_next().await {
        let (total, found, repo, missing) = v.unwrap();
        totals.0 += total;
        totals.1 += found;
        if !missing.is_empty() {
            incomplete.push((repo, missing));
        }
    }
    println!(
        "CATALOG IMAGE roles {}/{} incomplete={:?}",
        totals.1, totals.0, incomplete
    );
    // Missing public evidence is a genuine user-visible limitation; discovery must not guess.
    assert!(totals.0 > 0);
}

#[cfg(test)]
mod local_binding_tests {
    use super::*;
    fn valid_vae(path: &Path) {
        let h=serde_json::json!({"encoder.conv.weight":{"dtype":"F32","shape":[1],"data_offsets":[0,4]},"decoder.conv.weight":{"dtype":"F32","shape":[1],"data_offsets":[4,8]}}).to_string();
        let mut b = (h.len() as u64).to_le_bytes().to_vec();
        b.extend(h.as_bytes());
        b.extend([0u8; 8]);
        fs::write(path, b).unwrap();
    }
    #[test]
    fn future_import_requires_manual_confirmation_or_exact_receipt() {
        let temp =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmocode-local-aux-")
                .unwrap();
        let root = temp.path();
        let model = root.join("new-model.gguf");
        fs::write(&model, b"base").unwrap();
        let vae = root.join("unconventional-filename.safetensors");
        valid_vae(&vae);
        let meta = crate::gguf::Metadata::default();
        let pending = missing(root, &model, &["vae"], &meta);
        assert_eq!(
            pending[0].local_candidate.as_deref(),
            Some("unconventional-filename.safetensors")
        );
        assert!(paths(root, &model, ["vae"], &meta)[0].is_none());
        bind_local(root, &model, "vae", None, &meta).unwrap();
        assert!(missing(root, &model, &["vae"], &meta).is_empty());
        assert!(paths(root, &model, ["vae"], &meta)[0].is_some());
        fs::write(&vae, b"corrupt").unwrap();
        assert_eq!(missing(root, &model, &["vae"], &meta).len(), 1);
        assert!(bind_local(root, &model, "vae", Some(vae.clone()), &meta).is_err());
        valid_vae(&vae);
        fs::write(&model, b"other").unwrap();
        assert_eq!(missing(root, &model, &["vae"], &meta).len(), 1);
        let second = root.join("second.safetensors");
        valid_vae(&second);
        assert!(local_candidate(&model, "vae", &meta).is_none());
        assert!(bind_local(root, &model, "vae", None, &meta).is_err());
    }
    #[test]
    fn explicit_publisher_command_is_exact_role_pair() {
        let d="\x60\x60\x60bash\nsd-cli --diffusion-model Future-new-Q4_K_M.gguf --vae file-a.safetensors --llm other.gguf\n\x60\x60\x60";
        assert_eq!(
            publisher_commands(d, "Future-new-Q4_K_M.gguf", &["vae", "llm"]).len(),
            2
        );
        assert!(publisher_commands(d, "different.gguf", &["vae"]).is_empty());
    }
}

#[cfg(test)]
mod vision_dynamic_tests {
    use super::*;
    #[test]
    fn generic_precision_projector_requires_one_real_declared_base() {
        let f = |path: &str, size: u64| ModelFile {
            path: path.into(),
            bytes: size,
            sha256: Some(format!("{:064x}", size)),
        };
        let base = f("FutureVision-Q4_K_M.gguf", 100);
        let mut s = Source {
            repo: "unsloth/NewVision-GGUF".into(),
            revision: "a".repeat(40),
            files: vec![
                base.clone(),
                f("mmproj-F16.gguf", 40),
                f("mmproj-BF16.gguf", 42),
            ],
            model_arch: Some("qwen35".into()),
            base_model: Some("Qwen/NewVision".into()),
        };
        let meta = crate::gguf::Metadata {
            info: serde_json::json!({"general.architecture":"qwen35","qwen35.embedding_length":2560,"qwen35.block_count":32}),
            has_vision_keys: true,
            ..Default::default()
        };
        assert_eq!(
            vision_asset(&s, &base, &meta).unwrap().path,
            "mmproj-BF16.gguf"
        );
        s.base_model = None;
        assert!(vision_asset(&s, &base, &meta).is_none());
        s.base_model = Some("Qwen/NewVision".into());
        s.files.push(f("mmproj-other-model.gguf", 60));
        assert!(vision_asset(&s, &base, &meta).is_none());
    }
}
