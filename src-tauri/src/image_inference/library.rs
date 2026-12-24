//! Image versions live alongside generated originals, never overwrite them.
use super::storage;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn payload(url: &str) -> Result<(Vec<u8>, &'static str), String> {
    if url.len() > 56 * 1024 * 1024 {
        return Err("Image exceeds 40 MB limit".into());
    }
    let (head, encoded) = url.split_once(",").ok_or("Invalid image payload")?;
    let expected = match head {
        "data:image/png;base64" => "png",
        "data:image/jpeg;base64" => "jpg",
        "data:image/webp;base64" => "webp",
        _ => return Err("Unsupported image format".into()),
    };
    let bytes = BASE64
        .decode(encoded)
        .map_err(|_| "Invalid image encoding")?;
    if bytes.is_empty() || bytes.len() > 40 * 1024 * 1024 {
        return Err("Invalid image size".into());
    }
    let (_, ext, _) = storage::sniff_mime_and_ext(&bytes, None);
    let (w, h) = storage::sniff_dimensions(&bytes).ok_or("Invalid image dimensions")?;
    if ext != expected || w as u64 * h as u64 > 32_000_000 {
        return Err("Invalid image format or dimensions".into());
    }
    Ok((bytes, ext))
}
pub(crate) fn write_unique(
    dir: &Path,
    stem: &str,
    ext: &str,
    bytes: &[u8],
) -> Result<String, String> {
    use std::fs::OpenOptions;
    for n in 0..10000 {
        let name = if n == 0 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem}-{n}.{ext}")
        };
        let target = dir.join(&name);
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(mut f) => {
                if let Err(e) = f.write_all(bytes).and_then(|_| f.sync_all()) {
                    let _ = fs::remove_file(target);
                    return Err(e.to_string());
                }
                return Ok(name);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    }
    Err("Could not choose a unique image filename".into())
}
fn record(root: &Path, relative: &str) -> Result<Value, String> {
    let path = storage::resolve_confined_image(root, relative)?;
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > 40 * 1024 * 1024 {
        return Err("Image exceeds 40 MB limit".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(&path)
        .map_err(|e| e.to_string())?
        .take(65536)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let (mime, ext, format) = storage::sniff_mime_and_ext(&bytes, None);
    if ext == "bin" {
        return Err("IMAGE_UNSUPPORTED_FORMAT".into());
    }
    let dims = storage::sniff_dimensions(&bytes);
    let mut r = json!({"id":relative,"path":relative,"mimeType":mime,"format":format,"width":dims.map(|d|d.0),"height":dims.map(|d|d.1),"model":"","prompt":"","createdAt":meta.modified().ok().and_then(|d|d.duration_since(UNIX_EPOCH).ok()).map(|d|d.as_millis() as u64).unwrap_or(0),"bytes":meta.len()});
    // Sidecars carry provenance only, never authority over the file being read.
    let sidecar = path.with_extension("image.json");
    let sidecar_ok = sidecar
        .canonicalize()
        .ok()
        .zip(root.canonicalize().ok())
        .map(|(s, r)| s.starts_with(r))
        .unwrap_or(false)
        && fs::metadata(&sidecar)
            .map(|m| m.len() <= 65536)
            .unwrap_or(false);
    if let Ok(raw) = if sidecar_ok {
        fs::read(&sidecar)
    } else {
        Err(std::io::Error::from(std::io::ErrorKind::NotFound))
    } {
        if let Ok(saved) = serde_json::from_slice::<Value>(&raw) {
            for key in [
                "originalPath",
                "parentPath",
                "editedByUser",
                "createdAt",
                "userProvided",
                "prompt",
            ] {
                if let Some(v) = saved.get(key) {
                    r[key] = v.clone();
                }
            }
        }
    }
    Ok(r)
}
fn list_folder(root: &Path, directory: &Path, rows: &mut Vec<Value>) -> Result<(), String> {
    let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
    let folder_name = directory.file_name().ok_or("Invalid image folder")?;
    let actual = match directory.canonicalize() {
        Ok(path) => path,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
    };
    if actual.parent() != Some(canonical_root.as_path())
        || actual.file_name() != Some(folder_name)
        || !directory
            .symlink_metadata()
            .map(|m| m.is_dir() && !m.file_type().is_symlink())
            .unwrap_or(false)
    {
        return Err("Image folder redirected".into());
    }
    for file in fs::read_dir(directory)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        let path = file.path();
        if !file.file_type().map(|t| t.is_file()).unwrap_or(false)
            || !matches!(
                path.extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
                "png" | "jpg" | "jpeg" | "webp" | "gif"
            )
        {
            continue;
        }
        if !path
            .canonicalize()
            .is_ok_and(|p| p.parent() == Some(actual.as_path()))
            || fs::metadata(&path)
                .map(|m| m.len() > 40 * 1024 * 1024)
                .unwrap_or(true)
        {
            continue;
        }
        let rel = format!(
            "{}/{}",
            folder_name.to_string_lossy(),
            file.file_name().to_string_lossy()
        );
        if let Ok(row) = record(root, &rel) {
            rows.push(row);
        }
    }
    Ok(())
}
pub(crate) fn list_scoped(root: &Path, chat_id: &str) -> Result<Vec<Value>, String> {
    // Reject aliases instead of allowing an invalid chat ID to select another folder.
    if chat_id.is_empty() || storage::sanitize_segment(chat_id, "chat") != chat_id {
        return Err("Invalid image chat ID".into());
    }
    let mut rows = Vec::new();
    list_folder(root, &root.join(chat_id), &mut rows)?;
    rows.sort_by_key(|r| std::cmp::Reverse(r["createdAt"].as_u64().unwrap_or(0)));
    Ok(rows)
}
pub(crate) fn list(root: &Path) -> Result<Vec<Value>, String> {
    let mut rows = Vec::new();
    for folder in fs::read_dir(root).map_err(|e| e.to_string())?.flatten() {
        if !folder.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        list_folder(root, &folder.path(), &mut rows)?;
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r["createdAt"].as_u64().unwrap_or(0)));
    Ok(rows)
}
pub(crate) fn save_version(root: &Path, source: &str, url: &str) -> Result<Value, String> {
    let source_file = storage::resolve_confined_image(root, source)?;
    let source_record = record(root, source)?;
    let original = source_record["originalPath"].as_str().unwrap_or(source);
    save_version_in(
        root,
        source_file.parent().ok_or("Invalid source folder")?,
        source,
        original,
        url,
    )
}
fn save_version_in(
    root: &Path,
    folder: &Path,
    source: &str,
    original: &str,
    url: &str,
) -> Result<Value, String> {
    let (bytes, ext) = payload(url)?;
    let folder = folder.canonicalize().map_err(|e| e.to_string())?;
    let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
    if !folder.starts_with(&canonical_root) {
        return Err("Image folder outside storage boundary".into());
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let name = write_unique(&folder, &format!("edit-{stamp}"), ext, &bytes)?;
    let relative = folder
        .join(&name)
        .strip_prefix(&canonical_root)
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    let target = folder.join(&name);
    let sidecar =
        json!({"originalPath":original,"parentPath":source,"editedByUser":true,"createdAt":now()});
    let result = (|| {
        let mut f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target.with_extension("image.json"))
            .map_err(|e| e.to_string())?;
        f.write_all(&serde_json::to_vec(&sidecar).map_err(|e| e.to_string())?)
            .and_then(|_| f.sync_all())
            .map_err(|e| e.to_string())
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(target);
        return Err(e);
    }
    record(root, &relative)
}
pub(crate) fn export(dir: &Path, url: &str) -> Result<String, String> {
    let (bytes, ext) = payload(url)?;
    if !dir.is_dir() {
        return Err("Downloads directory is unavailable".into());
    }
    let name = write_unique(dir, &format!("CosmoCode-{}", now()), ext, &bytes)?;
    Ok(dir.join(name).to_string_lossy().into_owned())
}
#[tauri::command]
pub async fn list_stored_images(
    app: tauri::AppHandle,
    chat_id: Option<String>,
) -> Result<Vec<Value>, String> {
    let root = storage::media_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || match chat_id {
        Some(id) => list_scoped(&root, &id),
        None => list(&root),
    })
    .await
    .map_err(|e| e.to_string())?
}

