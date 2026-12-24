//! Explicitly sourced, model-specific vision companions. Never scan a shared folder
//! for an arbitrary projector and never write to an external/Ollama model store.
use super::{components::MissingComponent, manifest, ModelFile};
use crate::gguf::Metadata;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

#[derive(Clone, Copy, Debug)]
pub(super) struct Pin {
    pub repo: &'static str,
    pub revision: &'static str,
    pub sha: &'static str,
    pub bytes: u64,
    dim: u64,
    blocks: u64,
    legacy_ollama: &'static str,
    legacy_blob: &'static str,
    current_blob: &'static str,
}
// Verified immutable Hugging Face LFS pointers; these are conversions of the exact
// Qwen/Qwen3.5 base variant, not interchangeable projectors for the whole family.
const PINS: [Pin; 3] = [
    Pin {
        repo: "unsloth/Qwen3.5-2B-GGUF",
        revision: "ad58fda0b2cafd120a3aa652d60ce54e64a10b56",
        sha: "f17196c0d8fc756bc65be60075bd4a359917eee8a438505639511727c585d3c2",
        bytes: 671372992,
        dim: 2048,
        blocks: 24,
        legacy_ollama: "qwen3.5:2b",
        legacy_blob: "b709d81508a078a686961de6ca07a953b895d9b286c46e17f00fb267f4f2d297",
        current_blob: "e8bf47d40c5ba68baf8f3e503ee36710da6e8641cb0a670a508cff5b3f0cfbf7",
    },
    Pin {
        repo: "unsloth/Qwen3.5-4B-GGUF",
        revision: "aa2827d69e3b4401f33eaa9a8e3af07d83e489b5",
        sha: "302b92d565080b9cc0281186979ae75a7429ec23d14f6f7607a035539b21f3a6",
        bytes: 675569344,
        dim: 2560,
        blocks: 32,
        legacy_ollama: "qwen3.5:4b",
        legacy_blob: "81fb60c7daa80fc1123380b98970b320ae233409f0f71a72ed7b9b0d62f40490",
        current_blob: "a9d0a3e1d8c91732a3812becd31f8d4a8ff57414903f226306069f0437e2ac50",
    },
    Pin {
        repo: "unsloth/Qwen3.5-9B-GGUF",
        revision: "9f870da1e1c96da710c13926d36c6946bb7ebb38",
        sha: "853698ce7aa6c7ba732478bad280240969ddf7b0fcbf93900046f63903a83383",
        bytes: 921705024,
        dim: 4096,
        blocks: 32,
        legacy_ollama: "qwen3.5:9b-q4_K_M",
        legacy_blob: "dec52a44569a2a25341c4e4d3fee25846eed4f6f0b936278e3a3c900bb99d37c",
        current_blob: "02d45dc1cf451ba2475ac33b301c2dd8f985abe4c182ce04a1f2f5bf0260278d",
    },
];
impl Pin {
    pub fn file(self) -> ModelFile {
        ModelFile {
            path: "mmproj-BF16.gguf".into(),
            bytes: self.bytes,
            sha256: Some(self.sha.into()),
        }
    }
    pub fn component(self) -> MissingComponent {
        MissingComponent {
            role: "vision_projector".into(),
            label: format!(
                "Vision projector ({})",
                self.repo.split('/').nth(1).unwrap_or(self.repo)
            ),
            filename: "mmproj-BF16.gguf".into(),
            repo: self.repo.into(),
            repo_path: "mmproj-BF16.gguf".into(),
            size_bytes: self.bytes,
        }
    }
    fn matches(self, meta: &Metadata) -> bool {
        meta.arch() == "qwen35"
            && meta.number("embedding_length") == self.dim
            && meta.number("block_count") == self.blocks
            && meta.expects_vision_projector()
    }
}
pub(super) fn for_repo(repo: &str, meta: &Metadata) -> Option<Pin> {
    PINS.iter()
        .copied()
        .find(|p| p.repo == repo && p.matches(meta))
}
pub(super) fn for_ollama(name: &str, blob: &Path, meta: &Metadata) -> Option<Pin> {
    let digest = blob.file_name()?.to_str()?.strip_prefix("sha256-")?;
    PINS.iter().copied().find(|p| {
        p.legacy_ollama == name
            && [p.legacy_blob, p.current_blob].contains(&digest)
            && p.matches(meta)
    })
}
pub(super) fn from_component(c: &MissingComponent, meta: &Metadata) -> Option<Pin> {
    PINS.iter().copied().find(|p| {
        c.role == "vision_projector"
            && c.repo == p.repo
            && c.size_bytes == p.bytes
            && c.repo_path == p.file().path
            && p.matches(meta)
    })
}

