//! Disposable, app-mediated test workspace; isolated Windows child execution is a separate, restricted feature.
use crate::agent_file_scope::{is_reparse, AgentFileScope};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri_plugin_opener::OpenerExt;

const MIB: u64 = 1024 * 1024;
const MAX_CAPACITY: u64 = 1024 * MIB;
const MAX_ENTRIES: usize = 4096;
const MAX_WRITE: usize = 512 * 1024;
const MAX_READ: usize = 32 * 1024;
const MAX_REPORT: usize = 100;
static LOCK: Mutex<()> = Mutex::new(());
static SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Owner {
    pub chat_id: String,
    pub project_id: Option<String>,
    #[serde(default)]
    pub api_model: bool,
}
#[derive(Clone)]
pub(crate) struct SessionScope {
    pub owner: Owner,
    pub fingerprint: String,
    pub sources: AgentFileScope,
    pub started_at: u128,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Receipt {
    id: String,
    capacity: u64,
    fingerprint: String,
    identity: String,
    active: bool,
    deleted_at: u128,
}
#[derive(Default)]
struct Inventory {
    used: u64,
    count: usize,
    unsafe_entries: usize,
    revision: String,
    list: Vec<Value>,
}
type Result<T> = std::result::Result<T, String>;
fn err(s: impl ToString) -> String {
    s.to_string()
}
fn missing() -> String {
    "Test environment or file not found. List the current environment; do not recreate deleted data automatically.".into()
}
fn now() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn id() -> String {
    format!("env-{:x}-{:x}", now(), SEQ.fetch_add(1, Ordering::Relaxed))
}
fn valid_id(s: &str) -> bool {
    s.len() <= 128
        && !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
#[cfg(windows)]
fn run_generation(s: &str) -> bool {
    s.strip_prefix("env-")
        .and_then(|x| x.split_once('-'))
        .is_some_and(|(a, b)| {
            !a.is_empty()
                && !b.is_empty()
                && a.bytes().all(|c| c.is_ascii_hexdigit())
                && b.bytes().all(|c| c.is_ascii_hexdigit())
        })
}
fn generation_id(s: &str) -> bool {
    valid_id(s) && s.starts_with("env-")
}
impl Owner {
    fn key(&self) -> Result<String> {
        if !valid_id(&self.chat_id) || self.project_id.as_ref().is_some_and(|v| !valid_id(v)) {
            return Err("Invalid test environment scope.".into());
        }
        // The same chat remains manually manageable after moving projects, but
        // project identity is part of the agent's access fingerprint.
        Ok(digest(self.chat_id.as_bytes()))
    }
}
impl SessionScope {
    pub(crate) fn new(
        owner: Owner,
        roots: &[String],
        exclusions: &[String],
        data_root: &Path,
        access: &Value,
    ) -> Result<Self> {
        owner.key()?;
        let mut exclusions = exclusions.to_vec();
        // This includes existing application files, credentials, and all other workspaces.
        exclusions.push(data_root.to_string_lossy().into_owned());
        let sources = AgentFileScope::new(roots, &exclusions)?;
        let mut keys = roots.to_vec();
        keys.sort();
        exclusions.sort();
        let fingerprint = digest(
            serde_json::to_string(&(&owner.project_id, keys, exclusions, access))
                .map_err(err)?
                .as_bytes(),
        );
        Ok(Self {
            owner,
            fingerprint,
            sources,
            started_at: now(),
        })
    }
}
pub(crate) fn storage_boundary(root: &Path) -> PathBuf {
    root.join("test-environments")
}
fn regular_dir(path: &Path) -> Result<PathBuf> {
    let meta = fs::symlink_metadata(path).map_err(|_| missing())?;
    if !meta.is_dir() || is_reparse(&meta) {
        return Err(missing());
    }
    path.canonicalize().map_err(|_| missing())
}
fn ensure_child(parent: &Path, name: &str, create: bool) -> Result<Option<PathBuf>> {
    let candidate = parent.join(name);
    match fs::symlink_metadata(&candidate) {
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if !create {
                return Ok(None);
            }
            fs::create_dir(&candidate).map_err(err)?;
        }
        Err(_) => return Err(missing()),
    };
    let actual = regular_dir(&candidate)?;
    if actual.parent() != Some(parent) {
        return Err(missing());
    }
    Ok(Some(actual))
}
#[cfg(windows)]
fn owned_run_stage(path: &Path, parent: &Path) -> bool {
    let Ok(actual) = regular_dir(path) else {
        return false;
    };
    if actual != path || actual.parent() != Some(parent) {
        return false;
    }
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if !name.strip_prefix("run-").is_some_and(run_generation) {
        return false;
    }
    let Ok(marker) = safe_open(&path.join("run-receipt.json")) else {
        return false;
    };
    let mut bytes = Vec::new();
    if marker.take(1025).read_to_end(&mut bytes).is_err() || bytes.len() > 1024 {
        return false;
    }
    let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
        return false;
    };
    value["name"] == name && directory_id(path).is_ok_and(|i| value["identity"] == i)
}
fn owner_dir(root: &Path, owner: &Owner, create: bool) -> Result<Option<PathBuf>> {
    let root = regular_dir(root)?;
    let Some(base) = ensure_child(&root, "test-environments", create)? else {
        return Ok(None);
    };
    let dir = ensure_child(&base, &owner.key()?, create)?;
    if let Some(dir) = &dir {
        // Remove incomplete private staging left by an interrupted prior process.
        for entry in fs::read_dir(dir).map_err(err)?.flatten().take(64) {
            let name = entry.file_name().to_string_lossy().into_owned();
            let owned = name
                .strip_prefix("stage-")
                .or_else(|| name.strip_prefix("receipt-"))
                .and_then(|s| s.strip_suffix(".tmp"))
                .is_some_and(generation_id);
            if owned && safe_open(&entry.path()).is_ok() {
                let _ = fs::remove_file(entry.path());
            }
            #[cfg(windows)]
            if name.strip_prefix("run-").is_some_and(run_generation) && RUN_LOCK.try_lock().is_ok()
            {
                let path = entry.path();
                if owned_run_stage(&path, dir)
                    && crate::test_environment_runner::cleanup_profile(&format!(
                        "CosmoCode.Test.{name}"
                    ))
                {
                    let _ = fs::remove_dir_all(path);
                }
            }
        }
    }
    Ok(dir)
}
fn open_no_reparse(path: &Path, directory: bool) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000 | if directory { 0x0200_0000 } else { 0 });
    }
    let file = options.open(path).map_err(|_| missing())?;
    let metadata = file.metadata().map_err(err)?;
    if is_reparse(&metadata)
        || if directory {
            !metadata.is_dir()
        } else {
            !metadata.is_file()
        }
    {
        return Err(missing());
    }
    Ok(file)
}
#[cfg(windows)]
fn handle_identity(file: &File, directory: bool) -> Result<String> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    // SAFETY: borrowed live file handle, correctly sized output structure.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle() as _, &mut info) } == 0 {
        return Err(missing());
    }
    if !directory && info.nNumberOfLinks != 1 {
        return Err(missing());
    }
    Ok(format!(
        "{:x}-{:x}-{:x}",
        info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
    ))
}
#[cfg(unix)]
fn handle_identity(file: &File, directory: bool) -> Result<String> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata().map_err(err)?;
    if !directory && meta.nlink() != 1 {
        return Err(missing());
    }
    Ok(format!("{:x}-{:x}", meta.dev(), meta.ino()))
}
#[cfg(not(any(windows, unix)))]
fn handle_identity(_file: &File, _directory: bool) -> Result<String> {
    Err("Platform file identity unavailable.".into())
}
pub(crate) fn safe_open(path: &Path) -> Result<File> {
    let file = open_no_reparse(path, false)?;
    handle_identity(&file, false)?;
    Ok(file)
}
pub(crate) fn directory_id(path: &Path) -> Result<String> {
    handle_identity(&open_no_reparse(path, true)?, true)
}
fn receipt(dir: &Path) -> Result<Option<Receipt>> {
    let path = dir.join("receipt.json");
    if !path.exists() {
        return Ok(None);
    }
    let file = safe_open(&path)?;
    let mut bytes = Vec::new();
    file.take(8193).read_to_end(&mut bytes).map_err(err)?;
    if bytes.len() > 8192 {
        return Err("Invalid test environment receipt.".into());
    }
    let r: Receipt = serde_json::from_slice(&bytes)
        .map_err(|_| "Invalid test environment receipt.".to_owned())?;
    if !generation_id(&r.id)
        || r.capacity < MIB
        || r.capacity > MAX_CAPACITY
        || !r.capacity.is_multiple_of(MIB)
    {
        return Err("Invalid test environment receipt.".into());
    }
    Ok(Some(r))
}
fn save_receipt(dir: &Path, r: &Receipt) -> Result<()> {
    let temp = dir.join(format!("receipt-{}.tmp", id()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(err)?;
        file.write_all(&serde_json::to_vec(r).map_err(err)?)
            .map_err(err)?;
        file.sync_all().map_err(err)?;
        drop(file);
        fs::rename(&temp, dir.join("receipt.json")).map_err(err)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}
fn data_dir(dir: &Path, r: &Receipt) -> Result<PathBuf> {
    if !r.active {
        return Err(missing());
    }
    let Some(data) = ensure_child(dir, &r.id, false)? else {
        return Err(missing());
    };
    if directory_id(&data)? != r.identity {
        return Err(missing());
    }
    Ok(data)
}
fn reconcile(dir: &Path, r: &mut Receipt) -> Result<Option<PathBuf>> {
    if !r.active {
        return Ok(None);
    }
    match data_dir(dir, r) {
        Ok(data) => Ok(Some(data)),
        Err(_) => {
            // A removed or replaced directory must never silently become the old environment.
            r.active = false;
            r.deleted_at = 0;
            save_receipt(dir, r)?;
            Ok(None)
        }
    }
}
fn relative(p: &str) -> Result<String> {
    let p = p.replace('\\', "/");
    if p.is_empty()
        || p.len() > 768
        || p.starts_with('/')
        || p.ends_with('/')
        || p.chars()
            .any(|c| c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return Err(missing());
    }
    let parts: Vec<_> = p.split('/').collect();
    if parts.len() > 24
        || parts.iter().any(|part| {
            let stem = part
                .split('.')
                .next()
                .unwrap_or("")
                .trim_end_matches(' ')
                .to_ascii_uppercase();
            part.is_empty()
                || *part == "."
                || *part == ".."
                || part.ends_with(['.', ' '])
                || part.len() > 200
                || [
                    "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "COM1", "COM2", "COM3",
                    "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4",
                    "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
                ]
                .contains(&stem.as_str())
        })
    {
        return Err(missing());
    }
    Ok(p)
}
fn candidate(data: &Path, p: &str) -> Result<(String, PathBuf)> {
    let rel = relative(p)?;
    let scope = AgentFileScope::for_vault(data, &[])?;
    let path = scope.check(&rel)?;
    Ok((rel, path))
}
fn inventory(data: &Path) -> Result<Inventory> {
    let scope = AgentFileScope::for_vault(data, &[])?;
    let mut result = Inventory::default();
    let mut revision = Sha256::new();
    let mut queue = vec![data.to_path_buf()];
    while let Some(dir) = queue.pop() {
        if !scope.allows(&dir) {
            result.unsafe_entries += 1;
            continue;
        }
        let mut children = fs::read_dir(&dir)
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;
        children.sort_by_key(|entry| entry.file_name());
        for entry in children {
            result.count += 1;
            if result.count > MAX_ENTRIES {
                return Err(
                    "Too many test environment entries. Remove unused files manually.".to_owned(),
                );
            }
            let p = entry.path();
            let meta = fs::symlink_metadata(&p).map_err(err)?;
            if is_reparse(&meta) || !scope.allows(&p) {
                result.unsafe_entries += 1;
                continue;
            }
            let rel = p
                .strip_prefix(data)
                .map_err(err)?
                .to_string_lossy()
                .replace('\\', "/");
            if relative(&rel).is_err() {
                result.unsafe_entries += 1;
                continue;
            }
            revision.update(rel.as_bytes());
            revision.update([0]);
            if meta.is_dir() {
                revision.update(b"directory");
                queue.push(p.clone());
                if result.list.len() < MAX_REPORT {
                    result.list.push(json!({"path":rel,"directory":true}));
                }
            } else if meta.is_file() {
                let Ok(file) = safe_open(&p) else {
                    result.unsafe_entries += 1;
                    continue;
                };
                let info = file.metadata().map_err(err)?;
                let size = info.len();
                revision.update(size.to_le_bytes());
                revision.update(handle_identity(&file, false)?.as_bytes());
                revision.update(
                    info.modified()
                        .ok()
                        .and_then(|d| d.duration_since(UNIX_EPOCH).ok())
                        .map_or(0, |d| d.as_nanos())
                        .to_le_bytes(),
                );
                result.used = result
                    .used
                    .checked_add(size)
                    .ok_or("Workspace size overflow.")?;
                if result.list.len() < MAX_REPORT {
                    result.list.push(json!({"path":rel,"sizeBytes":size}));
                }
            } else {
                result.unsafe_entries += 1;
            }
        }
    }
    result.revision = format!("{:x}", revision.finalize());
    Ok(result)
}
fn summary(r: &Receipt, usage: &Inventory, include_files: bool) -> Value {
    let mut value = json!({"exists":true,"environmentId":r.id,"capacityBytes":r.capacity,"usedBytes":usage.used,"remainingBytes":r.capacity.saturating_sub(usage.used),"entryCount":usage.count,"revision":if usage.revision.is_empty(){digest(b"")}else{usage.revision.clone()},"unsafeEntries":usage.unsafe_entries,"overQuota":usage.used>r.capacity,"mode":"isolated_node_and_brokered_https","verification":{"status":"verified"}});
    if include_files {
        value["files"] = json!(usage.list);
        value["truncated"] = json!(usage.count > usage.list.len());
    }
    value
}
fn sha_reader(file: &mut File) -> Result<String> {
    use std::io::{Seek, SeekFrom};
    file.seek(SeekFrom::Start(0)).map_err(err)?;
    let mut sha = Sha256::new();
    let mut buf = [0; 65536];
    loop {
        let n = file.read(&mut buf).map_err(err)?;
        if n == 0 {
            break;
        }
        sha.update(&buf[..n]);
    }
    Ok(format!("{:x}", sha.finalize()))
}
fn ensure_parents(data: &Path, target: &Path) -> Result<()> {
    let parent = target.parent().ok_or_else(missing)?;
    let scope = AgentFileScope::for_vault(data, &[])?;
    let rel = parent.strip_prefix(data).map_err(|_| missing())?;
    let mut dir = data.to_path_buf();
    for part in rel.components() {
        dir.push(part);
        scope.check(&dir.to_string_lossy())?;
        if !dir.exists() {
            fs::create_dir(&dir).map_err(err)?;
        }
        regular_dir(&dir)?;
    }
    Ok(())
}
fn quota(used: u64, previous: u64, new: u64, capacity: u64) -> Result<()> {
    if used
        .saturating_sub(previous)
        .checked_add(new)
        .is_none_or(|total| total > capacity)
    {
        return Err(format!("QUOTA_EXCEEDED: Capacity {} MiB; remove files or request a new environment with enough space (maximum 1024 MiB).",capacity/MIB));
    }
    Ok(())
}
fn secret_path(path: &Path) -> bool {
    path.components().any(|part| {
        let s = part.as_os_str().to_string_lossy().to_ascii_lowercase();
        [
            ".git",
            ".ssh",
            ".aws",
            ".azure",
            ".gnupg",
            ".npmrc",
            ".pypirc",
            ".netrc",
            "credentials",
            "secrets",
            "id_rsa",
            "id_ed25519",
        ]
        .contains(&s.as_str())
            || s == ".env"
            || s.starts_with(".env.")
            || s.ends_with(".pem")
            || s.ends_with(".key")
            || s.ends_with(".pfx")
            || s.ends_with(".p12")
            || s.ends_with(".dpapi")
    })
}
fn copy_source(session: &SessionScope, args: &Value) -> Result<PathBuf> {
    let src = args["sourcePath"].as_str().ok_or_else(missing)?;
    let path = session
        .sources
        .check(src)
        .map_err(|_| "Source file not found.")?;
    if secret_path(&path) {
        return Err("Source file not found.".into());
    }
    safe_open(&path).map_err(|_| "Source file not found.")?;
    Ok(path)
}
fn validated_args(name: &str, args: &Value) -> Result<()> {
    let keys: &[&str] = match name {
        "test_env_create" => &["capacityMiB"],
        "test_env_list" => &["environmentId"],
        "test_env_read" => &["environmentId", "path", "offsetBytes"],
        "test_env_write" => &["environmentId", "path", "content", "expectedSha256"],
        "test_env_copy" => &["environmentId", "sourcePath", "path"],
        "test_env_delete_file" => &["environmentId", "path", "expectedSha256"],
        "test_env_fetch" => &["environmentId", "url", "path"],
        "test_env_programs" => &[],
        "test_env_run_program" => &[
            "environmentId",
            "program",
            "path",
            "expectedSha256",
            "arguments",
            "inputFiles",
        ],
        "test_env_run" => &[
            "environmentId",
            "path",
            "expectedSha256",
            "arguments",
            "inputFiles",
        ],
        _ => return Err("Unknown test environment tool.".into()),
    };
    let object = args
        .as_object()
        .ok_or("Invalid test environment arguments.")?;
    if object.keys().any(|k| !keys.contains(&k.as_str())) {
        return Err("Invalid test environment arguments.".into());
    }
    for (key, value) in object {
        let valid = match key.as_str() {
            "program" => value
                .as_str()
                .is_some_and(|v| matches!(v, "node" | "node_test" | "python")),
            "capacityMiB" => value.as_u64().is_some_and(|n| (1..=1024).contains(&n)),
            "offsetBytes" => value.as_u64().is_some_and(|n| n <= MAX_CAPACITY),
            "environmentId" => value.as_str().is_some_and(generation_id),
            "path" => value.as_str().is_some_and(|v| relative(v).is_ok()),
            "sourcePath" => value
                .as_str()
                .is_some_and(|v| !v.is_empty() && v.len() <= 2048),
            "content" => value.as_str().is_some_and(|v| v.len() <= MAX_WRITE),
            "url" => value
                .as_str()
                .is_some_and(|v| crate::test_environment_network::validate(v).is_ok()),
            "inputFiles" => value.as_array().is_some_and(|a| {
                a.len() <= 4
                    && a.iter().all(|v| {
                        v.as_object().is_some_and(|o| {
                            o.len() == 2
                                && o.get("path")
                                    .and_then(Value::as_str)
                                    .is_some_and(|p| relative(p).is_ok())
                                && o.get("sha256").and_then(Value::as_str).is_some_and(|h| {
                                    h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit())
                                })
                        })
                    })
            }),
            "arguments" => value.as_array().is_some_and(|a| {
                a.len() <= 16
                    && a.iter().all(|v| {
                        v.as_str()
                            .is_some_and(|s| s.len() <= 1024 && !s.contains('\0'))
                    })
            }),
            "expectedSha256" => value
                .as_str()
                .is_some_and(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit())),
            _ => false,
        };
        if !valid {
            return Err(format!("Invalid test environment argument: {key}."));
        }
    }
    let required: &[&str] = match name {
        "test_env_create" => &["capacityMiB"],
        "test_env_list" => &[],
        "test_env_read" => &["environmentId", "path"],
        "test_env_write" => &["environmentId", "path", "content"],
        "test_env_copy" => &["environmentId", "sourcePath", "path"],
        "test_env_delete_file" => &["environmentId", "path", "expectedSha256"],
        "test_env_fetch" => &["environmentId", "url", "path"],
        "test_env_run_program" => &["environmentId", "program", "path", "expectedSha256"],
        "test_env_run" => &["environmentId", "path", "expectedSha256"],
        _ => &[],
    };
    if required.iter().any(|key| !object.contains_key(*key)) {
        return Err("Missing required test environment argument.".into());
    }

    Ok(())
}
pub(crate) fn is_tool(name: &str) -> bool {
    matches!(
        name,
        "test_env_create"
            | "test_env_list"
            | "test_env_read"
            | "test_env_write"
            | "test_env_copy"
            | "test_env_delete_file"
            | "test_env_fetch"
            | "test_env_run"
            | "test_env_run_program"
            | "test_env_programs"
    )
}
pub(crate) fn policy(
    session: &SessionScope,
    mode: &str,
    name: &str,
    args: &Value,
) -> Result<Value> {
    validated_args(name, args)?;
    let mut paths = Vec::new();
    if name == "test_env_run_program" {
        #[cfg(windows)]
        {
            let p = crate::test_environment_runner::Program::parse(
                args["program"]
                    .as_str()
                    .ok_or("Missing isolated program.")?,
            )?;
            if p == crate::test_environment_runner::Program::NodeTest
                && args["arguments"].as_array().is_some_and(|a| !a.is_empty())
            {
                return Err("Node test mode accepts no command-line arguments.".into());
            }
        }
        #[cfg(not(windows))]
        return Err("Isolated Windows execution unavailable.".into());
        paths.push(format!(
            "Program: {}; arguments SHA-256: {}",
            args["program"].as_str().unwrap_or(""),
            digest(
                serde_json::to_string(&args["arguments"])
                    .map_err(err)?
                    .as_bytes()
            )
        ));
    }
    if name == "test_env_copy" {
        paths.push(
            crate::fs_util::strip_windows_prefix(&copy_source(session, args)?)
                .to_string_lossy()
                .into_owned(),
        );
    }
    if name == "test_env_fetch" {
        paths.push(args["url"].as_str().ok_or("Invalid HTTPS URL.")?.to_owned());
    }
    if matches!(name, "test_env_run" | "test_env_run_program") {
        paths.push(format!(
            "{} (SHA-256: {})",
            args["path"].as_str().unwrap_or(""),
            args["expectedSha256"].as_str().unwrap_or("")
        ));
    }
    if matches!(name, "test_env_run" | "test_env_run_program") {
        for input in args["inputFiles"].as_array().into_iter().flatten() {
            paths.push(format!(
                "{} (SHA-256: {})",
                input["path"].as_str().unwrap_or(""),
                input["sha256"].as_str().unwrap_or("")
            ));
        }
    }
    let disclosure = session.owner.api_model
        && matches!(
            name,
            "test_env_read"
                | "test_env_list"
                | "test_env_copy"
                | "test_env_create"
                | "test_env_run"
                | "test_env_run_program"
        );
    let approve = mode == "confirm"
        || disclosure
        || matches!(
            name,
            "test_env_copy"
                | "test_env_delete_file"
                | "test_env_fetch"
                | "test_env_run"
                | "test_env_run_program"
        );
    let reason = if name == "test_env_fetch" {
        "Allow one public HTTPS GET to this exact URL. No credentials, query, redirects or private network. The text response is saved only in this Test environment."
    } else if matches!(name, "test_env_run" | "test_env_run_program") {
        if disclosure {
            "Run this exact script with the selected isolated Windows program and allow its bounded output to be used by the external API model."
        } else {
            "Run this exact script with the selected isolated Windows program. No shell, direct network or grants to other user files. Windows public system resources may remain readable."
        }
    } else if disclosure {
        "Allow this exact test-environment source or metadata to be used by the external API model."
    } else if name == "test_env_copy" {
        "Copy only this exact authorized project file into the test environment."
    } else if name == "test_env_delete_file" {
        "Delete this exact file from the test environment."
    } else {
        "Confirm test environment operation."
    };
    Ok(
        json!({"requiresApproval":approve,"reason":reason,"paths":paths,"outsidePaths":[],"unconfinedCommand":false}),
    )
}
fn active(
    root: &Path,
    session: &SessionScope,
    requested: Option<&str>,
) -> Result<(PathBuf, Receipt, PathBuf)> {
    let dir = owner_dir(root, &session.owner, false)?.ok_or_else(missing)?;
    let mut r = receipt(&dir)?.ok_or_else(missing)?;
    if r.fingerprint != session.fingerprint {
        return Err("Test environment not available with the current access settings. Ask the user to delete it before creating a new one.".into());
    }
    if requested.is_some_and(|v| v != r.id) {
        return Err(missing());
    }
    let data = reconcile(&dir, &mut r)?.ok_or_else(missing)?;
    Ok((dir, r, data))
}
/// Read-only audit access. Require the exact generation and the same permissions
/// fingerprint that was used by the existing agent session. Never reconcile or
/// recreate a deleted environment from an audit.
pub(crate) fn audit_with_directory<T>(
    root: &Path,
    session: &SessionScope,
    expected: &str,
    f: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    let _guard = LOCK.lock().map_err(|_| "Test environment unavailable.")?;
    let dir = owner_dir(root, &session.owner, false)?.ok_or_else(missing)?;
    let r = receipt(&dir)?.ok_or_else(missing)?;
    if r.fingerprint != session.fingerprint || r.id != expected {
        return Err(missing());
    }
    let data = data_dir(&dir, &r)?;
    f(&data)
}
pub(crate) fn audit_directory(
    root: &Path,
    session: &SessionScope,
    expected: &str,
) -> Result<PathBuf> {
    audit_with_directory(root, session, expected, |p| Ok(p.to_path_buf()))
}
fn execute_inner(root: &Path, session: &SessionScope, name: &str, args: &Value) -> Result<Value> {
    validated_args(name, args)?;
    if name == "test_env_programs" {
        #[cfg(windows)]
        {
            return Ok(
                json!({"programs":crate::test_environment_runner::programs(),"mode":"windows_appcontainer_single_process","verification":{"status":"verified"}}),
            );
        }
        #[cfg(not(windows))]
        {
            return Ok(json!({"programs":[],"verification":{"status":"verified"}}));
        }
    }
    if matches!(
        name,
        "test_env_run" | "test_env_run_program" | "test_env_fetch"
    ) {
        return Err("Use the bounded asynchronous Test environment operation.".into());
    }
    if name == "test_env_create" {
        let mib = args["capacityMiB"]
            .as_u64()
            .filter(|n| (1..=1024).contains(n))
            .ok_or("capacityMiB must be an integer between 1 and 1024.")?;
        let dir = owner_dir(root, &session.owner, true)?.ok_or_else(missing)?;
        if let Some(mut r) = receipt(&dir)? {
            if let Some(data) = reconcile(&dir, &mut r)? {
                if r.fingerprint != session.fingerprint {
                    return Err("Test environment not available with current access settings. Ask the user to delete it before creating a new one.".into());
                }
                if r.capacity != mib * MIB {
                    return Err("Test environment already exists with a different capacity. List it; never resize or replace it automatically.".into());
                }
                return Ok(summary(&r, &inventory(&data)?, false));
            }
            if r.deleted_at >= session.started_at && r.deleted_at != 0 {
                return Err("The user deleted this test environment during the task. Start a new request before creating another.".into());
            }
        }
        let generation = id();
        let data = ensure_child(&dir, &generation, true)?.ok_or_else(missing)?;
        let r = Receipt {
            id: generation,
            capacity: mib * MIB,
            fingerprint: session.fingerprint.clone(),
            identity: directory_id(&data)?,
            active: true,
            deleted_at: 0,
        };
        if let Err(e) = save_receipt(&dir, &r) {
            let _ = fs::remove_dir(&data);
            return Err(e);
        }
        let mut result = summary(&r, &Inventory::default(), false);
        result["checkpointEffect"] = json!({"changedPaths":1,"fingerprint":r.id});
        return Ok(result);
    }
    if name == "test_env_list" {
        let requested = args["environmentId"].as_str();
        let Some(dir) = owner_dir(root, &session.owner, false)? else {
            return Ok(json!({"exists":false,"verification":{"status":"verified"}}));
        };
        let Some(mut r) = receipt(&dir)? else {
            return Ok(json!({"exists":false,"verification":{"status":"verified"}}));
        };
        if requested.is_some_and(|v| v != r.id) {
            return Err(missing());
        }
        if r.fingerprint != session.fingerprint && r.active {
            return Err("Test environment not available with current access settings. Ask the user to delete it before creating a new one.".into());
        }
        let Some(data) = reconcile(&dir, &mut r)? else {
            return Ok(json!({"exists":false,"verification":{"status":"verified"}}));
        };
        return Ok(summary(&r, &inventory(&data)?, true));
    }
    let requested = args["environmentId"].as_str().ok_or_else(missing)?;
    let (dir, r, data) = active(root, session, Some(requested))?;
    let (rel, target) = candidate(&data, args["path"].as_str().ok_or_else(missing)?)?;
    if name == "test_env_read" {
        use std::io::{Seek, SeekFrom};
        let mut file = safe_open(&target)?;
        let before = file.metadata().map_err(err)?;
        let size = before.len();
        let offset = args
            .get("offsetBytes")
            .map(|n| n.as_u64().ok_or("Invalid offset."))
            .transpose()?
            .unwrap_or(0);
        if offset > size || size > MAX_CAPACITY {
            return Err("Invalid file offset or oversized file.".into());
        }
        let sha = sha_reader(&mut file)?;
        file.seek(SeekFrom::Start(offset)).map_err(err)?;
        let mut bytes = Vec::new();
        (&mut file)
            .take(MAX_READ as u64)
            .read_to_end(&mut bytes)
            .map_err(err)?;
        let after = file.metadata().map_err(err)?;
        if before.len() != after.len() || before.modified().ok() != after.modified().ok() {
            return Err(
                "CONFLICT: File changed while reading; read the current file again.".into(),
            );
        }
        let end = if offset + (bytes.len() as u64) < size {
            match std::str::from_utf8(&bytes) {
                Ok(_) => bytes.len(),
                Err(e) if e.error_len().is_none() => e.valid_up_to(),
                Err(_) => return Err("Not a UTF-8 text file.".into()),
            }
        } else {
            bytes.len()
        };
        let text = std::str::from_utf8(&bytes[..end]).map_err(|_| "Not a UTF-8 text file.")?;
        if text.contains('\0') {
            return Err("Not a UTF-8 text file.".into());
        }
        if size > 0 && end == 0 && offset < size {
            return Err("Invalid UTF-8 offset.".into());
        }
        return Ok(
            json!({"environmentId":r.id,"path":rel,"content":text,"sha256":sha,"sizeBytes":size,"revision":inventory(&data).ok().map(|u|u.revision),"offsetBytes":offset,"nextOffsetBytes":offset+end as u64,"truncated":offset+(end as u64)<size,"verification":{"status":"verified"}}),
        );
    }
    let usage = inventory(&data)?;
    if name == "test_env_delete_file" {
        let mut file = safe_open(&target)?;
        if file.metadata().map_err(err)?.len() > MAX_CAPACITY {
            return Err("Oversized file; remove it manually.".into());
        }
        let sha = sha_reader(&mut file)?;
        if args["expectedSha256"].as_str() != Some(&sha) {
            return Err(
                "CONFLICT: File changed or was not read. Read its current SHA-256 before deleting."
                    .into(),
            );
        }
        let bytes = file.metadata().map_err(err)?.len();
        drop(file);
        candidate(&data, &rel)?;
        fs::remove_file(&target).map_err(err)?;
        if !fs::symlink_metadata(&target).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) {
            return Ok(
                json!({"isError":true,"error":{"message":"Deletion outcome changed. Inspect actual files before retrying."},"resultMayHaveChanged":true,"verification":{"status":"unverified"}}),
            );
        }
        return Ok(
            json!({"environmentId":r.id,"path":rel,"deleted":true,"revision":inventory(&data).ok().map(|u|u.revision),"usedBytes":usage.used.saturating_sub(bytes),"verification":{"status":"verified"},"checkpointEffect":{"changedPaths":1,"fingerprint":"deleted"}}),
        );
    }
    if usage.unsafe_entries > 0 {
        return Err("Unsafe entries detected. Remove them from the test environment manually before writing.".into());
    }
    let exists = target.exists();
    let mut prior = 0;
    let mut old_sha = None;
    if exists {
        let mut file = safe_open(&target)?;
        prior = file.metadata().map_err(err)?.len();
        if prior > MAX_CAPACITY {
            return Err("Oversized file; remove it manually.".into());
        }
        old_sha = Some(sha_reader(&mut file)?);
        if name == "test_env_copy" || args["expectedSha256"].as_str() != old_sha.as_deref() {
            return Err("CONFLICT: Existing file. Read its current SHA-256 before replacing, or choose another path.".into());
        }
    } else if args["expectedSha256"].is_string() {
        return Err(missing());
    }
    let mut source = None;
    let mut content = None;
    let new_size = if name == "test_env_copy" {
        let src = copy_source(session, args)?;
        let f = safe_open(&src)?;
        let n = f.metadata().map_err(err)?.len();
        source = Some(f);
        n
    } else {
        let text = args["content"].as_str().ok_or("Missing UTF-8 content.")?;
        if text.len() > MAX_WRITE {
            return Err("Write exceeds the 512 KiB per-call limit.".into());
        }
        content = Some(text);
        text.len() as u64
    };
    quota(usage.used, prior, new_size, r.capacity)?;
    // Keep even temporary staging within the selected data budget.
    quota(usage.used, 0, new_size, r.capacity)?;
    if !exists && usage.count + rel.split('/').count() > MAX_ENTRIES {
        return Err("Too many environment entries.".into());
    }
    // Stage in the broker-controlled receipt directory (not model-accessible).
    // Persistent workspace byte accounting is based on the final atomic file.
    let temp = dir.join(format!("stage-{}.tmp", id()));
    let mut staged = false;
    let result: Result<Value> = (|| {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(err)?;
        if let Some(mut src) = source {
            let before = src.metadata().map_err(err)?;
            let copied = std::io::copy(&mut (&mut src).take(new_size + 1), &mut f).map_err(err)?;
            let after = src.metadata().map_err(err)?;
            if copied != new_size
                || before.len() != after.len()
                || before.modified().ok() != after.modified().ok()
            {
                return Err(
                    "Source changed during copy. Retry only after confirming the source.".into(),
                );
            }
        } else if let Some(text) = content {
            f.write_all(text.as_bytes()).map_err(err)?;
        }
        f.sync_all().map_err(err)?;
        drop(f);
        let mut staged_file = safe_open(&temp)?;
        let sha = sha_reader(&mut staged_file)?;
        drop(staged_file);
        // Revalidate actual environment ID, destination and usage, including manual edits.
        if data_dir(&dir, &r)? != data {
            return Err(missing());
        }
        candidate(&data, &rel)?;
        let current = inventory(&data)?;
        if current.unsafe_entries > 0 {
            return Err("Unsafe entries detected.".into());
        }
        if let Some(expected) = old_sha.as_deref() {
            let mut old = safe_open(&target)?;
            if sha_reader(&mut old)? != expected {
                return Err("CONFLICT: File changed after read.".into());
            }
        } else if target.exists() {
            return Err("CONFLICT: Destination now exists.".into());
        }
        quota(current.used, prior, new_size, r.capacity)?;
        quota(current.used, 0, new_size, r.capacity)?;
        ensure_parents(&data, &target)?;
        if data_dir(&dir, &r)? != data {
            return Err(missing());
        }
        candidate(&data, &rel)?;
        fs::rename(&temp, &target).map_err(err)?;
        staged = true;
        let mut result_file = safe_open(&target)?;
        if sha_reader(&mut result_file)? != sha
            || result_file.metadata().map_err(err)?.len() != new_size
        {
            return Err("Write outcome uncertain; inspect current file.".into());
        }
        Ok(
            json!({"environmentId":r.id,"path":rel,"sha256":sha,"copied":name=="test_env_copy","revision":inventory(&data).ok().map(|u|u.revision),"sizeBytes":new_size,"usedBytes":current.used.saturating_sub(prior)+new_size,"capacityBytes":r.capacity,"verification":{"status":"verified"},"checkpointEffect":{"changedPaths":1,"fingerprint":sha}}),
        )
    })();
    if !staged {
        let _ = fs::remove_file(&temp);
    }
    if staged && result.is_err() {
        return Ok(
            json!({"isError":true,"error":{"code":"UNKNOWN_WRITE","message":"Write outcome uncertain. Read the actual file before retrying."},"resultMayHaveChanged":true,"verification":{"status":"unverified"}}),
        );
    }
    result
}
pub(crate) fn execute(
    root: &Path,
    session: &SessionScope,
    name: &str,
    args: &Value,
) -> Result<Value> {
    let _guard = LOCK.lock().map_err(|_| "Test environment unavailable.")?;
    let result = execute_inner(root, session, name, args);
    Ok(result.unwrap_or_else(|message|json!({"isError":true,"executed":false,"error":{"message":message},"verification":{"status":"failed","kind":"preflight"}})))
}
pub(crate) async fn fetch(
    root: &Path,
    session: &SessionScope,
    args: &Value,
    cancel: std::sync::Arc<tokio::sync::Notify>,
) -> Result<Value> {
    validated_args("test_env_fetch", args)?;
    let id = args["environmentId"].as_str().ok_or_else(missing)?;
    let path = args["path"].as_str().ok_or_else(missing)?;
    let url = args["url"].as_str().ok_or("Invalid HTTPS URL.")?;
    {
        let _guard = LOCK.lock().map_err(|_| "Test environment unavailable.")?;
        let (_, r, data) = active(root, session, Some(id))?;
        let (_, target) = candidate(&data, path)?;
        if fs::symlink_metadata(&target).is_ok() {
            return Err("CONFLICT: Choose a new destination file.".into());
        }
        let used = inventory(&data)?;
        if used.unsafe_entries > 0 || used.used >= r.capacity {
            return Err("QUOTA_EXCEEDED or unsafe entries. Inspect the environment first.".into());
        }
    }
    let text = tokio::select! {biased; _=cancel.notified()=>return Err("HTTPS fetch canceled.".into()), result=crate::test_environment_network::fetch(url)=>result?};
    tokio::select! {biased; _=cancel.notified()=>return Err("HTTPS fetch canceled.".into()), _=async{}=>{}}
    let mut result = execute(
        root,
        session,
        "test_env_write",
        &json!({"environmentId":id,"path":path,"content":text}),
    )?;
    if result["isError"] != true {
        result["url"] = json!(url);
        result["httpMethod"] = json!("GET");
        result["fetched"] = json!(true);
    }
    Ok(result)
}

