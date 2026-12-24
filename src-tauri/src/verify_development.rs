//! Explicitly requested debug-only end-to-end check through production tool
//! preparation, permissions, stale-read tracking and the native worker transport.
use serde_json::{json, Value};
use std::path::PathBuf;
use tauri::Manager;
async fn call(app: &tauri::AppHandle, id: &str, name: &str, args: Value) -> Result<Value, String> {
    let policy = crate::tools::agent_tool_policy(
        app.clone(),
        id.into(),
        name.into(),
        args.clone(),
        app.state(),
        app.state(),
    )
    .await?;
    let paths = policy["paths"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    crate::tools::execute_agent_tool(
        app.clone(),
        id.into(),
        name.into(),
        args,
        policy["requiresApproval"] == true,
        paths,
        None,
        app.state(),
        app.state(),
    )
    .await
}
fn require(ok: bool, message: &str) -> Result<(), String> {
    if ok {
        Ok(())
    } else {
        Err(message.into())
    }
}
pub(crate) fn start(app: &tauri::AppHandle, report: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let id = format!(
            "development-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
        );
        let root = PathBuf::from(&report)
            .parent()
            .unwrap_or(std::path::Path::new("."))
            .join(&id);
        let result:Result<Value,String>=async{
        std::fs::create_dir_all(&root).map_err(|e|e.to_string())?;
        std::fs::write(root.join("tsconfig.json"),r#"{"compilerOptions":{"strict":true,"module":"ESNext","moduleResolution":"Bundler","target":"ES2022"},"include":["*.ts"]}"#).map_err(|e|e.to_string())?;
        std::fs::write(root.join("source.ts"),"export const answer: number = 42;\n").map_err(|e|e.to_string())?;
        std::fs::write(root.join("use.ts"),"import { answer } from './source';\nconsole.log(answer);\n").map_err(|e|e.to_string())?;
        let catalog=crate::tools::prepare_agent_tools(app.clone(),id.clone(),vec![root.to_string_lossy().into_owned()],"auto".into(),Some(false),None,None,None,None,None,None,None,app.state(),app.state()).await?;
        for name in ["apply_patch","code_intelligence","process_session"]{require(catalog["tools"].as_array().is_some_and(|items|items.iter().any(|item|item["function"]["name"]==name)),"Нет нового инструмента в native каталоге")?;}
        let semantic=call(&app,&id,"code_intelligence",json!({"action":"definition","path":"use.ts","line":2,"column":13})).await?;
        require(semantic["items"].as_array().is_some_and(|items|items.iter().any(|item|item["path"].as_str().is_some_and(|p|p.ends_with("source.ts")))),"Native LSP не нашёл определение")?;
        for file in ["source.ts","use.ts"]{call(&app,&id,"read_text_file",json!({"path":file})).await?;}
        let patch="--- a/source.ts\n+++ b/source.ts\n@@ -1 +1 @@\n-export const answer: number = 42;\n+export const answer: number = 43;\n--- a/use.ts\n+++ b/use.ts\n@@ -1,2 +1,2 @@\n import { answer } from './source';\n-console.log(answer);\n+console.log(answer + 1);\n";
        let applied=call(&app,&id,"apply_patch",json!({"patch":patch})).await?;
        require(applied["verification"]["status"]=="verified"&&applied["checkpointEffect"]["changedPaths"]==2,"Native patch не подтверждён checkpoint")?;
        let stale="--- a/source.ts\n+++ b/source.ts\n@@ -1 +1 @@\n-export const answer: number = 43;\n+export const answer: number = 44;\n";
        std::fs::write(root.join("source.ts"),"export const answer: number = 99;\n").map_err(|e|e.to_string())?;
        require(call(&app,&id,"apply_patch",json!({"patch":stale})).await.is_err(),"Native пропустил внешнее изменение после чтения")?;
        let args=json!({"action":"start","command":"[Console]::WriteLine('NATIVE_BEFORE'); Start-Sleep -Seconds 2; [Console]::WriteLine('NATIVE_AFTER')","timeoutSeconds":20});
        let policy=crate::tools::agent_tool_policy(app.clone(),id.clone(),"process_session".into(),args.clone(),app.state(),app.state()).await?;
        require(policy["requiresApproval"]==true,"Фоновая команда обошла проверку разрешений")?;
        let started=call(&app,&id,"process_session",args).await?;let session=started["sessionId"].as_str().ok_or("Нет sessionId")?.to_owned();
        let mut logs=String::new();let mut cursor=0;let mut completed=false;
        for _ in 0..60{
            let poll=call(&app,&id,"process_session",json!({"action":"poll","sessionId":session,"cursor":cursor})).await?;
            if let Some(events)=poll["events"].as_array(){for event in events{logs.push_str(event["text"].as_str().unwrap_or(""));}}
            cursor=poll["nextCursor"].as_u64().unwrap_or(cursor);
            if poll["status"]=="exited"&&poll["hasMore"]!=true{require(poll["exitCode"]==0,"Ошибка фоновой команды")?;completed=true;break;}
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        require(completed&&logs.contains("NATIVE_BEFORE")&&logs.contains("NATIVE_AFTER"),"Native background logs не получены")?;
        let tree=call(&app,&id,"process_session",json!({"action":"start","command":"$p = Start-Process -FilePath ($PSHOME + '\\powershell.exe') -ArgumentList @('-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 60') -WindowStyle Hidden -PassThru; [Console]::WriteLine(('CHILD_PID:' + $p.Id)); Start-Sleep -Seconds 60","timeoutSeconds":20})).await?;
        let tree_id=tree["sessionId"].as_str().ok_or("Нет tree sessionId")?;let mut child_pid=None;
        for _ in 0..30{let poll=call(&app,&id,"process_session",json!({"action":"poll","sessionId":tree_id})).await?;if let Some(events)=poll["events"].as_array(){for event in events{let text=event["text"].as_str().unwrap_or("");if let Some((_,tail))=text.split_once("CHILD_PID:"){child_pid=tail.lines().next().and_then(|p|p.trim().parse::<u32>().ok());}}}
            if child_pid.is_some(){break;}tokio::time::sleep(std::time::Duration::from_millis(100)).await;}
        let child_pid=child_pid.ok_or("Нет PID дочернего процесса")?;
        let stopped=call(&app,&id,"process_session",json!({"action":"stop","sessionId":tree_id})).await?;
        require(stopped["status"]=="stopped","Native stop не завершён")?;
        #[cfg(windows)]{
            use windows_sys::Win32::{System::Threading::{OpenProcess,GetExitCodeProcess,PROCESS_QUERY_LIMITED_INFORMATION},Foundation::CloseHandle};
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
            // SAFETY: query-only handle, checked before use and closed exactly once.
            let alive=unsafe{let handle=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,0,child_pid);if handle.is_null(){false}else{let mut code=0;let ok=GetExitCodeProcess(handle,&mut code);CloseHandle(handle);ok!=0&&code==259}};
            require(!alive,"Дочерний процесс пережил закрытие Windows Job")?;
        }
        Ok(json!({"ok":true,"catalog":true,"lspDefinition":true,"patchCheckpoint":true,"staleReadBlocked":true,"commandPermission":true,"backgroundLogs":true,"nativeProcessTreeStop":true}))
    }.await;
        let _ = crate::tools::finish_agent_tools(id.clone(), app.state());
        // Only this newly-created, uniquely named fixture is removed.
        if root.file_name().is_some_and(|s| s.to_string_lossy() == id)
            && root
                .parent()
                .and_then(|parent| parent.canonicalize().ok())
                .is_some_and(|parent| {
                    root.canonicalize()
                        .is_ok_and(|target| target.starts_with(parent))
                })
        {
            let _ = std::fs::remove_dir_all(&root);
        }
        let value = result.unwrap_or_else(|error| json!({"ok":false,"error":error}));
        let _ = std::fs::write(report, value.to_string());
    });
}

