use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{Mutex as AsyncMutex, Notify};

const GIB: f64 = 1073741824.0;
const AGING_STEP_MS: u64 = 60_000;
const AGING_STEP_SCORE: i64 = 50;
const AGING_MAX_BONUS: i64 = 250;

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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub request_id: String,
    pub model: String,
    pub status: String,
    pub reason: String,
    pub free_ram_gb: f64,
    pub reserve_ram_gb: f64,
    pub extra_ram_gb: f64,
    pub free_vram_gb: Option<f64>,
    pub extra_vram_gb: f64,
    pub context: u32,
    pub blocking_models: Vec<String>,
    pub blocking_tasks: usize,
    pub queue_position: usize,
    pub priority: String,
    pub paused: bool,
    pub source: String,
    pub queued_at: u64,
    pub same_model_reuse: bool,
    pub has_images: bool,
    #[serde(skip)]
    gpu_gb: f64,
    #[serde(skip)]
    confirmed: bool,
}

#[derive(Clone)]
pub struct AcquireRequest<'a> {
    pub id: &'a str,
    pub model: &'a str,
    pub maximum: u32,
    pub input: u64,
    pub output: u32,
    pub cpu_only: bool,
    pub has_images: bool,
    pub image_count: usize,
    pub priority: &'a str,
    pub source: &'a str,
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

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn normalize_priority(value: &str) -> &'static str {
    match value.trim().to_ascii_lowercase().as_str() {
        "urgent" | "high" => "urgent",
        "background" | "low" => "background",
        _ => "normal",
    }
}

fn normalize_source(value: &str) -> String {
    match value.trim().to_ascii_lowercase().as_str() {
        "obsidian" => "obsidian".into(),
        "subagent" => "subagent".into(),
        "automation" => "automation".into(),
        "speech" => "speech".into(),
        "probe" => "probe".into(),
        _ => "chat".into(),
    }
}

fn base_priority_score(priority: &str) -> i64 {
    match priority {
        "urgent" => 200,
        "background" => 0,
        _ => 100,
    }
}

/// Anti-starvation effective score: older waiting tasks gradually gain priority so
/// background jobs (like automations) are never stuck at the back of the queue forever.
pub(crate) fn effective_priority_score(entry: &Entry, now: u64) -> i64 {
    let waited = now.saturating_sub(entry.queued_at);
    let aging = ((waited / AGING_STEP_MS) as i64 * AGING_STEP_SCORE).min(AGING_MAX_BONUS);
    base_priority_score(&entry.priority) + aging
}

/// Return waiting request IDs ordered from highest effective priority to lowest (FIFO tie-break).
pub(crate) fn ordered_waiting_ids(entries: &HashMap<String, Entry>, now: u64) -> Vec<String> {
    let mut waiting: Vec<&Entry> = entries
        .values()
        .filter(|entry| entry.status == "waiting")
        .collect();
    waiting.sort_by(|a, b| {
        a.paused
            .cmp(&b.paused)
            .then_with(|| effective_priority_score(b, now).cmp(&effective_priority_score(a, now)))
            .then_with(|| a.queued_at.cmp(&b.queued_at))
            .then_with(|| a.request_id.cmp(&b.request_id))
    });
    waiting
        .into_iter()
        .map(|entry| entry.request_id.clone())
        .collect()
}

fn refresh_queue_positions(entries: &mut HashMap<String, Entry>, now: u64) {
    let ordered = ordered_waiting_ids(entries, now);
    for entry in entries.values_mut() {
        if entry.status != "waiting" {
            entry.queue_position = 0;
        }
    }
    let mut pos = 0usize;
    for id in ordered {
        if let Some(entry) = entries.get_mut(&id) {
            if entry.paused {
                entry.queue_position = 0;
            } else {
                pos += 1;
                entry.queue_position = pos;
            }
        }
    }
}

fn is_next_waiting(entries: &HashMap<String, Entry>, id: &str, now: u64) -> bool {
    let ordered = ordered_waiting_ids(entries, now);
    ordered
        .into_iter()
        .find(|candidate| entries.get(candidate).is_some_and(|e| !e.paused))
        .is_none_or(|first| first == id)
}

