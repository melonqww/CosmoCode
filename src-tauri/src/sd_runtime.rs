//! Official release pins and executable trust boundary for stable-diffusion.cpp.
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tauri::Manager;
use tokio::{io::AsyncReadExt, process::Command};
pub(crate) const TAG: &str = "master-1282-96eeca1";
// Source: GitHub official release API, assets[].digest/size, checked 2026-12-22.
// https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/tags/master-1282-96eeca1
#[derive(Clone, Copy)]
pub(crate) struct Asset {
    pub name: &'static str,
    pub size: u64,
    pub sha256: &'static str,
}
const CPU: Asset = Asset {
    name: "sd-master-96eeca1-bin-win-cpu-x64.zip",
    size: 20724473,
    sha256: "462cd3f7a9a5351e2be197cc6dcd40ded1eb1d97c0b3594a095dc12b1af227aa",
};
const VULKAN: Asset = Asset {
    name: "sd-master-96eeca1-bin-win-vulkan-x64.zip",
    size: 32809092,
    sha256: "d485f1439d70c6f2d7a768e2e69206281e591fc448da7da2cca22a8b23ac1550",
};
const CUDA: Asset = Asset {
    name: "sd-master-96eeca1-bin-win-cuda12-x64.zip",
    size: 450309156,
    sha256: "dd602403ad2b1fd9a10971ddf87d6e21a7c5e3aaa756379d66620bac013eb639",
};
const CUDART: Asset = Asset {
    name: "cudart-sd-bin-win-cu12-x64.zip",
    size: 563452046,
    sha256: "fe20366827d357c00797eebb58244dddab7fd9a348d70090c3871004c320f38d",
};
pub(crate) fn assets(backend: &str) -> Vec<Asset> {
    match backend {
        "cuda" => vec![CUDA, CUDART],
        "vulkan" => vec![VULKAN],
        _ => vec![CPU],
    }
}
pub(crate) fn asset_url(a: Asset) -> String {
    format!(
        "https://github.com/leejet/stable-diffusion.cpp/releases/download/{TAG}/{}",
        a.name
    )
}
pub(crate) fn backend(explicit: Option<&str>, info: &Value) -> String {
    if let Some(v) = explicit
        .map(|v| v.trim().to_ascii_lowercase())
        .filter(|v| matches!(v.as_str(), "cpu" | "vulkan" | "cuda"))
    {
        return v;
    }
    let gpus = info["gpus"].as_array();
    if gpus.is_some_and(|g| {
        g.iter()
            .any(|v| v["source"] == "NVIDIA" && v["totalGB"].as_f64().is_some_and(|m| m > 0.0))
    }) {
        "cuda".into()
    } else if gpus.is_some_and(|g| {
        g.iter().any(|v| {
            v["name"]
                .as_str()
                .is_some_and(|n| !n.to_ascii_lowercase().contains("microsoft basic"))
        })
    }) {
        "vulkan".into()
    } else {
        "cpu".into()
    }
}
fn names() -> &'static [&'static str] {
    if cfg!(windows) {
        &["sd-cli.exe"]
    } else {
        &["sd-cli"]
    }
}
pub(crate) fn write_receipt(dir: &Path, backend: &str) -> Result<(), String> {
    let mut files = BTreeMap::new();
    for e in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let e = e.map_err(|e| e.to_string())?;
        let m = e.path().symlink_metadata().map_err(|e| e.to_string())?;
        if !m.is_file() || m.file_type().is_symlink() {
            return Err("SD_UNTRUSTED_RUNTIME".into());
        }
        files.insert(
            e.file_name().to_string_lossy().into_owned(),
            crate::runtime_install::sha256(&e.path())?,
        );
    }
    let value = json!({"version":TAG,"backend":backend,"archives":assets(backend).iter().map(|a|json!({"name":a.name,"sha256":a.sha256})).collect::<Vec<_>>(),"files":files});
    fs::write(dir.join("engine-meta.json"), value.to_string()).map_err(|e| e.to_string())
}
pub(crate) fn trusted_in(dir: &Path) -> Option<(PathBuf, String)> {
    let metadata = fs::symlink_metadata(dir).ok()?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return None;
    }
    let root = dir.canonicalize().ok()?;
    let receipt = root.join("engine-meta.json");
    let m = fs::symlink_metadata(&receipt).ok()?;
    if !m.is_file() || m.file_type().is_symlink() || m.len() > 128 * 1024 {
        return None;
    }
    let v: Value = serde_json::from_slice(&fs::read(receipt).ok()?).ok()?;
    if v["version"] != TAG {
        return None;
    }
    let backend = v["backend"].as_str()?;
    if !["cpu", "vulkan", "cuda"].contains(&backend) {
        return None;
    }
    let pins = assets(backend);
    let archives = v["archives"].as_array()?;
    if archives.len() != pins.len()
        || pins.iter().any(|a| {
            !archives
                .iter()
                .any(|x| x["name"] == a.name && x["sha256"] == a.sha256)
        })
    {
        return None;
    }
    let files = v["files"].as_object()?;
    if files.is_empty() || files.len() > 512 {
        return None;
    }
    let mut actual = HashSet::new();
    for entry in fs::read_dir(&root).ok()? {
        let entry = entry.ok()?;
        let name = entry.file_name().to_str()?.to_owned();
        if name == "engine-meta.json" {
            continue;
        }
        let m = fs::symlink_metadata(entry.path()).ok()?;
        if !m.is_file()
            || m.file_type().is_symlink()
            || m.len() > crate::runtime_install::MAX_UNPACKED
        {
            return None;
        }
        let path = entry.path().canonicalize().ok()?;
        if path.parent() != Some(root.as_path()) {
            return None;
        }
        let expected = files.get(&name)?.as_str()?;
        if expected.len() != 64 || crate::runtime_install::sha256(&path).ok()?.as_str() != expected
        {
            return None;
        }
        actual.insert(name);
    }
    if actual.len() != files.len() {
        return None;
    }
    names().iter().find_map(|name| {
        actual
            .contains(*name)
            .then(|| (root.join(name), backend.to_owned()))
    })
}
pub(crate) fn discover(app: &tauri::AppHandle) -> Option<(PathBuf, &'static str)> {
    if let Ok(root) = crate::storage::root(app) {
        if let Some((p, _)) = trusted_in(&root.join("sd")) {
            return Some((p, "cosmocode"));
        }
    }
    if let Ok(root) = app.path().resource_dir() {
        if let Some((p, _)) = trusted_in(&root.join("sd")) {
            return Some((p, "bundled"));
        }
    }
    None
}
// Only call after hash validation, never use --help as trust verification of an arbitrary binary.
pub(crate) async fn probe(path: &Path) -> bool {
    let mut cmd = Command::new(path);
    cmd.arg("--help")
        .current_dir(path.parent().unwrap_or(Path::new(".")))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let Ok(mut child) = cmd.spawn() else {
        return false;
    };
    let Some(stdout) = child.stdout.take() else {
        return false;
    };
    let Some(stderr) = child.stderr.take() else {
        return false;
    };
    let result = tokio::time::timeout(Duration::from_secs(8), async {
        let mut a = Vec::new();
        let mut b = Vec::new();
        let mut stdout = stdout.take(65537);
        let mut stderr = stderr.take(65537);
        tokio::try_join!(stdout.read_to_end(&mut a), stderr.read_to_end(&mut b)).ok()?;
        if a.len() > 65536 || b.len() > 65536 {
            return None;
        }
        let status = child.wait().await.ok()?;
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&a),
            String::from_utf8_lossy(&b)
        );
        Some(status.success() && text.contains("--steps") && text.contains("--diffusion-model"))
    })
    .await;
    matches!(result, Ok(Some(true)))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn backend_requires_real_cuda_probe() {
        assert_eq!(
            backend(
                None,
                &json!({"gpus":[{"name":"NVIDIA RTX","source":"Windows"}]})
            ),
            "vulkan"
        );
        assert_eq!(
            backend(
                None,
                &json!({"gpus":[{"name":"NVIDIA RTX","source":"NVIDIA","totalGB":8}]})
            ),
            "cuda"
        );
        assert_eq!(backend(None, &json!({"gpus":[]})), "cpu");
    }
    #[test]
    fn pins_are_complete() {
        for b in ["cpu", "vulkan", "cuda"] {
            for a in assets(b) {
                assert_eq!(a.sha256.len(), 64);
                assert!(a.sha256.chars().all(|c| c.is_ascii_hexdigit()));
                assert!(asset_url(a).contains(TAG));
                assert!(!asset_url(a).contains("latest"));
            }
        }
    }
    #[test]
    fn trusted_files_reject_missing_receipt_changed_and_extra_files() {
        let t = crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmocode-trust-")
            .unwrap();
        let dir = t.path();
        fs::write(dir.join(names()[0]), b"synthetic-not-executable").unwrap();
        assert!(trusted_in(dir).is_none());
        write_receipt(dir, "cpu").unwrap();
        assert!(trusted_in(dir).is_some());
        fs::write(dir.join("injected.dll"), b"x").unwrap();
        assert!(trusted_in(dir).is_none());
        fs::remove_file(dir.join("injected.dll")).unwrap();
        fs::write(dir.join(names()[0]), b"tampered").unwrap();
        assert!(trusted_in(dir).is_none());
    }
}