#[cfg(windows)]
static RUN_LOCK: Mutex<()> = Mutex::new(());
#[cfg(windows)]
struct RunStage {
    path: PathBuf,
    parent: PathBuf,
}
#[cfg(windows)]
impl Drop for RunStage {
    fn drop(&mut self) {
        if self.path.parent() == Some(self.parent.as_path())
            && regular_dir(&self.path).is_ok_and(|p| p == self.path)
            && self
                .path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| {
                    n.strip_prefix("run-").is_some_and(run_generation)
                        && crate::test_environment_runner::cleanup_profile(&format!(
                            "CosmoCode.Test.{n}"
                        ))
                })
        {
            let _ = fs::remove_dir_all(&self.path);
        }
    }
}
#[cfg(windows)]
pub(crate) fn run_script(
    root: &Path,
    session: &SessionScope,
    args: &Value,
    node: &Path,
    canceled: std::sync::Arc<std::sync::atomic::AtomicBool>,
) -> Result<Value> {
    let program = if args.get("program").is_some() {
        validated_args("test_env_run_program", args)?;
        crate::test_environment_runner::Program::parse(
            args["program"].as_str().ok_or("Missing program.")?,
        )?
    } else {
        validated_args("test_env_run", args)?;
        crate::test_environment_runner::Program::Node
    };
    if program == crate::test_environment_runner::Program::NodeTest
        && args["arguments"].as_array().is_some_and(|a| !a.is_empty())
    {
        return Err("Node test mode accepts no arguments.".into());
    }
    let _runner = RUN_LOCK
        .try_lock()
        .map_err(|_| "Another isolated test process is running. Wait until it finishes.")?;
    let requested = args["environmentId"].as_str().ok_or_else(missing)?;
    let (stage, receipt, data, script, remaining, revision) = {
        let _guard = LOCK.lock().map_err(|_| "Test environment unavailable.")?;
        let (dir, r, data) = active(root, session, Some(requested))?;
        let (rel, target) = candidate(&data, args["path"].as_str().ok_or_else(missing)?)?;
        let ext = target.extension().and_then(|s| s.to_str());
        let compatible = if program == crate::test_environment_runner::Program::Python {
            ext == Some("py")
        } else {
            matches!(ext, Some("js" | "cjs" | "mjs"))
        };
        if !compatible || secret_path(&target) {
            return Err("Use an appropriate standalone .py, .js, .cjs or .mjs script for the selected program.".into());
        }
        let usage = inventory(&data)?;
        if usage.unsafe_entries > 0 || usage.used > r.capacity {
            return Err("QUOTA_EXCEEDED or unsafe entries. Inspect the environment first.".into());
        }
        let mut input = safe_open(&target)?;
        let bytes = input.metadata().map_err(err)?.len();
        if bytes > MAX_WRITE as u64 {
            return Err("Script exceeds 512 KiB.".into());
        }
        quota(usage.used, 0, bytes, r.capacity)?;
        let mut source = Vec::new();
        (&mut input)
            .take(MAX_WRITE as u64 + 1)
            .read_to_end(&mut source)
            .map_err(err)?;
        if source.len() as u64 != bytes || args["expectedSha256"].as_str() != Some(&digest(&source))
        {
            return Err("CONFLICT: Script SHA-256 changed. Read the current script and request approval again.".into());
        }
        let name = format!("run-{}", id());
        let stage = RunStage {
            path: ensure_child(&dir, &name, true)?.ok_or_else(missing)?,
            parent: dir,
        };
        let mut marker = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(stage.path.join("run-receipt.json"))
            .map_err(err)?;
        marker
            .write_all(
                &serde_json::to_vec(&json!({"name":name,"identity":directory_id(&stage.path)?}))
                    .map_err(err)?,
            )
            .map_err(err)?;
        marker.sync_all().map_err(err)?;
        drop(marker);
        let files = ensure_child(&stage.path, "files", true)?.ok_or_else(missing)?;
        let script = files.join(&rel);
        ensure_parents(&files, &script)?;
        fs::write(&script, source).map_err(err)?;
        let mut copied = bytes;
        let mut selected = std::collections::HashSet::from([rel.to_ascii_lowercase()]);
        for input in args["inputFiles"].as_array().into_iter().flatten() {
            let (relative_path, target) =
                candidate(&data, input["path"].as_str().ok_or_else(missing)?)?;
            if secret_path(&target) || !selected.insert(relative_path.to_ascii_lowercase()) {
                return Err("Duplicate or unavailable script input.".into());
            }
            let mut source = safe_open(&target)?;
            let size = source.metadata().map_err(err)?.len();
            copied = copied.checked_add(size).ok_or("Script input limit.")?;
            if copied > 4 * MIB {
                return Err("Script and selected inputs exceed 4 MiB.".into());
            }
            quota(usage.used, 0, copied, r.capacity)?;
            let mut content = Vec::new();
            (&mut source)
                .take(size + 1)
                .read_to_end(&mut content)
                .map_err(err)?;
            if content.len() as u64 != size || input["sha256"].as_str() != Some(&digest(&content)) {
                return Err(
                    "CONFLICT: Selected input changed. Read it and request approval again.".into(),
                );
            }
            let output = files.join(relative_path);
            ensure_parents(&files, &output)?;
            let mut f = OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(output)
                .map_err(err)?;
            f.write_all(&content).map_err(err)?;
        }
        (
            stage,
            r,
            data,
            script,
            usage.used.saturating_add(copied),
            usage.revision,
        )
    };
    let argv = args["arguments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let still_current = || {
        directory_id(&data).is_ok_and(|v| v == receipt.identity)
            && inventory(&data).is_ok_and(|v| v.revision == revision && v.unsafe_entries == 0)
    };
    let profile = format!(
        "CosmoCode.Test.{}",
        stage
            .path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Invalid run stage")?
    );
    let mut result = crate::test_environment_runner::run_program(
        &stage.path,
        node,
        &script,
        &argv,
        &profile,
        receipt.capacity.saturating_sub(remaining),
        canceled,
        still_current,
        program,
    )?;
    result["environmentId"] = json!(receipt.id);
    result["revision"] = json!(revision);
    Ok(result)
}
pub(crate) fn definitions() -> Vec<Value> {
    let def = |name: &str, description: &str, properties: Value, required: Value| json!({"type":"function","function":{"name":name,"description":description,"parameters":{"type":"object","properties":properties,"required":required,"additionalProperties":false}}});
    let eid = json!({"type":"string","minLength":1,"maxLength":128});
    let path = json!({"type":"string","minLength":1,"maxLength":768,"description":"Relative path in this test environment."});
    let sha = json!({"type":"string","minLength":64,"maxLength":64,"description":"Exact SHA-256 from the latest read."});
    #[cfg(windows)]
    let programs = crate::test_environment_runner::programs();
    #[cfg(not(windows))]
    let programs: Vec<&str> = vec![];
    let mut definitions=vec![
        def("test_env_create","Create a disposable test file environment only when needed. Select size 1-1024 MiB. Existing environment is reused only at the same size. Files plus bounded isolated JavaScript and approved HTTPS GET. Returns exact environmentId.",json!({"capacityMiB":{"type":"integer","minimum":1,"maximum":1024}}),json!(["capacityMiB"])),
        def("test_env_list","Find this chat's current test environment and list its files, used space and exact environmentId. No environment is created by listing.",json!({"environmentId":eid}),json!([])),
        def("test_env_read","Read up to 32 KiB of a UTF-8 file by exact environment ID and relative path. Returns its SHA-256 and nextOffsetBytes; read again for more.",json!({"environmentId":eid,"path":path,"offsetBytes":{"type":"integer","minimum":0,"maximum":1073741824}}),json!(["environmentId","path"])),
        def("test_env_write","Write a new UTF-8 file inside the test environment. To replace an existing file first read it and supply its exact expectedSha256. Never use ordinary project tools or shell for test files.",json!({"environmentId":eid,"path":path,"content":{"type":"string","maxLength":524288},"expectedSha256":sha}),json!(["environmentId","path","content"])),
        def("test_env_copy","Request approval to copy one existing authorized project file into the current test environment, without overwriting. No access to attachment stores, credential files or other projects.",json!({"environmentId":eid,"sourcePath":{"type":"string","minLength":1,"maxLength":2048},"path":path}),json!(["environmentId","sourcePath","path"])),
        def("test_env_fetch","Request approval for one exact public HTTPS GET (no query, redirects or credentials). Save UTF-8 text up to 128 KiB to a new relative file. No raw sockets.",json!({"environmentId":eid,"url":{"type":"string","maxLength":2048},"path":path}),json!(["environmentId","url","path"])),
        def("test_env_run","Run a standalone JavaScript (.js/.cjs/.mjs) file by exact SHA-256 in isolated Windows Node.js. No shell, child process, direct network or filesystem writes. Use arguments or up to four explicit read-only inputFiles with SHA-256; stdout for results. Request user approval. No fallback if isolation is unavailable.",json!({"environmentId":eid,"path":path,"expectedSha256":sha,"arguments":{"type":"array","maxItems":16,"items":{"type":"string","maxLength":1024}},"inputFiles":{"type":"array","maxItems":4,"items":{"type":"object","properties":{"path":path,"sha256":sha},"required":["path","sha256"],"additionalProperties":false}}}),json!(["environmentId","path","expectedSha256"])),
        def("test_env_programs","List the available typed isolated program modes on this computer. No environment creation or installation.",json!({}),json!([])),
        def("test_env_run_program","Run a selected standalone script or single-process Node test with exact SHA-256 and explicit read-only inputs. No shell, child process, direct network or filesystem writes. For node_test use no arguments. Approval required.",json!({"environmentId":eid,"program":{"type":"string","enum":programs},"path":path,"expectedSha256":sha,"arguments":{"type":"array","maxItems":16,"items":{"type":"string","maxLength":1024}},"inputFiles":{"type":"array","maxItems":4,"items":{"type":"object","properties":{"path":path,"sha256":sha},"required":["path","sha256"],"additionalProperties":false}}}),json!(["environmentId","program","path","expectedSha256"])),
        def("test_env_delete_file","Request approval to remove one test environment file only. Supply SHA-256 of the currently read file. Does not delete an environment or project file.",json!({"environmentId":eid,"path":path,"expectedSha256":sha}),json!(["environmentId","path","expectedSha256"])),
    ];
    definitions.retain(|t| {
        !matches!(
            t["function"]["name"].as_str(),
            Some("test_env_run_program" | "test_env_programs")
        ) || cfg!(windows)
    });
    definitions
}
fn ui_status(root: &Path, owner: &Owner) -> Result<Value> {
    let _guard = LOCK.lock().map_err(|_| "Test environment unavailable.")?;
    let Some(dir) = owner_dir(root, owner, false)? else {
        return Ok(json!({"exists":false}));
    };
    let Some(mut r) = receipt(&dir)? else {
        return Ok(json!({"exists":false}));
    };
    let Some(data) = reconcile(&dir, &mut r)? else {
        return Ok(json!({"exists":false}));
    };
    Ok(match inventory(&data) {
        Ok(usage) => summary(&r, &usage, false),
        Err(_) => {
            json!({"exists":true,"environmentId":r.id,"capacityBytes":r.capacity,"inventoryError":true,"mode":"isolated_node_and_brokered_https"})
        }
    })
}
fn ui_delete(root: &Path, owner: &Owner, expected: &str) -> Result<Value> {
    let _guard = LOCK.lock().map_err(|_| "Test environment unavailable.")?;
    let dir = owner_dir(root, owner, false)?.ok_or_else(missing)?;
    let mut r = receipt(&dir)?.ok_or_else(missing)?;
    if r.id != expected {
        return Err(missing());
    }
    if let Some(data) = reconcile(&dir, &mut r)? {
        // Resolve exact generation directory and require it to remain below the owner directory.
        if data.parent() != Some(dir.as_path())
            || data.file_name().and_then(|n| n.to_str()) != Some(&r.id)
        {
            return Err(missing());
        }
        fs::remove_dir_all(&data).map_err(err)?;
    }
    r.active = false;
    r.deleted_at = now();
    save_receipt(&dir, &r)?;
    Ok(json!({"exists":false,"deleted":true}))
}
#[tauri::command]
pub(crate) async fn test_environment_status(app: tauri::AppHandle, owner: Owner) -> Result<Value> {
    let root = crate::storage::root(&app)?;
    tauri::async_runtime::spawn_blocking(move || ui_status(&root, &owner))
        .await
        .map_err(err)?
}
#[tauri::command]
pub(crate) async fn test_environment_delete(
    app: tauri::AppHandle,
    owner: Owner,
    environment_id: String,
) -> Result<Value> {
    let root = crate::storage::root(&app)?;
    tauri::async_runtime::spawn_blocking(move || ui_delete(&root, &owner, &environment_id))
        .await
        .map_err(err)?
}
#[tauri::command]
pub(crate) fn test_environment_open(
    app: tauri::AppHandle,
    owner: Owner,
    environment_id: String,
) -> Result<()> {
    let _guard = LOCK.lock().map_err(|_| "Test environment unavailable.")?;
    let dir = owner_dir(&crate::storage::root(&app)?, &owner, false)?.ok_or_else(missing)?;
    let r = receipt(&dir)?.ok_or_else(missing)?;
    if r.id != environment_id {
        return Err(missing());
    }
    let data = data_dir(&dir, &r)?;
    app.opener()
        .open_path(
            crate::fs_util::strip_windows_prefix(&data).to_string_lossy(),
            None::<&str>,
        )
        .map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {
        base: PathBuf,
        root: PathBuf,
        project: PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let base = std::env::temp_dir().join(format!("cosmocode-test-env-{}", id()));
            let root = base.join("app");
            let project = base.join("project");
            fs::create_dir_all(&root).unwrap();
            fs::create_dir_all(&project).unwrap();
            Self {
                base,
                root,
                project,
            }
        }
        fn owner(chat: &str, project: Option<&str>, api: bool) -> Owner {
            Owner {
                chat_id: chat.into(),
                project_id: project.map(str::to_owned),
                api_model: api,
            }
        }
        fn session(
            &self,
            chat: &str,
            project: Option<&str>,
            api: bool,
            exclusions: Vec<String>,
            access: Value,
        ) -> SessionScope {
            SessionScope::new(
                Self::owner(chat, project, api),
                &project
                    .map(|_| vec![self.project.to_string_lossy().into_owned()])
                    .unwrap_or_default(),
                &exclusions,
                &self.root,
                &access,
            )
            .unwrap()
        }
        fn call(&self, s: &SessionScope, name: &str, args: Value) -> Value {
            execute(&self.root, s, name, &args).unwrap()
        }
        fn create(&self, s: &SessionScope, mib: u64) -> String {
            let r = self.call(s, "test_env_create", json!({"capacityMiB":mib}));
            assert_eq!(r["exists"], true, "{r}");
            r["environmentId"].as_str().unwrap().into()
        }
        fn data(&self, s: &SessionScope) -> PathBuf {
            let dir = owner_dir(&self.root, &s.owner, false).unwrap().unwrap();
            let r = receipt(&dir).unwrap().unwrap();
            data_dir(&dir, &r).unwrap()
        }
    }
    #[cfg(windows)]
    #[test]
    fn native_run_scope_quota_and_manual_deletion() {
        crate::test_environment_runner::assert_standard_test_host();
        use std::sync::{atomic::AtomicBool, Arc};
        let f = Fixture::new();
        let session = f.session("run-chat", None, false, vec![], json!({}));
        let other = f.session("other-run", None, false, vec![], json!({}));
        let eid = f.create(&session, 1);
        let node = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/adapters/node.exe");
        let script = "setInterval(()=>{},1000);";
        let write = f.call(
            &session,
            "test_env_write",
            json!({"environmentId":eid,"path":"wait.cjs","content":script}),
        );
        let args = json!({"environmentId":eid,"path":"wait.cjs","expectedSha256":write["sha256"]});
        assert!(run_script(
            &f.root,
            &other,
            &args,
            &node,
            Arc::new(AtomicBool::new(false))
        )
        .is_err());
        let invalid =
            json!({"environmentId":eid,"path":"../wait.cjs","expectedSha256":write["sha256"]});
        assert!(run_script(
            &f.root,
            &session,
            &invalid,
            &node,
            Arc::new(AtomicBool::new(false))
        )
        .is_err());
        let data = f.data(&session);
        let padding = data.join("padding.bin");
        fs::write(&padding, vec![0; MIB as usize - script.len() - 1]).unwrap();
        let quota_error = run_script(
            &f.root,
            &session,
            &args,
            &node,
            Arc::new(AtomicBool::new(false)),
        )
        .unwrap_err();
        assert!(quota_error.contains("QUOTA_EXCEEDED"), "{quota_error}");
        fs::remove_file(&padding).unwrap();
        let owner = f.root.clone();
        let scope = session.clone();
        let handle = std::thread::spawn(move || {
            run_script(
                &owner,
                &scope,
                &args,
                &node,
                Arc::new(AtomicBool::new(false)),
            )
        });
        let dir = data.parent().unwrap().to_path_buf();
        for _ in 0..100 {
            if fs::read_dir(&dir)
                .unwrap()
                .flatten()
                .any(|e| e.file_name().to_string_lossy().starts_with("run-env-"))
            {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        // Delete only the synthetic environment through the real UI-backed native command.
        let removed = ui_delete(&f.root, &session.owner, &eid).unwrap();
        assert_eq!(removed["deleted"], true);
        let result = handle.join().unwrap();
        assert!(
            result
                .as_ref()
                .is_ok_and(|v| v["stopReason"] == "environment changed")
                || result
                    .as_ref()
                    .is_err_and(|e| e.contains("Environment changed")),
            "{result:?}"
        );
        assert!(!data.exists());
        assert_eq!(
            f.call(&session, "test_env_create", json!({"capacityMiB":1}))["executed"],
            false
        );
        assert!(!fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with("run-env-")));
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }
    fn ok(r: &Value) {
        assert_eq!(r["verification"]["status"], "verified", "{r}");
    }
    fn failed(r: &Value) {
        assert_eq!(r["isError"], true, "{r}");
        assert_eq!(r["executed"], false, "{r}");
    }
    #[test]
    fn lazy_exact_capacity_copy_and_atomic_replace_read_bounds() {
        let f = Fixture::new();
        let s = f.session("ordinary", None, false, vec![], json!({}));
        assert_eq!(f.call(&s, "test_env_list", json!({}))["exists"], false);
        failed(&f.call(&s, "test_env_create", json!({"capacityMiB":1025})));
        failed(&f.call(&s, "test_env_create", json!({"capacityMiB":0})));
        assert!(!storage_boundary(&f.root).exists());
        let max = f.create(&s, 1024);
        assert_eq!(
            f.call(&s, "test_env_list", json!({}))["capacityBytes"],
            MAX_CAPACITY
        );
        failed(&f.call(&s, "test_env_create", json!({"capacityMiB":5})));
        let text = "é".repeat(20000);
        let r = f.call(
            &s,
            "test_env_write",
            json!({"environmentId":max,"path":"src/sample.txt","content":text}),
        );
        ok(&r);
        let read = f.call(
            &s,
            "test_env_read",
            json!({"environmentId":max,"path":"src/sample.txt"}),
        );
        ok(&read);
        assert_eq!(read["truncated"], true);
        assert_eq!(read["nextOffsetBytes"], MAX_READ);
        let next=f.call(&s,"test_env_read",json!({"environmentId":max,"path":"src/sample.txt","offsetBytes":read["nextOffsetBytes"]}));
        assert_eq!(
            format!(
                "{}{}",
                read["content"].as_str().unwrap(),
                next["content"].as_str().unwrap()
            ),
            text
        );
        failed(&f.call(
            &s,
            "test_env_write",
            json!({"environmentId":max,"path":"src/sample.txt","content":"bad"}),
        ));
        ok(&f.call(&s,"test_env_write",json!({"environmentId":max,"path":"src/sample.txt","content":"new","expectedSha256":read["sha256"]})));
        assert_eq!(
            fs::read_to_string(f.data(&s).join("src/sample.txt")).unwrap(),
            "new"
        );
        let p = f.session("project-chat", Some("project"), false, vec![], json!({}));
        fs::write(f.project.join("exact.bin"), vec![0x55; MIB as usize]).unwrap();
        let eid = f.create(&p, 1);
        let copy = f.call(
            &p,
            "test_env_copy",
            json!({"environmentId":eid,"sourcePath":"exact.bin","path":"copied.bin"}),
        );
        ok(&copy);
        assert_eq!(copy["usedBytes"], MIB);
        assert_eq!(
            fs::read(f.data(&p).join("copied.bin")).unwrap(),
            fs::read(f.project.join("exact.bin")).unwrap()
        );
        let overflow = f.call(
            &p,
            "test_env_write",
            json!({"environmentId":eid,"path":"overflow.txt","content":"x"}),
        );
        failed(&overflow);
        assert!(overflow.to_string().contains("QUOTA_EXCEEDED"));
        assert!(!f.data(&p).join("overflow.txt").exists());
        ok(&f.call(
            &p,
            "test_env_delete_file",
            json!({"environmentId":eid,"path":"copied.bin","expectedSha256":copy["sha256"]}),
        ));
        assert_eq!(f.call(&p, "test_env_list", json!({}))["usedBytes"], 0);
        assert!(f.project.join("exact.bin").exists());
    }
    #[test]
    fn ownership_permissions_reopen_revocation_and_user_deleted_data() {
        let f = Fixture::new();
        let s = f.session(
            "chat-a",
            Some("project-a"),
            false,
            vec![],
            json!({"attachments":true,"obsidian":true}),
        );
        let id = f.create(&s, 2);
        let r = f.call(
            &s,
            "test_env_write",
            json!({"environmentId":id,"path":"one.txt","content":"original"}),
        );
        ok(&r);
        let other = f.session("chat-b", Some("project-b"), false, vec![], json!({}));
        failed(&f.call(
            &other,
            "test_env_read",
            json!({"environmentId":id,"path":"one.txt"}),
        ));
        assert_eq!(f.call(&other, "test_env_list", json!({}))["exists"], false);
        let reopened = f.session(
            "chat-a",
            Some("project-a"),
            false,
            vec![],
            json!({"attachments":true,"obsidian":true}),
        );
        assert_eq!(
            f.call(&reopened, "test_env_list", json!({}))["environmentId"],
            id
        );
        let denied = f.session(
            "chat-a",
            Some("project-a"),
            false,
            vec![f.project.join("private").to_string_lossy().into_owned()],
            json!({"attachments":false,"obsidian":false}),
        );
        failed(&f.call(&denied, "test_env_list", json!({})));
        failed(&f.call(
            &denied,
            "test_env_read",
            json!({"environmentId":id,"path":"one.txt"}),
        ));
        failed(&f.call(&denied, "test_env_create", json!({"capacityMiB":2})));
        let moved = f.session("chat-a", None, false, vec![], json!({}));
        failed(&f.call(&moved, "test_env_list", json!({})));
        assert_eq!(
            ui_status(&f.root, &moved.owner).unwrap()["environmentId"],
            id
        );
        fs::remove_file(f.data(&reopened).join("one.txt")).unwrap();
        failed(&f.call(
            &reopened,
            "test_env_read",
            json!({"environmentId":id,"path":"one.txt"}),
        ));
        failed(&f.call(&reopened,"test_env_write",json!({"environmentId":id,"path":"one.txt","content":"stale","expectedSha256":r["sha256"]})));
        assert!(!f.data(&reopened).join("one.txt").exists());
        let directory = f.data(&reopened);
        fs::remove_dir_all(&directory).unwrap();
        assert_eq!(
            f.call(&reopened, "test_env_list", json!({}))["exists"],
            false
        );
        failed(&f.call(
            &reopened,
            "test_env_write",
            json!({"environmentId":id,"path":"stale.txt","content":"bad"}),
        ));
        assert!(!directory.exists());
        let new_id = f.create(&reopened, 2);
        assert_ne!(id, new_id);
        failed(&f.call(
            &reopened,
            "test_env_read",
            json!({"environmentId":id,"path":"one.txt"}),
        ));
        assert_eq!(
            ui_delete(&f.root, &reopened.owner, &new_id).unwrap()["deleted"],
            true
        );
        failed(&f.call(&reopened, "test_env_create", json!({"capacityMiB":2})));
        let next = f.session(
            "chat-a",
            Some("project-a"),
            false,
            vec![],
            json!({"attachments":true,"obsidian":true}),
        );
        let reset = f.create(&next, 1);
        assert_ne!(reset, new_id);
        assert_eq!(ui_status(&f.root, &next.owner).unwrap()["usedBytes"], 0);
        assert!(ui_delete(&f.root, &next.owner, &new_id).is_err());
    }
    #[test]
    fn path_reparse_hardlink_credential_and_api_policy() {
        let f = Fixture::new();
        fs::create_dir(f.project.join("private")).unwrap();
        fs::write(f.project.join("private/secret.txt"), "excluded").unwrap();
        fs::write(f.project.join(".env"), "secret").unwrap();
        fs::write(f.project.join("public.txt"), "permitted").unwrap();
        let excluded = f.project.join("private").to_string_lossy().into_owned();
        let s = f.session("scope", Some("project"), true, vec![excluded], json!({}));
        let id = f.create(&s, 2);
        assert_eq!(
            policy(&s, "full", "test_env_list", &json!({})).unwrap()["requiresApproval"],
            true
        );
        assert_eq!(
            policy(
                &s,
                "auto",
                "test_env_read",
                &json!({"environmentId":id,"path":"public.txt"})
            )
            .unwrap()["requiresApproval"],
            true
        );
        assert_eq!(
            policy(&s, "auto", "test_env_create", &json!({"capacityMiB":2})).unwrap()
                ["requiresApproval"],
            true
        );
        for path in [
            "../outside",
            "C:/outside",
            "file.txt:stream",
            "CON",
            "folder/../file",
            "foo.",
            "folder//file",
        ] {
            failed(&f.call(
                &s,
                "test_env_write",
                json!({"environmentId":id,"path":path,"content":"bad"}),
            ));
        }
        for src in [".env", "private/secret.txt", "../app", "../outside"] {
            assert!(policy(
                &s,
                "full",
                "test_env_copy",
                &json!({"environmentId":id,"sourcePath":src,"path":"copy.txt"})
            )
            .is_err());
            failed(&f.call(
                &s,
                "test_env_copy",
                json!({"environmentId":id,"sourcePath":src,"path":"copy.txt"}),
            ));
        }
        let p = policy(
            &s,
            "auto",
            "test_env_copy",
            &json!({"environmentId":id,"sourcePath":"public.txt","path":"copy.txt"}),
        )
        .unwrap();
        assert_eq!(p["requiresApproval"], true);
        assert!(p["paths"][0].as_str().unwrap().ends_with("public.txt"));
        let r = f.call(
            &s,
            "test_env_copy",
            json!({"environmentId":id,"sourcePath":"public.txt","path":"copy.txt"}),
        );
        ok(&r);
        assert_eq!(
            f.call(
                &s,
                "test_env_read",
                json!({"environmentId":id,"path":"copy.txt"})
            )["content"],
            "permitted"
        );
        let data = f.data(&s);
        fs::hard_link(f.project.join("public.txt"), data.join("hardlink.txt")).unwrap();
        failed(&f.call(
            &s,
            "test_env_read",
            json!({"environmentId":id,"path":"hardlink.txt"}),
        ));
        assert!(!f
            .call(&s, "test_env_list", json!({}))
            .to_string()
            .contains("hardlink.txt"));
        fs::remove_file(data.join("hardlink.txt")).unwrap();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let alias = crate::fs_util::strip_windows_prefix(&data.join("alias"));
            let target = crate::fs_util::strip_windows_prefix(&f.project);
            let output = std::process::Command::new("cmd.exe")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(alias)
                .arg(target)
                .creation_flags(0x08000000)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "actual Windows junction fixture failed"
            );
            failed(&f.call(
                &s,
                "test_env_read",
                json!({"environmentId":id,"path":"alias/public.txt"}),
            ));
            failed(&f.call(
                &s,
                "test_env_write",
                json!({"environmentId":id,"path":"alias/public.txt","content":"bad"}),
            ));
            assert!(!f
                .call(&s, "test_env_list", json!({}))
                .to_string()
                .contains("alias"));
        }
        assert_eq!(ui_delete(&f.root, &s.owner, &id).unwrap()["deleted"], true);
        assert_eq!(
            fs::read_to_string(f.project.join("public.txt")).unwrap(),
            "permitted"
        );
        assert_eq!(
            fs::read_to_string(f.project.join("private/secret.txt")).unwrap(),
            "excluded"
        );
    }
}