/// Debug-only, isolated native check using the previous real diffusion test's
/// generated PNG files supplied by the test operator. Never writes user profiles.
pub(crate) fn start_scope(app: &tauri::AppHandle, report: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result:Result<Value,String>=async{
            require(crate::verification_mode(),"Scope smoke requires --verify-runtime")?;
            let parent=PathBuf::from(&report).parent().ok_or("Missing report directory")?.to_path_buf();
            let project=parent.join("scope-project-fixture");
            let vault=parent.join("scope-vault-fixture");
            std::fs::create_dir_all(project.join("private")).map_err(|e|e.to_string())?;
            std::fs::create_dir_all(&vault).map_err(|e|e.to_string())?;
            std::fs::write(project.join("private/secret.txt"),"SCOPE_SECRET_MARKER").map_err(|e|e.to_string())?;
            std::fs::write(project.join("visible.txt"),"ALLOWED_SCOPE_MARKER").map_err(|e|e.to_string())?;
            std::fs::write(vault.join("note.md"),"Manual original").map_err(|e|e.to_string())?;
            std::fs::write(vault.join("hidden.md"),"HIDDEN_NOTE_MARKER").map_err(|e|e.to_string())?;
            let root=crate::image_inference::storage::media_root(&app)?;
            let image_a=std::fs::read(std::env::var("COSMOCODE_VERIFY_SCOPE_IMAGE_A").map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
            let image_b=std::fs::read(std::env::var("COSMOCODE_VERIFY_SCOPE_IMAGE_B").map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
            require(image_a!=image_b,"Expected distinct real image fixtures")?;
            let (a,_,_,_)=crate::image_inference::storage::save_image_bytes(&root,"scope-ordinary","orange",&image_a,Some("image/png"))?;
            let (b,_,_,_)=crate::image_inference::storage::save_image_bytes(&root,"scope-project","orange",&image_b,Some("image/png"))?;
            let id="scope-unrestricted";
            let unrestricted=crate::tools::prepare_agent_tools(app.clone(),id.into(),vec![project.to_string_lossy().into_owned()],"auto".into(),Some(false),None,None,None,None,None,None,None,app.state(),app.state()).await?;
            require(unrestricted["tools"].as_array().is_some_and(|tools|tools.iter().any(|tool|tool["function"]["name"]=="run_command")),"Unrestricted command capability lost")?;
            let doc=call(&app,id,"create_document",json!({"format":"docx","title":"Scope report","content":"# Native scope report\n\nA=3, B=7."})).await?;
            let artifact=doc["artifact"].clone();
            let doc_id=artifact["id"].as_str().ok_or("Native DOCX not created")?.to_owned();
            let (doc_path,_)=crate::documents::resolve(&app,&doc_id)?;
            let doc_bytes=std::fs::read(doc_path).map_err(|e|e.to_string())?;
            crate::history::import_chat_history(app.clone(),json!([]))?;
            crate::history::save_history_patch(app.clone(),json!([
               {"id":"scope-ordinary","metadata":{"id":"scope-ordinary","title":"Ordinary","projectId":null},"messages":[{"position":0,"message":{"id":"ordinary-message","role":"assistant","text":"Generated orange","generatedImages":[{"path":a,"prompt":"Orange ordinary"}],"activity":[{"artifact":artifact}]}}]},
               {"id":"scope-project","metadata":{"id":"scope-project","title":"Project","projectId":"fixture-project","agentAccess":{"obsidian":false,"attachments":false}},"messages":[{"position":0,"message":{"id":"project-message","role":"assistant","text":"Generated orange","generatedImages":[{"path":b,"prompt":"Orange project"}]}}]}
            ]),vec![],vec!["scope-ordinary".into(),"scope-project".into()])?;
            let project_settings=json!([{"id":"fixture-project","name":"Scope fixture","agentAccess":{"obsidian":false,"attachments":true},"agentExcludedPaths":[project.join("private").to_string_lossy()]}]);
            crate::storage::workspace_save(app.clone(),"photon-workspace-projects-v1".into(),project_settings.clone())?;
            require(crate::storage::preference(&app,"photon-workspace-projects-v1")?==project_settings,"Project access settings not durable")?;
            let preferences=json!({"agentExcludedVaultPaths":[vault.join("hidden.md").to_string_lossy()]});
            crate::storage::workspace_save(app.clone(),"photon-workspace-settings-v1".into(),preferences.clone())?;
            require(crate::storage::preference(&app,"photon-workspace-settings-v1")?["agentExcludedVaultPaths"]==preferences["agentExcludedVaultPaths"],"Vault exclusions not durable")?;
            let restored=crate::history::load_chat_history(app.clone())?.ok_or("History not initialized")?;
            require(restored.as_array().is_some_and(|items|items.iter().any(|chat|chat["id"]=="scope-project"&&chat["agentAccess"]["obsidian"]==false&&chat["agentAccess"]["attachments"]==false)),"Chat access settings not durable")?;
            let ordinary=crate::obsidian::obsidian_scoped_materials(app.clone(),"scope-ordinary".into(),"orange".into(),Some(false),Some(true)).await?;
            let project_items=crate::obsidian::obsidian_scoped_materials(app.clone(),"scope-project".into(),"orange".into(),Some(false),Some(true)).await?;
            require(ordinary["items"].as_array().is_some_and(|items|items.len()==1&&items[0]["id"]==format!("image:{a}")),"Ordinary source scope mismatch")?;
            require(project_items["items"].as_array().is_some_and(|items|items.len()==1&&items[0]["id"]==format!("image:{b}")),"Project source scope mismatch")?;
            let exclusions=Some(vec!["hidden.md".into()]);
            let attach=|chat:&str,material:String,note:&str|crate::obsidian::obsidian_attach_scoped_material(app.clone(),vault.to_string_lossy().into_owned(),chat.to_owned(),material,note.to_owned(),"".into(),exclusions.clone(),Some(false),Some(true));
            let first=attach("scope-ordinary",format!("image:{a}"),"note.md").await?;
            let second=attach("scope-project",format!("image:{b}"),"note.md").await?;
            let document=attach("scope-ordinary",format!("document:{doc_id}"),"note.md").await?;
            for (result,original) in [(&first,&image_a),(&second,&image_b),(&document,&doc_bytes)]{
                let path=result["assetPath"].as_str().ok_or("Missing copied asset path")?;
                require(std::fs::read(vault.join(path)).map_err(|e|e.to_string())?==*original,"Copied bytes differ")?;
            }
            require(first["assetPath"]!=second["assetPath"],"Image filename collision")?;
            require(attach("scope-ordinary",format!("image:{b}"),"note.md").await.is_err(),"Foreign material accepted")?;
            require(attach("scope-ordinary",format!("image:{a}"),"hidden.md").await.is_err(),"Excluded note modified")?;
            let note=std::fs::read_to_string(vault.join("note.md")).map_err(|e|e.to_string())?;
            require(note.starts_with("Manual original")&&note.matches("![[attachments/").count()==2&&note.contains("[[attachments/"),"Missing relative embeds or original note overwritten")?;
            // Fresh hybrid recall across the actual native commands; allowed graph only.
            std::fs::write(vault.join("Recovery.md"),"Restore the backup. [[Followup]] [[hidden|secret alias]]").map_err(|e|e.to_string())?;
            std::fs::write(vault.join("Followup.md"),"Confirm the checksum before rotating keys.").map_err(|e|e.to_string())?;
            std::fs::write(vault.join("Budget.md"),"Payment invoice and expense.").map_err(|e|e.to_string())?;
            let root_text=vault.to_string_lossy().into_owned();
            let recall=serde_json::to_value(crate::obsidian::obsidian_agent_recall(root_text.clone(),vec!["hidden.md".into()],"backup".into(),Some(5),Some(3000))?).map_err(|e|e.to_string())?;
            require(recall.to_string().contains("Followup.md")&&!recall.to_string().contains("hidden")&&!recall.to_string().contains("secret alias"),"Hybrid graph did not obey scope")?;
            let semantic=crate::obsidian::obsidian_agent_vault(root_text.clone(),vec!["hidden.md".into()],"search".into(),json!({"query":"budget"}))?;
            require(semantic.to_string().contains("Budget.md"),"Native semantic search failed")?;
            let read=crate::obsidian::obsidian_agent_vault(root_text.clone(),vec!["hidden.md".into()],"read".into(),json!({"relativePath":"Recovery.md","startLine":1,"endLine":1}))?;
            require(read.to_string().contains("Restore the backup")&&!read.to_string().contains("hidden"),"Native primary-source range unsafe")?;
            let vault_boundary_id="scope-vault-generic-boundary";
            let _=crate::tools::prepare_agent_tools(app.clone(),vault_boundary_id.into(),vec![project.to_string_lossy().into_owned(),root_text.clone()],"auto".into(),Some(false),Some(true),None,Some(root_text),Some("scope-ordinary".into()),Some(true),Some(true),None,app.state(),app.state()).await?;
            require(call(&app,vault_boundary_id,"read_text_file",json!({"path":vault.join("Recovery.md").to_string_lossy()})).await.is_err(),"Generic file route bypassed filtered vault")?;
            require(call(&app,vault_boundary_id,"read_word_document",json!({"documentId":doc_id})).await.is_ok(),"Vault-only restriction wrongly revoked document category")?;
            crate::tools::finish_agent_tools(vault_boundary_id.into(),app.state())?;
            let restricted_id="scope-restricted";
            let catalog=crate::tools::prepare_agent_tools(app.clone(),restricted_id.into(),vec![project.to_string_lossy().into_owned()],"auto".into(),Some(false),Some(true),Some(vec![project.join("private").to_string_lossy().into_owned()]),None,Some("scope-ordinary".into()),Some(false),Some(false),None,app.state(),app.state()).await?;
            for name in ["run_command","process_session","code_intelligence","code_search","apply_patch","delete_path","list_image_materials","place_saved_image"]{
                require(!catalog["tools"].as_array().is_some_and(|items|items.iter().any(|item|item["function"]["name"]==name)),"Unconfined tool offered in restricted session")?;
            }
            let listed=call(&app,restricted_id,"list_directory",json!({"path":"."})).await?;
            require(listed.to_string().contains("visible.txt")&&!listed.to_string().contains("private"),"Excluded metadata leaked in native list")?;
            let read=call(&app,restricted_id,"read_text_file",json!({"path":"visible.txt"})).await?;
            require(read.to_string().contains("ALLOWED_SCOPE_MARKER"),"Allowed native read failed")?;
            require(call(&app,restricted_id,"read_text_file",json!({"path":"private/secret.txt"})).await.is_err(),"Excluded native read allowed")?;
            require(crate::tools::execute_agent_tool(app.clone(),restricted_id.into(),"read_text_file".into(),json!({"path":"private/secret.txt"}),true,vec![project.join("private/secret.txt").to_string_lossy().into_owned()],None,app.state(),app.state()).await.is_err(),"Explicit approval bypassed deny")?;
            require(call(&app,restricted_id,"read_word_document",json!({"documentId":doc_id})).await.is_err(),"Disabled prior artifact accessible")?;
            let allowed_id="scope-category";
            crate::tools::prepare_agent_tools(app.clone(),allowed_id.into(),vec![],"auto".into(),Some(false),Some(true),None,None,Some("scope-ordinary".into()),Some(true),Some(false),None,app.state(),app.state()).await?;
            let result=call(&app,allowed_id,"read_word_document",json!({"documentId":doc_id})).await?;
            require(result.to_string().contains("Native scope report"),"Allowed prior document inaccessible")?;
            let generated=call(&app,allowed_id,"create_document",json!({"format":"docx","title":"Scoped image","content":format!("# Scoped image\n\n![orange](cosmocode-image:{a})")})).await?;
            require(generated["artifact"]["id"].is_string(),"Allowed exact image did not generate DOCX")?;
            let denied=call(&app,allowed_id,"create_document",json!({"format":"docx","title":"Denied image","content":format!("# Denied image\n\n![foreign](cosmocode-image:{b})")})).await;
            require(denied.as_ref().is_err()||denied.as_ref().is_ok_and(|result|!result["artifact"]["id"].is_string()),"Foreign image reference generated artifact")?;
            // Automatic Storage search: another ordinary chat, edited derivative, explicit-only project, global user file.
            use base64::{engine::general_purpose::STANDARD,Engine};
            crate::storage::workspace_save(app.clone(),"photon-workspace-settings-v1".into(),json!({"agentExcludedVaultPaths":[]}))?;
            crate::storage::workspace_save(app.clone(),"photon-workspace-projects-v1".into(),json!([
                {"id":"fixture-project","name":"Restricted fixture","agentExcludedPaths":[project.join("private").to_string_lossy()]},
                {"id":"scope-open-project","name":"Explicit project source"}
            ]))?;
            let (other,_,_,_)=crate::image_inference::storage::save_image_bytes(&root,"scope-other","orange-other",&image_b,Some("image/png"))?;
            let derivative=crate::image_inference::library::save_version(&root,&other,&format!("data:image/png;base64,{}",STANDARD.encode(&image_a)))?;
            let edited=derivative["path"].as_str().ok_or("Edited image ID missing")?.to_owned();
            let (private_image,_,_,_)=crate::image_inference::storage::save_image_bytes(&root,"scope-project-allowed","private-orange",&image_a,Some("image/png"))?;
            #[cfg(windows)]
            let junction_verified={
                use std::os::windows::process::CommandExt;
                let alias=crate::fs_util::strip_windows_prefix(&root.join("scope-alias"));
                let target=crate::fs_util::strip_windows_prefix(&root.join("scope-project-allowed"));
                let output=std::process::Command::new("cmd.exe").args(["/D","/C","mklink","/J"]).arg(alias).arg(target).creation_flags(0x08000000).output().map_err(|e|e.to_string())?;
                require(output.status.success(),"Actual Storage junction fixture could not be created")?;
                true
            };
            #[cfg(not(windows))]
            let junction_verified=false;
            let alias_path=format!("scope-alias/{}",private_image.rsplit('/').next().unwrap_or("private-orange.png"));
            let order=vec!["scope-ordinary".into(),"scope-project".into(),"scope-other".into(),"scope-project-allowed".into(),"scope-alias".into()];
            crate::history::save_history_patch(app.clone(),json!([
              {"id":"scope-other","metadata":{"id":"scope-other","title":"Other ordinary chat","projectId":null},"messages":[{"position":0,"message":{"id":"other-message","role":"assistant","text":"Orange other","generatedImages":[{"path":other,"prompt":"Orange other ordinary"}]}},{"position":1,"message":{"id":"other-attached","role":"user","text":"Uploaded note","attachments":[{"name":"historical-note.txt","dataUrl":format!("data:text/plain;base64,{}",STANDARD.encode(b"Exact historical attachment")),"size":27}]}}]},
              {"id":"scope-project-allowed","metadata":{"id":"scope-project-allowed","title":"Project secret","projectId":"scope-open-project"},"messages":[{"position":0,"message":{"id":"explicit-project-message","role":"assistant","text":"Private orange","generatedImages":[{"path":private_image,"prompt":"Private orange project"}]}}]},
              {"id":"scope-alias","metadata":{"id":"scope-alias","title":"Alias fixture","projectId":null},"messages":[{"position":0,"message":{"id":"alias-message","role":"assistant","text":"Redirected project source","generatedImages":[{"path":alias_path,"prompt":"Redirected project source"}]}}]}
            ]),vec![],order.clone())?;
            let upload=serde_json::to_value(crate::document_library::import_library_upload(app.clone(),"manual-storage.txt".into(),format!("data:text/plain;base64,{}",STANDARD.encode(b"Exact user uploaded bytes")))?).map_err(|e|e.to_string())?;
            let upload_id=upload["id"].as_str().ok_or("Upload ID missing")?.to_owned();
            let host_chats=json!([
                {"id":"scope-ordinary","allowAttachments":true,"allowMaterials":true},
                {"id":"scope-other","allowAttachments":true,"allowMaterials":true},
                {"id":"scope-project","allowAttachments":true,"allowMaterials":true},
                {"id":"scope-project-allowed","allowAttachments":true,"allowMaterials":true},
                {"id":"scope-alias","allowAttachments":true,"allowMaterials":true}
            ]);
            let scope:crate::storage_materials::StorageMaterialScope=serde_json::from_value(json!({"chats":host_chats,"allowUploads":true,"exclusions":[]})).map_err(|e|e.to_string())?;
            let found=crate::obsidian::obsidian_search_storage(app.clone(),scope.clone(),"Orange other".into(),"image".into()).await?;
            let edited_id=format!("chat:scope-other:image:{edited}");
            require(found["items"].as_array().is_some_and(|items|items.iter().any(|item|item["id"]==edited_id&&item["edited"]==true)),"Automatic Storage failed to find the edited image by original prompt")?;
            require(found["items"].as_array().is_some_and(|items|items.iter().any(|item|item["id"]==format!("chat:scope-other:image:{other}"))),"Automatic Storage failed to find the unselected ordinary image")?;
            let forbidden=crate::obsidian::obsidian_search_storage(app.clone(),scope.clone(),"Private orange project".into(),"image".into()).await?;
            require(forbidden["items"].as_array().is_some_and(Vec::is_empty),"Automatic search crossed project scope")?;
            let redirected=crate::obsidian::obsidian_search_storage(app.clone(),scope.clone(),"Redirected project source".into(),"image".into()).await?;
            require(redirected["items"].as_array().is_some_and(Vec::is_empty),"Redirected media directory leaked in Storage discovery")?;
            let explicit:crate::storage_materials::StorageMaterialScope=serde_json::from_value(json!({"chats":host_chats,"selectedChatId":"scope-project-allowed","allowUploads":true,"exclusions":[]})).map_err(|e|e.to_string())?;
            let explicit_result=crate::obsidian::obsidian_search_storage(app.clone(),explicit,"Private orange project".into(),"image".into()).await?;
            require(explicit_result["items"].as_array().is_some_and(|items|items.len()==1&&items[0]["id"]==format!("chat:scope-project-allowed:image:{private_image}")),"Explicit eligible project source missing")?;
            let doc_result=crate::obsidian::obsidian_search_storage(app.clone(),scope.clone(),"Scope report".into(),"document".into()).await?;
            let storage_doc_id=format!("chat:scope-ordinary:document:{doc_id}");
            require(doc_result["items"].as_array().is_some_and(|items|items.iter().any(|item|item["id"]==storage_doc_id)),"Unselected ordinary document not found")?;
            let historical_id="chat:scope-other:attachment:other-attached:0";
            let historical=crate::obsidian::obsidian_search_storage(app.clone(),scope.clone(),"historical-note".into(),"attachment".into()).await?;
            require(historical["items"].as_array().is_some_and(|items|items.iter().any(|item|item["id"]==historical_id)),"History attachment not found")?;
            let upload_result=crate::obsidian::obsidian_search_storage(app.clone(),scope.clone(),"manual-storage".into(),"document".into()).await?;
            require(upload_result["items"].as_array().is_some_and(|items|items.iter().any(|item|item["id"]==format!("upload:{upload_id}"))),"User Storage upload not found")?;
            std::fs::write(vault.join("storage-note.md"),"Manual Storage note").map_err(|e|e.to_string())?;
            let copy=|id:String|crate::obsidian::obsidian_attach_storage_material(app.clone(),vault.to_string_lossy().into_owned(),scope.clone(),id,"storage-note.md".into(),"".into(),vec![]);
            let image_copy=copy(edited_id.clone()).await?;
            let storage_doc=copy(storage_doc_id.clone()).await?;
            let user_copy=copy(format!("upload:{upload_id}")).await?;
            let historical_copy=copy(historical_id.into()).await?;
            for (result,bytes) in [(&image_copy,image_a.as_slice()),(&storage_doc,doc_bytes.as_slice()),(&user_copy,b"Exact user uploaded bytes".as_slice()),(&historical_copy,b"Exact historical attachment".as_slice())]{
                let path=result["assetPath"].as_str().ok_or("Storage copy path missing")?;
                require(std::fs::read(vault.join(path)).map_err(|e|e.to_string())?==bytes,"Storage byte-preserving copy failed")?;
            }
            let absent=copy("chat:missing:image:missing/file.png".into()).await.unwrap_err();
            require(copy(format!("chat:scope-project-allowed:image:{private_image}")).await.unwrap_err()==absent,"Direct project ID diverged from nonexistent")?;
            require(copy(format!("chat:scope-alias:image:{alias_path}")).await.unwrap_err()==absent,"Redirected media directory bypassed exact Storage ID protection")?;
            let revision_before=crate::obsidian::obsidian_storage_revision(app.clone(),scope.clone()).await?;
            crate::document_library::save_library_state(app.clone(),json!({"groups":{},"hidden":[format!("image-{edited}"),format!("upload-{upload_id}"),doc_id],"uploadGroups":{}}))?;
            let revision_after=crate::obsidian::obsidian_storage_revision(app.clone(),scope.clone()).await?;
            require(revision_before!=revision_after,"Storage visibility revision did not change")?;
            require(copy(edited_id.clone()).await.unwrap_err()==absent&&copy(storage_doc_id).await.unwrap_err()==absent&&copy(format!("upload:{upload_id}")).await.unwrap_err()==absent,"Hidden Storage item still accessible by exact ID")?;
            let hidden_search=crate::obsidian::obsidian_search_storage(app.clone(),scope.clone(),"Orange other".into(),"image".into()).await?;
            require(hidden_search["items"].as_array().is_some_and(|items|!items.iter().any(|item|item["id"]==edited_id)),"Hidden edited image still searched")?;
            crate::history::save_history_patch(app.clone(),json!([{"id":"scope-other","metadata":{"id":"scope-other","title":"Other ordinary chat","projectId":null,"agentAccess":{"materials":false}},"messages":[]}]),vec![],order)?;
            require(copy(format!("chat:scope-other:image:{other}")).await.unwrap_err()==absent,"Stale host authorization bypassed revoked source setting")?;
            require(copy(historical_id.into()).await.is_ok(),"Attachment category was incorrectly revoked with generated materials")?;
            let blocked=crate::obsidian::obsidian_search_storage(app.clone(),scope.clone(),"Orange other".into(),"image".into()).await?;
            require(blocked["items"].as_array().is_some_and(Vec::is_empty),"Revoked source leaked in discovery")?;
            let copied_note=std::fs::read_to_string(vault.join("storage-note.md")).map_err(|e|e.to_string())?;
            require(copied_note.starts_with("Manual Storage note")&&copied_note.contains("![[attachments/")&&copied_note.matches("[[attachments/").count()==5,"Storage relative embeds invalid")?;
            for session in [id,restricted_id,allowed_id]{crate::tools::finish_agent_tools(session.into(),app.state())?;}
            Ok(json!({"ok":true,"nativeHybridGraphScopeAndPrimarySource":true,"vaultBoundaryIndependentMaterials":true,"nativeOrdinaryAndProjectGeneratedImages":true,"originalBytesRetained":true,"nativeDocxCopy":true,"relativeEmbeds":true,"foreignAndDeniedNotesBlocked":true,"nativeProjectListReadAndApprovalDenial":true,"unconfinedCatalogBlocked":true,"unrestrictedCatalogPreserved":true,"independentMaterialCategory":true,"scopedDocxImageAllowedForeignDenied":true,"nativeProjectVaultChatPersistence":true,"automaticStorageUnselectedOrdinary":true,"editedImageOriginSearch":true,"storageDocumentAndUploadBytes":true,"storageHistoricalAttachmentBytesAndIndependentCategory":true,"projectScopeAndDirectIdDenied":true,"hiddenIdAndStaleAuthorizationDenied":true,"storageVisibilityRevision":true,"actualStorageJunctionRejected":junction_verified,"imageBytes":[image_a.len(),image_b.len()],"documentBytes":doc_bytes.len()}))
        }.await;
        let value = result.unwrap_or_else(|error| json!({"ok":false,"error":error}));
        let _ = std::fs::write(report, value.to_string());
    });
}