fn store_chat_image_at(
    root: &Path,
    chat_id: &str,
    data_url: &str,
    name: &str,
) -> Result<Value, String> {
    use sha2::{Digest, Sha256};
    let (bytes, ext) = payload(data_url)?;
    let folder = root.join(storage::sanitize_segment(chat_id, "chat"));
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    if !folder
        .canonicalize()
        .map_err(|e| e.to_string())?
        .starts_with(root.canonicalize().map_err(|e| e.to_string())?)
    {
        return Err("Image path outside storage boundary".into());
    }
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let target = folder.join(format!("upload-{}.{ext}", &hash[..32]));
    match fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)
    {
        Ok(mut file) => {
            if let Err(error) = file.write_all(&bytes).and_then(|_| file.sync_all()) {
                drop(file);
                let _ = fs::remove_file(&target);
                return Err(error.to_string());
            }
            drop(file);
            let metadata = json!({"userProvided":true,"prompt":name.chars().take(512).collect::<String>(),"createdAt":now()});
            let sidecar = target.with_extension("image.json");
            let metadata = serde_json::to_vec(&metadata).map_err(|e| e.to_string())?;
            if let Err(error) = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&sidecar)
                .and_then(|mut sidecar| {
                    sidecar
                        .write_all(&metadata)
                        .and_then(|_| sidecar.sync_all())
                })
            {
                let _ = fs::remove_file(&target);
                return Err(error.to_string());
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            let safe = target.canonicalize().map_err(|e| e.to_string())?;
            if !safe.starts_with(root.canonicalize().map_err(|e| e.to_string())?)
                || crate::fs_util::file_sha256(&safe)? != hash
            {
                return Err("IMAGE_ATTACHMENT_CONFLICT".into());
            }
        }
        Err(error) => return Err(error.to_string()),
    }
    let relative = target
        .strip_prefix(root)
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    record(root, &relative)
}
#[tauri::command]
pub async fn store_chat_image(
    app: tauri::AppHandle,
    chat_id: String,
    data_url: String,
    name: String,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        store_chat_image_at(&storage::media_root(&app)?, &chat_id, &data_url, &name)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn save_image_version(
    app: tauri::AppHandle,
    source: String,
    data_url: String,
    recipe: Option<Value>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(ref recipe) = recipe {
            validate_recipe(&app, recipe)?;
        }
        let saved = save_version_for_app(&app, &source, &data_url)?;
        if let Some(recipe) = recipe {
            let root = storage::media_root(&app)?;
            let file = storage::resolve_confined_image(
                &root,
                saved["path"].as_str().ok_or("Missing saved image path")?,
            )?;
            if let Err(e) = write_recipe(&file, &recipe) {
                let _ = fs::remove_file(file.with_extension("image.json"));
                let _ = fs::remove_file(file);
                return Err(e);
            }
        }
        Ok(saved)
    })
    .await
    .map_err(|e| e.to_string())?
}
fn validate_recipe(app: &tauri::AppHandle, recipe: &Value) -> Result<(), String> {
    let basis = recipe["basisPath"]
        .as_str()
        .ok_or("Missing recipe source")?;
    resolve(app, basis)?;
    if !recipe["edit"].is_object()
        || serde_json::to_vec(recipe).map_err(|e| e.to_string())?.len() > 4 * 1024 * 1024
    {
        return Err("Invalid or oversized image recipe".into());
    }
    Ok(())
}
fn write_recipe(file: &Path, recipe: &Value) -> Result<(), String> {
    let bytes = serde_json::to_vec(recipe).map_err(|e| e.to_string())?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("Image recipe exceeds 4 MB".into());
    }
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(file.with_extension("recipe.json"))
        .map_err(|e| e.to_string())?;
    f.write_all(&bytes)
        .and_then(|_| f.sync_all())
        .map_err(|e| e.to_string())
}
fn read_recipe(root: &Path, path: &str) -> Result<Option<Value>, String> {
    let file = storage::resolve_confined_image(root, path)?.with_extension("recipe.json");
    if !file.exists() {
        return Ok(None);
    }
    let canonical = file.canonicalize().map_err(|e| e.to_string())?;
    if !canonical.starts_with(root.canonicalize().map_err(|e| e.to_string())?)
        || fs::metadata(&canonical).map_err(|e| e.to_string())?.len() > 4 * 1024 * 1024
    {
        return Err("Invalid recipe location or size".into());
    }
    serde_json::from_slice(&fs::read(canonical).map_err(|e| e.to_string())?)
        .map(Some)
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn read_image_edit_recipe(
    app: tauri::AppHandle,
    path: String,
) -> Result<Option<Value>, String> {
    if path.starts_with("library-upload:") {
        resolve(&app, &path)?;
        return Ok(None);
    }
    let root = storage::media_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || read_recipe(&root, &path))
        .await
        .map_err(|e| e.to_string())?
}

