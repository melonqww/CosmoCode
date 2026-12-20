//! Exclusive speech job ownership, cancellation and drop cleanup.
use super::SpeechState;
use tauri::Manager;
use tokio::sync::oneshot;

pub(super) struct Job {
    app: tauri::AppHandle,
    id: String,
}
impl Drop for Job {
    fn drop(&mut self) {
        let state = self.app.state::<SpeechState>();
        if let Ok(mut active) = state.0.lock() {
            if active.as_ref().map(|v| v.0.as_str()) == Some(self.id.as_str()) {
                *active = None;
            }
        };
    }
}
pub(super) fn begin(
    app: &tauri::AppHandle,
    id: String,
) -> Result<(Job, oneshot::Receiver<()>), String> {
    if id.is_empty() || id.len() > 64 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("speech_request".into());
    }
    let state = app.state::<SpeechState>();
    let mut active = state.0.lock().map_err(|_| "speech_busy")?;
    if active.is_some() {
        return Err("speech_busy".into());
    }
    let (sender, receiver) = oneshot::channel();
    *active = Some((id.clone(), Some(sender)));
    Ok((
        Job {
            app: app.clone(),
            id,
        },
        receiver,
    ))
}
pub(super) fn cancel_speech(state: &SpeechState, id: String) {
    if let Ok(mut active) = state.0.lock() {
        if let Some((current, sender)) = active.as_mut() {
            if *current == id {
                if let Some(sender) = sender.take() {
                    let _ = sender.send(());
                }
            }
        }
    }
}
pub fn cancel_all(app: &tauri::AppHandle) {
    if let Ok(mut active) = app.state::<SpeechState>().0.lock() {
        if let Some((_, sender)) = active.as_mut() {
            if let Some(sender) = sender.take() {
                let _ = sender.send(());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_is_id_scoped_and_idempotent() {
        let state = SpeechState::default();
        let (tx, mut rx) = oneshot::channel();
        *state.0.lock().unwrap() = Some(("current".into(), Some(tx)));
        cancel_speech(&state, "other".into());
        assert!(matches!(
            rx.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        cancel_speech(&state, "current".into());
        assert_eq!(rx.try_recv(), Ok(()));
        cancel_speech(&state, "current".into());
        assert!(state.0.lock().unwrap().as_ref().unwrap().1.is_none());
    }
}
