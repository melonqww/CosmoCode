use crate::{agent_file_scope::is_reparse, document_library, history, image_inference, storage};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const CHAT_LIMIT: usize = 128;
const IMAGE_LIMIT: usize = 2000;
const UPLOAD_LIMIT: usize = 2000;
const RESULT_LIMIT: usize = 20;
const NOT_FOUND: &str = "Material not found.";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageChatAccess {
    id: String,
    allow_attachments: bool,
    allow_materials: bool,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageMaterialScope {
    chats: Vec<StorageChatAccess>,
    selected_chat_id: Option<String>,
    allow_uploads: bool,
    exclusions: Vec<String>,
}
#[derive(Clone)]
struct AuthorizedChat {
    id: String,
    attachments: bool,
    materials: bool,
}
fn permitted(data: &Value, key: &str) -> bool {
    data["agentAccess"][key] != false
}
fn excluded(data: &Value, key: &str) -> bool {
    data[key].as_array().is_some_and(|items| !items.is_empty())
}
fn native_chat_access(
    chat: &Value,
    project: Option<&Value>,
    host: &StorageChatAccess,
    selected: bool,
) -> Option<AuthorizedChat> {
    if chat["subagent"].is_object() || chat["parentChatId"].is_string() {
        return None;
    }
    let project_id = chat["projectId"].as_str().filter(|id| !id.is_empty());
    if project_id.is_some() && (!selected || project.is_none()) {
        return None;
    }
    if project.is_some_and(|data| excluded(data, "agentExcludedPaths")) {
        return None;
    }
    let attachments = host.allow_attachments
        && permitted(chat, "attachments")
        && project.is_none_or(|data| permitted(data, "attachments"));
    let materials = host.allow_materials
        && permitted(chat, "materials")
        && project.is_none_or(|data| permitted(data, "materials"));
    (attachments || materials).then(|| AuthorizedChat {
        id: host.id.clone(),
        attachments,
        materials,
    })
}
fn scope_inactive(app: &tauri::AppHandle, scope: &StorageMaterialScope) -> Result<bool, String> {
    if !scope.exclusions.is_empty() {
        return Ok(true);
    }
    let settings = storage::preference(app, "photon-workspace-settings-v1")?;
    Ok(excluded(&settings, "agentExcludedVaultPaths"))
}
fn authorize(
    app: &tauri::AppHandle,
    scope: &StorageMaterialScope,
    exact_chat: Option<&str>,
) -> Result<(Vec<AuthorizedChat>, bool), String> {
    let projects = storage::preference(app, "photon-workspace-projects-v1")?;
    let ids = scope
        .chats
        .iter()
        .filter(|host| {
            scope
                .selected_chat_id
                .as_deref()
                .is_none_or(|id| id == host.id)
                && exact_chat.is_none_or(|id| id == host.id)
        })
        .take(4096)
        .map(|host| host.id.clone())
        .collect::<Vec<_>>();
    let records = history::storage_chat_metadata_batch(app, &ids)?;
    let mut result = Vec::new();
    let mut truncated = scope.chats.len() > 4096;
    let mut seen = HashSet::new();
    for host in scope.chats.iter().take(4096) {
        if host.id.is_empty()
            || host.id.len() > 128
            || host.id.contains(':')
            || !seen.insert(host.id.clone())
        {
            continue;
        }
        if scope
            .selected_chat_id
            .as_deref()
            .is_some_and(|id| id != host.id)
            || exact_chat.is_some_and(|id| id != host.id)
        {
            continue;
        }
        let Some(chat) = records.get(&host.id) else {
            continue;
        };
        let project = chat["projectId"]
            .as_str()
            .and_then(|id| projects.as_array()?.iter().find(|p| p["id"] == id));
        if let Some(permitted) = native_chat_access(
            chat,
            project,
            host,
            scope.selected_chat_id.as_deref() == Some(host.id.as_str()),
        ) {
            if result.len() >= CHAT_LIMIT {
                truncated = true;
                break;
            }
            result.push(permitted);
        }
    }
    Ok((result, truncated))
}
pub(crate) fn visible(row: &Value, state: &Value) -> bool {
    let storage_key = row["storageKey"].as_str().unwrap_or("");
    let group = row["groupKey"].as_str().unwrap_or("");
    !storage_key.is_empty()
        && !state["hidden"]
            .as_array()
            .is_some_and(|hidden| hidden.iter().any(|v| v == storage_key))
        && state["groups"][group]["deleted"] != true
}
fn extension(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}
fn is_image(name: &str) -> bool {
    matches!(
        extension(name).as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif"
    )
}
fn is_document(name: &str) -> bool {
    matches!(
        extension(name).as_str(),
        "pdf" | "docx" | "pptx" | "xlsx" | "csv" | "tsv" | "md" | "txt"
    )
}
fn matches_query(row: &Value, state: &Value, query: &str, kind: &str) -> bool {
    let name = row["filename"].as_str().unwrap_or("");
    let matches_type = match kind {
        "all" | "" => true,
        "image" => is_image(name),
        "document" => is_document(name),
        "attachment" => row["kind"] == "attachment",
        _ => false,
    };
    if !matches_type {
        return false;
    }
    let group = row["groupKey"].as_str().unwrap_or("");
    let haystack = format!(
        "{} {} {} {}",
        row["name"].as_str().unwrap_or(""),
        name,
        row["id"].as_str().unwrap_or(""),
        state["groups"][group]["title"].as_str().unwrap_or("")
    )
    .to_lowercase();
    let needle = query.trim().to_lowercase();
    needle.is_empty()
        || haystack.contains(&needle)
        || needle
            .split_whitespace()
            .all(|token| haystack.contains(token))
}
pub(crate) fn belongs_to_chat(app: &tauri::AppHandle, chat: &str, raw: &str) -> bool {
    if raw.starts_with("library-upload:") {
        return false;
    }
    let Some((owner, _)) = raw.split_once('/') else {
        return false;
    };
    if owner == chat {
        return true;
    }
    // Subagent outputs can be recorded on the parent message. Authenticate that relationship.
    let Ok(Some(child)) = history::storage_chat_metadata(app, owner) else {
        return false;
    };
    let Ok(Some(parent)) = history::storage_chat_metadata(app, chat) else {
        return false;
    };
    child["subagent"]["parentChatId"] == chat && child["projectId"] == parent["projectId"]
}
fn safe_storage_image(app: &tauri::AppHandle, raw: &str) -> Result<PathBuf, String> {
    let (owner, name) = raw.split_once('/').ok_or(NOT_FOUND)?;
    if image_inference::storage::sanitize_segment(owner, "chat") != owner
        || name.contains(['/', '\\', ':'])
        || name == "."
        || name == ".."
        || !is_image(name)
    {
        return Err(NOT_FOUND.into());
    }
    let root = image_inference::storage::media_root(app)?
        .canonicalize()
        .map_err(|_| NOT_FOUND)?;
    let directory = root.join(owner);
    let dir_meta = fs::symlink_metadata(&directory).map_err(|_| NOT_FOUND)?;
    if !dir_meta.is_dir() || is_reparse(&dir_meta) {
        return Err(NOT_FOUND.into());
    }
    let directory = directory.canonicalize().map_err(|_| NOT_FOUND)?;
    if directory.parent() != Some(root.as_path())
        || directory.file_name().and_then(|v| v.to_str()) != Some(owner)
    {
        return Err(NOT_FOUND.into());
    }
    let file = directory.join(name);
    let meta = fs::symlink_metadata(&file).map_err(|_| NOT_FOUND)?;
    if !meta.is_file() || is_reparse(&meta) || meta.len() > 25 * 1024 * 1024 {
        return Err(NOT_FOUND.into());
    }
    let path = file.canonicalize().map_err(|_| NOT_FOUND)?;
    if path.parent() != Some(directory.as_path())
        || path.file_name().and_then(|v| v.to_str()) != Some(name)
    {
        return Err(NOT_FOUND.into());
    }
    Ok(path)
}
fn history_visible(
    app: &tauri::AppHandle,
    chat: &AuthorizedChat,
    row: &Value,
    state: &Value,
) -> bool {
    visible(row, state)
        && row["id"].as_str().is_none_or(|id| {
            id.strip_prefix("image:").is_none_or(|raw| {
                belongs_to_chat(app, &chat.id, raw) && safe_storage_image(app, raw).is_ok()
            })
        })
}
fn tag_chat_row(mut row: Value, chat: &str) -> Value {
    let raw = row["id"].as_str().unwrap_or("").to_owned();
    row["id"] = json!(format!("chat:{chat}:{raw}"));
    row["rawId"] = json!(raw);
    row["chatId"] = json!(chat);
    row
}
fn image_metadata(
    root: &Path,
    owner: &str,
    only: Option<&str>,
) -> Result<(Vec<Value>, bool), String> {
    if owner.is_empty() || image_inference::storage::sanitize_segment(owner, "chat") != owner {
        return Ok((vec![], false));
    }
    let directory = root.join(owner);
    let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
    let directory_meta = match fs::symlink_metadata(&directory) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((vec![], false)),
        Err(_) => return Ok((vec![], false)),
    };
    if !directory_meta.is_dir() || is_reparse(&directory_meta) {
        return Ok((vec![], false));
    }
    let dir = directory.canonicalize().map_err(|_| NOT_FOUND)?;
    if dir.parent() != Some(canonical_root.as_path()) || dir.file_name() != directory.file_name() {
        return Ok((vec![], false));
    }
    let entries: Vec<PathBuf> = if let Some(raw) = only {
        let Some((prefix, name)) = raw.split_once('/') else {
            return Ok((vec![], false));
        };
        if prefix != owner
            || name.contains(['/', '\\'])
            || name == "."
            || name == ".."
            || name.contains(':')
        {
            return Ok((vec![], false));
        }
        vec![dir.join(name)]
    } else {
        fs::read_dir(&dir)
            .map_err(|_| NOT_FOUND)?
            .flatten()
            .take(IMAGE_LIMIT + 1)
            .map(|entry| entry.path())
            .collect()
    };
    let truncated = entries.len() > IMAGE_LIMIT;
    let mut rows = Vec::new();
    for path in entries.into_iter().take(IMAGE_LIMIT) {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !is_image(name) {
            continue;
        }
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file()
            || is_reparse(&meta)
            || meta.len() > 25 * 1024 * 1024
            || path.canonicalize().ok().as_ref().and_then(|p| p.parent()) != Some(dir.as_path())
        {
            continue;
        }
        let raw = format!("{owner}/{name}");
        let sidecar = path.with_extension("image.json");
        let saved = fs::symlink_metadata(&sidecar)
            .ok()
            .filter(|m| m.is_file() && !is_reparse(m) && m.len() <= 65536)
            .and_then(|_| fs::read(&sidecar).ok())
            .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
            .unwrap_or(Value::Null);
        let original = saved["originalPath"].as_str().unwrap_or(&raw);
        let date = saved["createdAt"]
            .as_u64()
            .or_else(|| {
                meta.modified()
                    .ok()?
                    .duration_since(std::time::UNIX_EPOCH)
                    .ok()
                    .map(|v| v.as_millis() as u64)
            })
            .unwrap_or(0);
        rows.push(json!({"id":format!("image:{raw}"),"kind":"image","filename":name,"name":saved["prompt"].as_str().filter(|v|!v.is_empty()).unwrap_or(name),"storageKey":format!("image-{raw}"),"groupKey":format!("image-{original}"),"originalPath":original,"path":raw,"date":date,"userProvided":saved["userProvided"]==true,"edited":saved["editedByUser"]==true}));
    }
    Ok((rows, truncated))
}
fn chat_images(
    app: &tauri::AppHandle,
    chat: &AuthorizedChat,
    state: &Value,
    query: &str,
    kind: &str,
    exact: Option<&str>,
    history_matches: &[Value],
) -> Result<(Vec<Value>, bool), String> {
    let root = image_inference::storage::media_root(app)?;
    let exact_path = exact.and_then(|id| id.strip_prefix("image:"));
    if exact.is_some() && exact_path.is_none() {
        return Ok((vec![], false));
    }
    let (rows, truncated) = image_metadata(&root, &chat.id, exact_path)?;
    let mut result = Vec::new();
    for mut row in rows {
        if !visible(&row, state) {
            continue;
        }
        let raw = row["path"].as_str().unwrap_or("").to_owned();
        let original = row["originalPath"].as_str().unwrap_or("").to_owned();
        if !belongs_to_chat(app, &chat.id, &original) {
            continue;
        }
        let original_key = format!("image:{original}");
        let mut original_row = history_matches
            .iter()
            .find(|item| item["id"] == original_key)
            .cloned();
        // Only exact lookup needs an additional bounded original-history lookup.
        if original_row.is_none() && exact.is_some() {
            original_row = history::storage_chat_candidates(
                app,
                &chat.id,
                Some(&original_key),
                chat.attachments,
                chat.materials,
                &|item| history_visible(app, chat, item, state),
            )?
            .into_iter()
            .next();
        }
        let user_image = row["userProvided"] == true
            || image_metadata(&root, &chat.id, Some(&original))?
                .0
                .first()
                .is_some_and(|r| r["userProvided"] == true);
        let allowed = if user_image {
            chat.attachments
        } else {
            chat.materials && (chat.attachments || original_row.is_some())
        };
        if !allowed {
            continue;
        }
        if let Some(item) = original_row {
            if row["edited"] == true {
                row["name"] = json!(format!(
                    "{} (edited) — {}",
                    item["name"].as_str().unwrap_or("Image"),
                    row["filename"].as_str().unwrap_or("image")
                ));
            } else {
                row["name"] = item["name"].clone();
            }
        }
        if exact.is_none() && !matches_query(&row, state, query, kind) {
            continue;
        }
        if exact.is_some_and(|id| id != format!("image:{raw}")) {
            continue;
        }
        result.push(tag_chat_row(row, &chat.id));
    }
    Ok((result, truncated))
}
fn upload_rows(
    app: &tauri::AppHandle,
    state: &Value,
    query: &str,
    kind: &str,
    exact: Option<&str>,
) -> Result<(Vec<Value>, bool), String> {
    let ids = document_library::scoped_upload_ids(app)?;
    let truncated = ids.len() > UPLOAD_LIMIT;
    // Do not guess a legacy group after the scan limit; explicit groups still work.
    let mut uploads = ids
        .into_iter()
        .take(UPLOAD_LIMIT)
        .filter_map(|id| document_library::scoped_upload_metadata(app, &id).ok())
        .collect::<Vec<_>>();
    uploads.sort_by_key(|v| v["date"].as_u64().unwrap_or(0));
    let mut previous = None;
    let mut legacy = String::new();
    let mut result = Vec::new();
    let image_root = image_inference::storage::media_root(app)?;
    for item in uploads {
        let id = item["id"].as_str().unwrap_or("");
        let date = item["date"].as_u64().unwrap_or(0);
        if previous.is_none_or(|old| date.saturating_sub(old) > 60000) {
            legacy = format!("legacy-{id}");
        }
        previous = Some(date);
        let recorded = state["uploadGroups"][id].as_str();
        if truncated && recorded.is_none() {
            continue;
        }
        let group = recorded.unwrap_or(&legacy);
        let filename = item["name"].as_str().unwrap_or("");
        if !is_image(filename) && !is_document(filename) {
            continue;
        }
        let raw = json!({"id":format!("upload:{id}"),"rawId":format!("upload:{id}"),"kind":"attachment","filename":filename,"name":filename,"storageKey":format!("upload-{id}"),"groupKey":group,"date":date});
        if visible(&raw, state)
            && (exact.is_some_and(|wanted| wanted == raw["id"].as_str().unwrap_or(""))
                || exact.is_none() && matches_query(&raw, state, query, kind))
        {
            result.push(raw.clone());
        }
        if !is_image(filename) || !visible(&raw, state) {
            continue;
        }
        let owner = format!("library-{id}");
        let exact_path =
            exact.and_then(|wanted| wanted.strip_prefix(&format!("upload-image:{id}:")));
        if exact.is_some() && exact_path.is_none() {
            continue;
        }
        let (images, _) = image_metadata(&image_root, &owner, exact_path)?;
        for mut row in images {
            let raw_path = row["path"].as_str().unwrap_or("").to_owned();
            if row["originalPath"] != format!("library-upload:{id}") || !visible(&row, state) {
                continue;
            }
            row["name"] = json!(format!(
                "{filename} (edited) — {}",
                row["filename"].as_str().unwrap_or("image")
            ));
            row["id"] = json!(format!("upload-image:{id}:{raw_path}"));
            row["rawId"] = json!(format!("image:{raw_path}"));
            if exact.is_some_and(|wanted| wanted == row["id"].as_str().unwrap_or(""))
                || exact.is_none() && matches_query(&row, state, query, kind)
            {
                result.push(row);
            }
        }
    }
    Ok((result, truncated))
}
fn lookup(
    app: &tauri::AppHandle,
    scope: &StorageMaterialScope,
    query: &str,
    kind: &str,
    exact: Option<&str>,
) -> Result<(Vec<Value>, bool), String> {
    if query.chars().count() > 240 || query.len() > 1024 || scope_inactive(app, scope)? {
        return Ok((vec![], false));
    }
    let exact_chat = exact
        .and_then(|id| id.strip_prefix("chat:"))
        .and_then(|s| s.split_once(':'))
        .map(|(chat, _)| chat);
    let exact_raw = exact
        .and_then(|id| id.strip_prefix("chat:"))
        .and_then(|s| s.split_once(':'))
        .map(|(_, raw)| raw);
    let state = document_library::load_library_state(app.clone())?;
    let mut rows = Vec::new();
    let mut truncated = false;
    if exact.is_none() || exact_chat.is_some() {
        let (chats, limited) = authorize(app, scope, exact_chat)?;
        truncated = limited;
        for chat in chats {
            let candidates = history::storage_chat_candidates(
                app,
                &chat.id,
                exact_raw,
                chat.attachments,
                chat.materials,
                &|row| {
                    history_visible(app, &chat, row, &state)
                        && (exact.is_some() || matches_query(row, &state, query, kind))
                },
            )?;
            truncated |= candidates.len() >= RESULT_LIMIT;
            let (images, limited) =
                chat_images(app, &chat, &state, query, kind, exact_raw, &candidates)?;
            rows.extend(
                candidates
                    .into_iter()
                    .map(|row| tag_chat_row(row, &chat.id)),
            );
            truncated |= limited;
            rows.extend(images);
        }
    }
    if scope.selected_chat_id.is_none()
        && scope.allow_uploads
        && (exact.is_none()
            || exact.is_some_and(|id| id.starts_with("upload:") || id.starts_with("upload-image:")))
    {
        let (uploads, limited) = upload_rows(app, &state, query, kind, exact)?;
        truncated |= limited;
        rows.extend(uploads);
    }
    let mut seen = HashSet::new();
    rows.retain(|row| {
        row["id"]
            .as_str()
            .is_some_and(|id| seen.insert(id.to_owned()))
            && (exact.is_none() || exact == row["id"].as_str())
    });
    rows.sort_by_key(|r| std::cmp::Reverse(r["date"].as_u64().unwrap_or(0)));
    truncated |= rows.len() > RESULT_LIMIT;
    rows.truncate(RESULT_LIMIT);
    Ok((rows, truncated))
}
pub(crate) fn search(
    app: &tauri::AppHandle,
    scope: &StorageMaterialScope,
    query: &str,
    kind: &str,
) -> Result<Value, String> {
    let (rows, truncated) = lookup(app, scope, query, kind, None)?;
    // No source chat titles, origins of excluded records, or internal path metadata in discovery.
    Ok(
        json!({"items":rows.into_iter().map(|row|json!({"id":row["id"],"name":row["name"],"filename":row["filename"],"kind":row["kind"],"date":row["date"],"edited":row["edited"]==true})).collect::<Vec<_>>(),"limit":RESULT_LIMIT,"truncated":truncated}),
    )
}
fn read_bounded(path: PathBuf) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| NOT_FOUND)?
        .take(25 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| NOT_FOUND)?;
    if bytes.is_empty() || bytes.len() > 25 * 1024 * 1024 {
        return Err(NOT_FOUND.into());
    }
    Ok(bytes)
}
pub(crate) fn resolve(
    app: &tauri::AppHandle,
    scope: &StorageMaterialScope,
    id: &str,
) -> Result<(String, Vec<u8>), String> {
    if id.len() > 4096 {
        return Err(NOT_FOUND.into());
    }
    let (rows, _) = lookup(app, scope, "", "all", Some(id)).map_err(|_| NOT_FOUND)?;
    let item = rows.first().ok_or(NOT_FOUND)?;
    let raw = item["rawId"].as_str().ok_or(NOT_FOUND)?;
    if let Some(id) = raw.strip_prefix("upload:") {
        return document_library::scoped_upload_content(app, id).map_err(|_| NOT_FOUND.into());
    }
    if let Some(id) = raw.strip_prefix("image:") {
        let path = safe_storage_image(app, id)?;
        return Ok((
            item["filename"].as_str().ok_or(NOT_FOUND)?.to_owned(),
            read_bounded(path)?,
        ));
    }
    if let Some(id) = raw.strip_prefix("document:") {
        if id.len() != 36 || !id.chars().all(|v| v.is_ascii_hexdigit() || v == '-') {
            return Err(NOT_FOUND.into());
        }
        let raw_folder = crate::documents::document_dir(app)?.join(id);
        if fs::symlink_metadata(&raw_folder)
            .map(|meta| !meta.is_dir() || is_reparse(&meta))
            .unwrap_or(true)
        {
            return Err(NOT_FOUND.into());
        }
        let (path, _) = crate::documents::resolve(app, id).map_err(|_| NOT_FOUND)?;
        let raw_file = raw_folder.join(path.file_name().ok_or(NOT_FOUND)?);
        if fs::symlink_metadata(&raw_file)
            .map(|meta| !meta.is_file() || is_reparse(&meta))
            .unwrap_or(true)
        {
            return Err(NOT_FOUND.into());
        }
        return Ok((
            item["filename"].as_str().ok_or(NOT_FOUND)?.to_owned(),
            read_bounded(path)?,
        ));
    }
    if let Some(rest) = raw.strip_prefix("attachment:") {
        let (message, index) = rest.rsplit_once(':').ok_or(NOT_FOUND)?;
        let (filename, data) = history::library_attachment(
            app,
            item["chatId"].as_str().ok_or(NOT_FOUND)?,
            message,
            index.parse().map_err(|_| NOT_FOUND)?,
        )
        .map_err(|_| NOT_FOUND)?;
        if data.len() > 36 * 1024 * 1024 {
            return Err(NOT_FOUND.into());
        }
        let bytes = STANDARD
            .decode(data.split_once(',').map(|(_, s)| s).unwrap_or(&data))
            .map_err(|_| NOT_FOUND)?;
        if bytes.is_empty() || bytes.len() > 25 * 1024 * 1024 {
            return Err(NOT_FOUND.into());
        }
        return Ok((filename, bytes));
    }
    Err(NOT_FOUND.into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn project_and_chat_denials_precede_storage_metadata() {
        let host = StorageChatAccess {
            id: "chat".into(),
            allow_attachments: true,
            allow_materials: true,
        };
        assert!(native_chat_access(
            &json!({"projectId":"project"}),
            Some(&json!({})),
            &host,
            false
        )
        .is_none());
        assert!(native_chat_access(&json!({"projectId":"project"}), None, &host, true).is_none());
        assert!(native_chat_access(
            &json!({"projectId":"project"}),
            Some(&json!({"agentExcludedPaths":["private"]})),
            &host,
            true
        )
        .is_none());
        let result = native_chat_access(
            &json!({"projectId":"project","agentAccess":{"attachments":true}}),
            Some(&json!({"agentAccess":{"attachments":false}})),
            &host,
            true,
        )
        .unwrap();
        assert!(!result.attachments && result.materials);
        let row = json!({"storageKey":"image-chat/photo.png","groupKey":"image-chat/photo.png","filename":"photo.png","name":"Orange","id":"image:chat/photo.png"});
        assert!(!visible(&row, &json!({"hidden":["image-chat/photo.png"]})));
        assert!(!visible(
            &row,
            &json!({"groups":{"image-chat/photo.png":{"deleted":true}}})
        ));
        assert!(matches_query(&row, &json!({}), "orange", "image"));
        assert!(!matches_query(&row, &json!({}), "orange", "document"));
    }
}

pub(crate) fn revision(
    app: &tauri::AppHandle,
    scope: &StorageMaterialScope,
) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let state = document_library::load_library_state(app.clone())?;
    let mut hidden = state["hidden"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect::<Vec<_>>();
    hidden.sort_unstable();
    let mut deleted = state["groups"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, group)| group["deleted"] == true)
        .map(|(id, _)| id.as_str())
        .collect::<Vec<_>>();
    deleted.sort_unstable();
    let inactive = scope_inactive(app, scope)?;
    let mut authorized = if inactive {
        vec![]
    } else {
        authorize(app, scope, None)?
            .0
            .into_iter()
            .map(|chat| (chat.id, chat.attachments, chat.materials))
            .collect::<Vec<_>>()
    };
    authorized.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(format!(
        "{:x}",
        Sha256::digest(
            json!([
                hidden,
                deleted,
                authorized,
                inactive,
                scope.allow_uploads,
                scope.selected_chat_id
            ])
            .to_string()
            .as_bytes()
        )
    ))
}
