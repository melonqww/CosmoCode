//! Narrow integration bridge to existing document snapshots and personal-note file blocks.
use serde_json::{json, Value};
use std::fs;
use std::sync::Arc;
use tokio::sync::Notify;
pub fn definitions() -> Vec<Value> {
    vec![
        json!({"type":"function","function":{"name":"list_image_materials","description":"List saved image/version IDs and existing note/DOCX/PPTX target IDs. Returns metadata only, not document contents. Never invent IDs.","parameters":{"type":"object","properties":{},"additionalProperties":false}}}),
        json!({"type":"function","function":{"name":"place_saved_image","description":"Insert or replace one saved image in an existing material. Notes append file blocks or replace the exact block index. DOCX uses image index; PPTX uses slide index and image slides only. Creates a new document version, preserving the source and other uses. Unsupported layouts fail explicitly.","parameters":{"type":"object","properties":{"imageId":{"type":"string"},"targetId":{"type":"string"},"targetKind":{"type":"string","enum":["document","note"]},"operation":{"type":"string","enum":["insert","replace"]},"index":{"type":"integer","minimum":1},"caption":{"type":"string","maxLength":300},"width":{"type":"integer","minimum":80,"maximum":1200}},"required":["imageId","targetId","targetKind","operation"],"additionalProperties":false}}}),
    ]
}
fn validate(args: &Value) -> Result<(), String> {
    let o = args.as_object().ok_or("Invalid image operation")?;
    if o.keys().any(|k| {
        ![
            "imageId",
            "targetId",
            "targetKind",
            "operation",
            "index",
            "caption",
            "width",
        ]
        .contains(&k.as_str())
    }) {
        return Err("Unknown image parameter".into());
    }
    for key in ["imageId", "targetId"] {
        if args[key]
            .as_str()
            .is_none_or(|s| s.is_empty() || s.len() > 4096)
        {
            return Err("Real image and target IDs are required".into());
        }
    }
    if !["document", "note"].contains(&args["targetKind"].as_str().unwrap_or(""))
        || !["insert", "replace"].contains(&args["operation"].as_str().unwrap_or(""))
    {
        return Err("Invalid image target or operation".into());
    }
    if args
        .get("index")
        .is_some_and(|v| v.as_u64().is_none_or(|n| n == 0 || n > 1000))
        || args
            .get("width")
            .is_some_and(|v| v.as_u64().is_none_or(|n| !(80..=1200).contains(&n)))
        || args.get("caption").is_some_and(|v| {
            v.as_str().is_none_or(|s| {
                s.len() > 1200 || s.chars().count() > 300 || s.chars().any(|c| c.is_control())
            })
        })
    {
        return Err("Invalid image index, width or caption".into());
    }
    Ok(())
}
pub fn list(app: &tauri::AppHandle) -> Result<Value, String> {
    let mut targets = Vec::new();
    let dir = crate::documents::document_dir(app)?;
    if dir.is_dir() {
        for entry in fs::read_dir(&dir)
            .map_err(|e| e.to_string())?
            .flatten()
            .take(500)
        {
            let id = entry.file_name().to_string_lossy().into_owned();
            if let Ok((_, m)) = crate::documents::resolve_manifest(app, &id) {
                if ["docx", "pptx"].contains(&m["format"].as_str().unwrap_or("")) {
                    targets.push(json!({"id":id,"kind":"document","title":m["title"],"format":m["format"],"unsupported":m["nativeEdits"]==true}));
                }
            }
        }
    }
    let notes = crate::personal_notes::list_personal_notes(app.clone())?;
    for note in notes["notes"]
        .as_array()
        .ok_or("Missing notes")?
        .iter()
        .take(500)
    {
        targets.push(json!({"id":note["id"],"kind":"note","title":note["title"],"format":"note"}));
    }
    let mut images = super::library::list(&super::storage::media_root(app)?)?;
    for row in serde_json::to_value(crate::document_library::list_library_uploads(app.clone())?)
        .map_err(|e| e.to_string())?
        .as_array()
        .ok_or("Missing uploads")?
    {
        let name = row["name"].as_str().unwrap_or("").to_lowercase();
        if [".png", ".jpg", ".jpeg", ".webp"]
            .iter()
            .any(|ext| name.ends_with(ext))
        {
            images.push(json!({"id":format!("library-upload:{}",row["id"].as_str().unwrap_or("")),"path":format!("library-upload:{}",row["id"].as_str().unwrap_or("")),"name":row["name"]}));
        }
    }
    let truncated = targets.len() > 100 || images.len() > 100;
    Ok(
        json!({"truncated":truncated,"targets":targets.into_iter().take(100).collect::<Vec<_>>(),"images":images.into_iter().take(100).map(|v|json!({"id":v["path"],"width":v["width"],"height":v["height"],"format":v["format"],"editedByUser":v["editedByUser"]})).collect::<Vec<_>>(),"limits":"Generated DOCX and structured PPTX only; notes append/replace file blocks. PNG/JPEG in office files. Existing snapshots stay embedded."}),
    )
}
pub async fn apply(
    app: &tauri::AppHandle,
    args: Value,
    config: crate::tools::AdapterConfig,
    request_id: &str,
    cancel: Arc<Notify>,
) -> Result<Value, String> {
    validate(&args)?;
    super::library::resolve(app, args["imageId"].as_str().unwrap())?;
    if args["targetKind"] == "note" {
        return crate::personal_notes::file_blocks::place_saved_image(
            app.clone(),
            args["targetId"].as_str().unwrap().to_owned(),
            args["imageId"].as_str().unwrap().to_owned(),
            args["operation"].as_str().unwrap().to_owned(),
            args["index"].as_u64().map(|n| n as usize),
            args["width"].as_u64().map(|n| n as u32),
            args["caption"].as_str().map(str::to_owned),
        )
        .await;
    }
    crate::tools::adapter(app,json!({"action":"execute","name":"place_saved_image","args":args,"config":config,"roots":[],"documentDir":crate::documents::document_dir(app)?,"imageDir":super::storage::media_root(app)?,"libraryUploadDir":crate::storage::root(app)?.join("library-uploads"),"requestId":request_id}),cancel).await
}
#[tauri::command]
pub async fn image_material_targets(app: tauri::AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list(&app))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn place_image_in_material(app: tauri::AppHandle, args: Value) -> Result<Value, String> {
    let config = crate::tools::current_config(&app)?;
    apply(&app, args, config, "image-ui", Arc::new(Notify::new())).await
}
#[tauri::command]
pub async fn export_note_with_images(
    app: tauri::AppHandle,
    note_id: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::personal_notes::file_blocks::export_saved_images(&app, &note_id)
    })
    .await
    .map_err(|e| e.to_string())?
}