fn is_projector(path: &str) -> bool {
    let p = path.to_ascii_lowercase();
    p.ends_with(".gguf") && (p.contains("mmproj") || p.contains("projector"))
}
fn primary_files(files: &[ModelFile]) -> Vec<&ModelFile> {
    files
        .iter()
        .filter(|f| !is_projector(&f.path) && super::variants::shards(&f.path).is_some())
        .collect()
}
fn checked_file(f: &ModelFile) -> bool {
    manifest::valid_file(&f.path)
        && is_projector(&f.path)
        && f.bytes > 0
        && f.bytes <= 4 * 1024 * 1024 * 1024
        && f.sha256
            .as_ref()
            .is_some_and(|sha| sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit()))
}
/// An immutable repository can declare an optional companion if the precise weight
/// basename is paired, or the repository has exactly one primary and one projector.
/// Multi-model / multi-projector ambiguity is never resolved by guessing a name.
pub(super) fn select_declared_candidate(
    all: &[ModelFile],
    selected: &[ModelFile],
) -> Option<ModelFile> {
    let primaries = primary_files(selected);
    if primaries.len() != 1 {
        return None;
    }
    let primary = primaries[0];
    let stem = primary.path.get(..primary.path.len().checked_sub(5)?)?;
    let all_projectors: Vec<_> = all.iter().filter(|f| is_projector(&f.path)).collect();
    let exact: Vec<_> = all_projectors
        .iter()
        .filter(|f| {
            [format!("{stem}.mmproj.gguf"), format!("{stem}-mmproj.gguf")].contains(&f.path)
        })
        .collect();
    if exact.len() == 1 && checked_file(exact[0]) {
        return Some((**exact[0]).clone());
    }
    if primary_files(all).len() == 1 && all_projectors.len() == 1 && checked_file(all_projectors[0])
    {
        return Some(all_projectors[0].clone());
    }
    None
}
#[derive(Clone)]
pub(super) struct Declared {
    pub repo: String,
    pub revision: String,
    pub file: ModelFile,
}
impl Declared {
    pub fn component(&self) -> MissingComponent {
        MissingComponent {
            role: "vision_projector".into(),
            label: format!("Vision projector ({})", self.repo),
            filename: self
                .file
                .path
                .rsplit('/')
                .next()
                .unwrap_or("mmproj.gguf")
                .into(),
            repo: self.repo.clone(),
            repo_path: self.file.path.clone(),
            size_bytes: self.file.bytes,
        }
    }
}
pub(super) fn declared(entry: &super::InstalledModel, meta: &Metadata) -> Option<Declared> {
    if !meta.expects_vision_projector()
        || primary_files(&entry.files).len() != 1
        || entry.revision.len() != 40
        || !entry.revision.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let segments: Vec<_> = entry.repo.split('/').collect();
    if segments.len() != 2
        || segments.iter().any(|s| {
            s.is_empty()
                || *s == "."
                || *s == ".."
                || !s
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        })
    {
        return None;
    }
    let file = entry
        .vision_companion
        .clone()
        .or_else(|| select_declared_candidate(&entry.files, &entry.files))?;
    if !checked_file(&file) {
        return None;
    }
    Some(Declared {
        repo: entry.repo.clone(),
        revision: entry.revision.clone(),
        file,
    })
}
pub(super) fn declared_for_model(
    root: &Path,
    model: &super::LocalGguf,
    component: &MissingComponent,
) -> Option<Declared> {
    let primary = model.primary_file()?;
    for entry in super::scan_library(root).ok()? {
        let base = root.join(&entry.id);
        if !entry.files.iter().any(|f| base.join(&f.path) == *primary) {
            continue;
        }
        let Some(source) = declared(&entry, &model.meta) else {
            continue;
        };
        if source.component() == *component {
            return Some(source);
        }
    }
    None
}

