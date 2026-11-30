use serde_json::Value;
use std::process::Stdio;
use tauri::AppHandle;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
};
pub(crate) struct McpWorker {
    child: Child,
    last_used: std::time::Instant,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    #[cfg(windows)]
    _job: crate::tools::AdapterJob,
}
impl McpWorker {
    pub(crate) fn start(app: &AppHandle) -> Result<Self, String> {
        let root = crate::tools::runtime(app)?;
        let mut command = Command::new(root.join("node.exe"));
        command
            .arg(root.join("local-mcp-host.mjs"))
            .current_dir(&root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
            .spawn()
            .map_err(|e| format!("Не удалось запустить MCP: {e}"))?;
        #[cfg(windows)]
        let job = crate::tools::adapter_job(child.id().ok_or("Нет процесса MCP")?)?;
        let stdin = child.stdin.take().ok_or("Нет входного канала MCP")?;
        let stdout = BufReader::new(child.stdout.take().ok_or("Нет выходного канала MCP")?);
        Ok(Self {
            child,
            last_used: std::time::Instant::now(),
            stdin,
            stdout,
            #[cfg(windows)]
            _job: job,
        })
    }
    pub(crate) fn ended(&mut self) -> Result<bool, String> {
        self.child
            .try_wait()
            .map(|v| v.is_some() || self.last_used.elapsed() >= std::time::Duration::from_secs(55))
            .map_err(|e| e.to_string())
    }
    pub(crate) async fn request(
        &mut self,
        input: Value,
        mut on_event: impl FnMut(Value),
    ) -> Result<Value, String> {
        let mut bytes = serde_json::to_vec(&input).map_err(|e| e.to_string())?;
        if bytes.len() > 1024 * 1024 {
            return Err("Запрос MCP слишком большой".into());
        }
        bytes.push(b'\n');
        self.stdin
            .write_all(&bytes)
            .await
            .map_err(|e| e.to_string())?;
        self.stdin.flush().await.map_err(|e| e.to_string())?;
        let mut events = 0;
        loop {
            let mut reply = Vec::new();
            loop {
                let available = self.stdout.fill_buf().await.map_err(|e| e.to_string())?;
                if available.is_empty() {
                    return Err("Соединение MCP закрыто. Результат операции нужно проверить перед повтором.".into());
                }
                let end = available.iter().position(|byte| *byte == b'\n');
                let count = end.map_or(available.len(), |p| p + 1);
                if reply.len() + count > 2 * 1024 * 1024 {
                    return Err("Ответ MCP слишком большой".into());
                }
                reply.extend_from_slice(&available[..count]);
                self.stdout.consume(count);
                if end.is_some() {
                    break;
                }
            }
            let response: Value =
                serde_json::from_slice(&reply).map_err(|_| "MCP вернул некорректный ответ")?;
            if let Some(event) = response.get("event") {
                events += 1;
                if events > 4 || !matches!(event["phase"].as_str(), Some("starting" | "connected"))
                {
                    return Err("Некорректное событие MCP".into());
                }
                on_event(event.clone());
                continue;
            }
            if response["ok"] != true {
                return Err(response["error"].as_str().unwrap_or("Ошибка MCP").into());
            }
            self.last_used = std::time::Instant::now();
            return Ok(response["result"].clone());
        }
    }
}
