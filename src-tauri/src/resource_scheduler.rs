use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{Mutex as AsyncMutex, Notify};
const GIB: f64 = 1073741824.0;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Policy {
    pub reserve_ram_gb: f64,
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            reserve_ram_gb: 7.0,
        }
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub request_id: String,
    pub model: String,
    pub status: String,
    pub reason: String,
    pub free_ram_gb: f64,
    pub reserve_ram_gb: f64,
    pub extra_ram_gb: f64,
    pub context: u32,
    #[serde(skip)]
    gpu_gb: f64,
    #[serde(skip)]
    confirmed: bool,
}
#[derive(Clone)]
struct Metadata {
    weights: f64,
    per_token: f64,
    long_q8: bool,
    overhead: f64,
    max_context: Option<u32>,
}
#[derive(Default)]
pub struct ResourceScheduler {
    entries: Mutex<HashMap<String, Entry>>,
    policy: Mutex<Policy>,
    admission: AsyncMutex<()>,
    changed: Notify,
}
#[tauri::command]
pub fn configure_resource_policy(
    policy: Policy,
    state: tauri::State<'_, ResourceScheduler>,
) -> Result<(), String> {
    if !policy.reserve_ram_gb.is_finite() || !(1.0..=128.0).contains(&policy.reserve_ram_gb) {
        return Err("Недопустимый запас оперативной памяти".into());
    }
    *state
        .policy
        .lock()
        .map_err(|_| "Не удалось изменить запас памяти")? = policy;
    state.changed.notify_waiters();
    Ok(())
}
#[tauri::command]
pub fn resource_schedule(state: tauri::State<'_, ResourceScheduler>) -> Result<Vec<Entry>, String> {
    Ok(state
        .entries
        .lock()
        .map_err(|_| "Не удалось прочитать очередь")?
        .values()
        .cloned()
        .collect())
}
fn publish(app: &AppHandle) {
    if let Ok(entries) = app.state::<ResourceScheduler>().entries.lock() {
        let _ = app.emit(
            "resource-schedule",
            entries.values().cloned().collect::<Vec<_>>(),
        );
    }
}
pub struct Lease {
    app: AppHandle,
    id: String,
    pub context: u32,
}
impl Lease {
    pub fn confirm(&self) {
        self.confirm_context(self.context);
    }
    pub fn confirm_context(&self, context: u32) {
        if let Ok(mut entries) = self.app.state::<ResourceScheduler>().entries.lock() {
            if let Some(entry) = entries.get_mut(&self.id) {
                entry.confirmed = true;
                entry.context = context;
            }
        }
        self.app
            .state::<ResourceScheduler>()
            .changed
            .notify_waiters();
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut entries) = self.app.state::<ResourceScheduler>().entries.lock() {
            entries.remove(&self.id);
        }
        self.app
            .state::<ResourceScheduler>()
            .changed
            .notify_waiters();
        publish(&self.app);
    }
}
async fn metadata(app: &AppHandle, model: &str, maximum: u32) -> Result<Metadata, String> {
    let file = crate::model_library::gguf(app, model).await?;
    let runtime = crate::llama_engine::runtime(app).await?;
    let (weights, per_token, long_q8) = crate::llama_engine::estimates(&file, &runtime, maximum);
    Ok(Metadata {
        weights,
        per_token,
        long_q8,
        overhead: 1.5,
        max_context: file
            .meta
            .field("context_length")
            .as_u64()
            .map(|n| n.min(u32::MAX as u64) as u32),
    })
}
async fn residents(app: &AppHandle, model: &str) -> Result<Value, String> {
    Ok(app.state::<crate::llama_engine::Engine>().resident(model))
}
pub async fn acquire(
    app: &AppHandle,
    id: &str,
    model: &str,
    maximum: u32,
    input: u64,
    output: u32,
    cancel: &Notify,
    cpu_only: bool,
) -> Result<Lease, String> {
    let state = app.state::<ResourceScheduler>();
    let mut lease = Lease {
        app: app.clone(),
        id: id.to_owned(),
        context: maximum,
    };
    {
        let mut entries = state
            .entries
            .lock()
            .map_err(|_| "Не удалось поставить запрос в очередь")?;
        entries.insert(
            id.to_owned(),
            Entry {
                request_id: id.into(),
                model: model.into(),
                status: "waiting".into(),
                reason: "checking".into(),
                free_ram_gb: 0.0,
                reserve_ram_gb: 7.0,
                extra_ram_gb: 0.0,
                context: maximum,
                gpu_gb: 0.0,
                confirmed: false,
            },
        );
    }
    publish(app);
    let meta = tokio::select! {_ = cancel.notified()=>return Err("Генерация остановлена".into()),value=metadata(app,model,maximum)=>value?};
    let steps = [
        8192, 16384, 32000, 64000, 96000, 128000, 192000, 256000, 312000,
    ];
    loop {
        let wake = state.changed.notified();
        tokio::pin!(wake);
        wake.as_mut().enable();
        let gate = tokio::select! {_ = cancel.notified()=>return Err("Генерация остановлена".into()),gate=state.admission.lock()=>gate};
        let policy = state
            .policy
            .lock()
            .map_err(|_| "Не удалось прочитать запас памяти")?
            .clone();
        let required = input
            .saturating_add(output as u64)
            .saturating_add(2048)
            .saturating_add(input / 10);
        let cap = maximum.min(meta.max_context.unwrap_or(maximum));
        let mut context = steps
            .iter()
            .copied()
            .filter(|value| *value <= cap)
            .find(|value| *value as u64 >= required)
            .unwrap_or(cap);
        lease.context = context;
        let (memory, ps) = tokio::select! {_ = cancel.notified()=>return Err("Генерация остановлена".into()),values=async{tokio::join!(crate::hardware::available_memory(),residents(app,model))}=>values};
        let memory = memory?;
        let ps = ps?;
        let resident = ps["models"].as_array().and_then(|items| {
            items
                .iter()
                .find(|item| item["name"] == model || item["model"] == model)
        });
        let resident_size = resident
            .and_then(|item| item["size"].as_f64())
            .unwrap_or(0.0)
            / GIB;
        let admitted = {
            let mut entries = state
                .entries
                .lock()
                .map_err(|_| "Не удалось обновить очередь")?;
            let active = entries
                .values()
                .filter(|entry| entry.request_id != id && entry.status == "running")
                .collect::<Vec<_>>();
            let same = active.iter().any(|entry| entry.model == model);
            let active_context = active
                .iter()
                .find(|entry| entry.model == model)
                .map(|entry| entry.context);
            let incompatible_context =
                active_context.is_some_and(|window| window < context || window > cap);
            if let Some(window) = active_context {
                if !incompatible_context {
                    context = window;
                }
            }
            if !same {
                if let Some(window) = resident
                    .and_then(|item| item["context_length"].as_u64())
                    .map(|value| value as u32)
                {
                    if window >= context && window <= context.saturating_mul(2) && window <= cap {
                        context = window;
                    }
                }
            }
            let shadow_ram = active
                .iter()
                .filter(|entry| !entry.confirmed)
                .map(|entry| entry.extra_ram_gb)
                .sum::<f64>();
            let shadow_gpu = active
                .iter()
                .filter(|entry| !entry.confirmed)
                .map(|entry| entry.gpu_gb)
                .sum::<f64>();
            // The actual window can be much smaller than the requested ceiling.
            let kv = meta.per_token
                * context as f64
                * if meta.long_q8 && context < 128000 {
                    64.0 / 34.0
                } else {
                    1.0
                };
            let estimated = meta.weights + meta.overhead + kv;
            let additional = if same {
                meta.overhead + kv
            } else {
                (estimated - resident_size).max(0.0)
            }
            .max(0.5);
            let gpu = if cpu_only {
                0.0
            } else {
                memory
                    .gpu_gb
                    .map(|free| {
                        (free - 1.0 - shadow_gpu)
                            .max(0.0)
                            .min((additional - 0.5).max(0.0))
                    })
                    .unwrap_or(0.0)
            };
            // Allow extra host memory while a cold model is being mapped/uploaded to the GPU.
            let ram = (additional - gpu).max(if resident_size <= 0.0 { 2.0 } else { 0.5 });
            let reason = if incompatible_context {
                "context"
            } else if memory.ram_gb - policy.reserve_ram_gb - shadow_ram < ram {
                "memory"
            } else {
                ""
            };
            let admitted = reason.is_empty();
            entries.insert(
                id.to_owned(),
                Entry {
                    request_id: id.into(),
                    model: model.into(),
                    status: if admitted { "running" } else { "waiting" }.into(),
                    reason: reason.into(),
                    free_ram_gb: memory.ram_gb,
                    reserve_ram_gb: policy.reserve_ram_gb,
                    extra_ram_gb: ram,
                    context,
                    gpu_gb: gpu,
                    confirmed: false,
                },
            );
            admitted
        };
        lease.context = context;
        drop(gate);
        publish(app);
        if admitted {
            return Ok(lease);
        }
        if app.state::<crate::llama_engine::Engine>().relieve(app) {
            continue;
        }
        tokio::select! {_ = cancel.notified()=>return Err("Генерация остановлена".into()),_=&mut wake=>{},_=tokio::time::sleep(Duration::from_secs(5))=>{}}
    }
}
