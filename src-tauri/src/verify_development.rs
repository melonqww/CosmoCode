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
        let catalog=crate::tools::prepare_agent_tools(app.clone(),id.clone(),vec![root.to_string_lossy().into_owned()],"auto".into(),Some(false),app.state(),app.state()).await?;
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