fn regular(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| {
        if !m.is_file() || m.is_symlink() {
            return false;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if m.file_attributes() & 0x400 != 0 {
                return false;
            }
        }
        true
    })
}
fn plain_directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| {
        if !m.is_dir() || m.is_symlink() {
            return false;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if m.file_attributes() & 0x400 != 0 {
                return false;
            }
        }
        true
    })
}
/// Refuse junctions and symlinks at every cache level. New cache is app-owned.
pub(super) fn ensure_cache_file(root: &Path, expected: &ModelFile) -> Result<PathBuf, String> {
    let sha = expected
        .sha256
        .as_deref()
        .filter(|sha| sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("VISION_PROJECTOR_UNVERIFIED")?;
    if !plain_directory(root) {
        return Err("VISION_CACHE_PATH_INVALID".into());
    }
    for dir in [
        root.join(".vision-projectors"),
        root.join(".vision-projectors").join(sha),
    ] {
        if !dir.exists() {
            fs::create_dir(&dir).map_err(|e| e.to_string())?;
        }
        if !plain_directory(&dir) {
            return Err("VISION_CACHE_PATH_INVALID".into());
        }
    }
    let path = root
        .join(".vision-projectors")
        .join(sha)
        .join("mmproj-BF16.gguf");
    for candidate in [&path, &manifest::partial_path(&path)?] {
        if fs::symlink_metadata(candidate).is_ok() && !regular(candidate) {
            return Err("VISION_CACHE_PATH_INVALID".into());
        }
    }
    Ok(path)
}

/// Hash once per immutable file identity and mtime/size, never on every UI refresh.
/// GGUF metadata must describe a projector whose output width matches the primary.
pub(super) fn validated(path: &Path, expected: Option<&ModelFile>, meta: &Metadata) -> bool {
    if !regular(path) || !meta.expects_vision_projector() {
        return false;
    }
    let Ok(md) = fs::metadata(path) else {
        return false;
    };
    let Some(expected) = expected else {
        return compatible_header(path, meta);
    };
    let Some(sha) = expected
        .sha256
        .as_deref()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
    else {
        return false;
    };
    if md.len() != expected.bytes {
        return false;
    }
    let key = format!(
        "{:?}:{:?}:{}:{sha}:{}",
        path,
        md.modified(),
        md.len(),
        meta.number("embedding_length")
    );
    static CACHE: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some(found) = cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .copied()
    {
        return found;
    }
    let found = manifest::file_sha256(path).is_ok_and(|actual| actual.eq_ignore_ascii_case(sha))
        && compatible_header(path, meta);
    let mut lock = cache.lock().unwrap_or_else(|e| e.into_inner());
    if lock.len() >= 64 {
        lock.clear();
    }
    lock.insert(key, found);
    found
}
fn compatible_header(path: &Path, meta: &Metadata) -> bool {
    crate::gguf::inspect(&[path.to_path_buf()]).is_ok_and(|p| {
        matches!(p.arch(), "clip" | "mmproj")
            && p.info["clip.vision.projection_dim"].as_u64()
                == Some(meta.number("embedding_length"))
            && meta.number("embedding_length") > 0
    })
}
pub(super) fn cached(root: &Path, pin: Pin, meta: &Metadata) -> Option<PathBuf> {
    cached_file(root, &pin.file(), meta)
}
pub(super) fn cached_file(root: &Path, expected: &ModelFile, meta: &Metadata) -> Option<PathBuf> {
    let sha = expected
        .sha256
        .as_deref()
        .filter(|sha| sha.len() == 64 && sha.bytes().all(|b| b.is_ascii_hexdigit()))?;
    let path = root
        .join(".vision-projectors")
        .join(sha)
        .join("mmproj-BF16.gguf");
    let parent = path.parent()?;
    if !plain_directory(root)
        || !plain_directory(&root.join(".vision-projectors"))
        || !plain_directory(parent)
    {
        return None;
    }
    validated(&path, Some(expected), meta).then_some(path)
}
/// Explicit drop-in naming binds a user-supplied file to the selected weight.
/// Unnamed shared projectors are never selected by first match.
pub(super) fn manual(primary: &Path, meta: &Metadata) -> Option<PathBuf> {
    let stem = primary.file_stem()?.to_str()?;
    let parent = primary.parent()?;
    if !plain_directory(parent) {
        return None;
    }
    [format!("{stem}.mmproj.gguf"), format!("{stem}-mmproj.gguf")]
        .iter()
        .map(|n| parent.join(n))
        .find(|p| validated(p, None, meta))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn model(dim: u64, blocks: u64) -> Metadata {
        Metadata {
            info: json!({"general.architecture":"qwen35","qwen35.embedding_length":dim,"qwen35.block_count":blocks}),
            ..Default::default()
        }
    }
    #[test]
    fn pinned_origins_are_specific_and_unknown_blob_does_not_match() {
        let m = model(2560, 32);
        let p = for_repo("unsloth/Qwen3.5-4B-GGUF", &m).unwrap();
        assert_eq!(p.bytes, 675569344);
        assert!(for_repo("unsloth/Qwen3.5-2B-GGUF", &m).is_none());
        assert!(for_repo("unverified/Qwen3.5-4B-GGUF", &m).is_none());
        assert!(for_ollama("qwen3.5:4b", Path::new("sha256-unverified"), &m).is_none());
        assert!(for_ollama(
            "qwen3.5:4b",
            Path::new(&format!("sha256-{}", p.legacy_blob)),
            &m
        )
        .is_some());
        assert!(for_ollama(
            "qwen3.5:2b",
            Path::new(&format!("sha256-{}", p.legacy_blob)),
            &m
        )
        .is_none());
    }
    fn fixture_gguf(dim: u32) -> Vec<u8> {
        fn string(out: &mut Vec<u8>, text: &str) {
            out.extend_from_slice(&(text.len() as u64).to_le_bytes());
            out.extend_from_slice(text.as_bytes());
        }
        let mut out = b"GGUF".to_vec();
        out.extend_from_slice(&3u32.to_le_bytes());
        out.extend_from_slice(&1u64.to_le_bytes());
        out.extend_from_slice(&2u64.to_le_bytes());
        string(&mut out, "general.architecture");
        out.extend_from_slice(&8u32.to_le_bytes());
        string(&mut out, "clip");
        string(&mut out, "clip.vision.projection_dim");
        out.extend_from_slice(&4u32.to_le_bytes());
        out.extend_from_slice(&dim.to_le_bytes());
        string(&mut out, "fixture.weight");
        out.extend_from_slice(&1u32.to_le_bytes());
        out.extend_from_slice(&1u64.to_le_bytes());
        out.extend_from_slice(&0u32.to_le_bytes());
        out.extend_from_slice(&0u64.to_le_bytes());
        out.resize(out.len().div_ceil(32) * 32 + 4, 0);
        out
    }
    #[test]
    fn validates_projector_bytes_dimension_and_explicit_manual_name() {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-vision-fixture-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let m = model(2560, 32);
        let data = fixture_gguf(2560);
        let primary = root.join("weight.gguf");
        let exact = root.join("weight.mmproj.gguf");
        let foreign = root.join("mmproj-BF16.gguf");
        fs::write(&foreign, &data).unwrap();
        assert!(
            manual(&primary, &m).is_none(),
            "generic shared projector must not attach"
        );
        fs::write(&exact, &data).unwrap();
        let expected = ModelFile {
            path: "fixture.gguf".into(),
            bytes: data.len() as u64,
            sha256: Some(manifest::file_sha256(&exact).unwrap()),
        };
        assert!(validated(&exact, Some(&expected), &m));
        assert_eq!(manual(&primary, &m), Some(exact.clone()));
        assert!(
            !validated(&exact, Some(&expected), &model(2048, 24)),
            "wrong output dimension"
        );
        let mut corrupt = data.clone();
        *corrupt.last_mut().unwrap() = 1;
        let damaged = root.join("damaged.gguf");
        fs::write(&damaged, &corrupt).unwrap();
        assert!(
            !validated(&damaged, Some(&expected), &m),
            "wrong hash even at same length"
        );
        let truncated = root.join("broken.gguf");
        fs::write(&truncated, b"GGUF").unwrap();
        assert!(!validated(&truncated, None, &m));
        for path in [exact, foreign, damaged, truncated] {
            fs::remove_file(path).unwrap();
        }
        fs::remove_dir(root).unwrap();
    }
    #[test]
    #[ignore = "read-only smoke against explicitly selected installed Ollama Qwen model identities"]
    fn live_existing_ollama_models_offer_scoped_vision_download() {
        let models = std::env::var("COSMOCODE_TEST_VISION_MODELS").expect("explicit model names");
        let root =
            std::env::temp_dir().join(format!("cosmocode-vision-native-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        for name in models.split(',') {
            let mut found = super::super::inventory::installed_ggufs(&root, Some(name)).unwrap();
            let actual = found.pop().expect("installed model must resolve");
            let details = actual.details();
            assert_eq!(details["readiness"], "text_only_missing_mmproj");
            assert_eq!(details["inputModalities"], json!(["text"]));
            assert!(actual.projector.is_none());
            let missing = actual
                .missing_components
                .first()
                .expect("verified model-specific projector source");
            assert_eq!(missing.role, "vision_projector");
            let pin = for_ollama(name, &actual.files[0], &actual.meta).unwrap();
            assert_eq!(missing.size_bytes, pin.bytes);
            println!("PASS {}: {} bytes, {}", name, pin.bytes, pin.repo);
        }
        fs::remove_dir(root).unwrap();
    }
    #[test]
    fn optional_repository_projector_requires_unambiguous_declared_pairing() {
        fn f(path: &str, hash: bool) -> ModelFile {
            ModelFile {
                path: path.into(),
                bytes: 20,
                sha256: hash.then(|| "a".repeat(64)),
            }
        }
        let weight = f("model-Q4_K_M.gguf", true);
        let other = f("other-Q4_K_M.gguf", true);
        let generic = f("mmproj-BF16.gguf", true);
        let exact = f("model-Q4_K_M.mmproj.gguf", true);
        let invalid = f("mmproj-F16.gguf", false);
        assert!(select_declared_candidate(
            &[weight.clone(), generic.clone()],
            std::slice::from_ref(&weight)
        )
        .is_some());
        assert!(select_declared_candidate(
            &[weight.clone(), other.clone(), generic.clone()],
            std::slice::from_ref(&weight)
        )
        .is_none());
        assert!(select_declared_candidate(
            &[weight.clone(), generic.clone(), invalid],
            std::slice::from_ref(&weight)
        )
        .is_none());
        assert_eq!(
            select_declared_candidate(
                &[weight.clone(), other, generic, exact.clone()],
                std::slice::from_ref(&weight)
            )
            .unwrap()
            .path,
            exact.path
        );
    }
}
