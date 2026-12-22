//! Portable, versioned streaming archive. Restore is published under the profile lock at startup.
use super::*;
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    io::{BufReader, BufWriter, Read},
    sync::Mutex,
};
use tauri::ipc::Channel;

const MAGIC: &[u8] = b"COSMOCODE-BACKUP\x01\n";
const MAX_HEADER: u64 = 16 * 1024 * 1024;
const MAX_BYTES: u64 = 32 * 1024 * 1024 * 1024;
const MAX_FILES: usize = 100_000;
static TRANSFER: Mutex<()> = Mutex::new(());
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    path: String,
    bytes: u64,
    sha256: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Manifest {
    format: String,
    version: u32,
    app_version: String,
    created_at: u64,
    files: Vec<Entry>,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn progress(channel: &Option<Channel<Value>>, phase: &str, done: u64, total: u64) {
    if let Some(channel) = channel {
        let _ = channel.send(
            json!({"phase":phase,"percent":done.saturating_mul(100).checked_div(total).unwrap_or(0)}),
        );
    }
}
fn valid_path(value: &str) -> bool {
    if value.is_empty() || value.len() > 1024 || value.contains(['\\', ':', '\0']) {
        return false;
    }
    let parts = value.split('/').collect::<Vec<_>>();
    if parts.iter().any(|s| {
        s.is_empty()
            || *s == "."
            || *s == ".."
            || s.ends_with(['.', ' '])
            || s.chars().any(|c| c.is_control())
            || {
                let base = s.split('.').next().unwrap_or("").to_ascii_uppercase();
                matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                    || (base.len() == 4
                        && (base.starts_with("COM") || base.starts_with("LPT"))
                        && base.as_bytes()[3].is_ascii_digit())
            }
    }) {
        return false;
    }
    match parts[0] {
        "profile.json" => parts.len() == 1,
        "database" => parts.len() == 2 && database_name(parts[1]),
        "config" => parts.len() == 2 && parts[1] == "adapters.json",
        "mcp" => parts.len() >= 3 && parts[1] == "data",
        "sounds" => {
            parts.len() == 2
                && parts[1].rsplit_once('.').is_some_and(|(id, ext)| {
                    crate::completion::custom_id(id) && matches!(ext, "wav" | "json")
                })
        }
        "documents" | "personal-note-files" | "library-uploads" | "skills" | "plans" => {
            parts.len() > 1
        }
        _ => false,
    }
}
fn entries(root: &Path) -> Result<Vec<Entry>, String> {
    fn visit(root: &Path, dir: &Path, out: &mut Vec<Entry>) -> Result<(), String> {
        for item in fs::read_dir(dir).map_err(err)? {
            let item = item.map_err(err)?;
            let meta = fs::symlink_metadata(item.path()).map_err(err)?;
            if meta.file_type().is_symlink() {
                return Err("Symbolic links cannot be exported".into());
            }
            if meta.is_dir() {
                visit(root, &item.path(), out)?;
            } else if meta.is_file() {
                let name = item
                    .path()
                    .strip_prefix(root)
                    .map_err(err)?
                    .to_string_lossy()
                    .replace('\\', "/");
                if valid_path(&name) {
                    out.push(Entry {
                        path: name,
                        bytes: meta.len(),
                        sha256: hash(&item.path())?,
                    });
                }
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    visit(root, root, &mut out)?;
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}
fn validate_entries(files: &[Entry]) -> Result<u64, String> {
    if files.is_empty() || files.len() > MAX_FILES {
        return Err("Invalid backup file count".into());
    }
    let mut names = HashSet::new();
    let mut total = 0u64;
    for entry in files {
        if !valid_path(&entry.path)
            || !names.insert(entry.path.to_lowercase())
            || entry.sha256.len() != 64
            || !entry.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("Invalid or duplicate backup path/checksum".into());
        }
        total = total
            .checked_add(entry.bytes)
            .ok_or("Backup is too large")?;
        if total > MAX_BYTES {
            return Err("Backup exceeds 32 GiB uncompressed".into());
        }
    }
    if !names.contains("profile.json") || !names.contains("database/workspace.sqlite3") {
        return Err("Backup has no complete CosmoCode profile".into());
    }
    Ok(total)
}
fn normalize(root: &Path) -> Result<(), String> {
    // Credentials never travel. Skills retain original bytes. MCP data travels, executable environments do not.
    fs::write(
        root.join("profile.json"),
        json_bytes(&json!({"schemaVersion":1,"createdAt":stamp(),"migration":"portable-import"}))?,
    )
    .map_err(err)?;
    let history = root.join("database/chat-history.sqlite3");
    if history.exists() {
        let db = Connection::open(history).map_err(err)?;
        db.execute_batch("DROP TRIGGER IF EXISTS context_fts_insert;DROP TRIGGER IF EXISTS context_fts_delete;DROP TABLE IF EXISTS context_fts;DROP TABLE IF EXISTS context_fragments;DROP TABLE IF EXISTS context_source_events;DROP TABLE IF EXISTS context_index_messages;").map_err(err)?;
    }
    let mcp = root.join("database/mcp.sqlite3");
    if mcp.exists() {
        let db = Connection::open(&mcp).map_err(err)?;
        let rows = {
            let mut stmt = db
                .prepare("SELECT id,config FROM connections")
                .map_err(err)?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(err)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(err)?
        };
        for (id, text) in rows {
            let mut value: Value = serde_json::from_str(&text).map_err(err)?;
            value["enabled"] = json!(false);
            value["allowedTools"] = json!([]);
            value["cwd"] = Value::Null;
            if value["catalogId"].is_string() {
                value["command"] = json!("");
            }
            db.execute(
                "UPDATE connections SET config=?1 WHERE id=?2",
                params![value.to_string(), id],
            )
            .map_err(err)?;
        }
        db.execute("DELETE FROM catalogs", []).map_err(err)?;
    }
    Ok(())
}
fn validate_profile(root: &Path) -> Result<(), String> {
    let profile: Value =
        serde_json::from_slice(&fs::read(root.join("profile.json")).map_err(err)?).map_err(err)?;
    if profile["schemaVersion"] != 1 {
        return Err("Unsupported profile version".into());
    }
    for file in fs::read_dir(root.join("database")).map_err(err)? {
        let file = file.map_err(err)?;
        if !database_name(&file.file_name().to_string_lossy()) {
            continue;
        }
        verify_db(&file.path())?;
        let db = Connection::open_with_flags(file.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(err)?;
        let unsupported:i64=db.query_row("SELECT count(*) FROM sqlite_master WHERE type IN ('trigger','view') OR upper(sql) LIKE '%VIRTUAL TABLE%'",[],|r|r.get(0)).map_err(err)?;
        if unsupported != 0 {
            return Err("Unsupported database objects in backup".into());
        }
    }
    let db = Connection::open_with_flags(
        root.join("database/workspace.sqlite3"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(err)?;
    let mut stmt = db
        .prepare("SELECT key,value FROM preferences")
        .map_err(err)?;
    for row in stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(err)?
    {
        let (key, value) = row.map_err(err)?;
        validate(&key, &serde_json::from_str(&value).map_err(err)?)?;
    }
    Ok(())
}
fn summary(root: &Path, manifest: &Manifest, id: &str) -> Result<Value, String> {
    fn count(root: &Path, file: &str, table: &str) -> Result<i64, String> {
        let path = root.join("database").join(file);
        if !path.exists() {
            return Ok(0);
        }
        let db =
            Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
            .map_err(err)
    }
    let db = Connection::open_with_flags(
        root.join("database/workspace.sqlite3"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(err)?;
    let projects = db
        .query_row(
            "SELECT value FROM preferences WHERE key='photon-workspace-projects-v1'",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(err)?
        .map(|s| serde_json::from_str::<Value>(&s).map(|v| v.as_array().map_or(0, Vec::len)))
        .transpose()
        .map_err(err)?
        .unwrap_or(0);
    Ok(
        json!({"id":id,"createdAt":manifest.created_at,"appVersion":manifest.app_version,"files":manifest.files.len(),"bytes":manifest.files.iter().map(|e|e.bytes).sum::<u64>(),"chats":count(root,"chat-history.sqlite3","chats")?,"notes":count(root,"personal-notes.sqlite3","notes")?,"projects":projects,"mcps":count(root,"mcp.sqlite3","connections")?}),
    )
}
fn export_at(
    root: &Path,
    destination: &Path,
    channel: Option<Channel<Value>>,
) -> Result<String, String> {
    if !destination.is_absolute()
        || !destination.parent().is_some_and(Path::is_dir)
        || destination.is_dir()
    {
        return Err("Invalid export destination".into());
    }
    let target_parent = destination
        .parent()
        .ok_or("No export parent")?
        .canonicalize()
        .map_err(err)?;
    let canonical = root.canonicalize().map_err(err)?;
    if target_parent.starts_with(&canonical)
        && !target_parent.starts_with(canonical.join("backups"))
    {
        return Err("Save exports outside the active data folders or inside backups".into());
    }
    let parent = root.parent().ok_or("No profile parent")?;
    let stage = parent.join(format!("Export-{}", stamp()));
    fs::create_dir(&stage).map_err(err)?;
    let temp = destination.with_file_name(format!(".cosmocode-export-{}.partial", stamp()));
    let result = (|| {
        progress(&channel, "snapshot", 0, 0);
        // Only portable data is copied; SQLite snapshots include committed WAL transactions.
        let mut ignored = Vec::new();
        for name in [
            "database",
            "config",
            "documents",
            "personal-note-files",
            "library-uploads",
            "skills",
            "plans",
            "sounds",
            "mcp/data",
        ] {
            let source = root.join(name);
            if !source.exists() {
                continue;
            }
            if name == "database" {
                fs::create_dir_all(stage.join(name)).map_err(err)?;
                for file in fs::read_dir(&source).map_err(err)? {
                    let file = file.map_err(err)?;
                    if database_name(&file.file_name().to_string_lossy()) {
                        snapshot_file(&file.path(), &stage.join(name).join(file.file_name()))?;
                    }
                }
            } else if name == "config" {
                let file = source.join("adapters.json");
                if file.exists() {
                    snapshot_file(&file, &stage.join("config/adapters.json"))?;
                }
            } else {
                snapshot_tree(&source, &stage.join(name), &mut ignored)?;
            }
        }
        // Portable archives deliberately exclude account-bound credentials.
        let db = workspace_db(&stage)?;
        for table in ["preferences", "legacy_imports"] {
            let mut query = db
                .prepare(&format!("SELECT rowid,value FROM {table} WHERE key=?1"))
                .map_err(err)?;
            let rows = query
                .query_map([SETTINGS_KEY], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
                })
                .map_err(err)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(err)?;
            drop(query);
            for (id, text) in rows {
                let mut value: Value = serde_json::from_str(&text).map_err(err)?;
                clear_api_keys(&mut value);
                db.execute(
                    &format!("UPDATE {table} SET value=?1 WHERE rowid=?2"),
                    params![value.to_string(), id],
                )
                .map_err(err)?;
            }
        }
        db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE); VACUUM;")
            .map_err(err)?;
        drop(db);
        normalize(&stage)?;
        validate_profile(&stage)?;
        let files = entries(&stage)?;
        let total = validate_entries(&files)?;
        let manifest = Manifest {
            format: "CosmoCode".into(),
            version: 1,
            app_version: env!("CARGO_PKG_VERSION").into(),
            created_at: now(),
            files,
        };
        let header = serde_json::to_vec(&manifest).map_err(err)?;
        if header.len() as u64 > MAX_HEADER {
            return Err("Backup manifest too large".into());
        }
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(err)?;
        let mut zip = GzEncoder::new(BufWriter::new(file), Compression::fast());
        zip.write_all(MAGIC).map_err(err)?;
        zip.write_all(&(header.len() as u64).to_le_bytes())
            .map_err(err)?;
        zip.write_all(&header).map_err(err)?;
        let mut done = 0;
        let mut shown = 101;
        for entry in &manifest.files {
            let mut file = fs::File::open(stage.join(&entry.path)).map_err(err)?;
            std::io::copy(&mut file, &mut zip).map_err(err)?;
            done += entry.bytes;
            let percent = done.saturating_mul(100) / total.max(1);
            if percent != shown {
                progress(&channel, "export", done, total);
                shown = percent;
            }
        }
        let mut writer = zip.finish().map_err(err)?;
        writer.flush().map_err(err)?;
        writer.get_ref().sync_all().map_err(err)?;
        drop(writer);
        // Publish only a complete archive. Existing destination survives packing failures.
        fs::rename(&temp, destination).map_err(err)?;
        Ok(destination.to_string_lossy().into_owned())
    })();
    let _ = fs::remove_dir_all(&stage);
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}
fn unpack(
    source: &Path,
    stage: &Path,
    channel: Option<Channel<Value>>,
) -> Result<Manifest, String> {
    let mut zip = GzDecoder::new(BufReader::new(fs::File::open(source).map_err(err)?));
    let mut magic = vec![0; MAGIC.len()];
    zip.read_exact(&mut magic).map_err(err)?;
    if magic != MAGIC {
        return Err("Not a CosmoCode backup".into());
    }
    let mut size = [0u8; 8];
    zip.read_exact(&mut size).map_err(err)?;
    let size = u64::from_le_bytes(size);
    if size > MAX_HEADER {
        return Err("Backup manifest too large".into());
    }
    let mut header = vec![0; size as usize];
    zip.read_exact(&mut header).map_err(err)?;
    let manifest: Manifest = serde_json::from_slice(&header).map_err(err)?;
    if manifest.format != "CosmoCode" || manifest.version != 1 {
        return Err("Unsupported backup format version".into());
    }
    let total = validate_entries(&manifest.files)?;
    fs::create_dir(stage).map_err(err)?;
    let mut done = 0u64;
    let mut shown = 101;
    for entry in &manifest.files {
        let target = stage.join(&entry.path);
        fs::create_dir_all(target.parent().ok_or("Invalid archive path")?).map_err(err)?;
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&target)
            .map_err(err)?;
        let mut remaining = entry.bytes;
        let mut digest = Sha256::new();
        let mut buffer = [0u8; 65536];
        while remaining > 0 {
            let chunk = remaining.min(buffer.len() as u64) as usize;
            zip.read_exact(&mut buffer[..chunk]).map_err(err)?;
            file.write_all(&buffer[..chunk]).map_err(err)?;
            digest.update(&buffer[..chunk]);
            remaining -= chunk as u64;
            done += chunk as u64;
            let percent = done.saturating_mul(100) / total.max(1);
            if percent != shown {
                progress(&channel, "import", done, total);
                shown = percent;
            }
        }
        file.sync_all().map_err(err)?;
        if format!("{:x}", digest.finalize()) != entry.sha256 {
            return Err(format!("Backup checksum mismatch: {}", entry.path));
        }
    }
    let mut extra = [0u8; 1];
    if zip.read(&mut extra).map_err(err)? != 0 {
        return Err("Unexpected trailing archive data".into());
    }
    validate_profile(stage)?;
    Ok(manifest)
}
fn token(value: &str) -> Result<(), String> {
    if value.len() < 10 || value.len() > 30 || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Invalid import identifier".into());
    }
    Ok(())
}
fn stage_at(parent: &Path, id: &str) -> Result<PathBuf, String> {
    token(id)?;
    Ok(parent.join(format!("UserData.import-{id}")))
}
fn preview_at(
    parent: &Path,
    source: &Path,
    channel: Option<Channel<Value>>,
) -> Result<Value, String> {
    let id = stamp();
    let stage = stage_at(parent, &id)?;
    let result = (|| {
        let manifest = unpack(source, &stage, channel)?;
        let info = summary(&stage, &manifest, &id)?;
        normalize(&stage)?;
        // Seal the normalized staged files; startup verifies these exact bytes again.
        write_new(
            &stage.join("transfer-seal.json"),
            &json_bytes(&serde_json::to_value(entries(&stage)?).map_err(err)?)?,
        )?;
        Ok(info)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(stage);
    }
    result
}
fn verify_stage(stage: &Path) -> Result<(), String> {
    let files: Vec<Entry> =
        serde_json::from_slice(&fs::read(stage.join("transfer-seal.json")).map_err(err)?)
            .map_err(err)?;
    validate_entries(&files)?;
    for entry in files {
        let path = stage.join(&entry.path);
        if fs::symlink_metadata(&path)
            .map_err(err)?
            .file_type()
            .is_symlink()
            || hash(&path)? != entry.sha256
        {
            return Err("Staged import changed; select the backup again".into());
        }
    }
    validate_profile(stage)
}
fn queue_at(parent: &Path, id: &str) -> Result<String, String> {
    let stage = stage_at(parent, id)?;
    verify_stage(&stage)?;
    write_new(
        &parent.join("pending-import.json"),
        &json_bytes(&json!({"id":id}))?,
    )?;
    Ok(parent
        .join(format!("UserData.before-import-{id}"))
        .to_string_lossy()
        .into_owned())
}
pub(super) fn apply_pending(parent: &Path) -> Result<(), String> {
    let marker = parent.join("pending-import.json");
    if !marker.exists() {
        return Ok(());
    }
    let pending: Value = serde_json::from_slice(&fs::read(&marker).map_err(err)?).map_err(err)?;
    let id = pending["id"].as_str().ok_or("Invalid pending import")?;
    let stage = stage_at(parent, id)?;
    let root = parent.join("UserData");
    let previous = parent.join(format!("UserData.before-import-{id}"));
    if !stage.exists() {
        if root.exists() && previous.exists() {
            validate_profile(&root)?;
            fs::remove_file(marker).map_err(err)?;
            return Ok(());
        }
        return Err("Pending import is incomplete; current data retained".into());
    }
    if let Err(reason) = verify_stage(&stage) {
        if !root.exists() && previous.exists() {
            publish_directory(&previous, &root)?;
        }
        if root.exists() {
            fs::rename(&marker, parent.join(format!("failed-import-{id}.json"))).map_err(err)?;
            fs::write(
                root.join("last-import-error.json"),
                json_bytes(&json!({"message":reason}))?,
            )
            .map_err(err)?;
            return Ok(());
        }
        return Err(reason);
    }
    if root.exists() {
        if previous.exists() {
            return Err("Import recovery folder already exists".into());
        }
        publish_directory(&root, &previous)?;
    }
    if let Err(error) = publish_directory(&stage, &root) {
        if previous.exists() && !root.exists() {
            let _ = publish_directory(&previous, &root);
        }
        return Err(error);
    }
    // Import is committed; the complete previous profile remains recoverable alongside UserData.
    fs::remove_file(root.join("transfer-seal.json")).map_err(err)?;
    write_new(
        &root.join("previous-profile.json"),
        &json_bytes(&json!({"id":id}))?,
    )?;
    fs::remove_file(marker).map_err(err)?;
    Ok(())
}
#[tauri::command]
pub async fn storage_export(
    app: tauri::AppHandle,
    destination: String,
    on_event: Channel<Value>,
) -> Result<String, String> {
    let root = resolved_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = TRANSFER
            .try_lock()
            .map_err(|_| "Data operation is already running")?;
        export_at(&root, Path::new(&destination), Some(on_event))
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn storage_export_backup(
    app: tauri::AppHandle,
    on_event: Channel<Value>,
) -> Result<String, String> {
    let root = resolved_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = TRANSFER
            .try_lock()
            .map_err(|_| "Data operation is already running")?;
        let destination =
            backup_directory(&root)?.join(format!("snapshot-{}.cosmocode-backup", now()));
        export_at(&root, &destination, Some(on_event))
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn storage_import_preview(
    app: tauri::AppHandle,
    source: String,
    on_event: Channel<Value>,
) -> Result<Value, String> {
    let root = resolved_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = TRANSFER
            .try_lock()
            .map_err(|_| "Data operation is already running")?;
        preview_at(
            root.parent().ok_or("No profile parent")?,
            Path::new(&source),
            Some(on_event),
        )
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub fn storage_import_cancel(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let _guard = TRANSFER
        .try_lock()
        .map_err(|_| "Data operation is already running")?;
    let root = resolved_root(&app)?;
    let parent = root.parent().ok_or("No profile parent")?;
    if parent.join("pending-import.json").exists() {
        return Err("Import already queued".into());
    }
    let stage = stage_at(parent, &id)?;
    if stage.exists() {
        fs::remove_dir_all(stage).map_err(err)?;
    }
    Ok(())
}
#[tauri::command]
pub async fn storage_import_commit(app: tauri::AppHandle, id: String) -> Result<String, String> {
    let root = resolved_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = TRANSFER
            .try_lock()
            .map_err(|_| "Data operation is already running")?;
        queue_at(root.parent().ok_or("No profile parent")?, &id)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub fn storage_import_restart(app: tauri::AppHandle) -> Result<(), String> {
    let root = resolved_root(&app)?;
    if !root
        .parent()
        .ok_or("No profile parent")?
        .join("pending-import.json")
        .is_file()
    {
        return Err("No import is queued".into());
    }
    app.restart();
}
#[tauri::command]
pub fn storage_open_previous(app: tauri::AppHandle) -> Result<(), String> {
    let root = resolved_root(&app)?;
    let value: Value =
        serde_json::from_slice(&fs::read(root.join("previous-profile.json")).map_err(err)?)
            .map_err(err)?;
    let id = value["id"].as_str().ok_or("Invalid previous profile")?;
    token(id)?;
    open_directory(
        &app,
        &root
            .parent()
            .ok_or("No profile parent")?
            .join(format!("UserData.before-import-{id}")),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (PathBuf, PathBuf) {
        let parent = std::env::temp_dir()
            .join("cosmocode-storage-tests")
            .join(format!("transfer-{}", stamp()));
        let root = parent.join("UserData");
        fs::create_dir_all(root.join("database")).unwrap();
        Connection::open(root.join("database/workspace.sqlite3")).unwrap();
        workspace_db(&root).unwrap();
        fs::write(root.join("profile.json"), br#"{"schemaVersion":1}"#).unwrap();
        (parent, root)
    }
    #[test]
    fn portable_roundtrip_preserves_data_excludes_secrets_and_keeps_previous_profile() {
        let (parent, root) = fixture();
        let db = workspace_db(&root).unwrap();
        let settings = json!({"apiProvider":{"apiKey":"secret-primary","providers":{"openai":{"apiKey":"secret-provider","model":"keep"}}}});
        db.execute(
            "INSERT INTO preferences(key,value) VALUES(?1,?2)",
            params![SETTINGS_KEY, settings.to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO legacy_imports(origin,key,value) VALUES(?1,?2,?3)",
            params!["test", SETTINGS_KEY, settings.to_string()],
        )
        .unwrap();
        drop(db);
        fs::create_dir_all(root.join("skills/personal")).unwrap();
        fs::write(root.join("skills/personal/SKILL.md"), "# Личный навык").unwrap();
        fs::create_dir_all(root.join("config")).unwrap();
        fs::write(root.join("config/tavily-key.dpapi"), "SECRET").unwrap();
        fs::create_dir_all(root.join("mcp/data")).unwrap();
        fs::write(root.join("mcp/data/memory.jsonl"), "MEMORY").unwrap();
        fs::create_dir_all(root.join("sounds")).unwrap();
        fs::write(
            root.join("sounds/custom-123.wav"),
            include_bytes!("../../resources/sounds/soft.wav"),
        )
        .unwrap();
        fs::write(
            root.join("sounds/custom-123.json"),
            r#"{"id":"custom-123","name":"My sound"}"#,
        )
        .unwrap();
        fs::create_dir_all(root.join("mcp/packages/ignored")).unwrap();
        fs::write(root.join("mcp/packages/ignored/runtime.exe"), "RUNTIME").unwrap();
        let db = Connection::open(root.join("database/mcp.sqlite3")).unwrap();
        db.execute_batch("CREATE TABLE connections(id TEXT PRIMARY KEY,config TEXT);CREATE TABLE catalogs(id TEXT PRIMARY KEY,data TEXT);").unwrap();
        db.execute("INSERT INTO connections VALUES('catalog-memory',?1)",[json!({"catalogId":"memory","command":"C:/old/node.exe","enabled":true,"allowedTools":["write"],"args":[],"name":"Memory"}).to_string()]).unwrap();
        drop(db);
        let archive = parent.join("export.cosmocode-backup");
        export_at(&root, &archive, None).unwrap();
        let preview = preview_at(&parent, &archive, None).unwrap();
        assert_eq!(preview["mcps"], 1);
        let id = preview["id"].as_str().unwrap();
        let stage = stage_at(&parent, id).unwrap();
        let staged_db = workspace_db(&stage).unwrap();
        for table in ["preferences", "legacy_imports"] {
            let saved: String = staged_db
                .query_row(
                    &format!("SELECT value FROM {table} WHERE key=?1"),
                    [SETTINGS_KEY],
                    |r| r.get(0),
                )
                .unwrap();
            assert!(!saved.contains("secret-primary") && !saved.contains("secret-provider"));
            let value: Value = serde_json::from_str(&saved).unwrap();
            assert_eq!(value["apiProvider"]["providers"]["openai"]["model"], "keep");
        }
        drop(staged_db);
        assert!(!stage.join("config/tavily-key.dpapi").exists());
        assert!(!stage.join("mcp/packages").exists());
        assert_eq!(
            fs::read_to_string(stage.join("mcp/data/memory.jsonl")).unwrap(),
            "MEMORY"
        );
        fs::write(root.join("old-only.txt"), "KEEP CURRENT DATA").unwrap();
        queue_at(&parent, id).unwrap();
        assert!(root.join("old-only.txt").exists());
        apply_pending(&parent).unwrap();
        assert_eq!(
            fs::read(root.join("sounds/custom-123.wav")).unwrap(),
            include_bytes!("../../resources/sounds/soft.wav")
        );
        assert!(root.join("sounds/custom-123.json").exists());
        assert_eq!(
            fs::read_to_string(root.join("skills/personal/SKILL.md")).unwrap(),
            "# Личный навык"
        );
        assert!(!root.join("old-only.txt").exists());
        assert_eq!(
            fs::read_to_string(parent.join(format!("UserData.before-import-{id}/old-only.txt")))
                .unwrap(),
            "KEEP CURRENT DATA"
        );
        let db = Connection::open(root.join("database/mcp.sqlite3")).unwrap();
        let config: Value = serde_json::from_str(
            &db.query_row("SELECT config FROM connections", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
        )
        .unwrap();
        assert_eq!(config["enabled"], false);
        assert_eq!(config["command"], "");
        drop(db);
        apply_pending(&parent).unwrap();
        fs::remove_dir_all(parent).unwrap();
    }
    #[test]
    fn rejects_traversal_duplicate_paths_and_unknown_versions() {
        for name in [
            "../outside",
            "C:/escape",
            "documents/../../escape",
            "documents/a:stream",
            "documents/NUL.txt",
            "documents/bad.",
            "config/key.dpapi",
            "mcp/packages/node.exe",
            "sounds/custom-123.exe",
            "sounds/other.wav",
        ] {
            assert!(!valid_path(name), "{name}");
        }
        let files = vec![
            Entry {
                path: "documents/A.md".into(),
                bytes: 0,
                sha256: "0".repeat(64),
            },
            Entry {
                path: "documents/a.md".into(),
                bytes: 0,
                sha256: "0".repeat(64),
            },
        ];
        assert!(validate_entries(&files).is_err());
        let (parent, root) = fixture();
        let source = parent.join("invalid.cosmocode-backup");
        fs::write(&source, "not an archive").unwrap();
        assert!(preview_at(&parent, &source, None).is_err());
        assert!(root.join("database/workspace.sqlite3").exists());
        assert!(!parent.join("pending-import.json").exists());
        fs::remove_dir_all(parent).unwrap();
    }
    #[test]
    fn staged_corruption_never_replaces_current_data() {
        let (parent, root) = fixture();
        let archive = parent.join("copy.cosmocode-backup");
        export_at(&root, &archive, None).unwrap();
        let preview = preview_at(&parent, &archive, None).unwrap();
        let id = preview["id"].as_str().unwrap();
        fs::write(
            stage_at(&parent, id).unwrap().join("profile.json"),
            "corrupt",
        )
        .unwrap();
        assert!(queue_at(&parent, id).is_err());
        assert!(root.join("profile.json").exists());
        assert!(!parent.join("pending-import.json").exists());
        fs::remove_dir_all(parent).unwrap();
    }
    #[test]
    fn export_snapshots_live_chat_wal_and_rebuildable_fts_without_losing_messages() {
        let (parent, root) = fixture();
        let db = Connection::open(root.join("database/chat-history.sqlite3")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;PRAGMA wal_autocheckpoint=0;CREATE TABLE chats(id TEXT PRIMARY KEY);CREATE TABLE messages(id TEXT PRIMARY KEY,content TEXT);INSERT INTO chats VALUES('chat-1');INSERT INTO messages VALUES('message-1','Сохранённый ответ');").unwrap();
        crate::source_index::initialize(&db).unwrap();
        let archive = parent.join("live.cosmocode-backup");
        export_at(&root, &archive, None).unwrap();
        let preview = preview_at(&parent, &archive, None).unwrap();
        assert_eq!(preview["chats"], 1);
        let stage = stage_at(&parent, preview["id"].as_str().unwrap()).unwrap();
        let copied = Connection::open(stage.join("database/chat-history.sqlite3")).unwrap();
        assert_eq!(
            copied
                .query_row("SELECT content FROM messages", [], |r| r
                    .get::<_, String>(0))
                .unwrap(),
            "Сохранённый ответ"
        );
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM sqlite_master WHERE name='context_fts'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        drop(copied);
        drop(db);
        fs::remove_dir_all(parent).unwrap();
    }
    #[test]
    fn startup_rejects_a_changed_queued_stage_and_keeps_current_profile_available() {
        let (parent, root) = fixture();
        let archive = parent.join("copy.cosmocode-backup");
        export_at(&root, &archive, None).unwrap();
        let preview = preview_at(&parent, &archive, None).unwrap();
        let id = preview["id"].as_str().unwrap();
        queue_at(&parent, id).unwrap();
        fs::write(
            stage_at(&parent, id).unwrap().join("profile.json"),
            "corrupt",
        )
        .unwrap();
        apply_pending(&parent).unwrap();
        assert!(root.join("database/workspace.sqlite3").exists());
        assert!(root.join("last-import-error.json").exists());
        assert!(!parent.join("pending-import.json").exists());
        fs::remove_dir_all(parent).unwrap();
    }
    #[test]
    fn corrupt_archive_and_unknown_version_are_rejected_before_queueing() {
        let (parent, root) = fixture();
        let archive = parent.join("corrupt.cosmocode-backup");
        export_at(&root, &archive, None).unwrap();
        let mut bytes = fs::read(&archive).unwrap();
        let end = bytes.len() - 5;
        bytes[end] ^= 0xff;
        fs::write(&archive, bytes).unwrap();
        assert!(preview_at(&parent, &archive, None).is_err());
        let unknown = parent.join("future.cosmocode-backup");
        let manifest = Manifest {
            format: "CosmoCode".into(),
            version: 999,
            app_version: "future".into(),
            created_at: now(),
            files: vec![],
        };
        let header = serde_json::to_vec(&manifest).unwrap();
        let mut zip = GzEncoder::new(fs::File::create(&unknown).unwrap(), Compression::fast());
        zip.write_all(MAGIC).unwrap();
        zip.write_all(&(header.len() as u64).to_le_bytes()).unwrap();
        zip.write_all(&header).unwrap();
        zip.finish().unwrap();
        assert!(preview_at(&parent, &unknown, None).is_err());
        assert!(root.join("profile.json").exists());
        assert!(!parent.join("pending-import.json").exists());
        fs::remove_dir_all(parent).unwrap();
    }
    #[test]
    fn startup_resumes_after_old_profile_rename() {
        let (parent, root) = fixture();
        let archive = parent.join("copy.cosmocode-backup");
        export_at(&root, &archive, None).unwrap();
        let preview = preview_at(&parent, &archive, None).unwrap();
        let id = preview["id"].as_str().unwrap();
        queue_at(&parent, id).unwrap();
        fs::rename(&root, parent.join(format!("UserData.before-import-{id}"))).unwrap();
        apply_pending(&parent).unwrap();
        assert!(root.join("database/workspace.sqlite3").is_file());
        fs::remove_dir_all(parent).unwrap();
    }
}
