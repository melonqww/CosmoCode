//! Platform-independent hardware command surface; OS probing stays behind cfg gates.
use serde_json::Value;
#[cfg(windows)]
mod windows;
#[derive(Clone)]
pub struct AvailableMemory {
    pub ram_gb: f64,
    pub gpu_gb: Option<f64>,
}

#[tauri::command]
pub fn computer_resources() -> Result<Value, String> {
    #[cfg(windows)]
    {
        windows::computer_resources()
    }
    #[cfg(not(windows))]
    {
        Err("Мониторинг памяти пока поддерживается только в Windows".into())
    }
}
#[tauri::command]
pub async fn computer_hardware() -> Result<Value, String> {
    #[cfg(windows)]
    {
        windows::computer_hardware().await
    }
    #[cfg(not(windows))]
    {
        Err("Автоопределение характеристик пока доступно только в Windows".into())
    }
}
pub async fn available_memory() -> Result<AvailableMemory, String> {
    #[cfg(windows)]
    {
        windows::available_memory().await
    }
    #[cfg(not(windows))]
    {
        Err("Проверка свободной памяти пока поддерживается только в Windows".into())
    }
}