#[derive(Clone, Debug)]
pub(crate) struct MemoryNeed {
    pub extra_ram_gb: f64,
    pub extra_vram_gb: f64,
    #[cfg_attr(not(test), allow(dead_code))]
    pub total_need_gb: f64,
    pub same_model_reuse: bool,
}

/// Separate RAM and VRAM accounting: weights + projector + KV cache + vision/image buffers,
/// distinguishing same-model reuse from a cold model load.
// Preserve the established IPC/runtime argument contract; callers are regression-tested.
#[allow(clippy::too_many_arguments)]
pub(crate) fn compute_memory_need(
    weights: f64,
    per_token: f64,
    long_q8: bool,
    overhead: f64,
    context: u32,
    same_running: bool,
    resident_size_gb: f64,
    cpu_only: bool,
    has_images: bool,
    image_count: usize,
    free_vram_gb: Option<f64>,
    shadow_gpu_gb: f64,
) -> MemoryNeed {
    let kv = per_token
        * context as f64
        * if long_q8 && context < 128000 {
            64.0 / 34.0
        } else {
            1.0
        };
    let image_overhead = if has_images {
        0.5 + 0.15 * (image_count.clamp(1, 8) as f64)
    } else {
        0.0
    };
    let estimated = weights + overhead + kv + image_overhead;
    let same_model_reuse = same_running || resident_size_gb > 0.0;
    let additional = if same_running {
        overhead + kv + image_overhead
    } else {
        (estimated - resident_size_gb).max(0.0)
    }
    .max(0.5);

    let gpu = if cpu_only {
        0.0
    } else {
        free_vram_gb
            .map(|free| {
                (free - 1.0 - shadow_gpu_gb)
                    .max(0.0)
                    .min((additional - 0.5).max(0.0))
            })
            .unwrap_or(0.0)
    };

    // Allow host RAM headroom while a cold model is mapped/uploaded to GPU.
    let ram = (additional - gpu).max(if resident_size_gb <= 0.0 { 2.0 } else { 0.5 });

    MemoryNeed {
        extra_ram_gb: ram,
        extra_vram_gb: gpu,
        total_need_gb: additional,
        same_model_reuse,
    }
}

pub(crate) fn unfitness_error(
    model: &str,
    context: u32,
    need_ram_gb: f64,
    free_ram_gb: f64,
    reserve_ram_gb: f64,
    free_vram_gb: Option<f64>,
    has_images: bool,
) -> String {
    let available = (free_ram_gb - reserve_ram_gb).max(0.0);
    let vram_note = free_vram_gb
        .map(|v| format!(", свободно VRAM ≈ {v:.1} ГБ"))
        .unwrap_or_default();
    let image_note = if has_images {
        " (с учётом обработки изображений)"
    } else {
        ""
    };
    format!(
        "Не хватает памяти для запуска {model} (контекст {context}{image_note}): нужно ещё около {need_ram_gb:.1} ГБ RAM, а для моделей свободно {available:.1} ГБ{vram_note}. Уменьшите контекст, выберите модель полегче или закройте лишние программы."
    )
}

pub fn notify_changed(app: &AppHandle) {
    app.state::<ResourceScheduler>().changed.notify_waiters();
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
    let mut entries = state
        .entries
        .lock()
        .map_err(|_| "Не удалось прочитать очередь")?;
    refresh_queue_positions(&mut entries, now_ms());
    let mut list: Vec<Entry> = entries.values().cloned().collect();
    list.sort_by(|a, b| {
        (a.status != "running")
            .cmp(&(b.status != "running"))
            .then_with(|| a.paused.cmp(&b.paused))
            .then_with(|| a.queue_position.cmp(&b.queue_position))
            .then_with(|| a.queued_at.cmp(&b.queued_at))
    });
    Ok(list)
}

#[tauri::command]
pub fn resource_queue_pause(
    app: AppHandle,
    request_id: String,
    paused: bool,
    state: tauri::State<'_, ResourceScheduler>,
) -> Result<bool, String> {
    let changed = {
        let mut entries = state
            .entries
            .lock()
            .map_err(|_| "Не удалось обновить очередь")?;
        if let Some(entry) = entries.get_mut(&request_id) {
            if entry.status == "waiting" {
                entry.paused = paused;
                if paused {
                    entry.reason = "paused".into();
                } else if entry.reason == "paused" {
                    entry.reason = "checking".into();
                }
                refresh_queue_positions(&mut entries, now_ms());
                true
            } else {
                false
            }
        } else {
            false
        }
    };
    if changed {
        state.changed.notify_waiters();
        publish(&app);
    }
    Ok(changed)
}

