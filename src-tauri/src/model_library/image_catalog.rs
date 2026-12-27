//! Verified public HF blob metadata for supported stable-diffusion.cpp image recipes.
//! Upstream docs: leejet/stable-diffusion.cpp pinned 96eeca1, docs/models/.
use super::{InstalledModel, ModelFile, Repository};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
#[derive(Clone, Copy)]
pub(super) struct Blob {
    pub path: &'static str,
    pub bytes: u64,
    pub sha: &'static str,
}
impl Blob {
    fn file(self) -> ModelFile {
        ModelFile {
            path: self.path.into(),
            bytes: self.bytes,
            sha256: Some(self.sha.into()),
        }
    }
}
pub(super) struct Pin {
    pub repo: &'static str,
    pub revision: &'static str,
    pub family: &'static str,
    pub name: &'static str,
    pub billions: f64,
    pub variants: &'static [(&'static str, Blob)],
    pub roles: &'static [&'static str],
    pub recipe: Recipe,
}
#[derive(Clone, Copy)]
pub(crate) struct Recipe {
    pub checkpoint: bool,
    pub cfg: f32,
    pub flow_shift: f32,
    pub fast: bool,
    pub default_size: u32,
    pub preferred_steps: u32,
}
// Pinned sources are generated from reviewed immutable public blob manifests.
include!("image_catalog_pins.rs");
// License labels are from Hugging Face card metadata at the exact pinned revisions.
fn pinned_license(repo: &str) -> &str {
    match repo {
        "QuantStack/Qwen-Image-GGUF" => "apache-2.0",
        "leejet/Z-Image-Turbo-GGUF" => "apache-2.0",
        "unsloth/Z-Image-GGUF" => "apache-2.0",
        "leejet/FLUX.1-schnell-gguf" => "apache-2.0",
        "city96/FLUX.2-dev-gguf" => "other",
        "leejet/FLUX.2-klein-4B-GGUF" => "apache-2.0",
        "leejet/FLUX.2-klein-base-4B-GGUF" => "apache-2.0",
        "silveroxides/Chroma-GGUF" => "apache-2.0",
        "CompVis/stable-diffusion-v-1-4-original" => "creativeml-openrail-m",
        "stable-diffusion-v1-5/stable-diffusion-v1-5" => "creativeml-openrail-m",
        "Manojb/stable-diffusion-2-1-base" => "openrail++",
        "stabilityai/stable-diffusion-xl-base-1.0" => "openrail++",
        "stabilityai/sdxl-turbo" => "other",
        "Comfy-Org/stable-diffusion-3.5" => "other",
        "Bedovyy/Anima-GGUF" => "other",
        "JusteLeo/Anima2-GGUF" => "other",
        "unsloth/ERNIE-Image-Turbo-GGUF" => "apache-2.0",
        "unsloth/ERNIE-Image-GGUF" => "apache-2.0",
        "leejet/Ovis-Image-7B-GGUF" => "apache-2.0",
        "vantagewithai/LongCat-Image-GGUF" => "apache-2.0",
        "realrebelai/KREA-2_GGUFs" => "other",
        "Comfy-Org/Boogu-Image" => "apache-2.0",
        "MiniT2I/MiniT2I" => "mit",
        "zhen-nan/L2P" => "apache-2.0",
        "Solictous/HiDream-O1-Image-GGUF" => "mit",
        "PixArt-alpha/PixArt-Sigma-XL-2-1024-MS" => "openrail++",
        "PixArt-alpha/PixArt-XL-2-1024-MS" => "openrail++",
        "silveroxides/Chroma1-Radiance-GGUF" => "apache-2.0",
        "speridlabs/iris-3b" => "apache-2.0",
        "Comfy-Org/Mage-Flow" => "mit",
        "stduhpf/Nucleus-Image-sdcpp" => "apache-2.0",
        "segmind/SSD-1B" => "apache-2.0",
        "segmind/Segmind-Vega" => "apache-2.0",
        _ => "",
    }
}
pub(crate) fn models() -> Vec<crate::hugging_face::Model> {
    PINS.iter()
        .map(|pin| crate::hugging_face::Model {
            id: pin.repo.into(),
            name: pin.name.into(),
            family: pin.family.into(),
            billions: pin.billions,
            variants: pin
                .variants
                .iter()
                .map(|(q, b)| crate::hugging_face::Variant {
                    quant: (*q).into(),
                    files: vec![b.path.into()],
                    bytes: Some(b.bytes),
                    complete: true,
                })
                .collect(),
            task: "text-to-image".into(),
            downloads: 0,
            gated: false,
            license: pinned_license(pin.repo).into(),
            censorship: "unknown".into(),
            format: if pin.variants[0].1.path.ends_with(".gguf") {
                "GGUF"
            } else if pin.variants[0].1.path.ends_with(".ckpt") {
                "CKPT"
            } else {
                "Safetensors"
            }
            .into(),
            languages: vec![],
            speech_files: vec![],
            image_companion_bytes: None,
            image_recipe_verified: true,
            image_companions_required: !pin.roles.is_empty(),
        })
        .collect()
}
pub(crate) fn primary_variant_supported(repo: &str, quant: &str) -> bool {
    PINS.iter().any(|pin| {
        pin.repo.eq_ignore_ascii_case(repo)
            && pin
                .variants
                .iter()
                .any(|(q, _)| q.eq_ignore_ascii_case(quant))
    })
}
#[cfg(test)]
pub(super) fn coverage_examples() -> Vec<(
    &'static str,
    &'static str,
    &'static str,
    ModelFile,
    Vec<&'static str>,
)> {
    PINS.iter()
        .map(|p| {
            (
                p.repo,
                p.revision,
                p.name,
                p.variants[0].1.file(),
                p.roles.to_vec(),
            )
        })
        .collect()
}
pub(super) fn repository(repo: &str) -> Option<Repository> {
    let p = PINS.iter().find(|p| p.repo.eq_ignore_ascii_case(repo))?;
    Some(Repository {
        repo: p.repo.into(),
        revision: p.revision.into(),
        task: "text-to-image".into(),
        family: p.family.into(),
        billions: p.billions,
        files: p.variants.iter().map(|(_, b)| b.file()).collect(),
    })
}
fn plain(path: &Path) -> bool {
    let Ok(md) = fs::symlink_metadata(path) else {
        return false;
    };
    if md.file_type().is_symlink() {
        return false;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if md.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    true
}
fn matching_blob(entry: &InstalledModel, model: &ModelFile) -> Option<(&'static Pin, Blob)> {
    let pin = PINS
        .iter()
        .find(|p| p.repo == entry.repo && p.revision == entry.revision)?;
    let (_, blob) = pin.variants.iter().find(|(_, b)| {
        model.path == b.path && model.bytes == b.bytes && model.sha256.as_deref() == Some(b.sha)
    })?;
    Some((pin, *blob))
}
pub(super) fn curated_revision(entry: &InstalledModel) -> bool {
    PINS.iter()
        .any(|p| p.repo == entry.repo && p.revision == entry.revision)
}
pub(super) fn declared_primary(entry: &InstalledModel, file: &ModelFile) -> bool {
    matching_blob(entry, file).is_some()
}
pub(super) fn primary_variant(repo: &str, quant: &str) -> Option<Vec<ModelFile>> {
    let pin = PINS.iter().find(|p| p.repo.eq_ignore_ascii_case(repo))?;
    Some(
        pin.variants
            .iter()
            .find(|(q, _)| q.eq_ignore_ascii_case(quant))
            .map(|(_, b)| vec![b.file()])
            .unwrap_or_default(),
    )
}
fn pin_for_model(path: &Path) -> Option<(&'static Pin, Blob)> {
    for folder in path.ancestors().skip(1).take(5) {
        if !plain(folder) {
            return None;
        }
        let manifest = folder.join("installed.json");
        if !manifest.exists() {
            continue;
        }
        if !plain(&manifest) || fs::metadata(&manifest).ok()?.len() > 512_000 {
            return None;
        }
        let entry: InstalledModel = serde_json::from_slice(&fs::read(manifest).ok()?).ok()?;
        let relative = path
            .strip_prefix(folder)
            .ok()?
            .components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        return entry
            .files
            .iter()
            .find(|f| f.path == relative)
            .and_then(|f| matching_blob(&entry, f));
    }
    None
}
pub(crate) fn generation_recipe(path: &Path) -> Option<Recipe> {
    pin_for_model(path).map(|(p, _)| p.recipe)
}
fn validated(path: &Path, blob: Blob) -> bool {
    if !plain(path) {
        return false;
    }
    let Ok(md) = fs::metadata(path) else {
        return false;
    };
    if !md.is_file() || md.len() != blob.bytes {
        return false;
    }
    let Ok(modified) = md.modified() else {
        return false;
    };
    let key = format!("{:?}:{:?}:{}:{}", path, modified, md.len(), blob.sha);
    static CACHE: OnceLock<Mutex<HashMap<String, bool>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some(value) = cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .copied()
    {
        return value;
    }
    let result =
        crate::fs_util::file_sha256(path).is_ok_and(|hash| hash.eq_ignore_ascii_case(blob.sha));
    let mut cache = cache.lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() >= 64 {
        cache.clear();
    }
    cache.insert(key, result);
    result
}
fn safe_target(path: &Path) -> bool {
    let Ok(partial) = super::manifest::partial_path(path) else {
        return false;
    };
    [path, &partial]
        .iter()
        .all(|candidate| match fs::symlink_metadata(candidate) {
            Ok(meta) => meta.is_file() && plain(candidate),
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        })
}
pub(super) fn prepare_download_path(folder: &Path, relative: &str) -> Result<PathBuf, String> {
    if !plain(folder) || !folder.is_dir() || !super::manifest::valid_file(relative) {
        return Err("IMAGE_MODEL_PATH_INVALID".into());
    }
    let mut path = folder.to_path_buf();
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        path.push(part);
        if parts.peek().is_some() {
            if !path.exists() {
                fs::create_dir(&path).map_err(|e| e.to_string())?;
            }
            if !plain(&path) || !path.is_dir() {
                return Err("IMAGE_MODEL_PATH_INVALID".into());
            }
        }
    }
    if !safe_target(&path) {
        return Err("IMAGE_MODEL_PATH_INVALID".into());
    }
    Ok(path)
}
pub(crate) fn requires_roles(path: &Path) -> Option<Vec<&'static str>> {
    pin_for_model(path).map(|(p, _)| p.roles.to_vec())
}
pub(super) fn pinned_primary_valid(path: &Path) -> Option<bool> {
    let (_, blob) = pin_for_model(path)?;
    Some(validated(path, blob))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn curated_roles_do_not_authorize_unverified_companion_files() {
        let temp =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmocode-image-pin-")
                .unwrap();
        let dir = temp.path();
        let p = PINS
            .iter()
            .find(|p| p.repo == "leejet/Z-Image-Turbo-GGUF")
            .unwrap();
        let (_, blob) = p.variants[0];
        let primary = dir.join(blob.path);
        let source = repository(p.repo).unwrap();
        let manifest = serde_json::json!({"id":"fixture","repo":p.repo,"revision":p.revision,"task":"text-to-image","bytes":blob.bytes,"installedAt":1,"files":[source.files[0].clone()]});
        fs::write(
            dir.join("installed.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        fs::write(&primary, b"invalid primary").unwrap();
        assert_eq!(pinned_primary_valid(&primary), Some(false));
        fs::write(dir.join("ae.safetensors"), b"wrong vae").unwrap();
        assert_eq!(requires_roles(&primary), Some(vec!["vae", "llm"]));
        let meta = crate::gguf::Metadata::default();
        let missing =
            super::super::companion_sources::missing(dir, &primary, &["vae", "llm"], &meta);
        assert_eq!(missing.len(), 2);
        assert!(missing.iter().all(|c| c.repo.is_empty()));
    }
    #[test]
    fn nested_split_and_checkpoint_recipes_reject_wrong_manifest_and_paths() {
        let temp =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmocode-image-nested-")
                .unwrap();
        let dir = temp.path();
        let p = PINS
            .iter()
            .find(|p| p.repo == "vantagewithai/LongCat-Image-GGUF")
            .unwrap();
        let (_, blob) = p.variants[0];
        let path = prepare_download_path(dir, blob.path).unwrap();
        assert!(path.parent().unwrap().is_dir());
        assert!(prepare_download_path(dir, "../outside.gguf").is_err());
        let mut entry = serde_json::json!({"id":"fixture","repo":p.repo,"revision":p.revision,"task":"text-to-image","bytes":blob.bytes,"installedAt":1,"files":[blob.file()]});
        fs::write(
            dir.join("installed.json"),
            serde_json::to_vec(&entry).unwrap(),
        )
        .unwrap();
        fs::write(&path, b"not real weights").unwrap();
        assert!(!generation_recipe(&path).unwrap().checkpoint);
        assert_eq!(pinned_primary_valid(&path), Some(false));
        assert_eq!(requires_roles(&path).unwrap().len(), 2);
        fs::create_dir(super::super::manifest::partial_path(&path).unwrap()).unwrap();
        assert!(prepare_download_path(dir, blob.path).is_err());
        entry["files"][0]["sha256"] = serde_json::json!("0".repeat(64));
        fs::write(
            dir.join("installed.json"),
            serde_json::to_vec(&entry).unwrap(),
        )
        .unwrap();
        assert!(generation_recipe(&path).is_none());
        let sd = PINS
            .iter()
            .find(|p| p.repo == "stabilityai/stable-diffusion-xl-base-1.0")
            .unwrap();
        assert!(sd.recipe.checkpoint);
        assert_eq!(sd.roles.len(), 1);
        let hidream = PINS
            .iter()
            .find(|p| p.repo == "Solictous/HiDream-O1-Image-GGUF")
            .unwrap();
        assert!(hidream.recipe.checkpoint && hidream.variants[0].1.path.ends_with(".gguf"));
        assert_eq!(hidream.recipe.preferred_steps, 50);
        assert!(primary_variant(p.repo, "not-real").unwrap().is_empty());
    }
    #[test]
    fn pins_have_exact_unique_files_and_companions() {
        for model in models() {
            let r = repository(&model.id).unwrap();
            assert_eq!(r.revision.len(), 40);
            assert!(!r.files.is_empty());
            assert!(r
                .files
                .iter()
                .all(|f| f.bytes > 0 && f.sha256.as_ref().unwrap().len() == 64));
        }
        for p in &PINS {
            let source = repository(p.repo).unwrap();
            for (q, blob) in p.variants {
                let files = primary_variant(&source.repo, q).unwrap();
                assert_eq!(files.len(), 1, "{} {}", p.repo, q);
                assert_eq!(files[0].path, blob.path);
                assert_eq!(files[0].sha256.as_deref(), Some(blob.sha));
            }
        }
        assert_eq!(PINS.len(), 39);
        assert_eq!(PINS.iter().map(|p| p.variants.len()).sum::<usize>(), 177);
        assert_eq!(PINS.iter().map(|p| p.roles.len()).sum::<usize>(), 61);
        for p in &PINS {
            assert!(p.roles.len() <= 3);
            assert!(p
                .roles
                .iter()
                .all(|r| ["vae", "clip_l", "clip_g", "t5xxl", "llm"].contains(r)));
        }
    }
}
