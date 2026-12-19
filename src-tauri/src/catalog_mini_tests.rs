// Explicit opt-in: real CPU-only Photon mini, native skill storage, real MCP stdio.
use super::*;
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
async fn mcp(adapter: &Path, server: &Value, operation: &str, name: &str, args: Value) -> Value {
    let mut child = tokio::process::Command::new(adapter.join("node.exe"))
        .arg(adapter.join("adapter.mjs"))
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(json!({"action":"mcp_local","operation":operation,"server":server,"name":name,"args":args,"config":{}}).to_string().as_bytes()).await.unwrap();
    stdin.shutdown().await.unwrap();
    drop(stdin);
    let output = tokio::time::timeout(Duration::from_secs(90), child.wait_with_output())
        .await
        .unwrap()
        .unwrap();
    let result: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result["ok"], true, "{result}");
    result["result"].clone()
}
#[test]
fn failed_skill_update_retains_verified_previous_package() {
    use std::io::{BufRead, Write};
    tauri::async_runtime::block_on(async {
        let root = std::env::temp_dir().join(format!(
            "cosmocode-update-test-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        let root = root.canonicalize().unwrap();
        let old_text = b"Original instructions kept intact.";
        let new_text = b"Updated instructions saved intact.";
        let mut old = catalog()[0].clone();
        old.id = "update-fixture".into();
        old.files = vec![SkillFile {
            path: "SKILL.md".into(),
            source: "SKILL.md".into(),
            bytes: old_text.len() as u64,
            sha256: format!("{:x}", Sha256::digest(old_text)),
        }];
        let folder = package_path(&root, &old.id).unwrap();
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("SKILL.md"), old_text).unwrap();
        fs::write(
            folder.join("source.json"),
            serde_json::to_vec(&old).unwrap(),
        )
        .unwrap();
        fs::write(
            folder.join("installed.json"),
            serde_json::to_vec(&InstalledSkill {
                id: old.id.clone(),
                revision: old.revision.clone(),
                installed_at: 1,
            })
            .unwrap(),
        )
        .unwrap();
        let mut new = old.clone();
        new.revision = "f".repeat(40);
        new.files[0].bytes = new_text.len() as u64;
        new.files[0].sha256 = format!("{:x}", Sha256::digest(new_text));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for bytes in [b"corrupt update".as_slice(), new_text.as_slice()] {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                {
                    let mut reader = std::io::BufReader::new(&mut stream);
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                            break;
                        }
                    }
                }
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    bytes.len()
                )
                .unwrap();
                stream.write_all(bytes).unwrap();
            }
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        assert!(install_files(&client, &root, &new, &base, |_| {})
            .await
            .is_err());
        receipt(&root, &old).unwrap();
        assert_eq!(fs::read(folder.join("SKILL.md")).unwrap(), old_text);
        install_files(&client, &root, &new, &base, |_| {})
            .await
            .unwrap();
        receipt(&root, &new).unwrap();
        assert_eq!(
            installed_source(&root, new.clone()).unwrap().revision,
            new.revision
        );
        assert!(fs::read_dir(&root).unwrap().flatten().any(|entry| entry
            .file_name()
            .to_string_lossy()
            .starts_with(".previous-update-fixture-")));
        server.join().unwrap();
        fs::remove_dir_all(&root).unwrap();
    });
}
#[test]
#[ignore = "Requires installed Photon mini and MCP fixtures; CPU only, no user profile"]
fn photon_mini_catalog_scenarios() {
    tauri::async_runtime::block_on(async {
        let project = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let runtime = project.join("src-tauri/resources/adapters");
        let fixture = project.join(format!(
            "tests/.mcp-runtime/mini-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&fixture).unwrap();
        let fixture = fixture.canonicalize().unwrap();
        let skill_root = fixture.join("skills");
        fs::create_dir(&skill_root).unwrap();
        let skill_root = skill_root.canonicalize().unwrap();
        fs::write(fixture.join("sample.txt"), "MINI_MCP_7319").unwrap();
        let mut servers = HashMap::new();
        for id in ["filesystem", "memory"] {
            let receipt: Value = serde_json::from_slice(
                &fs::read(project.join(format!("tests/.mcp-runtime/packages/{id}/installed.json")))
                    .unwrap(),
            )
            .unwrap();
            let mut server = receipt;
            server["id"] = json!(id);
            server["catalogId"] = json!(id);
            server["enabled"] = json!(true);
            server["env"] = json!({"MEMORY_FILE_PATH":fixture.join("memory.jsonl")});
            if id == "filesystem" {
                server["args"] = json!([server["args"][0], fixture]);
                server["allowedTools"] = json!(["read_text_file"]);
            } else {
                server["allowedTools"] = json!(["create_entities", "read_graph"]);
            }
            let found = mcp(&runtime, &server, "list", "", json!({})).await;
            servers.insert(id.to_string(), (server, found));
        }
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(600))
            .build()
            .unwrap();
        let mut reports = Vec::new();
        let definitions: Value =
            serde_json::from_str(include_str!("../../tools/catalog-mini-tools.json")).unwrap();
        for (label,prompt) in [
  ("read_upstream_skill","Прочитай оригинальный установленный скилл json-canvas через read_skill. Затем кратко перечисли допустимые типы узлов Canvas, основываясь на нём.".to_string()),
  ("filesystem",format!("Через MCP Filesystem read_text_file прочитай файл {} и сообщи точное содержимое. Ничего не меняй.",fixture.join("sample.txt").display())),
  ("memory","Через MCP Memory создай сущность с именем MINI_MEMORY_7319, типом test и наблюдением blue. Затем прочитай граф и сообщи сохранённое наблюдение.".to_string()),
  ("create_personal_skill","Создай личный скилл mini-summary: название Mini summary, описание Краткая сводка заметок. Инструкция: прочитать заметки пользователя, выделить решения, задачи и открытые вопросы; не придумывать факты. Используй create_skill. После сохранения прочитай его через read_skill и сообщи команду.".to_string())] {
  if std::env::var("COSMOCODE_MINI_SCENARIO").is_ok_and(|only|only!=label){continue;}
  println!("MINI_START {label}");
  let tools=if label=="filesystem"||label=="memory"{servers[label].1["tools"].as_array().unwrap().iter().filter(|tool|servers[label].0["allowedTools"].as_array().unwrap().contains(&tool["name"])).map(|tool|json!({"type":"function","function":{"name":tool["name"],"description":tool["description"],"parameters":tool["inputSchema"]}})).collect::<Vec<_>>()}else{definitions.as_array().unwrap().clone()};
  let mut messages=vec![json!({"role":"system","content":format!("Ты CosmoCode Photon mini. Выполни текущую задачу реальными инструментами. Не выдумывай результаты. Отвечай кратко по-русски. Для создания навыка следуй инструкции:\n{}",include_str!("../../tools/builtin-skills/create-skill/SKILL.md"))}),json!({"role":"user","content":prompt})];
  let mut trace=Vec::new();let mut calls_seen=Vec::new();let mut answer=String::new();
  let endpoint = std::env::var("COSMOCODE_LOCAL_ENDPOINT").unwrap_or_else(|_| "http://127.0.0.1:8080/v1/chat/completions".into());
  for step in 0..7{
   let local_req = json!({"model":"qwen3.5:4b","messages":messages,"tools":tools,"stream":false,"think":false,"options":{"num_ctx":32000,"num_predict":1536,"temperature":0.2}});
   let mut req_body = crate::llama_engine::payload(&local_req).unwrap();
   req_body["stream"] = json!(false);
   let response=client.post(&endpoint).json(&req_body).send().await.unwrap().error_for_status().unwrap().json::<Value>().await.unwrap();
   let raw_msg=response["choices"][0]["message"].clone();
   let calls: Vec<Value> = raw_msg["tool_calls"].as_array().cloned().unwrap_or_default().into_iter().map(|c| {
       let args = match &c["function"]["arguments"] {
           Value::String(s) => serde_json::from_str(s).unwrap_or_else(|_| json!({})),
           v => v.clone(),
       };
       json!({"id": c["id"], "function": {"name": c["function"]["name"], "arguments": args}})
   }).collect();
   let message = json!({"role":"assistant","content":raw_msg["content"].as_str().unwrap_or(""),"tool_calls":calls});
   trace.push(json!({"step":step+1,"message":message,"promptTokens":response["usage"]["prompt_tokens"]}));messages.push(message.clone());
   println!("MINI_STEP {label} {} calls={}",step+1,calls.len());
   if calls.is_empty(){answer=message["content"].as_str().unwrap_or("").into();break;}
   for call in calls {let name=call["function"]["name"].as_str().unwrap();let args=call["function"]["arguments"].clone();calls_seen.push(name.to_string());
    let result=if label=="filesystem"||label=="memory"{mcp(&runtime,&servers[label].0,"call",name,args).await}
    else if name=="read_skill"{
     let id=args["id"].as_str().unwrap();
     if id=="mini-summary"{let skill=custom_catalog(&skill_root).unwrap().into_iter().find(|s|s.id==id).unwrap();receipt(&skill_root,&skill).unwrap();json!({"content":resource(&skill_root.join(id),&skill.files[0]).unwrap()})}
     else if id=="json-canvas"{let skill=selected(id).unwrap();let file=skill.files.iter().find(|f|f.path=="SKILL.md").unwrap();json!({"content":resource(&project.join("tests/.skills-fixtures/json-canvas"),file).unwrap()})}
     else{json!({"error":"Skill not installed"})}
    }else if name=="create_skill"{match serde_json::from_value(args).map_err(|e|e.to_string()).and_then(|input|create_personal(&skill_root,input)){Ok(skill)=>json!({"created":true,"id":skill.id,"command":format!("/{}",skill.id),"verification":{"status":"verified"}}),Err(error)=>json!({"error":error})}}
    else{json!({"error":"Tool not available"})};
    messages.push(json!({"role":"tool","tool_name":name,"content":result.to_string()}));
   }
  }
  let ok=match label{
   "read_upstream_skill"=>calls_seen.contains(&"read_skill".into())&&["text","file","link","group"].iter().all(|s|answer.to_lowercase().contains(s)),
   "filesystem"=>calls_seen.contains(&"read_text_file".into())&&answer.contains("MINI_MCP_7319"),
   "memory"=>calls_seen.contains(&"create_entities".into())&&calls_seen.contains(&"read_graph".into())&&fs::read_to_string(fixture.join("memory.jsonl")).unwrap_or_default().contains("MINI_MEMORY_7319")&&answer.contains("blue"),
   _=>calls_seen.contains(&"create_skill".into())&&calls_seen.contains(&"read_skill".into())&&custom_catalog(&skill_root).unwrap().iter().any(|s|s.id=="mini-summary")&&answer.contains("mini-summary")&&!fs::read_to_string(skill_root.join("mini-summary/SKILL.md")).unwrap_or_default().contains("read_note")};
  reports.push(json!({"scenario":label,"ok":ok,"answer":answer,"calls":calls_seen,"trace":trace}));
  fs::write(project.join("tests/catalog-mini-results.json"),serde_json::to_vec_pretty(&json!({"model":"qwen3.5:4b","device":"llama-server","scope":"Native llama.cpp OpenAI-compatible endpoint, original skill bytes, native create_personal/receipt, actual MCP stdio through bundled adapter; frontend and TypeScript orchestration not exercised","fixture":fixture,"scenarios":reports})).unwrap()).unwrap();println!("MINI_RESULT {label} {ok}");
 }
        assert!(
            reports.iter().all(|r| r["ok"] == true),
            "See tests/catalog-mini-results.json"
        );
    });
}