#[tauri::command]
pub fn resource_queue_promote(
    app: AppHandle,
    request_id: String,
    state: tauri::State<'_, ResourceScheduler>,
) -> Result<bool, String> {
    let changed = {
        let mut entries = state
            .entries
            .lock()
            .map_err(|_| "Не удалось обновить очередь")?;
        if let Some(entry) = entries.get_mut(&request_id) {
            if entry.status == "waiting" {
                entry.priority = "urgent".into();
                entry.paused = false;
                if entry.reason == "paused" {
                    entry.reason = "checking".into();
                }
                refresh_queue_positions(&mut entries, now_ms());
                true
            } else {
                false
            }
        } else {
            false
        }
    };
    if changed {
        state.changed.notify_waiters();
        publish(&app);
    }
    Ok(changed)
}

#[tauri::command]
pub fn resource_queue_cancel(
    app: AppHandle,
    request_id: String,
    inference: tauri::State<'_, crate::inference::InferenceState>,
    scheduler: tauri::State<'_, ResourceScheduler>,
) -> Result<(), String> {
    crate::inference::cancel_local_chat(request_id.clone(), inference)?;
    let _ = crate::api_inference::api_stop_chat(request_id.clone());
    let _ = crate::image_inference::stop_image_generation(
        request_id.clone(),
        app.state::<crate::image_inference::ImageInferenceState>(),
    );
    scheduler.changed.notify_waiters();
    publish(&app);
    Ok(())
}

fn publish(app: &AppHandle) {
    if let Ok(mut entries) = app.state::<ResourceScheduler>().entries.lock() {
        refresh_queue_positions(&mut entries, now_ms());
        let mut list: Vec<Entry> = entries.values().cloned().collect();
        list.sort_by(|a, b| {
            (a.status != "running")
                .cmp(&(b.status != "running"))
                .then_with(|| a.paused.cmp(&b.paused))
                .then_with(|| a.queue_position.cmp(&b.queue_position))
                .then_with(|| a.queued_at.cmp(&b.queued_at))
        });
        let _ = app.emit("resource-schedule", list);
    }
}