#[cfg(debug_assertions)]
pub(crate) fn start_test_environment(app: &tauri::AppHandle, report: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result:Result<Value,String>=async{
            require(crate::verification_mode(),"Test environment smoke requires --verify-runtime")?;
            let parent=PathBuf::from(&report).parent().ok_or("Missing report directory")?.to_path_buf();
            let project=parent.join("test-environment-project");std::fs::create_dir_all(project.join("private")).map_err(|e|e.to_string())?;
            std::fs::write(project.join("sample.txt"),"native copy source").map_err(|e|e.to_string())?;
            std::fs::write(project.join("private/secret.txt"),"private fixture").map_err(|e|e.to_string())?;
            use crate::test_environment::Owner;
            let owner=Owner{chat_id:"native-env-project".into(),project_id:Some("fixture-project".into()),api_model:false};
            let api_owner=Owner{api_model:true,..owner.clone()};
            let root=crate::storage::root(&app)?;
            let prepare=|request:&str,owner:Owner,roots:Vec<String>,restricted:bool,excludes:Vec<String>|crate::tools::prepare_agent_tools(app.clone(),request.into(),roots,"auto".into(),Some(false),Some(restricted),Some(excludes),None,None,Some(true),Some(true),Some(owner),app.state(),app.state());
            let catalog=prepare("native-test-env",owner.clone(),vec![project.to_string_lossy().into_owned()],false,vec![]).await?;
            require(catalog["tools"].as_array().is_some_and(|items|items.iter().any(|t|t["function"]["name"]=="test_env_create")&&items.iter().any(|t|t["function"]["name"]=="run_command")),"Normal project capabilities missing")?;
            let browser_disabled_fixture=std::env::var("COSMOCODE_VERIFY_BROWSER_KIND").as_deref()==Ok("none");
            if browser_disabled_fixture {
                require(!crate::agent_browser::available(),"Disabled browser fixture unexpectedly available")?;
                require(catalog["tools"].as_array().is_some_and(|items|!items.iter().any(|t|t["function"]["name"].as_str().is_some_and(|n|n.starts_with("agent_browser_")))&&items.iter().any(|t|t["function"]["name"]=="read_web_page")),"Browser absence did not preserve regular web reading")?;
                require(catalog["status"].as_array().is_some_and(|items|items.iter().any(|t|t.as_str().is_some_and(|s|s.contains("No verified compatible machine-installed Chrome, Edge or Brave")))),"Browser absence explanation missing")?;
                require(crate::tools::agent_tool_policy(app.clone(),"native-test-env".into(),"agent_browser_open".into(),json!({"url":"https://example.com/"}),app.state(),app.state()).await.is_err(),"Absent browser tool policy accepted")?;
            }
            require(!root.join("test-environments").exists(),"Workspace was created before first use")?;
            let listed=call(&app,"native-test-env","test_env_list",json!({})).await?;
            require(listed["exists"]==false&&!root.join("test-environments").exists(),"Listing created workspace")?;
            let made=call(&app,"native-test-env","test_env_create",json!({"capacityMiB":1})).await?;
            let eid=made["environmentId"].as_str().ok_or("No environment ID")?.to_owned();
            require(made["capacityBytes"]==1048576&&made["usedBytes"]==0,"Capacity incorrect")?;
            let copied=call(&app,"native-test-env","test_env_copy",json!({"environmentId":eid,"path":"sample.txt","sourcePath":"sample.txt"})).await?;
            require(copied["verification"]["status"]=="verified","Copy not verified")?;
            let read=call(&app,"native-test-env","test_env_read",json!({"environmentId":eid,"path":"sample.txt"})).await?;
            require(read["content"]=="native copy source","Copied bytes differ")?;
            let mut resource_report=json!({});
            #[cfg(windows)]
            let runner_verified={
                // Optional synthetic script produced by a local-model evaluation. Debug-only,
                // verification profile only, and still runs through the same native OS boundary.
                let model_script=std::env::var("COSMOCODE_VERIFY_TEST_ENV_SCRIPT").ok().filter(|s|s.len()<=4096);
                let code=model_script.as_deref().unwrap_or("const fs=require('node:fs'); const n=Number(process.argv[2]); console.log(JSON.stringify({result:n*n,input:fs.readFileSync('sample.txt','utf8')}));");
                let written=call(&app,"native-test-env","test_env_write",json!({"environmentId":eid,"path":"cli.cjs","content":code})).await?;
                let run_args=json!({"environmentId":eid,"path":"cli.cjs","expectedSha256":written["sha256"],"arguments":["7"],"inputFiles":[{"path":"sample.txt","sha256":read["sha256"]}]});
                let run_policy=crate::tools::agent_tool_policy(app.clone(),"native-test-env".into(),"test_env_run".into(),run_args.clone(),app.state(),app.state()).await?;
                require(run_policy["requiresApproval"]==true,"Script approval missing")?;
                require(crate::tools::execute_agent_tool(app.clone(),"native-test-env".into(),"test_env_run".into(),run_args.clone(),false,vec![],None,app.state(),app.state()).await.is_err(),"Unapproved script executed")?;
                let run=call(&app,"native-test-env","test_env_run",run_args.clone()).await?;
                require(run["exitCode"]==0&&run["verification"]["status"]=="verified"&&run["isolation"]=="windows_appcontainer_job",&format!("Native isolated execution failed: {run}"))?;
                resource_report["node"]=run["resources"].clone();
                let output:Value=serde_json::from_str(run["stdout"].as_str().ok_or("Missing stdout")?.trim()).map_err(|e|e.to_string())?;
                require(output==json!({"result":49,"input":"native copy source"}),"Actual CLI output incorrect")?;
                let saved=call(&app,"native-test-env","test_env_write",json!({"environmentId":eid,"path":"result.json","content":output.to_string()})).await?;
                require(saved["verification"]["status"]=="verified","Result save failed")?;
                let saved_result=call(&app,"native-test-env","test_env_read",json!({"environmentId":eid,"path":"result.json"})).await?;
                require(serde_json::from_str::<Value>(saved_result["content"].as_str().ok_or("No result content")?).map_err(|e|e.to_string())?==output,"Saved CLI output mismatch")?;
                let mut stale=run_args.clone();stale["expectedSha256"]=json!("a".repeat(64));
                require(call(&app,"native-test-env","test_env_run",stale).await.is_err(),"Stale script fingerprint accepted")?;
                true
            };
            #[cfg(not(windows))]let runner_verified=false;
            #[cfg(windows)]
            let typed_programs={let modes=call(&app,"native-test-env","test_env_programs",json!({})).await?;require(modes["programs"].as_array().is_some_and(|a|a.iter().any(|x|x=="node_test")),"Node test mode unavailable")?;
                let js=call(&app,"native-test-env","test_env_write",json!({"environmentId":eid,"path":"arithmetic.test.cjs","content":"const {test}=require('node:test'); const assert=require('node:assert/strict'); test('square',()=>assert.equal(7*7,49));"})).await?;
                let args=json!({"environmentId":eid,"program":"node_test","path":"arithmetic.test.cjs","expectedSha256":js["sha256"]});let policy=crate::tools::agent_tool_policy(app.clone(),"native-test-env".into(),"test_env_run_program".into(),args.clone(),app.state(),app.state()).await?;require(policy["requiresApproval"]==true,"Typed program approval missing")?;
                require(crate::tools::execute_agent_tool(app.clone(),"native-test-env".into(),"test_env_run_program".into(),args.clone(),false,vec![],None,app.state(),app.state()).await.is_err(),"Unapproved typed program executed")?;
                let run=call(&app,"native-test-env","test_env_run_program",args).await?;require(run["program"]=="node_test"&&run["exitCode"]==0&&run["stdout"].as_str().is_some_and(|s|s.contains("pass 1")),&format!("Native Node tests failed: {run}"))?;resource_report["nodeTest"]=run["resources"].clone();
                let python=if modes["programs"].as_array().is_some_and(|a|a.iter().any(|x|x=="python")){let py=call(&app,"native-test-env","test_env_write",json!({"environmentId":eid,"path":"square.py","content":"import sys,json\nprint(json.dumps({'result':int(sys.argv[1])**2,'input':open('sample.txt',encoding='utf-8').read()}))"})).await?;let run=call(&app,"native-test-env","test_env_run_program",json!({"environmentId":eid,"program":"python","path":"square.py","expectedSha256":py["sha256"],"arguments":["7"],"inputFiles":[{"path":"sample.txt","sha256":read["sha256"]}]})).await?;require(run["program"]=="python"&&run["exitCode"]==0,&format!("Native Python failed: {run}"))?;resource_report["python"]=run["resources"].clone();let out:Value=serde_json::from_str(run["stdout"].as_str().ok_or("No Python output")?.trim()).map_err(|e|e.to_string())?;require(out==json!({"result":49,"input":"native copy source"}),"Python result incorrect")?;true}else{false};json!({"nodeTest":true,"python":python,"available":modes["programs"]})};
            #[cfg(not(windows))]let typed_programs=json!({"skipped":true});

            let fetch_args=json!({"environmentId":eid,"url":"https://example.com/","path":"public.txt"});
            let fetch_policy=crate::tools::agent_tool_policy(app.clone(),"native-test-env".into(),"test_env_fetch".into(),fetch_args.clone(),app.state(),app.state()).await?;
            require(fetch_policy["requiresApproval"]==true&&fetch_policy["paths"][0]=="https://example.com/","HTTPS exact URL approval missing")?;
            require(crate::tools::execute_agent_tool(app.clone(),"native-test-env".into(),"test_env_fetch".into(),fetch_args.clone(),false,vec![],None,app.state(),app.state()).await.is_err(),"Unapproved HTTPS request accepted")?;
            require(crate::tools::agent_tool_policy(app.clone(),"native-test-env".into(),"test_env_fetch".into(),json!({"environmentId":eid,"url":"https://127.0.0.1/","path":"blocked.txt"}),app.state(),app.state()).await.is_err(),"Private HTTPS request accepted")?;
            let https_result=if std::env::var("COSMOCODE_VERIFY_TEST_ENV_PUBLIC_HTTPS").as_deref()==Ok("1") {match call(&app,"native-test-env","test_env_fetch",fetch_args).await{Ok(response) if response["fetched"]==true=>{let content=call(&app,"native-test-env","test_env_read",json!({"environmentId":eid,"path":"public.txt"})).await?;json!({"verified":content["content"].as_str().is_some_and(|s|s.contains("Example Domain")),"bytes":response["sizeBytes"]})},Ok(response)=>json!({"verified":false,"result":response}),Err(error)=>json!({"verified":false,"error":error})}}else{json!({"verified":false,"skipped":true})};
            let read=call(&app,"native-test-env","test_env_read",json!({"environmentId":eid,"path":"sample.txt"})).await?;
            let status=crate::test_environment::test_environment_status(app.clone(),owner.clone()).await?;
            require(status["environmentId"]==eid&&status["revision"]==read["revision"],"UI status/revision mismatch")?;
            let other=Owner{chat_id:"native-env-other".into(),project_id:None,api_model:false};
            prepare("native-test-env-other",other,vec![],false,vec![]).await?;
            let cross=call(&app,"native-test-env-other","test_env_read",json!({"environmentId":eid,"path":"sample.txt"})).await?;
            require(cross["executed"]==false,"Cross-chat read escaped owner scope")?;
            let api_catalog=prepare("native-test-env-api",api_owner,vec![project.to_string_lossy().into_owned()],false,vec![]).await?;
            require(api_catalog["tools"].is_array(),"API catalog missing")?;
            let args=json!({"environmentId":eid,"path":"sample.txt"});
            let p=crate::tools::agent_tool_policy(app.clone(),"native-test-env-api".into(),"test_env_read".into(),args.clone(),app.state(),app.state()).await?;
            require(p["requiresApproval"]==true,"API read does not request disclosure consent")?;
            require(crate::tools::execute_agent_tool(app.clone(),"native-test-env-api".into(),"test_env_read".into(),args,false,vec![],None,app.state(),app.state()).await.is_err(),"API read without consent was accepted")?;
            let approved=call(&app,"native-test-env-api","test_env_read",json!({"environmentId":eid,"path":"sample.txt"})).await?;
            let browser=if crate::agent_browser::available()&&std::env::var("COSMOCODE_VERIFY_TEST_ENV_PUBLIC_HTTPS").as_deref()==Ok("1") {
                let args=json!({"url":"https://example.com/"});let p=crate::tools::agent_tool_policy(app.clone(),"native-test-env".into(),"agent_browser_open".into(),args.clone(),app.state(),app.state()).await?;require(p["requiresApproval"]==true&&p["paths"][0]=="https://example.com/","Browser exact URL approval missing")?;
                require(crate::tools::execute_agent_tool(app.clone(),"native-test-env".into(),"agent_browser_open".into(),args.clone(),false,vec![],None,app.state(),app.state()).await.is_err(),"Unapproved browser navigation accepted")?;
                require(crate::tools::agent_tool_policy(app.clone(),"native-test-env".into(),"agent_browser_open".into(),json!({"url":"https://127.0.0.1/"}),app.state(),app.state()).await.is_err(),"Private browser navigation accepted")?;
                let page=call(&app,"native-test-env","agent_browser_open",args).await?;require(page["title"]=="Example Domain"&&page["url"]=="https://example.com/"&&page["text"].as_str().is_some_and(|s|s.contains("documentation examples"))&&page["siteScriptsExecuted"]==false&&page["mode"]=="offline_read_only_snapshot",&format!("Native Chromium browser read failed: {page}"))?;
                resource_report["browser"]=json!({"job":page["jobResources"],"profile":page["profileResources"],"snapshotPayloadBytes":serde_json::to_vec(&page).map_err(|e|e.to_string())?.len()});
                let expected_kind=if std::env::var("COSMOCODE_VERIFY_BROWSER_KIND").as_deref()==Ok("edge"){"edge"}else{"chrome"};require(page["browserKind"]==expected_kind,"Native browser selection mismatch")?;let bid=page["browserId"].as_str().ok_or("No browser generation")?.to_string();let inspect=call(&app,"native-test-env","agent_browser_current",json!({"browserId":bid,"query":"Example"})).await?;require(inspect["title"]=="Example Domain"&&inspect["matchingLines"].as_array().is_some_and(|l|!l.is_empty()),"Browser text query failed")?;
                let logs=call(&app,"native-test-env","agent_browser_logs",json!({"browserId":bid})).await?;require(logs["logs"].is_array()&&logs["siteScriptsExecuted"]==false,"Browser diagnostic contract invalid")?;
                require(crate::tools::agent_tool_policy(app.clone(),"native-test-env-other".into(),"agent_browser_current".into(),json!({"browserId":bid}),app.state(),app.state()).await.is_err(),"Other chat accessed browser")?;
                let api=crate::tools::agent_tool_policy(app.clone(),"native-test-env-api".into(),"agent_browser_current".into(),json!({"browserId":bid}),app.state(),app.state()).await?;require(api["requiresApproval"]==true,"Browser API disclosure not approved")?;
                let status=crate::agent_browser::agent_browser_status(owner.clone())?;require(status["browserId"]==bid&&status["url"]=="https://example.com/"&&status["loading"]==false,"Browser status mismatch")?;
                let closed=crate::agent_browser::agent_browser_close(owner.clone(),bid.clone())?;require(closed["reset"]==true&&crate::agent_browser::agent_browser_status(owner.clone())?["exists"]==false,"Browser native UI close failed")?;
                require(crate::tools::agent_tool_policy(app.clone(),"native-test-env".into(),"agent_browser_logs".into(),json!({"browserId":bid}),app.state(),app.state()).await.is_err(),"Reset browser state was accessible")?;
                let base=crate::agent_browser::storage_boundary(&root);require(!base.exists()||std::fs::read_dir(base).map_err(|e|e.to_string())?.next().is_none(),"Browser disposable profile not removed")?;
                json!({"verified":true,"engine":page["browserEngine"],"title":page["title"],"links":page["links"].as_array().map_or(0,Vec::len),"diagnostics":logs["logs"].as_array().map_or(0,Vec::len),"blockedActiveElements":page["blockedActiveElements"],"profileCleanup":true,"apiApproval":true,"crossChatDeny":true,"privateDeny":true,"reset":true})
            }else{json!({"verified":false,"skipped":true,"absentBrowserFailClosed":browser_disabled_fixture})};
            require(approved["content"]=="native copy source","Approved API read failed")?;
            let env=root.join("test-environments");
            let owned=std::fs::read_dir(&env).map_err(|e|e.to_string())?.flatten().find(|entry|entry.path().join(&eid).is_dir()).ok_or("No owned data directory")?.path().join(&eid);
            require(!std::fs::read_dir(owned.parent().ok_or("No test workspace owner")?).map_err(|e|e.to_string())?.flatten().any(|e|e.file_name().to_string_lossy().starts_with("run-env-")),"Isolated run left transient staging behind")?;
            require(crate::tools::agent_tool_policy(app.clone(),"native-test-env".into(),"read_text_file".into(),json!({"path":owned.join("sample.txt").to_string_lossy()}),app.state(),app.state()).await.is_err(),"Ordinary file tool could access test environment")?;
            let restricted=prepare("native-env-restricted",Owner{chat_id:"native-env-restricted-chat".into(),..owner.clone()},vec![project.to_string_lossy().into_owned()],true,vec![project.join("private").to_string_lossy().into_owned()]).await?;
            require(restricted["tools"].as_array().is_some_and(|items|items.iter().any(|t|t["function"]["name"]=="test_env_create")&&!items.iter().any(|t|t["function"]["name"]=="run_command")),"Restricted workspace catalog unsafe")?;
            let made2=call(&app,"native-env-restricted","test_env_create",json!({"capacityMiB":1})).await?;
            let eid2=made2["environmentId"].as_str().ok_or("Missing restricted workspace")?;
            require(crate::tools::agent_tool_policy(app.clone(),"native-env-restricted".into(),"test_env_copy".into(),json!({"environmentId":eid2,"path":"private.txt","sourcePath":"private/secret.txt"}),app.state(),app.state()).await.is_err(),"Excluded input became copyable")?;
            require(crate::tools::allow_mcp(&app.state(),"native-env-restricted").is_err(),"Restricted MCP native gate not enforced")?;
            std::fs::remove_file(owned.join("sample.txt")).map_err(|e|e.to_string())?;
            let revision_after=crate::test_environment::test_environment_status(app.clone(),owner.clone()).await?;
            require(revision_after["revision"]!=status["revision"],"Manual deletion did not invalidate revision")?;
            let missing=call(&app,"native-test-env","test_env_read",json!({"environmentId":eid,"path":"sample.txt"})).await?;
            require(missing["executed"]==false,"Manually deleted file was recovered")?;
            let deleted=crate::test_environment::test_environment_delete(app.clone(),owner.clone(),eid.clone()).await?;
            require(deleted["deleted"]==true&&!owned.exists(),"UI deletion did not remove workspace")?;
            let rejected=call(&app,"native-test-env","test_env_create",json!({"capacityMiB":1})).await?;
            require(rejected["executed"]==false,"Active task recreated user-deleted environment")?;
            prepare("native-env-reset",owner.clone(),vec![project.to_string_lossy().into_owned()],false,vec![]).await?;
            let reset=call(&app,"native-env-reset","test_env_create",json!({"capacityMiB":2})).await?;
            require(reset["environmentId"]!=eid&&reset["capacityBytes"]==2097152,"New task reset invalid")?;
            for request in ["native-test-env","native-test-env-other","native-test-env-api","native-env-restricted","native-env-reset"]{crate::tools::finish_agent_tools(request.into(),app.state())?;}
            Ok(json!({"ok":true,"lazyCreation":true,"scopeSeparation":true,"nativePolicy":true,"apiConsent":true,"projectCopyBytes":true,"genericFileBoundary":true,"restrictedCatalogNoShell":true,"restrictedMcpNativeDeny":true,"manualDeletionRevision":true,"uiDeletionAndBlockedRecreate":true,"newTaskReset":true,"isolatedNodeCli":runner_verified,"isolatedRuntimeCleanup":true,"typedPrograms":typed_programs,"agentBrowser":browser,"resourceReport":resource_report,"httpsApprovalAndPrivateDeny":true,"publicHttps":https_result}))
        }.await;
        let result = result.unwrap_or_else(|error| json!({"ok":false,"error":error}));
        let _ = std::fs::write(report, result.to_string());
    });
}

