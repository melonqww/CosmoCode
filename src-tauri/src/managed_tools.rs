//! App-owned stdio worker. Requests are correlated independently: cancelling
//! one LSP request must not tear down another chat's background build.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::{oneshot, Notify},
};

type Pending = Arc<Mutex<HashMap<String, oneshot::Sender<Result<Value, String>>>>>;
type Writer = Arc<tokio::sync::Mutex<ChildStdin>>;
#[derive(Default)]
pub(crate) struct DevelopmentRuntime(tokio::sync::Mutex<Option<Worker>>);
struct Worker {
    _child: Child,
    #[cfg(windows)]
    _job: crate::tools::AdapterJob,
    writer: Writer,
    pending: Pending,
    alive: Arc<AtomicBool>,
}
async fn send(writer: &Writer, value: Value) -> Result<(), String> {
    let mut bytes = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    let mut stdin = writer.lock().await;
    tokio::time::timeout(Duration::from_secs(5), stdin.write_all(&bytes))
        .await
        .map_err(|_| "Истекло ожидание записи в worker")?
        .map_err(|e| e.to_string())
}
async fn frame(reader: &mut BufReader<ChildStdout>) -> Result<Vec<u8>, String> {
    let mut frame = Vec::new();
    loop {
        let buffer = reader.fill_buf().await.map_err(|e| e.to_string())?;
        if buffer.is_empty() {
            return Err("Worker завершился".into());
        }
        let end = buffer.iter().position(|byte| *byte == b'\n');
        let count = end.map_or(buffer.len(), |end| end + 1);
        if frame.len() + count > 2 * 1024 * 1024 {
            return Err("Ответ worker слишком большой".into());
        }
        frame.extend_from_slice(&buffer[..count]);
        reader.consume(count);
        if end.is_some() {
            return Ok(frame);
        }
    }
}
impl Worker {
    async fn spawn(app: &tauri::AppHandle) -> Result<Self, String> {
        let runtime = crate::tools::runtime(app)?;
        let mut command = Command::new(runtime.join("node.exe"));
        command
            .arg(runtime.join("development-worker.mjs"))
            .current_dir(&runtime)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
            .spawn()
            .map_err(|e| format!("Не удалось запустить инструменты разработки: {e}"))?;
        #[cfg(windows)]
        let job = crate::tools::adapter_job(child.id().ok_or("Worker не запущен")?)?;
        let writer = Arc::new(tokio::sync::Mutex::new(
            child.stdin.take().ok_or("Нет stdin worker")?,
        ));
        let stdout = child.stdout.take().ok_or("Нет stdout worker")?;
        let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
        let alive = Arc::new(AtomicBool::new(true));
        let responses = pending.clone();
        let output = writer.clone();
        let live = alive.clone();
        tokio::spawn(async move {
            #[cfg(windows)]
            let mut jobs: HashMap<String, crate::tools::AdapterJob> = HashMap::new();
            let mut reader = BufReader::new(stdout);
            // read_until can allocate without a bound; fill_buf/consume bounds
            // every protocol frame before JSON parsing or buffer growth.
            let result: Result<(), String> = async {
                loop {
                    // Worker responses are bounded at their source (logs, LSP).
                    let line = frame(&mut reader).await?;
                    let message: Value =
                        serde_json::from_slice(&line).map_err(|_| "Некорректный ответ worker")?;
                    if message["event"] == "attach" {
                        let token = message["token"]
                            .as_str()
                            .ok_or("Нет идентификатора процесса")?;
                        if token.len() != 36
                            || !token.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
                        {
                            return Err("Некорректный идентификатор процесса".into());
                        }
                        let pid = message["pid"]
                            .as_u64()
                            .and_then(|v| u32::try_from(v).ok())
                            .ok_or("Некорректный PID")?;
                        #[cfg(windows)]
                        let attached = if jobs.len() >= 40 {
                            Err("Лимит деревьев процессов".to_string())
                        } else {
                            crate::tools::adapter_job(pid).map(|job| {
                                jobs.insert(token.to_owned(), job);
                            })
                        };
                        #[cfg(not(windows))]
                        let attached: Result<(), String> = {
                            let _ = pid;
                            Ok(())
                        };
                        send(
                            &output,
                            json!({"attach":token,"ok":attached.is_ok(),"error":attached.err()}),
                        )
                        .await?;
                    } else if message["event"] == "release" {
                        #[cfg(windows)]
                        if let Some(token) = message["token"].as_str() {
                            jobs.remove(token);
                        }
                    } else if let Some(id) = message["id"].as_str() {
                        let response = if message["ok"] == true {
                            Ok(message["result"].clone())
                        } else {
                            Err(message["error"]
                                .as_str()
                                .unwrap_or("Ошибка управляемого инструмента")
                                .to_owned())
                        };
                        let receiver = responses
                            .lock()
                            .map_err(|_| "Недоступны ответы worker")?
                            .remove(id);
                        let delivered =
                            receiver.is_some_and(|receiver| receiver.send(response).is_ok());
                        if !delivered {
                            send(&output, json!({"cancel":id})).await?;
                        }
                    } else {
                        return Err("Нарушен протокол управляемых инструментов".into());
                    }
                }
            }
            .await;
            live.store(false, Ordering::Release);
            let error = result.err().unwrap_or_else(|| "Worker завершился".into());
            if let Ok(mut pending) = responses.lock() {
                for (_, sender) in pending.drain() {
                    let _ = sender.send(Err(error.clone()));
                }
            }
            // Dropping the per-command Jobs stops every remaining descendant.
        });
        Ok(Self {
            _child: child,
            #[cfg(windows)]
            _job: job,
            writer,
            pending,
            alive,
        })
    }
}
impl DevelopmentRuntime {
    pub(crate) async fn request(
        &self,
        app: &tauri::AppHandle,
        input: Value,
        cancel: Arc<Notify>,
    ) -> Result<Value, String> {
        let (writer, pending) = {
            let mut state = self.0.lock().await;
            if state
                .as_ref()
                .is_some_and(|worker| !worker.alive.load(Ordering::Acquire))
            {
                *state = None;
            }
            if state.is_none() {
                *state = Some(Worker::spawn(app).await?);
            }
            let worker = state.as_ref().ok_or("Worker не запущен")?;
            (worker.writer.clone(), worker.pending.clone())
        };
        static SEQUENCE: AtomicU64 = AtomicU64::new(1);
        let id = format!(
            "{}-{}",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        );
        let (tx, rx) = oneshot::channel();
        pending
            .lock()
            .map_err(|_| "Недоступна очередь worker")?
            .insert(id.clone(), tx);
        if let Err(error) = send(&writer, json!({"id":id,"input":input})).await {
            pending
                .lock()
                .map_err(|_| "Недоступна очередь worker")?
                .remove(&id);
            return Err(error);
        }
        let (received, result) = tokio::select! {
            biased;
            value=rx=>(true,value.map_err(|_|"Worker не вернул результат".to_string())?),
            _=cancel.notified()=>(false,Err("Операция остановлена".into())),
            _=tokio::time::sleep(Duration::from_secs(60))=>(false,Err("Истекло ожидание управляемого инструмента".into())),
        };
        pending
            .lock()
            .map_err(|_| "Недоступна очередь worker")?
            .remove(&id);
        let _ = send(
            &writer,
            if received {
                json!({"ack":id})
            } else {
                json!({"cancel":id})
            },
        )
        .await;
        result
    }
}
