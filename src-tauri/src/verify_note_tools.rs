// Debug-only real-model/native-storage verification. Never compiled into release builds.
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::Manager;
fn id() -> String {
    let value = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let text = format!("{value:032x}");
    format!(
        "{}-{}-{}-{}-{}",
        &text[..8],
        &text[8..12],
        &text[12..16],
        &text[16..20],
        &text[20..]
    )
}
fn html(text: &str) -> String {
    format!(
        "<p>{}</p>",
        text.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('\n', "<br>")
    )
}
pub fn start(app: &tauri::AppHandle, report_path: String) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let report = match verify(&app, PathBuf::from(&report_path)).await {
            Ok(report) => report,
            Err(error) => json!({"ok":false,"error":error}),
        };
        let ok = report["ok"] == true;
        let written = std::fs::write(&report_path, serde_json::to_vec_pretty(&report).unwrap());
        eprintln!(
            "NOTE_VERIFY: ok={ok}, report={report_path}, written={}",
            written.is_ok()
        );
        app.exit(if ok && written.is_ok() { 0 } else { 1 });
    });
}
async fn verify(app: &tauri::AppHandle, report: PathBuf) -> Result<Value, String> {
    use crate::personal_notes as notes;
    let folder_id = id();
    let fixture = report
        .parent()
        .ok_or("Missing report directory")?
        .join(format!("note-fixture-{}", folder_id));
    std::fs::create_dir_all(&fixture).map_err(|e| e.to_string())?;
    let attachment = fixture.join("attachment.txt");
    let marker = "ATTACHMENT_REAL_7319\n";
    std::fs::write(&attachment, marker).map_err(|e| e.to_string())?;
    let folder_name = format!("Проверка заметок {}", folder_id);
    notes::save_note_folder(app.clone(), folder_id.clone(), folder_name.clone(), None)?;
    let mut created = Vec::new();
    let mut results = Vec::new();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| e.to_string())?;
    for kind in ["text", "project_file", "chat_file"] {
        let result = scenario(
            app,
            &client,
            kind,
            &folder_id,
            &folder_name,
            &fixture,
            &attachment,
            &mut created,
        )
        .await;
        results.push(match result {
            Ok(value) => value,
            Err(error) => json!({"scenario":kind,"ok":false,"error":error}),
        });
        std::fs::write(
            &report,
            serde_json::to_vec_pretty(&json!({"ok":false,"running":true,"scenarios":results}))
                .unwrap(),
        )
        .map_err(|e| e.to_string())?;
    }
    let mut cleanup = Vec::new();
    for note_id in created {
        if let Err(error) = notes::delete_personal_note(app.clone(), note_id) {
            cleanup.push(error);
        }
    }
    if let Err(error) = notes::delete_note_folder(app.clone(), folder_id) {
        cleanup.push(error);
    }
    // Delete only this run's explicit fixture files and then its empty directory.
    for entry in ["attachment.txt", "exported.txt"] {
        let path = fixture.join(entry);
        if path.is_file() {
            if let Err(error) = std::fs::remove_file(path) {
                cleanup.push(error.to_string());
            }
        }
    }
    if let Err(error) = std::fs::remove_dir(&fixture) {
        cleanup.push(error.to_string());
    }
    Ok(
        json!({"ok":results.iter().all(|item|item["ok"]==true)&&cleanup.is_empty(),"model":"qwen3.5:4b","context":32000,"scope":"Native llama.cpp tool calls + production native note policy, transaction, SQLite re-read and attachment export. Frontend rendering and TypeScript tool loop are not exercised.","scenarios":results,"cleanupErrors":cleanup}),
    )
}
// Preserve the established IPC/runtime argument contract; callers are regression-tested.
#[allow(clippy::too_many_arguments)]
async fn scenario(
    app: &tauri::AppHandle,
    client: &reqwest::Client,
    kind: &str,
    folder_id: &str,
    folder_name: &str,
    fixture: &std::path::Path,
    attachment: &std::path::Path,
    created: &mut Vec<String>,
) -> Result<Value, String> {
    use crate::personal_notes as notes;
    let marker = match kind {
        "text" => "NOTE_TEXT_REAL_7319",
        "project_file" => "NOTE_FILE_REAL_7319",
        _ => "NOTE_CHAT_REAL_7319",
    };
    let title = format!("Проверка {kind}");
    let request=match kind {
  "text"=>format!("Создай личную текстовую заметку «{title}» в папке «{folder_name}». Текст: {marker}. Вложения не добавляй."),
  "project_file"=>format!("Создай личную заметку «{title}» в папке «{folder_name}». Текст: {marker}. Прикрепи файл по абсолютному пути {}. Сам файл не меняй.",attachment.display()),
  _=>format!("Создай личную заметку «{title}» в папке «{folder_name}». Текст: {marker}. Прикрепи файл моего текущего сообщения attachment.txt по chatFileIndex=1."),
 };
    let system="Ты помощник CosmoCode. Создавай реальные личные заметки инструментом create_personal_note, не имитируй сохранение. Перед выбором папки используй list_note_folders, не придумывай ID. content — текст Markdown. Выполни ровно одну заметку по запросу пользователя. После успешного результата кратко сообщи о сохранении и не повторяй действие.";
    let mut messages = vec![
        json!({"role":"system","content":system}),
        json!({"role":"user","content":request}),
    ];
    let mut trace = Vec::new();
    let mut saved_id = None;
    let roots = vec![fixture.to_string_lossy().to_string()];
    let _ = client;
    let model = crate::model_library::gguf(app, "qwen3.5:4b").await?;
    let runtime = crate::llama_engine::runtime(app).await?;
    for step in 0..6 {
        let local_body = json!({
            "model": "qwen3.5:4b",
            "messages": messages,
            "tools": notes::agent::definitions(),
            "stream": true,
            "think": false,
            "keep_alive": "5m",
            "options": {
                "num_ctx": 32000,
                "num_predict": 2048,
                "temperature": 0.2
            }
        });
        let ep = app
            .state::<crate::llama_engine::Engine>()
            .open(app, &model, &runtime, &local_body)
            .await?;
        let payload = crate::llama_engine::payload(&local_body)?;
        let mut stream = crate::llama_engine::Stream::start(&ep, &payload).await?;
        let mut content = String::new();
        let calls;
        let prompt_eval_count;
        let eval_count;
        loop {
            let ev = stream.next().await?;
            content.push_str(ev["message"]["content"].as_str().unwrap_or(""));
            if ev["done"] == true {
                calls = ev["message"]["tool_calls"]
                    .as_array()
                    .cloned()
                    .unwrap_or_default();
                prompt_eval_count = ev["prompt_eval_count"].clone();
                eval_count = ev["eval_count"].clone();
                break;
            }
        }
        let message = json!({
            "role": "assistant",
            "content": content,
            "tool_calls": calls,
        });
        trace.push(json!({"step":step+1,"calls":calls,"answer":message["content"],"promptTokens":prompt_eval_count,"outputTokens":eval_count}));
        messages.push(message);
        if calls.is_empty() {
            let note_id = saved_id.ok_or("Model answered without creating the note")?;
            let note = notes::personal_note_details(app.clone(), note_id)?;
            if note["folderId"] != folder_id
                || !note["html"].as_str().unwrap_or("").contains(marker)
                || note["title"] != title
            {
                return Err("Saved note content/title/folder differs from request".into());
            }
            let files = notes::file_blocks::list_note_file_blocks(
                app.clone(),
                note["id"].as_str().unwrap().to_string(),
                None,
                None,
            )?;
            let blocks = files["blocks"].as_array().ok_or("No file block list")?;
            let expected = if kind == "text" { 0 } else { 1 };
            if blocks.len() != expected || note["fileBlockCount"].as_u64() != Some(expected as u64)
            {
                return Err("Incorrect saved attachment count".into());
            }
            if let Some(block) = blocks.first() {
                if block["placement"] != "footer" {
                    return Err("Model attachment was placed over the text".into());
                }
                let destination = fixture.join("exported.txt");
                notes::file_blocks::export_note_file_block(
                    app.clone(),
                    note["id"].as_str().unwrap().to_string(),
                    block["id"].as_str().unwrap().to_string(),
                    destination.to_string_lossy().to_string(),
                )?;
                if std::fs::read_to_string(&destination).map_err(|e| e.to_string())?
                    != "ATTACHMENT_REAL_7319\n"
                {
                    return Err("Attachment bytes differ".into());
                }
            }
            return Ok(
                json!({"scenario":kind,"ok":true,"folderVerified":true,"textVerified":true,"attachmentCount":expected,"attachmentBytesVerified":expected>0,"trace":trace}),
            );
        }
        for call in calls {
            let name = call["function"]["name"]
                .as_str()
                .ok_or("Missing tool name")?;
            if !notes::agent::is_tool(name) {
                return Err("Unexpected tool".into());
            }
            let args = call["function"]["arguments"].clone();
            let policy = notes::agent::policy(app, name, &args, &roots, "auto")?;
            if policy["requiresApproval"] == true {
                return Err("Unexpected external file request".into());
            }
            let paths = policy["paths"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect();
            let draft = if name == "create_personal_note" {
                if saved_id.is_some() {
                    return Err("Model tried to create a duplicate note".into());
                }
                let note_id = id();
                created.push(note_id.clone());
                saved_id = Some(note_id.clone());
                let file_ids = args["attachments"]
                    .as_array()
                    .map(|items| items.iter().map(|_| id()).collect::<Vec<_>>())
                    .unwrap_or_default();
                Some(
                    json!({"id":note_id,"html":html(args["content"].as_str().ok_or("Missing content")?),"fileIds":file_ids,"chatFiles":{"1":{"name":"attachment.txt","dataUrl":"data:text/plain;base64,QVRUQUNITUVOVF9SRUFMXzczMTkK"}}}),
                )
            } else {
                None
            };
            let result = notes::agent::execute(
                app.clone(),
                name.into(),
                args,
                draft,
                paths,
                Arc::new(tokio::sync::Notify::new()),
            )
            .await?;
            if result["verification"]["status"] != "verified" {
                return Err("Native result was not verified".into());
            }
            messages.push(json!({"role":"tool","tool_name":name,"content":serde_json::to_string(&result).unwrap()}));
        }
    }
    Err("Model did not finish within six generations".into())
}
