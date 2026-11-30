//! CPU admission shared by chat requests and speech, including concurrent chats.
use std::sync::{Arc, OnceLock};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
pub fn threads() -> u32 {
    std::thread::available_parallelism()
        .map(|n| n.get() as u32)
        .unwrap_or(1)
}
fn pool() -> Arc<Semaphore> {
    static POOL: OnceLock<Arc<Semaphore>> = OnceLock::new();
    POOL.get_or_init(|| Arc::new(Semaphore::new(threads() as usize)))
        .clone()
}
pub async fn acquire(count: u32) -> Result<OwnedSemaphorePermit, String> {
    pool()
        .acquire_many_owned(count.clamp(1, threads()))
        .await
        .map_err(|_| "Не удалось выделить потоки CPU".into())
}
#[tauri::command]
pub fn compute_limits() -> serde_json::Value {
    serde_json::json!({"threads":threads()})
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cpu_admission_waits_and_releases() {
        let held = acquire(threads()).await.unwrap();
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(20), acquire(1))
                .await
                .is_err()
        );
        drop(held);
        let next = tokio::time::timeout(std::time::Duration::from_secs(1), acquire(threads()))
            .await
            .unwrap()
            .unwrap();
        drop(next);
        assert_eq!(pool().available_permits(), threads() as usize);
    }
}