// Debug-only file protocol for a real external local-model evaluation harness.
// The app still owns the actual native policy and execution. Only an isolated
// --verify-runtime profile and a tiny list of synthetic test tools are allowed.
#[cfg(debug_assertions)]
pub(crate) fn start_program_browser_agent_eval(app: &tauri::AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        use std::io::Read;
        let run: Result<(), String> = async {
            require(
                crate::verification_mode(),
                "Agent evaluation requires --verify-runtime",
            )?;
            let root = crate::storage::root(&app)?;
            let dir = root.join("program-browser-eval");
            std::fs::create_dir(&dir).map_err(|_| "Agent evaluation directory must be fresh")?;
            let owner = crate::test_environment::Owner {
                chat_id: "program-browser-agent-fixture".into(),
                project_id: None,
                api_model: false,
            };
            let request_id = "program-browser-agent-fixture";
            let allow = [
                "test_env_create",
                "test_env_list",
                "test_env_write",
                "test_env_read",
                "test_env_run",
                "test_env_run_program",
                "test_env_programs",
                "agent_browser_open",
                "agent_browser_current",
                "agent_browser_logs",
                "agent_browser_reset",
            ];
            let mut catalog = crate::tools::prepare_agent_tools(
                app.clone(),
                request_id.into(),
                vec![],
                "auto".into(),
                Some(false),
                Some(false),
                Some(vec![]),
                None,
                None,
                Some(false),
                Some(false),
                Some(owner.clone()),
                app.state(),
                app.state(),
            )
            .await?;
            catalog["tools"]
                .as_array_mut()
                .ok_or("Missing native tool catalog")?
                .retain(|t| {
                    t["function"]["name"]
                        .as_str()
                        .is_some_and(|n| allow.contains(&n))
                });
            std::fs::write(dir.join("ready.json"), catalog.to_string())
                .map_err(|e| e.to_string())?;
            for seq in 1..=64 {
                let req = dir.join(format!("request-{seq}.json"));
                let started = std::time::Instant::now();
                while !req.is_file() {
                    if started.elapsed() > std::time::Duration::from_secs(250) {
                        return Err("Agent evaluation idle timeout".into());
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(25)).await;
                }
                let file = crate::test_environment::safe_open(&req)?;
                let mut bytes = Vec::new();
                file.take(65537)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "Evaluation request read failed")?;
                if bytes.len() > 65536 {
                    return Err("Evaluation request too large".into());
                }
                let input: Value =
                    serde_json::from_slice(&bytes).map_err(|_| "Invalid evaluation request")?;
                let action = input["action"].as_str().unwrap_or("");
                if action == "finish" {
                    let bs = crate::agent_browser::agent_browser_status(owner.clone())?;
                    if let Some(id) = bs["browserId"].as_str() {
                        crate::agent_browser::agent_browser_close(owner.clone(), id.into())?;
                    }
                    let ts = crate::test_environment::test_environment_status(
                        app.clone(),
                        owner.clone(),
                    )
                    .await?;
                    if let Some(id) = ts["environmentId"].as_str() {
                        crate::test_environment::test_environment_delete(
                            app.clone(),
                            owner.clone(),
                            id.into(),
                        )
                        .await?;
                    }
                    crate::tools::finish_agent_tools(request_id.into(), app.state())?;
                    std::fs::write(
                        dir.join(format!("response-{seq}.json")),
                        json!({"ok":true,"result":{"done":true}}).to_string(),
                    )
                    .map_err(|e| e.to_string())?;
                    let browsers = crate::agent_browser::storage_boundary(&root);
                    let clear = !browsers.exists()
                        || std::fs::read_dir(browsers)
                            .map_err(|e| e.to_string())?
                            .next()
                            .is_none();
                    std::fs::write(
                        dir.join("done.json"),
                        json!({"ok":true,"browserProfilesRemoved":clear}).to_string(),
                    )
                    .map_err(|e| e.to_string())?;
                    return Ok(());
                }
                let name = input["name"].as_str().unwrap_or("");
                let args = input["args"].clone();
                let result = if !allow.contains(&name) {
                    Err("Evaluation tool unavailable".into())
                } else if name == "agent_browser_open"
                    && !matches!(
                        args["url"].as_str(),
                        Some("https://www.iana.org/help/example-domains" | "https://example.com/")
                    )
                {
                    Err("Only the two preapproved public evaluation URLs are allowed".into())
                } else if action == "policy" {
                    crate::tools::agent_tool_policy(
                        app.clone(),
                        request_id.into(),
                        name.into(),
                        args,
                        app.state(),
                        app.state(),
                    )
                    .await
                } else if action == "execute" {
                    let approved = input["approved"] == true;
                    let paths = input["approvedPaths"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect();
                    crate::tools::execute_agent_tool(
                        app.clone(),
                        request_id.into(),
                        name.into(),
                        args,
                        approved,
                        paths,
                        None,
                        app.state(),
                        app.state(),
                    )
                    .await
                } else {
                    Err("Unknown evaluation action".into())
                };
                let output = match result {
                    Ok(v) => json!({"ok":true,"result":v}),
                    Err(e) => json!({"ok":false,"error":e}),
                };
                let tmp = dir.join(format!("response-{seq}.tmp"));
                std::fs::write(&tmp, output.to_string()).map_err(|e| e.to_string())?;
                std::fs::rename(tmp, dir.join(format!("response-{seq}.json")))
                    .map_err(|e| e.to_string())?;
            }
            Err("Agent evaluation operation limit reached".into())
        }
        .await;
        if let Err(e) = run {
            if let Ok(root) = crate::storage::root(&app) {
                let _ = std::fs::write(
                    root.join("program-browser-eval").join("error.json"),
                    json!({"ok":false,"error":e}).to_string(),
                );
            }
        }
    });
}