fn save_version_for_app(
    app: &tauri::AppHandle,
    source: &str,
    data_url: &str,
) -> Result<Value, String> {
    let root = storage::media_root(app)?;
    if let Some(id) = source.strip_prefix("library-upload:") {
        resolve(app, source)?;
        let folder = root.join(format!("library-{id}"));
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        save_version_in(&root, &folder, source, source, data_url)
    } else {
        // Uploaded originals remain in library-uploads, not duplicated in generated-images.
        let r = record(&root, source)?;
        if let Some(original) = r["originalPath"]
            .as_str()
            .filter(|p| p.starts_with("library-upload:"))
        {
            let file = storage::resolve_confined_image(&root, source)?;
            save_version_in(
                &root,
                file.parent().ok_or("Invalid source folder")?,
                source,
                original,
                data_url,
            )
        } else {
            save_version(&root, source, data_url)
        }
    }
}
#[tauri::command]
pub async fn export_image_download(
    app: tauri::AppHandle,
    data_url: String,
) -> Result<String, String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || export(&dir, &data_url))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn resolve(app: &tauri::AppHandle, reference: &str) -> Result<PathBuf, String> {
    if let Some(id) = reference.strip_prefix("library-upload:") {
        crate::document_library::image_upload_path(app, id)
    } else {
        storage::resolve_confined_image(&storage::media_root(app)?, reference)
    }
}
pub(crate) fn read(app: &tauri::AppHandle, reference: &str) -> Result<String, String> {
    if !reference.starts_with("library-upload:") {
        return storage::read_image_data_url(&storage::media_root(app)?, reference);
    }
    let path = resolve(app, reference)?;
    let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > 40 * 1024 * 1024 {
        return Err("Image exceeds 40 MB limit".into());
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let (mime, _, _) = storage::sniff_mime_and_ext(&bytes, None);
    if storage::sniff_dimensions(&bytes).is_none() {
        return Err("Unsupported or invalid image".into());
    }
    Ok(format!("data:{mime};base64,{}", BASE64.encode(bytes)))
}
#[tauri::command]
pub async fn export_stored_image_download(
    app: tauri::AppHandle,
    path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || export_stored_for_app(&app, &path))
        .await
        .map_err(|e| e.to_string())?
}
fn export_stored_for_app(app: &tauri::AppHandle, path: &str) -> Result<String, String> {
    let file = resolve(app, path)?;
    let size = fs::metadata(&file).map_err(|e| e.to_string())?.len();
    if size > 40 * 1024 * 1024 {
        return Err("Image exceeds 40 MB limit".into());
    }
    let bytes = fs::read(file).map_err(|e| e.to_string())?;
    let (_, ext, _) = storage::sniff_mime_and_ext(&bytes, None);
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    let name = write_unique(&dir, &format!("CosmoCode-{}", now()), ext, &bytes)?;
    Ok(dir.join(name).to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoped_image_listing_matches_global_subset_and_avoids_other_chats() {
        use std::time::Instant;
        let temp =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmocode-scope-check-")
                .unwrap();
        let root = temp.path();
        let bytes=base64::engine::general_purpose::STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X5dAAAAAASUVORK5CYII=").unwrap();
        for i in 0..20 {
            let dir = root.join(format!("chat-{i}"));
            fs::create_dir_all(&dir).unwrap();
            for j in 0..50 {
                fs::write(dir.join(format!("image-{j}.png")), &bytes).unwrap();
            }
        }
        let start = Instant::now();
        let global = list(root).unwrap();
        let global_time = start.elapsed();
        let start = Instant::now();
        let scoped = list_scoped(root, "chat-7").unwrap();
        let scoped_time = start.elapsed();
        assert_eq!(global.len(), 1000);
        assert_eq!(scoped.len(), 50);
        let mut expected = global
            .into_iter()
            .filter(|row| row["path"].as_str().unwrap().starts_with("chat-7/"))
            .map(|r| r["path"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        let mut actual = scoped
            .into_iter()
            .map(|r| r["path"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>();
        expected.sort();
        actual.sort();
        assert_eq!(actual, expected);
        assert!(list_scoped(root, "../chat-7").is_err());
        assert!(list_scoped(root, "chat-7/../chat-8").is_err());
        assert!(list_scoped(root, "missing").unwrap().is_empty());
        println!("SCOPED_LIBRARY global=1000 ({global_time:?}) scoped=50 ({scoped_time:?})");
    }

    #[test]
    fn versions_export_provenance_and_rejection() {
        let root =
            std::env::temp_dir().join(format!("cosmo-edit-{}-{}", std::process::id(), now()));
        fs::create_dir_all(root.join("chat")).unwrap();
        fs::create_dir(root.join("downloads")).unwrap();
        let url="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==";
        let (bytes, _) = payload(url).unwrap();
        fs::write(root.join("chat/original.png"), &bytes).unwrap();
        let a = save_version(&root, "chat/original.png", url).unwrap();
        let b = save_version(&root, a["path"].as_str().unwrap(), url).unwrap();
        assert_eq!(b["originalPath"], "chat/original.png");
        assert_eq!(b["parentPath"], a["path"]);
        assert_eq!(b["editedByUser"], true);
        let recipe = json!({"basisPath":"chat/original.png","edit":{"cutout":{"color":"#ffffff","tolerance":10,"strokes":[{"mode":"erase","radius":0.1,"points":[[0.5,0.5]]}]}}});
        let edited_file =
            storage::resolve_confined_image(&root, b["path"].as_str().unwrap()).unwrap();
        write_recipe(&edited_file, &recipe).unwrap();
        assert_eq!(
            read_recipe(&root, b["path"].as_str().unwrap()).unwrap(),
            Some(recipe)
        );
        assert!(read_recipe(&root, "../escape.png").is_err());

        assert_eq!(fs::read(root.join("chat/original.png")).unwrap(), bytes);
        assert_eq!(
            list(&root)
                .unwrap()
                .iter()
                .filter(|r| r["path"].as_str().unwrap().starts_with("chat/"))
                .count(),
            3
        ); // re-read disk as on restart
        let one = export(&root.join("downloads"), url).unwrap();
        let two = export(&root.join("downloads"), url).unwrap();
        assert_ne!(one, two);
        assert_eq!(fs::read(one).unwrap(), bytes);
        assert!(save_version(&root, "../outside.png", url).is_err());
        assert!(save_version(&root, "chat/missing.png", url).is_err());
        assert!(export(&root.join("downloads"), "data:image/jpeg;base64,AAAA").is_err());
        assert!(save_version(&root, "chat/original.png", "garbage").is_err());
        assert_eq!(
            list(&root)
                .unwrap()
                .iter()
                .filter(|r| r["path"].as_str().unwrap().starts_with("chat/"))
                .count(),
            3
        );
        let uploaded = save_version_in(
            &root,
            &root.join("chat"),
            "library-upload:123",
            "library-upload:123",
            url,
        )
        .unwrap();
        assert_eq!(uploaded["originalPath"], "library-upload:123");
        assert_eq!(
            record(&root, uploaded["path"].as_str().unwrap()).unwrap()["editedByUser"],
            true
        );
        fs::remove_file(root.join("chat/original.png")).unwrap();
        assert!(save_version(&root, a["path"].as_str().unwrap(), url).is_ok()); // saved versions remain editable if the original was removed
        assert_eq!(
            write_unique(&root.join("downloads"), "same", "png", &bytes).unwrap(),
            "same.png"
        );
        assert_eq!(
            write_unique(&root.join("downloads"), "same", "png", &bytes).unwrap(),
            "same-1.png"
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    #[ignore = "Requires exports generated by node tools/checks/check-image-editor.mjs"]
    fn browser_canvas_exports_roundtrip() {
        let fixture = std::env::var("COSMOCODE_CANVAS_EXPORTS")
            .expect("Set COSMOCODE_CANVAS_EXPORTS to canvas-exports.json");
        let exports: Value = serde_json::from_slice(&fs::read(fixture).unwrap()).unwrap();
        let root = std::env::temp_dir().join(format!(
            "cosmo-canvas-roundtrip-{}-{}",
            std::process::id(),
            now()
        ));
        fs::create_dir_all(root.join("chat")).unwrap();
        fs::create_dir(root.join("downloads")).unwrap();
        let png = exports["png"].as_str().unwrap();
        let (original, _) = payload(png).unwrap();
        fs::write(root.join("chat/original.png"), &original).unwrap();
        for (format, url) in exports.as_object().unwrap() {
            let url = url.as_str().unwrap();
            let (bytes, ext) = payload(url).unwrap();
            let r = save_version(&root, "chat/original.png", url).unwrap();
            assert_eq!(r["width"], if format == "maskPng" { 10 } else { 4 });
            assert_eq!(r["height"], if format == "maskPng" { 10 } else { 2 });
            assert_eq!(r["originalPath"], "chat/original.png");
            assert_eq!(r["editedByUser"], true);
            let saved =
                storage::resolve_confined_image(&root, r["path"].as_str().unwrap()).unwrap();
            assert_eq!(fs::read(saved).unwrap(), bytes);
            let exported = export(&root.join("downloads"), url).unwrap();
            assert!(exported.ends_with(ext));
            assert_eq!(fs::read(exported).unwrap(), bytes);
            println!(
                "PASS actual browser {format} pixels -> version + Downloads export: {} bytes",
                bytes.len()
            );
        }
        assert_eq!(
            list(&root)
                .unwrap()
                .iter()
                .filter(|r| r["path"].as_str().unwrap().starts_with("chat/"))
                .count(),
            5
        );
        assert_eq!(fs::read(root.join("chat/original.png")).unwrap(), original);
        let r = list(&root)
            .unwrap()
            .into_iter()
            .find(|r| r["editedByUser"] == true)
            .unwrap();
        let next = save_version(&root, r["path"].as_str().unwrap(), png).unwrap();
        assert_eq!(next["originalPath"], "chat/original.png");
        assert_eq!(next["parentPath"], r["path"]);
        assert!(export(
            &root.join("downloads"),
            "data:image/webp;base64,bm90LWltYWdl"
        )
        .is_err());
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod attachment_tests {
    use super::*;
    #[test]
    fn chat_attachment_deduplicates_without_modifying_original_and_is_scoped() {
        let fixture =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), "cosmo-chat-image-")
                .unwrap();
        let url="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==";
        let one = store_chat_image_at(fixture.path(), "chat-a", url, "Photo.png").unwrap();
        let again = store_chat_image_at(fixture.path(), "chat-a", url, "Photo.png").unwrap();
        assert_eq!(one["path"], again["path"]);
        assert_eq!(one["userProvided"], true);
        assert_eq!(one["prompt"], "Photo.png");
        let other = store_chat_image_at(fixture.path(), "chat-b", url, "Photo.png").unwrap();
        assert_ne!(one["path"], other["path"]);
        let original = fixture.path().join(one["path"].as_str().unwrap());
        let before = fs::read(&original).unwrap();
        save_version(fixture.path(), one["path"].as_str().unwrap(), url).unwrap();
        assert_eq!(fs::read(&original).unwrap(), before);
        assert!(store_chat_image_at(
            fixture.path(),
            "chat-a",
            "data:image/svg+xml;base64,PHN2Zy8+",
            "bad.svg"
        )
        .is_err());
        fs::write(&original, b"corrupt").unwrap();
        assert!(store_chat_image_at(fixture.path(), "chat-a", url, "Photo.png").is_err());
    }
}