pub struct Lease {
    app: AppHandle,
    id: String,
    pub context: u32,
    pub context_reason: &'static str,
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

/// Reserve RAM for local speech transcription through the same unified scheduler
/// so concurrent chats and Whisper never double-count the same free RAM.
pub async fn acquire_speech(
    app: &AppHandle,
    id: &str,
    model: &str,
    ram_gb: f64,
) -> Result<Lease, String> {
    acquire_media(app, id, model, ram_gb, 0.0, "speech").await
}

pub(crate) async fn acquire_media(
    app: &AppHandle,
    id: &str,
    model: &str,
    ram_gb: f64,
    vram_gb: f64,
    source: &str,
) -> Result<Lease, String> {
    let state = app.state::<ResourceScheduler>();
    let lease_id = format!("{source}:{id}");
    let lease = Lease {
        app: app.clone(),
        id: lease_id.clone(),
        context: 0,
        context_reason: "non-language-model",
    };
    let _gate = state.admission.lock().await;
    let policy = state
        .policy
        .lock()
        .map_err(|_| "Не удалось прочитать запас памяти")?
        .clone();
    let mut memory = crate::hardware::available_memory().await?;
    let mut shadow_ram = {
        let entries = state
            .entries
            .lock()
            .map_err(|_| "Не удалось прочитать очередь")?;
        entries
            .values()
            .filter(|e| e.status == "running" && !e.confirmed)
            .map(|e| e.extra_ram_gb)
            .sum::<f64>()
    };
    if memory.ram_gb - policy.reserve_ram_gb - shadow_ram < ram_gb
        && app
            .state::<crate::llama_engine::Engine>()
            .relieve_async(app)
            .await
    {
        memory = crate::hardware::available_memory().await?;
        shadow_ram = state
            .entries
            .lock()
            .map(|entries| {
                entries
                    .values()
                    .filter(|e| e.status == "running" && !e.confirmed)
                    .map(|e| e.extra_ram_gb)
                    .sum::<f64>()
            })
            .unwrap_or(shadow_ram);
    }
    if memory.ram_gb - policy.reserve_ram_gb - shadow_ram < ram_gb {
        return Err(
            "Недостаточно свободной RAM для распознавания с сохранением резерва системы".into(),
        );
    }
    let reserved_gpu = state
        .entries
        .lock()
        .map_err(|_| "resource_scheduler")?
        .values()
        .filter(|e| e.status == "running" && !e.confirmed)
        .map(|e| e.gpu_gb)
        .sum::<f64>();
    if vram_gb > 0.0 && memory.gpu_gb.unwrap_or(0.0) - reserved_gpu < vram_gb {
        return Err("Insufficient free VRAM for video generation".into());
    }
    {
        let mut entries = state
            .entries
            .lock()
            .map_err(|_| "Не удалось зарегистрировать задачу распознавания")?;
        entries.insert(
            lease_id.clone(),
            Entry {
                request_id: lease_id,
                model: if source == "speech" {
                    format!("whisper:{model}")
                } else {
                    model.to_string()
                },
                status: "running".into(),
                reason: String::new(),
                free_ram_gb: memory.ram_gb,
                reserve_ram_gb: policy.reserve_ram_gb,
                extra_ram_gb: ram_gb,
                free_vram_gb: memory.gpu_gb,
                extra_vram_gb: vram_gb,
                context: 0,
                blocking_models: Vec::new(),
                blocking_tasks: 0,
                queue_position: 0,
                priority: "normal".into(),
                paused: false,
                source: source.into(),
                queued_at: now_ms(),
                same_model_reuse: false,
                has_images: false,
                gpu_gb: vram_gb,
                confirmed: false,
            },
        );
    }
    publish(app);
    Ok(lease)
}

async fn metadata(app: &AppHandle, model: &str, maximum: u32) -> Result<Metadata, String> {
    let file = crate::model_library::gguf(app, model).await?;
    if file.is_image_generator {
        if !file.missing_components.is_empty() {
            return Err("Required image model components are missing".into());
        }
        let primary = file.primary_file().ok_or("Model file not found")?;
        let root = crate::storage::root(app)?.join("models");
        let mut paths = file.files.clone();
        for path in crate::model_library::components::find_model_companions(
            &root,
            primary,
            &file.meta,
            ["vae", "llm", "clip_l", "clip_g", "t5xxl"],
        )
        .into_iter()
        .flatten()
        {
            if !paths.contains(&path) {
                paths.push(path)
            }
        }
        let bytes: u64 = paths
            .iter()
            .filter_map(|p| std::fs::metadata(p).ok())
            .map(|m| m.len())
            .sum();
        return Ok(Metadata {
            weights: bytes as f64 / GIB,
            per_token: 0.0,
            long_q8: false,
            overhead: 2.0,
            max_context: Some(1),
        });
    }
    let runtime = crate::llama_engine::runtime(app).await?;
    let (_full_weights, mut per_token, mut long_q8) =
        crate::llama_engine::estimates(&file, &runtime, maximum);
    let profile = crate::model_runtime::profile(app, model)?;
    if profile["kv_precision"].as_u64() == Some(1) {
        per_token = file.meta.kv_bytes().unwrap_or(0) as f64 / GIB;
        long_q8 = false;
    }
    // An opt-in expert cache is additional VRAM, not the 55% paging heuristic.
    let cache_requested = profile["moe_cache"].as_u64() == Some(1) && !file.meta.experts.is_empty();
    let weights = if cache_requested {
        _full_weights
    } else {
        crate::llama_engine::scheduler_weights_gb(&file, &runtime)
    };
    Ok(Metadata {
        weights,
        per_token,
        long_q8,
        overhead: 0.5,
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
    req: AcquireRequest<'_>,
    cancel: &Notify,
) -> Result<Lease, String> {
    let state = app.state::<ResourceScheduler>();
    let id = req.id;
    let model = req.model;
    let maximum = req.maximum;
    let priority = normalize_priority(req.priority);
    let source = normalize_source(req.source);
    let queued_at = now_ms();
    let mut lease = Lease {
        app: app.clone(),
        id: id.to_owned(),
        context: maximum,
        context_reason: "configured-preset",
    };
    {
        let mut entries = state
            .entries
            .lock()
            .map_err(|_| "Не удалось поставить запрос в очередь")?;
        let policy_reserve = state.policy.lock().map(|p| p.reserve_ram_gb).unwrap_or(7.0);
        entries.insert(
            id.to_owned(),
            Entry {
                request_id: id.into(),
                model: model.into(),
                status: "waiting".into(),
                reason: "checking".into(),
                free_ram_gb: 0.0,
                reserve_ram_gb: policy_reserve,
                extra_ram_gb: 0.0,
                free_vram_gb: None,
                extra_vram_gb: 0.0,
                context: maximum,
                blocking_models: Vec::new(),
                blocking_tasks: 0,
                queue_position: 0,
                priority: priority.into(),
                paused: false,
                source: source.clone(),
                queued_at,
                same_model_reuse: false,
                has_images: req.has_images,
                gpu_gb: 0.0,
                confirmed: false,
            },
        );
    }
    publish(app);
    let meta = tokio::select! {
        _ = cancel.notified() => return Err("Генерация остановлена".into()),
        value = metadata(app, model, maximum) => value?
    };
    let steps = [16000, 32000, 64000, 96000, 128000, 192000, 256000, 312000];
    let mut relieved_when_idle = false;
    loop {
        let wake = state.changed.notified();
        tokio::pin!(wake);
        wake.as_mut().enable();
        let gate = tokio::select! {
            _ = cancel.notified() => return Err("Генерация остановлена".into()),
            gate = state.admission.lock() => gate
        };
        let policy = state
            .policy
            .lock()
            .map_err(|_| "Не удалось прочитать запас памяти")?
            .clone();
        let required = req
            .input
            .saturating_add(req.output as u64)
            .saturating_add(2048)
            .saturating_add(req.input / 10);
        let cap = maximum.min(meta.max_context.unwrap_or(maximum));
        let mut context = steps
            .iter()
            .copied()
            .filter(|value| *value <= cap)
            .find(|value| *value as u64 >= required)
            .unwrap_or(cap);
        lease.context = context;
        let demand_context = context;
        let (memory, ps) = tokio::select! {
            _ = cancel.notified() => return Err("Генерация остановлена".into()),
            values = async { tokio::join!(crate::hardware::available_memory(), residents(app, model)) } => values
        };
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
        let now = now_ms();
        let (admitted, idle_memory_unfit, unfit_reason, should_relieve) = {
            let mut entries = state
                .entries
                .lock()
                .map_err(|_| "Не удалось обновить очередь")?;
            let current_paused = entries.get(id).is_some_and(|e| e.paused);
            let current_priority = entries
                .get(id)
                .map(|e| e.priority.clone())
                .unwrap_or_else(|| priority.into());
            let active_all: Vec<Entry> = entries
                .values()
                .filter(|entry| entry.request_id != id && entry.status == "running")
                .cloned()
                .collect();
            let active_llm: Vec<&Entry> = active_all
                .iter()
                .filter(|entry| entry.source != "speech")
                .collect();
            let same_count = active_llm
                .iter()
                .filter(|entry| entry.model == model)
                .count();
            let same = same_count > 0;
            let other_llm: Vec<String> = active_llm
                .iter()
                .filter(|entry| entry.model != model)
                .map(|entry| entry.model.clone())
                .collect();
            let active_context = active_llm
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
            let shadow_ram = active_all
                .iter()
                .filter(|entry| !entry.confirmed)
                .map(|entry| entry.extra_ram_gb)
                .sum::<f64>();
            let shadow_gpu = active_all
                .iter()
                .filter(|entry| !entry.confirmed)
                .map(|entry| entry.gpu_gb)
                .sum::<f64>();

            let need = compute_memory_need(
                meta.weights,
                meta.per_token,
                meta.long_q8,
                meta.overhead,
                context,
                same,
                resident_size,
                req.cpu_only,
                req.has_images,
                req.image_count,
                memory.gpu_gb,
                shadow_gpu,
            );

            let mut blocking_models: Vec<String> =
                active_llm.iter().map(|entry| entry.model.clone()).collect();
            blocking_models.sort();
            blocking_models.dedup();
            let blocking_tasks = active_llm.len();

            // Engine.gate serializes local turns to one active llama-server request at a time:
            // never evict a different running model, and keep concurrent same-model requests
            // visibly queued until the current turn releases Engine.gate.
            let engine_busy_other = !other_llm.is_empty();
            let engine_busy_same = same;
            let turn_ready = is_next_waiting(&entries, id, now);
            let memory_short =
                memory.ram_gb - policy.reserve_ram_gb - shadow_ram < need.extra_ram_gb;

            let reason = if current_paused {
                "paused"
            } else if incompatible_context {
                "context"
            } else if engine_busy_other || engine_busy_same {
                "model_busy"
            } else if memory_short {
                "memory"
            } else if !turn_ready {
                "model_busy"
            } else {
                ""
            };
            let admitted = reason.is_empty();
            let no_active_tasks = active_all.is_empty();
            let idle_unfit =
                !admitted && reason == "memory" && no_active_tasks && relieved_when_idle;
            let should_relieve =
                !admitted && reason == "memory" && active_llm.is_empty() && !relieved_when_idle;
            let unfit_msg = if idle_unfit {
                Some(unfitness_error(
                    model,
                    context,
                    need.extra_ram_gb,
                    memory.ram_gb,
                    policy.reserve_ram_gb,
                    memory.gpu_gb,
                    req.has_images,
                ))
            } else {
                None
            };

            entries.insert(
                id.to_owned(),
                Entry {
                    request_id: id.into(),
                    model: model.into(),
                    status: if admitted { "running" } else { "waiting" }.into(),
                    reason: reason.into(),
                    free_ram_gb: memory.ram_gb,
                    reserve_ram_gb: policy.reserve_ram_gb,
                    extra_ram_gb: need.extra_ram_gb,
                    free_vram_gb: memory.gpu_gb,
                    extra_vram_gb: need.extra_vram_gb,
                    context,
                    blocking_models,
                    blocking_tasks,
                    queue_position: 0,
                    priority: current_priority,
                    paused: current_paused,
                    source: source.clone(),
                    queued_at,
                    same_model_reuse: need.same_model_reuse,
                    has_images: req.has_images,
                    gpu_gb: need.extra_vram_gb,
                    confirmed: false,
                },
            );
            refresh_queue_positions(&mut entries, now);
            (admitted, idle_unfit, unfit_msg, should_relieve)
        };
        lease.context = context;
        lease.context_reason = if context != demand_context {
            "existing-resident-window"
        } else if cap < maximum {
            if context < cap {
                "trained-context-cap-and-demand-sizing"
            } else {
                "trained-context-cap"
            }
        } else if context < maximum {
            "demand-sized-window"
        } else {
            "configured-preset"
        };
        drop(gate);
        publish(app);
        if admitted {
            return Ok(lease);
        }
        if idle_memory_unfit {
            return Err(unfit_reason
                .unwrap_or_else(|| "Запрос не помещается в доступную оперативную память.".into()));
        }
        if should_relieve {
            let freed = app
                .state::<crate::llama_engine::Engine>()
                .relieve_async(app)
                .await;
            relieved_when_idle = true;
            if freed {
                // Give Windows a brief moment to reclaim freed process pages before re-probing.
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
            continue;
        }
        tokio::select! {
            _ = cancel.notified() => return Err("Генерация остановлена".into()),
            _ = &mut wake => {},
            _ = tokio::time::sleep(Duration::from_secs(5)) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_entry(id: &str, model: &str, status: &str, priority: &str, queued_at: u64) -> Entry {
        Entry {
            request_id: id.into(),
            model: model.into(),
            status: status.into(),
            reason: if status == "waiting" {
                "model_busy".into()
            } else {
                String::new()
            },
            free_ram_gb: 16.0,
            reserve_ram_gb: 7.0,
            extra_ram_gb: 3.0,
            free_vram_gb: Some(6.0),
            extra_vram_gb: 2.0,
            context: 32000,
            blocking_models: Vec::new(),
            blocking_tasks: 0,
            queue_position: 0,
            priority: priority.into(),
            paused: false,
            source: "chat".into(),
            queued_at,
            same_model_reuse: false,
            has_images: false,
            gpu_gb: 2.0,
            confirmed: false,
        }
    }

    #[test]
    fn priority_ordering_respects_pause_promote_and_anti_starvation_aging() {
        let mut entries = HashMap::new();
        entries.insert(
            "bg-old".into(),
            sample_entry("bg-old", "m1", "waiting", "background", 0),
        );
        entries.insert(
            "normal-new".into(),
            sample_entry("normal-new", "m1", "waiting", "normal", 180_000),
        );
        entries.insert(
            "urgent-new".into(),
            sample_entry("urgent-new", "m1", "waiting", "urgent", 180_000),
        );

        // Right at 180s: urgent (200) > bg-old (0 + 3*50 = 150) > normal-new (100)
        let order = ordered_waiting_ids(&entries, 180_000);
        assert_eq!(order, vec!["urgent-new", "bg-old", "normal-new"]);

        // After 300s (5 minutes): bg-old gets +250 aging bonus -> 250 > urgent-new (200 + 100? wait: urgent waited 120s -> 200+100=300; test against brand-new urgent at 300s)
        entries.insert(
            "urgent-fresh".into(),
            sample_entry("urgent-fresh", "m1", "waiting", "urgent", 300_000),
        );
        let bg_score = effective_priority_score(&entries["bg-old"], 300_000);
        let fresh_urgent_score = effective_priority_score(&entries["urgent-fresh"], 300_000);
        assert!(bg_score > fresh_urgent_score, "aged background task ({bg_score}) must overtake fresh urgent ({fresh_urgent_score}) to avoid starvation");

        // Paused task goes to the back and gets queue_position 0; at 300s bg-old (250) leads fresh urgent (200)
        entries.get_mut("urgent-new").unwrap().paused = true;
        refresh_queue_positions(&mut entries, 300_000);
        assert_eq!(entries["urgent-new"].queue_position, 0);
        assert_eq!(entries["bg-old"].queue_position, 1);
        assert!(is_next_waiting(&entries, "bg-old", 300_000));
        assert!(!is_next_waiting(&entries, "normal-new", 300_000));
    }

    #[test]
    fn memory_accounting_separates_ram_vram_same_model_reuse_and_images() {
        // Cold load on GPU: 6 GB weights + 1.5 overhead + ~0.5 kv = 8 GB total; 6 GB free VRAM -> 5 GB GPU, 3 GB RAM
        let cold = compute_memory_need(
            6.0,
            0.000015,
            false,
            1.5,
            32000,
            false,
            0.0,
            false,
            false,
            0,
            Some(6.0),
            0.0,
        );
        assert!(!cold.same_model_reuse);
        assert!(cold.extra_vram_gb > 4.0);
        assert!(cold.extra_ram_gb >= 2.0);

        // Same model reuse: weights are already resident, so total need is much smaller than cold load
        let reuse = compute_memory_need(
            6.0,
            0.000015,
            false,
            1.5,
            32000,
            true,
            6.0,
            false,
            false,
            0,
            Some(2.0),
            0.0,
        );
        assert!(reuse.same_model_reuse);
        assert!(reuse.total_need_gb < cold.total_need_gb);

        // Images add dedicated vision buffer overhead
        let with_images = compute_memory_need(
            6.0,
            0.000015,
            false,
            1.5,
            32000,
            false,
            0.0,
            false,
            true,
            3,
            Some(6.0),
            0.0,
        );
        assert!(with_images.total_need_gb > cold.total_need_gb + 0.8);

        // CPU-only puts 0 on VRAM and all on RAM
        let cpu = compute_memory_need(
            6.0,
            0.000015,
            false,
            1.5,
            32000,
            false,
            0.0,
            true,
            false,
            0,
            Some(8.0),
            0.0,
        );
        assert_eq!(cpu.extra_vram_gb, 0.0);
        assert!(cpu.extra_ram_gb >= 7.5);
    }

    #[test]
    fn unfitness_error_explains_memory_and_actionable_remedies() {
        let msg = unfitness_error("qwen4:35b", 64000, 24.5, 18.0, 7.0, Some(8.0), true);
        assert!(msg.contains("qwen4:35b"));
        assert!(msg.contains("64000"));
        assert!(msg.contains("изображений"));
        assert!(msg.contains("VRAM"));
        assert!(msg.contains("Уменьшите контекст"));
    }
}
