//! One native profile for both dev and packaged UI. Old sources are never removed.
pub(crate) mod transfer;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
#[cfg(not(windows))]
use tauri_plugin_opener::OpenerExt;

pub struct StoragePaths {
    pub root: PathBuf,
    // The OS releases this exclusive lock even after a crash. No stale lock deletion.
    _lock: fs::File,
}
struct StorageStartupError(String);
fn stamp() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .to_string()
}
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn write_new(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(err)?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(err)
}
fn json_bytes(value: &Value) -> Result<Vec<u8>, String> {
    serde_json::to_vec_pretty(value).map_err(err)
}
fn publish_directory(stage: &Path, target: &Path) -> Result<(), String> {
    let mut attempt = 0;
    loop {
        match fs::rename(stage, target) {
            Ok(()) => return Ok(()),
            Err(e)
                if attempt < 20
                    && (e.kind() == std::io::ErrorKind::PermissionDenied
                        || e.raw_os_error() == Some(32)) =>
            {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(e) => return Err(format!("Publish {}: {e}", stage.display())),
        }
    }
}
fn sqlite(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|v| v.to_str()),
        Some("sqlite" | "sqlite3" | "db")
    )
}
fn sqlite_sidecar(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|v| v.to_str()) else {
        return false;
    };
    for suffix in ["-wal", "-shm", "-journal"] {
        if let Some(base) = name.strip_suffix(suffix) {
            let database = path.with_file_name(base);
            if sqlite(&database) && database.exists() {
                return true;
            }
        }
    }
    false
}
fn hash(path: &Path) -> Result<String, String> {
    crate::fs_util::file_sha256(path)
}
fn verify_db(path: &Path) -> Result<(), String> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
    let result: String = db
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(err)?;
    if result != "ok" {
        return Err(format!("Database integrity failed: {}", path.display()));
    }
    Ok(())
}
// SQLite backup includes committed WAL content; never copy live SQLite/WAL as plain files.
fn snapshot_file(source: &Path, target: &Path) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    if sqlite(source) {
        let db =
            Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)?;
        db.busy_timeout(Duration::from_secs(10)).map_err(err)?;
        let mut destination = Connection::open(target).map_err(err)?;
        {
            let backup = rusqlite::backup::Backup::new(&db, &mut destination).map_err(err)?;
            backup
                .run_to_completion(128, Duration::from_millis(10), None)
                .map_err(err)?;
        }
        drop(destination);
        verify_db(target)?;
    } else {
        fs::copy(source, target).map_err(err)?;
        if hash(source)? != hash(target)? {
            return Err(format!("File changed during backup: {}", source.display()));
        }
        fs::OpenOptions::new()
            .write(true)
            .open(target)
            .map_err(err)?
            .sync_all()
            .map_err(err)?;
    }
    Ok(())
}
fn snapshot_tree(source: &Path, target: &Path, manifest: &mut Vec<Value>) -> Result<(), String> {
    snapshot_tree_mode(source, target, manifest, false)
}
fn snapshot_tree_mode(
    source: &Path,
    target: &Path,
    manifest: &mut Vec<Value>,
    exclude_mcp_runtime: bool,
) -> Result<(), String> {
    if !source.try_exists().map_err(err)? {
        return Ok(());
    }
    fn visit(
        base: &Path,
        source: &Path,
        target: &Path,
        manifest: &mut Vec<Value>,
        exclude_mcp_runtime: bool,
    ) -> Result<(), String> {
        let metadata = fs::symlink_metadata(source).map_err(err)?;
        if metadata.file_type().is_symlink() {
            return Err(format!(
                "Symbolic link in managed data: {}",
                source.display()
            ));
        }
        if metadata.is_dir() {
            fs::create_dir_all(target).map_err(err)?;
            for entry in fs::read_dir(source).map_err(err)? {
                let entry = entry.map_err(err)?;
                let name = entry.file_name();
                let text = name.to_string_lossy();
                if (source == base
                    && matches!(text.as_ref(), "backups" | "staging" | "cache" | "logs"))
                    || (exclude_mcp_runtime
                        && source == base.join("mcp")
                        && matches!(text.as_ref(), "packages" | "runtimes" | "cache"))
                    || sqlite_sidecar(&entry.path())
                {
                    continue;
                }
                visit(
                    base,
                    &entry.path(),
                    &target.join(name),
                    manifest,
                    exclude_mcp_runtime,
                )?;
            }
        } else if metadata.is_file() {
            snapshot_file(source, target).map_err(|e| {
                format!("Snapshot {} -> {}: {e}", source.display(), target.display())
            })?;
            manifest.push(json!({"path":source.strip_prefix(base).map_err(err)?.to_string_lossy().replace('\\',"/"),"bytes":fs::metadata(target).map_err(err)?.len(),"sha256":hash(target)?}));
        } else {
            return Err("Unsupported managed file type".into());
        }
        Ok(())
    }
    visit(source, source, target, manifest, exclude_mcp_runtime)
}
fn database_name(name: &str) -> bool {
    matches!(
        name,
        "chat-history.sqlite3" | "personal-notes.sqlite3" | "mcp.sqlite3" | "workspace.sqlite3"
    )
}
fn copy_initial(legacy: &Path, local: &Path, config: &Path, stage: &Path) -> Result<(), String> {
    let backup = stage.join("backups/initial-migration");
    fs::create_dir_all(&backup).map_err(err)?;
    let mut files = Vec::new();
    snapshot_tree(legacy, &backup.join("data"), &mut files)?;
    if backup.join("data").exists() {
        for entry in fs::read_dir(backup.join("data")).map_err(err)? {
            let entry = entry.map_err(err)?;
            if sqlite_sidecar(&entry.path()) {
                continue;
            }
            let name = entry.file_name();
            let target = if database_name(&name.to_string_lossy()) {
                stage.join("database").join(&name)
            } else if name == "adapters.json" || name.to_string_lossy().ends_with(".dpapi") {
                stage.join("config").join(&name)
            } else {
                stage.join(&name)
            };
            let mut ignored = Vec::new();
            snapshot_tree(&entry.path(), &target, &mut ignored)?;
        }
    }
    let mut speech = Vec::new();
    snapshot_tree(&local.join("speech"), &backup.join("speech"), &mut speech)?;
    if backup.join("speech").exists() {
        let mut ignored = Vec::new();
        snapshot_tree(&backup.join("speech"), &stage.join("speech"), &mut ignored)?;
    }
    let mut configs = Vec::new();
    for name in ["adapters.json", "tavily-key.dpapi", "brave-key.dpapi"] {
        let source = config.join(name);
        let target = stage.join("config").join(name);
        if source.try_exists().map_err(err)? && !target.exists() {
            snapshot_file(&source, &backup.join("config").join(name))?;
            snapshot_file(&source, &target)?;
            configs.push(name);
        }
    }
    write_new(
        &backup.join("manifest.json"),
        &json_bytes(
            &json!({"schemaVersion":1,"sources":{"data":legacy,"speech":local.join("speech"),"config":config},"files":files,"speech":speech,"additionalConfig":configs}),
        )?,
    )?;
    Ok(())
}
pub fn initialize_at(
    parent: &Path,
    legacy: &Path,
    local: &Path,
    config: &Path,
) -> Result<StoragePaths, String> {
    fs::create_dir_all(parent).map_err(err)?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(parent.join("profile.lock"))
        .map_err(err)?;
    lock.try_lock()
        .map_err(|e| format!("CosmoCode profile is already in use or cannot be locked: {e}"))?;
    transfer::apply_pending(parent)?;
    let root = parent.join("UserData");
    if root.try_exists().map_err(err)? {
        let profile: Value =
            serde_json::from_slice(&fs::read(root.join("profile.json")).map_err(|e| {
                format!("Profile cannot be read; no empty replacement will be created: {e}")
            })?)
            .map_err(err)?;
        if profile["schemaVersion"] != 1 {
            return Err("Unsupported storage schema; original profile retained".into());
        }
        verify_db(&root.join("database/workspace.sqlite3"))?;
    } else {
        let stage = parent.join(format!("UserData.migrating-{}", stamp()));
        fs::create_dir(&stage).map_err(err)?;
        copy_initial(legacy, local, config, &stage)?;
        for dir in [
            "database",
            "config",
            "documents",
            "personal-note-files",
            "library-uploads",
            "skills",
            "mcp/packages",
            "mcp/runtimes",
            "plans",
            "file-checkpoints",
            "speech",
            "backups",
            "staging",
            "cache",
            "logs",
        ] {
            fs::create_dir_all(stage.join(dir)).map_err(err)?;
        }
        Connection::open(stage.join("database/workspace.sqlite3"))
            .map_err(err)?
            .close()
            .map_err(|(_, e)| err(e))?;
        workspace_db(&stage)?.close().map_err(|(_, e)| err(e))?;
        write_new(
            &stage.join("profile.json"),
            &json_bytes(
                &json!({"schemaVersion":1,"createdAt":stamp(),"migration":"copied-and-verified","legacySource":legacy}),
            )?,
        )?;
        // Windows scanners can briefly hold a freshly written file without delete sharing.
        publish_directory(&stage, &root)?;
    }
    // Validate durable workspace data before any UI can create defaults.
    workspace_db(&root)?;
    Ok(StoragePaths { root, _lock: lock })
}
// Old Tauri paths are migration sources only. The durable CosmoCode/UserData
// root and its database keys remain unchanged when the bundle ID changes.
fn legacy_app_path(current: PathBuf, legacy: PathBuf) -> Result<PathBuf, String> {
    if legacy.try_exists().map_err(err)? {
        Ok(legacy)
    } else {
        Ok(current)
    }
}
fn prepare_verification_profile(parent: &Path) -> Result<(), String> {
    if !parent.is_absolute() {
        return Err("Verification profile must be an absolute path".into());
    }
    fs::create_dir_all(parent).map_err(err)?;
    let marker = parent.join(".cosmocode-verification-profile");
    match fs::read(&marker) {
        Ok(bytes) if bytes == b"CosmoCode verification profile v1\n" => Ok(()),
        Ok(_) => Err("Invalid verification profile marker".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if fs::read_dir(parent).map_err(err)?.next().is_some() {
                return Err("Verification requires an empty directory or a marked test profile; existing data retained".into());
            }
            write_new(&marker, b"CosmoCode verification profile v1\n")
        }
        Err(error) => Err(err(error)),
    }
}
pub fn setup(app: &mut tauri::App) -> Result<(), String> {
    let prepared = (|| {
        if crate::verification_mode() {
            let parent = PathBuf::from(
                std::env::var_os("COSMOCODE_VERIFICATION_PROFILE")
                    .ok_or("Set COSMOCODE_VERIFICATION_PROFILE for --verify-runtime")?,
            );
            prepare_verification_profile(&parent)?;
            return initialize_at(
                &parent,
                &parent.join("unused-legacy"),
                &parent.join("unused-local"),
                &parent.join("unused-config"),
            );
        }
        let parent = app.path().local_data_dir().map_err(err)?.join("CosmoCode");
        initialize_at(
            &parent,
            &legacy_app_path(
                app.path().app_data_dir().map_err(err)?,
                app.path()
                    .data_dir()
                    .map_err(err)?
                    .join("com.photon.desktop"),
            )?,
            &legacy_app_path(
                app.path().app_local_data_dir().map_err(err)?,
                app.path()
                    .local_data_dir()
                    .map_err(err)?
                    .join("com.photon.desktop"),
            )?,
            &legacy_app_path(
                app.path().app_config_dir().map_err(err)?,
                app.path()
                    .config_dir()
                    .map_err(err)?
                    .join("com.photon.desktop"),
            )?,
        )
    })();
    match prepared {
        Ok(storage) => {
            app.manage(storage);
        }
        Err(error) => {
            app.manage(StorageStartupError(error));
        }
    }
    Ok(())
}
pub fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(error) = app.try_state::<StorageStartupError>() {
        return Err(error.0.clone());
    }
    Ok(app
        .try_state::<StoragePaths>()
        .ok_or("Storage is not initialized")?
        .root
        .clone())
}
pub fn database(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    Ok(root(app)?.join("database").join(name))
}
pub fn config(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    Ok(root(app)?.join("config").join(name))
}
pub(crate) fn workspace_db(root: &Path) -> Result<Connection, String> {
    let db = Connection::open_with_flags(
        root.join("database/workspace.sqlite3"),
        OpenFlags::SQLITE_OPEN_READ_WRITE,
    )
    .map_err(err)?;
    db.busy_timeout(Duration::from_secs(10)).map_err(err)?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS preferences(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS legacy_imports(origin TEXT NOT NULL,key TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(origin,key));").map_err(err)?;
    Ok(db)
}
mod credentials;
#[cfg(test)]
use credentials::PROTECTED_KEY_PREFIX;
use credentials::{clear_api_keys, decode_preference, encode_preference, SETTINGS_KEY};

fn valid_key(key: &str) -> bool {
    matches!(
        key,
        "photon-workspace-projects-v1"
            | "photon-workspace-settings-v1"
            | "photon-project-modes-v1"
            | "cosmocode-hardware-warning-dismissals-v1"
            | "cosmocode.skill-commands.v1"
            | "cosmocode.catalog-auto-updates.v1"
            | "cosmocode.catalog-seen-updates.v1"
            | "cosmocode.transfer-history.v1"
            | "cosmocode.download-notifications.v1"
            | "cosmocode.model-catalog-display.v1"
            | "cosmocode.model-runtime.v1"
            | "cosmocode.speech-settings.v1"
            | "cosmocode.compaction-settings.v1"
            | "cosmocode.image-settings.v1"
            | "cosmocode.audio-settings.v1"
            | "cosmocode.video-settings.v1"
            | "cosmocode.thinking-controls.v1"
            | "cosmocode.api-thinking-caps.v1"
            | "cosmocode.api-thinking-caps.v2"
            | "cosmocode-language-v1"
            | "cosmocode.project-emojis.v1"
            | "cosmocode.automations.v1"
            | "cosmocode-demo-rail-seeded-v1"
    )
}
fn validate(key: &str, value: &Value) -> Result<(), String> {
    if !valid_key(key) || serde_json::to_vec(value).map_err(err)?.len() > 4 * 1024 * 1024 {
        return Err("Invalid workspace preference".into());
    }
    let valid = match key {
        "photon-workspace-projects-v1" => value.as_array().is_some_and(|items| {
            items
                .iter()
                .all(|v| v["id"].is_string() && v["name"].is_string())
                && {
                    let mut ids = std::collections::HashSet::new();
                    items.iter().all(|v| ids.insert(v["id"].as_str().unwrap()))
                }
        }),
        "cosmocode-language-v1" => matches!(value.as_str(), Some("ru" | "en")),
        "cosmocode.project-emojis.v1" => value.as_array().is_some_and(|items| {
            items.len() <= 16
                && items.iter().all(|item| {
                    item.as_str()
                        .is_some_and(|emoji| !emoji.is_empty() && emoji.len() <= 128)
                })
        }),
        "cosmocode.automations.v1" => value.as_array().is_some_and(|items| {
            items.len() <= 100
                && items.iter().all(|v| {
                    v["id"].is_string() && v["name"].is_string() && v["prompt"].is_string()
                })
        }),
        "cosmocode.catalog-auto-updates.v1"
        | "cosmocode-demo-rail-seeded-v1"
        | "cosmocode.download-notifications.v1" => value.is_boolean(),
        "cosmocode.model-runtime.v1" => crate::model_runtime::validate_profiles(value),
        "cosmocode.speech-settings.v1" => crate::speech::valid_settings(value),
        "cosmocode.video-settings.v1" => value.as_object().is_some_and(|models| {
            models.len() <= 500
                && models.iter().all(|(model, settings)| {
                    !model.is_empty()
                        && model.len() <= 512
                        && settings.as_object().is_some_and(|fields| {
                            fields.iter().all(|(key, v)| match key.as_str() {
                                "resolution" => v.as_str().is_some_and(|s| {
                                    matches!(
                                        s,
                                        "256"
                                            | "480"
                                            | "720"
                                            | "360p"
                                            | "480p"
                                            | "540p"
                                            | "576p"
                                            | "720p"
                                            | "768p"
                                            | "1080p"
                                    )
                                }),
                                "aspect" => v.as_str().is_some_and(|s| {
                                    s.len() <= 8
                                        && s.split_once(':').is_some_and(|(a, b)| {
                                            a.parse::<u32>().is_ok_and(|n| n > 0)
                                                && b.parse::<u32>().is_ok_and(|n| n > 0)
                                        })
                                }),
                                "frames" => v.as_u64().is_some_and(|n| (1..=33).contains(&n)),
                                "fps" => v.as_u64().is_some_and(|n| (1..=24).contains(&n)),
                                "duration" => v.as_u64().is_some_and(|n| (1..=30).contains(&n)),
                                "count" => v.as_u64().is_some_and(|n| (1..=4).contains(&n)),
                                "steps" => v.as_u64().is_some_and(|n| (8..=60).contains(&n)),
                                "guidance" => v
                                    .as_f64()
                                    .is_some_and(|n| n.is_finite() && (1.0..=15.0).contains(&n)),
                                "threads" => v.as_u64().is_some_and(|n| (1..=32).contains(&n)),
                                "seed" => v
                                    .as_i64()
                                    .is_some_and(|n| (-1..=i32::MAX as i64).contains(&n)),
                                "quality" => v.as_str().is_some_and(|s| {
                                    matches!(
                                        s,
                                        "low" | "medium" | "high" | "standard" | "draft" | "hd"
                                    )
                                }),
                                _ => false,
                            })
                        })
                })
        }),
        "cosmocode.audio-settings.v1" => value.as_object().is_some_and(|models| {
            models.len() <= 500
                && models.iter().all(|(model, settings)| {
                    !model.is_empty()
                        && model.len() <= 512
                        && settings.as_object().is_some_and(|fields| {
                            fields.keys().all(|key| {
                                matches!(
                                    key.as_str(),
                                    "voice"
                                        | "outputFormat"
                                        | "speed"
                                        | "duration"
                                        | "count"
                                        | "language"
                                        | "lyrics"
                                )
                            }) && fields.get("voice").is_none_or(|v| {
                                v.is_null() || v.as_str().is_some_and(|s| s.len() <= 100)
                            }) && fields.get("language").is_none_or(|v| {
                                v.is_null()
                                    || v.as_str().is_some_and(|s| {
                                        s.len() <= 16
                                            && s.bytes()
                                                .all(|b| b.is_ascii_alphabetic() || b == b'-')
                                    })
                            }) && fields.get("lyrics").is_none_or(|v| {
                                v.is_null()
                                    || v.as_str().is_some_and(|s| {
                                        s.chars().count() <= 4000 && s.len() <= 12000
                                    })
                            }) && fields.get("outputFormat").is_none_or(|v| {
                                v.is_null()
                                    || v.as_str().is_some_and(|s| {
                                        ["wav", "mp3", "opus", "ogg", "flac"].contains(&s)
                                    })
                            }) && fields.get("duration").is_none_or(|v| {
                                v.is_null()
                                    || v.as_f64().is_some_and(|n| (0.5..=120.0).contains(&n))
                            }) && fields.get("count").is_none_or(|v| {
                                v.is_null() || v.as_u64().is_some_and(|n| (1..=4).contains(&n))
                            }) && fields.get("speed").is_none_or(|v| {
                                v.is_null()
                                    || v.as_f64().is_some_and(|speed| (0.5..=2.).contains(&speed))
                            })
                        })
                })
        }),
        "cosmocode.compaction-settings.v1" => value.as_object().is_some_and(|fields| {
            fields.len() <= 4
                && fields.keys().all(|k| {
                    matches!(
                        k.as_str(),
                        "useSharedModel" | "sharedModel" | "localModel" | "apiModel"
                    )
                })
                && fields.get("useSharedModel").is_some_and(|v| v.is_boolean())
                && ["sharedModel", "localModel", "apiModel"].iter().all(|k| {
                    fields
                        .get(*k)
                        .is_some_and(|v| v.as_str().is_some_and(|s| s.len() <= 512))
                })
        }),
        "cosmocode.image-settings.v1" => value.as_object().is_some_and(|models| {
            models.len() <= 500
                && models.iter().all(|(model, entry)| {
                    !model.is_empty()
                        && model.len() <= 512
                        && entry.as_object().is_some_and(|fields| {
                            fields.len() <= 6
                                && fields.keys().all(|k| {
                                    matches!(
                                        k.as_str(),
                                        "aspectRatio"
                                            | "resolution"
                                            | "size"
                                            | "quality"
                                            | "outputFormat"
                                            | "count"
                                    )
                                })
                                && [
                                    "aspectRatio",
                                    "resolution",
                                    "size",
                                    "quality",
                                    "outputFormat",
                                ]
                                .iter()
                                .all(|k| {
                                    fields.get(*k).is_none_or(|v| {
                                        v.is_null()
                                            || v.as_str()
                                                .is_some_and(|s| !s.is_empty() && s.len() <= 64)
                                    })
                                })
                                && fields.get("count").is_none_or(|v| {
                                    v.is_null() || v.as_u64().is_some_and(|n| (1..=16).contains(&n))
                                })
                        })
                })
        }),
        "cosmocode.thinking-controls.v1" => value.as_object().is_some_and(|profiles| {
            profiles.len() <= 1000
                && profiles.iter().all(|(model, profile)| {
                    !model.is_empty()
                        && model.len() <= 512
                        && profile.as_object().is_some_and(|fields| {
                            fields.len() <= 2
                                && fields
                                    .keys()
                                    .all(|key| matches!(key.as_str(), "enabled" | "level"))
                                && profile["enabled"].is_boolean()
                                && fields.get("level").is_none_or(|level| {
                                    level
                                        .as_str()
                                        .is_some_and(|s| !s.is_empty() && s.len() <= 128)
                                })
                        })
                })
        }),
        "cosmocode.api-thinking-caps.v1" | "cosmocode.api-thinking-caps.v2" => {
            value.as_object().is_some_and(|caps| {
                caps.len() <= 1000
                    && caps.iter().all(|(model, entry)| {
                        !model.is_empty()
                            && model.len() <= 512
                            && entry.as_object().is_some_and(|fields| {
                                fields.get("mode").and_then(|v| v.as_str()).is_some()
                                    && fields.get("values").and_then(|v| v.as_array()).is_some()
                            })
                    })
            })
        }
        "cosmocode.model-catalog-display.v1" => value.as_object().is_some_and(|display| {
            display.len() == 2
                && matches!(value["view"].as_str(), Some("list" | "grid" | "compact"))
                && matches!(value["pageSize"].as_str(), Some("4" | "12" | "24" | "48"))
        }),
        "cosmocode.transfer-history.v1" => value.as_array().is_some_and(|items| {
            items.len() <= 10000
                && items
                    .iter()
                    .filter(|item| !matches!(item["status"].as_str(), Some("running" | "paused")))
                    .count()
                    <= 200
                && items.iter().all(|item| {
                    item["id"]
                        .as_str()
                        .is_some_and(|id| !id.is_empty() && id.len() <= 180)
                        && item["name"].as_str().is_some_and(|name| name.len() <= 512)
                        && item["startedAt"].as_u64().is_some()
                        && matches!(
                            item["kind"].as_str(),
                            Some(
                                "model"
                                    | "library"
                                    | "speech"
                                    | "mcp"
                                    | "skill"
                                    | "catalog"
                                    | "engine"
                            )
                        )
                        && matches!(
                            item["status"].as_str(),
                            Some(
                                "running"
                                    | "paused"
                                    | "completed"
                                    | "failed"
                                    | "cancelled"
                                    | "interrupted"
                            )
                        )
                })
        }),
        "cosmocode.catalog-seen-updates.v1" => value.as_object().is_some_and(|items| {
            items.len() <= 256
                && items.iter().all(|(key, value)| {
                    (key.starts_with("mcp:") || key.starts_with("skill:"))
                        && key.len() <= 100
                        && value
                            .as_str()
                            .is_some_and(|s| !s.is_empty() && s.len() <= 128)
                })
        }),
        _ => value.is_object(),
    };
    if !valid {
        return Err(format!("Invalid stored preference: {key}"));
    }
    Ok(())
}
fn bootstrap_at(
    root: &Path,
    origin: &str,
    legacy: HashMap<String, Value>,
) -> Result<Value, String> {
    if ![
        "http://localhost:1420",
        "http://127.0.0.1:1420",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "tauri://localhost",
    ]
    .contains(&origin)
    {
        return Err("Unsupported legacy origin".into());
    }
    let legacy_settings = legacy.get(SETTINGS_KEY).cloned();
    let mut db = workspace_db(root)?;
    // Bootstrap imports/migrates settings after reading them. In WAL mode a
    // deferred read transaction cannot upgrade a stale snapshot while another
    // startup writer commits (SQLITE_BUSY_SNAPSHOT). Reserve the writer before
    // reading so the existing busy timeout can wait safely, without retrying
    // or clearing durable preferences.
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    for (key, value) in legacy {
        validate(&key, &value)?;
        let seen: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM legacy_imports WHERE origin=?1 AND key=?2)",
                params![origin, key],
                |r| r.get(0),
            )
            .map_err(err)?;
        if seen {
            continue;
        }
        let old: Option<String> = tx
            .query_row("SELECT value FROM preferences WHERE key=?1", [&key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        let merged = if key == "photon-workspace-projects-v1" {
            let mut projects = old
                .as_deref()
                .map(serde_json::from_str::<Value>)
                .transpose()
                .map_err(err)?
                .unwrap_or(json!([]));
            let entries = projects
                .as_array_mut()
                .ok_or("Invalid native project registry")?;
            for item in value.as_array().unwrap() {
                if !entries.iter().any(|v| v["id"] == item["id"]) {
                    entries.push(item.clone());
                }
            }
            Some(projects)
        } else if old.is_none() {
            Some(value.clone())
        } else {
            None
        };
        if let Some(merged) = merged {
            let encoded = encode_preference(&key, &merged)?;
            tx.execute("INSERT INTO preferences(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![key,encoded.to_string()]).map_err(err)?;
        }
        tx.execute(
            "INSERT INTO legacy_imports(origin,key,value) VALUES(?1,?2,?3)",
            params![origin, key, encode_preference(&key, &value)?.to_string()],
        )
        .map_err(err)?;
    }
    // Migrate plaintext settings and legacy copies in the same transaction as bootstrap.
    for table in ["preferences", "legacy_imports"] {
        let mut statement = tx
            .prepare(&format!("SELECT rowid,value FROM {table} WHERE key=?1"))
            .map_err(err)?;
        let rows = statement
            .query_map([SETTINGS_KEY], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        drop(statement);
        for (id, raw) in rows {
            let mut value: Value = serde_json::from_str(&raw).map_err(err)?;
            decode_preference(SETTINGS_KEY, &mut value)?;
            credentials::bind_legacy_keys(&mut value);
            let encoded = encode_preference(SETTINGS_KEY, &value)?;
            tx.execute(
                &format!("UPDATE {table} SET value=?1 WHERE rowid=?2"),
                params![encoded.to_string(), id],
            )
            .map_err(err)?;
        }
    }
    tx.commit().map_err(err)?;
    let mut values = serde_json::Map::new();
    let mut query = db
        .prepare("SELECT key,value FROM preferences")
        .map_err(err)?;
    let rows = query
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(err)?;
    for row in rows {
        let (key, text) = row.map_err(err)?;
        let mut value: Value = serde_json::from_str(&text).map_err(err)?;
        decode_preference(&key, &mut value)?;
        validate(&key, &value)?;
        if key == SETTINGS_KEY {
            let matches = legacy_settings.as_ref().is_some_and(|legacy| {
                let primary = &legacy["apiProvider"];
                let matches_key =
                    |a: &Value, b: &Value| a.as_str().is_none_or(|s| s.is_empty() || a == b);
                matches_key(&primary["apiKey"], &value["apiProvider"]["apiKey"])
                    && primary["providers"].as_object().is_none_or(|entries| {
                        entries.iter().all(|(id, entry)| {
                            matches_key(
                                &entry["apiKey"],
                                &value["apiProvider"]["providers"][id]["apiKey"],
                            )
                        })
                    })
            });
            values.insert("__legacyCredentialsDurable".into(), json!(matches));
            credentials::public_settings(&mut value);
        }
        values.insert(key, value);
    }
    Ok(Value::Object(values))
}
#[tauri::command]
pub fn workspace_bootstrap(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    legacy: HashMap<String, Value>,
) -> Result<Value, String> {
    let origin = window.url().map_err(err)?.origin().ascii_serialization();
    bootstrap_at(
        &root(&app)?,
        &origin,
        if is_portable_profile(&app)? {
            HashMap::new()
        } else {
            legacy
        },
    )
}
pub(crate) fn is_portable_profile(app: &tauri::AppHandle) -> Result<bool, String> {
    let profile: Value =
        serde_json::from_slice(&fs::read(root(app)?.join("profile.json")).map_err(err)?)
            .map_err(err)?;
    Ok(profile["migration"] == "portable-import")
}
#[tauri::command]
pub fn workspace_save(app: tauri::AppHandle, key: String, mut value: Value) -> Result<(), String> {
    validate(&key, &value)?;
    let mut db = workspace_db(&root(&app)?)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    if key == SETTINGS_KEY {
        let raw: Option<String> = tx
            .query_row(
                "SELECT value FROM preferences WHERE key=?1",
                [SETTINGS_KEY],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        let mut old = raw
            .map(|v| serde_json::from_str::<Value>(&v))
            .transpose()
            .map_err(err)?
            .unwrap_or(json!({}));
        decode_preference(SETTINGS_KEY, &mut old)?;
        credentials::merge_public_settings(&mut value, &old)?;
    }
    let encoded = encode_preference(&key, &value)?;
    tx.execute("INSERT INTO preferences(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![key,encoded.to_string()]).map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(())
}
pub(crate) fn preference(app: &tauri::AppHandle, key: &str) -> Result<Value, String> {
    use rusqlite::OptionalExtension;
    let db = workspace_db(&root(app)?)?;
    let text: Option<String> = db
        .query_row("SELECT value FROM preferences WHERE key=?1", [key], |row| {
            row.get(0)
        })
        .optional()
        .map_err(err)?;
    let mut value: Value = text
        .map(|text| serde_json::from_str(&text).map_err(err))
        .unwrap_or(Ok(Value::Null))?;
    decode_preference(key, &mut value)?;
    Ok(value)
}
#[tauri::command]
pub fn storage_info(app: tauri::AppHandle) -> Result<Value, String> {
    // A packaged development host can redirect AppData. Show the real location
    // that Explorer sees, rather than an alias visible only to this process.
    let root = directory_to_open(&root(&app)?, false)?;
    let import_error = fs::read(root.join("last-import-error.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| value["message"].as_str().map(str::to_owned));
    Ok(
        json!({"root":root,"database":root.join("database"),"backups":root.join("backups"),"skills":root.join("skills"),"mcp":root.join("mcp"),"modelsManagedBy":"CosmoCode","legacyRetained":true,"schemaVersion":1,"hasPreviousProfile":root.join("previous-profile.json").is_file(),"importError":import_error}),
    )
}
#[tauri::command]
pub fn storage_open(app: tauri::AppHandle, backups: bool) -> Result<(), String> {
    let path = directory_to_open(&root(&app)?, backups)?;
    open_directory(&app, &path)
}
fn backup_directory(root: &Path) -> Result<PathBuf, String> {
    let canonical = root
        .canonicalize()
        .map_err(|e| format!("Data folder is unavailable: {e}"))?;
    let backups = canonical.join("backups");
    fs::create_dir_all(&backups).map_err(|e| format!("Cannot create backup folder: {e}"))?;
    let backups = backups.canonicalize().map_err(err)?;
    if backups.parent() != Some(canonical.as_path()) {
        return Err("Backup folder must stay inside the active profile".into());
    }
    Ok(backups)
}
// Explorer does not accept every Win32 extended-length path understood by Rust.
pub(crate) fn shell_path(path: &Path) -> Result<PathBuf, String> {
    let text = path
        .to_str()
        .ok_or("Folder path cannot be represented for the system file manager")?;
    if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
        return Ok(PathBuf::from(format!(r"\\{unc}")));
    }
    Ok(PathBuf::from(text.strip_prefix(r"\\?\").unwrap_or(text)))
}
fn directory_to_open(root: &Path, backups: bool) -> Result<PathBuf, String> {
    let path = if backups {
        backup_directory(root)?
    } else {
        root.canonicalize().map_err(err)?
    };
    if !path.is_dir() {
        return Err("The requested data location is not a folder".into());
    }
    shell_path(&path)
}
pub(crate) fn resolved_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    directory_to_open(&root(app)?, false)
}
pub(crate) fn open_directory(app: &tauri::AppHandle, path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let windows =
            std::env::var_os("SystemRoot").ok_or("Windows system folder is unavailable")?;
        // Fixed executable + one validated directory argument. No shell/association dispatch.
        std::process::Command::new(PathBuf::from(windows).join("explorer.exe"))
            .arg(path)
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|e| format!("Cannot open File Explorer: {e}"))?;
        let _ = app;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        app.opener()
            .open_path(path.to_string_lossy().into_owned(), None::<&str>)
            .map_err(err)
    }
}
fn backup_at(root: &Path) -> Result<PathBuf, String> {
    let parent = backup_directory(root)?;
    let name = format!("snapshot-{}", stamp());
    let stage = parent.join(format!(".{name}.partial"));
    fs::create_dir(&stage).map_err(err)?;
    let mut manifest = Vec::new();
    snapshot_tree_mode(root, &stage, &mut manifest, true)?;
    write_new(
        &stage.join("manifest.json.pending"),
        &json_bytes(
            &json!({"schemaVersion":1,"complete":true,"files":manifest,"reinstallableMcpExcluded":["mcp/packages","mcp/runtimes","mcp/cache"]}),
        )?,
    )?;
    let target = parent.join(name);
    publish_directory(&stage, &target)?;
    fs::rename(
        target.join("manifest.json.pending"),
        target.join("manifest.json"),
    )
    .map_err(err)?;
    Ok(target)
}
#[tauri::command]
pub async fn storage_backup(app: tauri::AppHandle) -> Result<String, String> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        backup_at(&root)
            .and_then(|path| shell_path(&path))
            .map(|path| path.to_string_lossy().into_owned())
    })
    .await
    .map_err(err)?
}

// Opt-in integration probe for the real native commands. No prompts/content in reports.
#[cfg(debug_assertions)]
pub fn verify_native(app: &tauri::AppHandle, report_path: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result=async{
            let root=root(&app)?;
            let data_path=directory_to_open(&root,false)?;
            let backup_path=directory_to_open(&root,true)?;
            if std::env::var_os("COSMOCODE_VERIFY_STORAGE_OPEN_FOLDERS").is_some(){
                storage_open(app.clone(),false)?;storage_open(app.clone(),true)?;
            }
            let snapshot=PathBuf::from(storage_backup(app.clone()).await?);
            let manifest:Value=serde_json::from_slice(&fs::read(snapshot.join("manifest.json")).map_err(err)?).map_err(err)?;
            let files=manifest["files"].as_array().ok_or("Backup manifest missing files")?;
            for file in files{
                let path=snapshot.join(file["path"].as_str().ok_or("Invalid manifest path")?);
                if hash(&path)?!=file["sha256"].as_str().ok_or("Invalid manifest hash")?{return Err("Native backup checksum mismatch".into());}
                if sqlite(&path){verify_db(&path)?;}
            }
            Ok::<Value,String>(json!({"ok":manifest["complete"]==true,"dataPath":data_path,"backupPath":backup_path,"snapshot":snapshot,"verifiedFiles":files.len(),"folderCommandsDispatched":std::env::var_os("COSMOCODE_VERIFY_STORAGE_OPEN_FOLDERS").is_some()}))
        }.await;
        let report = match result {
            Ok(value) => value,
            Err(error) => json!({"ok":false,"error":error}),
        };
        let success = report["ok"] == true;
        let written =
            json_bytes(&report).and_then(|bytes| fs::write(&report_path, bytes).map_err(err));
        app.exit(if success && written.is_ok() { 0 } else { 1 });
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deferred_bootstrap_snapshot_cannot_upgrade_after_another_writer() {
        use rusqlite::TransactionBehavior;
        let dir = crate::runtime_install::TempDir::new(
            &std::env::temp_dir(),
            ".bootstrap-snapshot-test-",
        )
        .unwrap();
        let root = dir.path();
        fs::create_dir(root.join("database")).unwrap();
        Connection::open(root.join("database/workspace.sqlite3")).unwrap();
        let mut first = workspace_db(root).unwrap();
        let second = workspace_db(root).unwrap();
        first
            .execute(
                "INSERT INTO preferences(key,value) VALUES(?1,?2)",
                params![SETTINGS_KEY, "{}"],
            )
            .unwrap();
        let read = first
            .transaction_with_behavior(TransactionBehavior::Deferred)
            .unwrap();
        let _: String = read
            .query_row(
                "SELECT value FROM preferences WHERE key=?1",
                [SETTINGS_KEY],
                |r| r.get(0),
            )
            .unwrap();
        second
            .execute(
                "INSERT INTO preferences(key,value) VALUES('cosmocode-language-v1','\"ru\"')",
                [],
            )
            .unwrap();
        let err = read
            .execute(
                "UPDATE preferences SET value='{}' WHERE key=?1",
                [SETTINGS_KEY],
            )
            .unwrap_err();
        match err {
            rusqlite::Error::SqliteFailure(code, _) => {
                assert_eq!(code.extended_code, rusqlite::ffi::SQLITE_BUSY_SNAPSHOT)
            }
            other => panic!("{other}"),
        };
    }
    #[test]
    fn concurrent_bootstrap_preserves_preferences_and_does_not_fail_busy() {
        let dir =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), ".bootstrap-writer-test-")
                .unwrap();
        let root = dir.path();
        fs::create_dir(root.join("database")).unwrap();
        Connection::open(root.join("database/workspace.sqlite3")).unwrap();
        let db = workspace_db(root).unwrap();
        let settings = serde_json::json!({"theme":"dark","localModel":"qwen3.5:4b"});
        db.execute(
            "INSERT INTO preferences(key,value) VALUES(?1,?2)",
            params![SETTINGS_KEY, settings.to_string()],
        )
        .unwrap();
        drop(db);
        let path = root.to_path_buf();
        let (started_tx, started_rx) = std::sync::mpsc::channel();
        let writer = std::thread::spawn(move || {
            let mut db = workspace_db(&path).unwrap();
            started_tx.send(()).unwrap();
            for i in 0..200 {
                let tx = db
                    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                    .unwrap();
                tx.execute("INSERT INTO preferences(key,value) VALUES('cosmocode-language-v1',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",[if i%2==0{"\"en\""}else{"\"ru\""}]).unwrap();
                std::thread::sleep(Duration::from_millis(2));
                tx.commit().unwrap();
                std::thread::yield_now();
            }
        });
        started_rx.recv().unwrap();
        let mut errors = Vec::new();
        for _ in 0..30 {
            match bootstrap_at(root, "http://tauri.localhost", HashMap::new()) {
                Ok(v) => assert_eq!(v[SETTINGS_KEY]["localModel"], "qwen3.5:4b"),
                Err(e) => errors.push(e),
            }
        }
        writer.join().unwrap();
        assert!(
            errors.is_empty(),
            "Concurrent bootstrap error(s): {errors:?}"
        );
    }
    #[test]
    fn recent_project_emojis_are_bounded() {
        let key = "cosmocode.project-emojis.v1";
        assert!(validate(key, &serde_json::json!(["🚀", "❤️"])).is_ok());
        assert!(validate(key, &serde_json::json!([])).is_ok());
        assert!(validate(key, &serde_json::json!([0])).is_err());
        assert!(validate(key, &serde_json::json!([""])).is_err());
        assert!(validate(key, &serde_json::json!(vec!["🚀"; 17])).is_err());
        assert!(validate(key, &serde_json::json!(["x".repeat(129)])).is_err());
    }
    #[test]
    fn renamed_bundle_retains_legacy_sources_and_diagnostic_profiles_are_isolated() {
        let base = fixture();
        let legacy = base.join("legacy-app-id");
        let current = base.join("new-app-id");
        assert_eq!(
            legacy_app_path(current.clone(), legacy.clone()).unwrap(),
            current
        );
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("keep.txt"), b"existing data").unwrap();
        assert_eq!(
            legacy_app_path(current.clone(), legacy.clone()).unwrap(),
            legacy
        );
        assert!(prepare_verification_profile(&legacy).is_err());
        assert_eq!(fs::read(legacy.join("keep.txt")).unwrap(), b"existing data");
        let diagnostic = base.join("diagnostic");
        prepare_verification_profile(&diagnostic).unwrap();
        prepare_verification_profile(&diagnostic).unwrap();
        assert!(prepare_verification_profile(Path::new("relative-profile")).is_err());
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn thinking_preferences_accept_toggle_and_native_levels() {
        let key = "cosmocode.thinking-controls.v1";
        for value in [
            json!({}),
            json!({"qwen3:8b":{"enabled":false}}),
            json!({"gpt-oss:20b":{"enabled":true,"level":"high"}}),
        ] {
            assert!(validate(key, &value).is_ok());
        }
        for value in [
            json!(null),
            json!({"model":{"enabled":"false"}}),
            json!({"model":{"enabled":true,"level":false}}),
            json!({"model":{"enabled":true,"extra":1}}),
        ] {
            assert!(validate(key, &value).is_err());
        }
    }
    #[test]
    fn catalog_display_preferences_store_only_layout_and_page_size() {
        let key = "cosmocode.model-catalog-display.v1";
        for view in ["list", "grid", "compact"] {
            for page_size in ["4", "12", "24", "48"] {
                assert!(validate(key, &json!({"view":view,"pageSize":page_size})).is_ok());
            }
        }
        for value in [
            json!({"view":"other","pageSize":"12"}),
            json!({"view":"grid","pageSize":"0"}),
            json!({"view":"list","pageSize":"12","sort":"newest"}),
            json!(null),
        ] {
            assert!(validate(key, &value).is_err());
        }
    }
    #[test]
    fn transfer_history_accepts_bounded_receipts_and_rejects_bad_records() {
        let key = "cosmocode.transfer-history.v1";
        let receipt = json!({"id":"model:test","resourceId":"qwen3.5:4b","kind":"model","name":"Qwen3.5 4B","operation":"download","status":"completed","startedAt":1700000000000_u64,"completedAt":1700000001000_u64,"downloadedBytes":10,"totalBytes":10});
        assert!(validate(key, &json!([receipt.clone()])).is_ok());
        let mut paused = receipt.clone();
        paused["status"] = json!("paused");
        assert!(validate(key, &json!([paused.clone()])).is_ok());
        let mut history = vec![receipt.clone(); 200];
        history.push(paused);
        assert!(validate(key, &json!(history)).is_ok());
        assert!(validate(key, &json!([])).is_ok());
        assert!(validate(key, &json!([{"id":"bad","kind":"unknown"}])).is_err());
        assert!(validate(key, &json!(vec![receipt; 201])).is_err());
    }
    #[test]
    fn catalog_seen_updates_accepts_versions_and_rejects_invalid_preferences() {
        let key = "cosmocode.catalog-seen-updates.v1";
        assert!(validate(
            key,
            &serde_json::json!({"mcp:context7":"4.4.2","skill:json-canvas":"a".repeat(40)})
        )
        .is_ok());
        for value in [
            serde_json::json!(false),
            serde_json::json!({"other:key":"1"}),
            serde_json::json!({"mcp:context7":true}),
            serde_json::json!({"mcp:context7":""}),
        ] {
            assert!(validate(key, &value).is_err());
        }
    }
    fn fixture() -> PathBuf {
        let root = std::env::temp_dir()
            .join("cosmocode-storage-tests")
            .join(stamp());
        fs::create_dir_all(&root).unwrap();
        root.canonicalize().unwrap()
    }
    fn open(root: &Path) -> Result<StoragePaths, String> {
        initialize_at(
            &root.join("new"),
            &root.join("old"),
            &root.join("local"),
            &root.join("old"),
        )
    }
    #[cfg(windows)]
    #[test]
    fn api_keys_migrate_without_losing_settings_and_survive_reopen() {
        let base = fixture();
        let profile = open(&base).unwrap();
        let original = json!({"apiProvider":{"apiKey":"primary-test-secret","providers":{"openai":{"apiKey":"provider-test-secret","model":"example"}}},"obsidianVaultPath":"example"});
        let db = workspace_db(&profile.root).unwrap();
        db.execute(
            "INSERT INTO preferences(key,value) VALUES(?1,?2)",
            params![SETTINGS_KEY, original.to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO legacy_imports(origin,key,value) VALUES(?1,?2,?3)",
            params!["test", SETTINGS_KEY, original.to_string()],
        )
        .unwrap();
        drop(db);
        let loaded = bootstrap_at(&profile.root, "http://tauri.localhost", HashMap::new()).unwrap();
        assert!(!loaded.to_string().contains("test-secret"));
        assert!(loaded[SETTINGS_KEY]["apiProvider"]["hasCredential"]
            .as_bool()
            .unwrap());
        assert_eq!(
            loaded[SETTINGS_KEY]["obsidianVaultPath"],
            original["obsidianVaultPath"]
        );
        let db = workspace_db(&profile.root).unwrap();
        for table in ["preferences", "legacy_imports"] {
            let stored: String = db
                .query_row(
                    &format!("SELECT value FROM {table} WHERE key=?1"),
                    [SETTINGS_KEY],
                    |r| r.get(0),
                )
                .unwrap();
            assert!(
                !stored.contains("primary-test-secret") && !stored.contains("provider-test-secret")
            );
            assert!(stored.contains(PROTECTED_KEY_PREFIX));
        }
        drop(db);
        let loaded = bootstrap_at(&profile.root, "http://tauri.localhost", HashMap::new()).unwrap();
        assert!(!loaded.to_string().contains("test-secret"));
        assert!(loaded[SETTINGS_KEY]["apiProvider"]["hasCredential"]
            .as_bool()
            .unwrap());
        assert_eq!(
            loaded[SETTINGS_KEY]["obsidianVaultPath"],
            original["obsidianVaultPath"]
        );
    }
    #[test]
    fn migrates_wal_and_files_with_verified_backup_and_retains_source() {
        let base = fixture();
        let old = base.join("old");
        fs::create_dir_all(old.join("skills/example")).unwrap();
        fs::write(old.join("skills/example/SKILL.md"), "ORIGINAL SKILL").unwrap();
        fs::create_dir_all(old.join("personal-note-files/note")).unwrap();
        fs::write(old.join("personal-note-files/note/file.txt"), "ATTACHMENT").unwrap();
        fs::create_dir_all(base.join("local/speech")).unwrap();
        fs::write(base.join("local/speech/model.bin"), b"MODEL").unwrap();
        fs::write(old.join("adapters.json"), b"{}").unwrap();
        let db = Connection::open(old.join("chat-history.sqlite3")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE messages(text TEXT); INSERT INTO messages VALUES('WAL_COMMITTED');").unwrap();
        let profile = open(&base).unwrap();
        let copied = Connection::open(profile.root.join("database/chat-history.sqlite3")).unwrap();
        assert_eq!(
            copied
                .query_row("SELECT text FROM messages", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "WAL_COMMITTED"
        );
        assert_eq!(
            fs::read(profile.root.join("skills/example/SKILL.md")).unwrap(),
            b"ORIGINAL SKILL"
        );
        assert_eq!(
            fs::read(profile.root.join("speech/model.bin")).unwrap(),
            b"MODEL"
        );
        assert!(profile.root.join("config/adapters.json").is_file());
        assert!(!profile.root.join("chat-history.sqlite3-wal").exists());
        assert!(!profile.root.join("chat-history.sqlite3-shm").exists());
        assert!(profile
            .root
            .join("backups/initial-migration/manifest.json")
            .is_file());
        assert!(old.join("chat-history.sqlite3").is_file());
        assert!(old.join("skills/example/SKILL.md").is_file());
        assert!(open(&base).is_err(), "second writer must be refused");
        drop(profile);
        fs::write(old.join("skills/example/SKILL.md"), "OLD_CHANGED").unwrap();
        let again = open(&base).unwrap();
        assert_eq!(
            fs::read(again.root.join("skills/example/SKILL.md")).unwrap(),
            b"ORIGINAL SKILL"
        );
    }
    #[test]
    fn failed_migration_and_unreadable_profiles_never_publish_empty_replacements() {
        let base = fixture();
        fs::create_dir_all(base.join("old")).unwrap();
        fs::write(base.join("old/chat-history.sqlite3"), "CORRUPT").unwrap();
        assert!(open(&base).is_err());
        assert!(!base.join("new/UserData").exists());
        assert_eq!(
            fs::read(base.join("old/chat-history.sqlite3")).unwrap(),
            b"CORRUPT"
        );
        let base = fixture();
        let profile = open(&base).unwrap();
        let db = profile.root.join("database/workspace.sqlite3");
        drop(profile);
        fs::write(&db, "CORRUPT").unwrap();
        assert!(open(&base).is_err());
        assert_eq!(fs::read(db).unwrap(), b"CORRUPT");
    }
    #[test]
    fn origins_merge_projects_once_and_do_not_restore_intentionally_deleted_projects() {
        let base = fixture();
        let profile = open(&base).unwrap();
        let key = "photon-workspace-projects-v1";
        let packaged = HashMap::from([(key.into(), json!([]))]);
        bootstrap_at(&profile.root, "http://tauri.localhost", packaged).unwrap();
        let legacy = HashMap::from([(
            key.into(),
            json!([{"id":"p1","name":"Original","rootPath":"D:/project"}]),
        )]);
        let loaded = bootstrap_at(&profile.root, "http://localhost:1420", legacy.clone()).unwrap();
        assert_eq!(loaded[key][0]["id"], "p1");
        let db = workspace_db(&profile.root).unwrap();
        db.execute("UPDATE preferences SET value='[]' WHERE key=?1", [key])
            .unwrap();
        assert_eq!(
            bootstrap_at(&profile.root, "http://localhost:1420", legacy).unwrap()[key],
            json!([])
        );
        let count: i64 = db
            .query_row("SELECT count(*) FROM legacy_imports", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 2);
    }
    #[test]
    fn bad_imports_are_atomic_and_native_settings_take_precedence() {
        let base = fixture();
        let profile = open(&base).unwrap();
        let key = "photon-workspace-settings-v1";
        let first = HashMap::from([(
            key.into(),
            json!({"theme":"dark","completionSound":{"enabled":true,"id":"soft","volume":175}}),
        )]);
        bootstrap_at(&profile.root, "http://tauri.localhost", first).unwrap();
        let second = HashMap::from([(key.into(), json!({"theme":"light"}))]);
        assert_eq!(
            bootstrap_at(&profile.root, "http://localhost:1420", second).unwrap()[key]["theme"],
            "dark"
        );
        assert_eq!(
            workspace_db(&profile.root)
                .unwrap()
                .query_row("SELECT value FROM preferences WHERE key=?1", [key], |r| {
                    r.get::<_, String>(0)
                })
                .map(
                    |s| serde_json::from_str::<Value>(&s).unwrap()["completionSound"]["volume"]
                        .clone()
                )
                .unwrap(),
            json!(175)
        );
        let bad = HashMap::from([("photon-workspace-projects-v1".into(), json!("not an array"))]);
        assert!(bootstrap_at(&profile.root, "http://localhost:1420", bad).is_err());
        assert!(validate("api-key", &json!("secret")).is_err());
        assert!(validate(
            "photon-workspace-projects-v1",
            &json!([{"id":"p","name":"one"},{"id":"p","name":"two"}])
        )
        .is_err());
    }
    #[test]
    fn snapshot_can_be_restored_with_integrity_and_does_not_recurse_into_backups() {
        let base = fixture();
        let profile = open(&base).unwrap();
        fs::write(
            profile.root.join("documents/example.txt"),
            "PERSONAL_DOCUMENT",
        )
        .unwrap();
        let backup = profile.root.join("backups/test");
        let mut manifest = Vec::new();
        snapshot_tree(&profile.root, &backup, &mut manifest).unwrap();
        assert!(!backup.join("backups").exists());
        assert!(!backup.join("cache").exists());
        let restored = base.join("restored");
        let mut ignored = Vec::new();
        snapshot_tree(&backup, &restored, &mut ignored).unwrap();
        verify_db(&restored.join("database/workspace.sqlite3")).unwrap();
        for item in manifest {
            let relative = item["path"].as_str().unwrap();
            assert_eq!(
                hash(&restored.join(relative)).unwrap(),
                item["sha256"].as_str().unwrap()
            );
        }
    }
    #[test]
    fn folder_commands_use_shell_compatible_paths_and_recreate_only_backup_folder() {
        let base = fixture();
        let root = base.join("Profile with spaces — данные");
        fs::create_dir(&root).unwrap();
        let opened = directory_to_open(&root, true).unwrap();
        assert!(opened.is_dir());
        assert!(!opened.to_string_lossy().starts_with(r"\\?\"));
        assert_eq!(
            shell_path(Path::new(r"\\?\C:\Users\Example\UserData")).unwrap(),
            PathBuf::from(r"C:\Users\Example\UserData")
        );
        assert_eq!(
            shell_path(Path::new(r"\\?\UNC\server\share\data")).unwrap(),
            PathBuf::from(r"\\server\share\data")
        );
        assert!(directory_to_open(&base.join("missing"), true).is_err());
        assert!(!base.join("missing").exists());
    }
    #[test]
    fn actual_backup_workflow_creates_parent_and_publishes_verified_snapshot() {
        let base = fixture();
        let root = base.join("active");
        fs::create_dir_all(root.join("database")).unwrap();
        let db = Connection::open(root.join("database/workspace.sqlite3")).unwrap();
        db.execute_batch("CREATE TABLE sample(value TEXT); INSERT INTO sample VALUES('saved');")
            .unwrap();
        drop(db);
        fs::write(root.join("document.txt"), "original").unwrap();
        assert!(!root.join("backups").exists());
        let snapshot = backup_at(&root).unwrap();
        let manifest: Value =
            serde_json::from_slice(&fs::read(snapshot.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest["complete"], true);
        verify_db(&snapshot.join("database/workspace.sqlite3")).unwrap();
        assert_eq!(
            fs::read(snapshot.join("document.txt")).unwrap(),
            b"original"
        );
        assert!(!fs::read_dir(root.join("backups"))
            .unwrap()
            .any(|entry| entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".partial")));
    }
    #[test]
    fn failed_backup_is_never_published_as_complete() {
        let base = fixture();
        let root = base.join("active");
        fs::create_dir(&root).unwrap();
        fs::write(root.join("corrupt.sqlite3"), "damaged").unwrap();
        assert!(backup_at(&root).is_err());
        assert_eq!(fs::read(root.join("corrupt.sqlite3")).unwrap(), b"damaged");
        for entry in fs::read_dir(root.join("backups")).unwrap() {
            let path = entry.unwrap().path();
            assert!(path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .ends_with(".partial"));
            assert!(!path.join("manifest.json").exists());
        }
    }
}
#[cfg(test)]
mod mcp_backup_tests {
    use super::*;
    #[test]
    fn backup_keeps_mcp_data_and_excludes_reinstallable_environments() {
        let base = std::env::temp_dir()
            .join("cosmocode-storage-tests")
            .join(stamp());
        let root = base.join("profile");
        for folder in [
            "mcp/data",
            "mcp/packages/memory",
            "mcp/runtimes/python",
            "mcp/cache",
            "config",
        ] {
            fs::create_dir_all(root.join(folder)).unwrap();
        }
        fs::write(root.join("mcp/data/memory.jsonl"), "USER KNOWLEDGE").unwrap();
        fs::write(root.join("config/mcp-github.dpapi"), "ENCRYPTED FIXTURE").unwrap();
        for file in [
            "mcp/packages/memory/server.js",
            "mcp/runtimes/python/python.exe",
            "mcp/cache/cache.bin",
        ] {
            fs::write(root.join(file), "REINSTALLABLE").unwrap();
        }
        let backup = backup_at(&root).unwrap();
        assert_eq!(
            fs::read_to_string(backup.join("mcp/data/memory.jsonl")).unwrap(),
            "USER KNOWLEDGE"
        );
        assert!(backup.join("config/mcp-github.dpapi").exists());
        for folder in ["mcp/packages", "mcp/runtimes", "mcp/cache"] {
            assert!(!backup.join(folder).exists());
            assert!(root.join(folder).exists());
        }
        let manifest: Value =
            serde_json::from_slice(&fs::read(backup.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(
            manifest["reinstallableMcpExcluded"]
                .as_array()
                .unwrap()
                .len(),
            3
        );
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn image_settings_and_engine_transfer_preferences_validate() {
        let valid_img = serde_json::json!({
            "api:openai:gpt-image-2": {
                "aspectRatio": "16:9",
                "quality": "high",
                "outputFormat": "PNG",
                "count": 2
            },
            "local-image:qwen-image-2.1": {
                "count": 1
            }
        });
        assert!(validate("cosmocode.image-settings.v1", &valid_img).is_ok());

        let bad_count = serde_json::json!({
            "api:openai:gpt-image-2": { "count": 99 }
        });
        assert!(validate("cosmocode.image-settings.v1", &bad_count).is_err());

        let bad_field = serde_json::json!({
            "api:openai:gpt-image-2": { "unknown": "x" }
        });
        assert!(validate("cosmocode.image-settings.v1", &bad_field).is_err());

        let valid_engine_transfer = serde_json::json!([
            {
                "id": "engine:sd-1",
                "resourceId": "sd-engine",
                "kind": "engine",
                "name": "stable-diffusion.cpp",
                "operation": "install",
                "status": "running",
                "startedAt": 1700000000000u64,
                "downloadedBytes": 100,
                "totalBytes": 1000
            }
        ]);
        assert!(validate("cosmocode.transfer-history.v1", &valid_engine_transfer).is_ok());
    }
}

/// Provider identifier and configured endpoint are checked in native code before key use.
pub(crate) fn provider_credential(
    app: &tauri::AppHandle,
    provider_id: &str,
    base_url: &str,
) -> Result<String, String> {
    credentials::credential_from_settings(&preference(app, SETTINGS_KEY)?, provider_id, base_url)
}
pub(crate) fn provider_model_credential(
    app: &tauri::AppHandle,
    provider_id: &str,
    base_url: &str,
    model_id: &str,
) -> Result<String, String> {
    let settings = preference(app, SETTINGS_KEY).map_err(|_| "audio_provider_credential")?;
    if credentials::model_disabled(&settings, provider_id, model_id) {
        return Err("audio_model_disabled".into());
    }
    credentials::credential_from_settings(&settings, provider_id, base_url)
        .map_err(|_| "audio_provider_credential".into())
}
pub(crate) fn audio_provider_credential(
    app: &tauri::AppHandle,
    provider_id: &str,
    base_url: &str,
    model_id: &str,
) -> Result<String, String> {
    provider_model_credential(app, provider_id, base_url, model_id)
}
#[tauri::command]
pub fn api_set_credential(
    app: tauri::AppHandle,
    provider_id: String,
    base_url: String,
    key: String,
) -> Result<Value, String> {
    set_credential_at(&root(&app)?, provider_id, base_url, key)
}
fn set_credential_at(
    root: &Path,
    provider_id: String,
    base_url: String,
    key: String,
) -> Result<Value, String> {
    if provider_id.is_empty()
        || provider_id.len() > 100
        || !provider_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
        || key.len() > 8192
        || key.chars().any(char::is_control)
    {
        return Err("CREDENTIAL_INVALID".into());
    }
    let mut db = workspace_db(root)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let raw: String = tx
        .query_row(
            "SELECT value FROM preferences WHERE key=?1",
            [SETTINGS_KEY],
            |r| r.get(0),
        )
        .map_err(err)?;
    let mut settings: Value = serde_json::from_str(&raw).map_err(err)?;
    decode_preference(SETTINGS_KEY, &mut settings)?;
    let provider = &mut settings["apiProvider"];
    if !provider["providers"][&provider_id].is_object()
        || provider["providers"][&provider_id]["baseUrl"] != base_url
    {
        return Err("CREDENTIAL_ENDPOINT_CHANGED".into());
    }
    let revision = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
        .to_string();
    let entry = &mut provider["providers"][&provider_id];
    entry["apiKey"] = json!(key.trim());
    entry["credentialBaseUrl"] = json!(base_url);
    entry["credentialRevision"] = json!(revision);
    if provider["preset"] == provider_id {
        provider["apiKey"] = json!(key.trim());
        provider["credentialBaseUrl"] = json!(base_url);
        provider["credentialRevision"] = json!(revision);
    }
    let encoded = encode_preference(SETTINGS_KEY, &settings)?;
    tx.execute(
        "UPDATE preferences SET value=?1 WHERE key=?2",
        params![encoded.to_string(), SETTINGS_KEY],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(json!({"hasCredential": !key.trim().is_empty(), "credentialRevision":revision}))
}

#[cfg(test)]
mod credential_write_tests {
    use super::*;
    #[cfg(windows)]
    #[test]
    fn write_only_credential_changes_are_atomic_and_return_metadata_only() {
        let temp = crate::runtime_install::TempDir::new(
            &std::env::temp_dir(),
            "cosmocode-credential-write-",
        )
        .unwrap();
        let root = temp.path();
        fs::create_dir(root.join("database")).unwrap();
        Connection::open(root.join("database/workspace.sqlite3")).unwrap();
        let original = json!({"theme":"light","apiProvider":{"preset":"custom","baseUrl":"http://localhost:9988/v1","providers":{"custom":{"baseUrl":"http://localhost:9988/v1","model":"fixture"},"openai":{"baseUrl":"https://api.openai.com/v1","apiKey":"other-synthetic-secret","credentialBaseUrl":"https://api.openai.com/v1"}}}});
        let db = workspace_db(root).unwrap();
        db.execute(
            "INSERT INTO preferences(key,value) VALUES(?1,?2)",
            params![
                SETTINGS_KEY,
                encode_preference(SETTINGS_KEY, &original)
                    .unwrap()
                    .to_string()
            ],
        )
        .unwrap();
        drop(db);
        let metadata = set_credential_at(
            root,
            "custom".into(),
            "http://localhost:9988/v1".into(),
            "synthetic-new-key".into(),
        )
        .unwrap();
        assert_eq!(metadata["hasCredential"], true);
        assert!(!metadata.to_string().contains("synthetic"));
        assert!(metadata.get("apiKey").is_none());
        let read = || {
            let db = workspace_db(root).unwrap();
            let raw: String = db
                .query_row(
                    "SELECT value FROM preferences WHERE key=?1",
                    [SETTINGS_KEY],
                    |r| r.get(0),
                )
                .unwrap();
            assert!(!raw.contains("synthetic"));
            let mut v: Value = serde_json::from_str(&raw).unwrap();
            decode_preference(SETTINGS_KEY, &mut v).unwrap();
            v
        };
        let saved = read();
        assert_eq!(
            credentials::credential_from_settings(&saved, "custom", "http://localhost:9988/v1")
                .unwrap(),
            "synthetic-new-key"
        );
        assert_eq!(saved["theme"], "light");
        assert_eq!(
            saved["apiProvider"]["providers"]["openai"]["apiKey"],
            "other-synthetic-secret"
        );
        assert!(set_credential_at(
            root,
            "custom".into(),
            "https://wrong.invalid/v1".into(),
            "bad".into()
        )
        .is_err());
        assert_eq!(read(), saved);
        set_credential_at(
            root,
            "custom".into(),
            "http://localhost:9988/v1".into(),
            String::new(),
        )
        .unwrap();
        assert_eq!(
            credentials::credential_from_settings(&read(), "custom", "http://localhost:9988/v1")
                .unwrap(),
            ""
        );
    }
}

#[cfg(test)]
mod audio_settings_validation_tests {
    use super::*;
    #[test]
    fn video_preferences_allow_valid_model_specific_settings_and_reject_unknown_fields() {
        let key = "cosmocode.video-settings.v1";
        let valid = json!({"video-gen:wan21-13-q4_k_m":{"resolution":"256","aspect":"1:1","frames":9,"fps":16,"count":1,"steps":12,"guidance":4.5,"threads":2,"seed":123},"api:openrouter:example/video":{"resolution":"720p","aspect":"16:9","duration":3,"count":1,"quality":"high","seed":43}});
        assert!(validate(key, &valid).is_ok());
        for bad in [
            json!({"m":{"steps":61}}),
            json!({"m":{"threads":0}}),
            json!({"m":{"guidance":99}}),
            json!({"m":{"temperature":0.8}}),
            json!({"m":{"seed":-2}}),
            json!({"m":{"seed":"42"}}),
            json!({"m":{"quality":"unknown"}}),
            json!({"m":{"resolution":"4096p"}}),
        ] {
            assert!(validate(key, &bad).is_err());
        }
        assert!(validate(key, &json!({})).is_ok());
        let root = std::env::temp_dir().join(format!(
            "cosmocode-video-pref-test-{}-{}",
            std::process::id(),
            stamp()
        ));
        fs::create_dir_all(root.join("database")).unwrap();
        Connection::open(root.join("database/workspace.sqlite3")).unwrap();
        let db = workspace_db(&root).unwrap();
        db.execute(
            "INSERT INTO preferences(key,value) VALUES(?1,?2)",
            params![key, valid.to_string()],
        )
        .unwrap();
        drop(db);
        let db = workspace_db(&root).unwrap();
        let saved: String = db
            .query_row("SELECT value FROM preferences WHERE key=?1", [key], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(serde_json::from_str::<Value>(&saved).unwrap(), valid);
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn audio_preferences_preserve_legacy_fields_and_lyrics_and_reject_invalid_duration() {
        let key = "cosmocode.audio-settings.v1";
        assert!(validate(key, &serde_json::json!({"voice":{"outputFormat":"wav","voice":"M1","language":"ru","speed":1.0},"music":{"outputFormat":"wav","duration":30,"lyrics":"Original words"}})).is_ok());
        assert!(validate(key, &serde_json::json!({"music":{"duration":121}})).is_err());
        assert!(validate(
            key,
            &serde_json::json!({"music":{"duration":0,"outputFormat":"wav"}})
        )
        .is_err());
        assert!(validate(key, &serde_json::json!({"voice":{"language":42}})).is_err());
        assert!(validate(key,&serde_json::json!({"audio-gen:fixture":{"duration":1,"count":4},"api:elevenlabs:sfx":{"duration":0.5}})).is_ok());
        assert!(validate(key, &serde_json::json!({"audio-gen:fixture":{"count":5}})).is_err());
    }
}
