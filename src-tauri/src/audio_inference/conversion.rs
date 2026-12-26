//! On-demand audio encoding with an existing system FFmpeg. No codec runtime is
//! bundled or downloaded automatically. Outputs are validated before publishing.
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::Notify;
fn ffmpeg() -> Option<PathBuf> {
    let executable = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    if let Some(path) = std::env::var_os("PATH") {
        for directory in std::env::split_paths(&path) {
            if directory.is_absolute() {
                let candidate = directory.join(executable);
                if candidate.is_file() && !super::is_reparse(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let folder = PathBuf::from(local).join("Microsoft/WinGet/Packages");
        for package in fs::read_dir(folder).ok()?.flatten() {
            if !package
                .file_name()
                .to_string_lossy()
                .starts_with("Gyan.FFmpeg_")
            {
                continue;
            }
            for directory in fs::read_dir(package.path()).ok()?.flatten() {
                let candidate = directory.path().join("bin").join(executable);
                if candidate.is_file() && !super::is_reparse(&candidate) {
                    return Some(candidate);
                }
            }
        }
    }
    None
}
pub fn formats() -> Vec<&'static str> {
    if ffmpeg().is_some() {
        vec!["wav", "mp3", "ogg", "flac"]
    } else {
        vec!["wav"]
    }
}
#[tauri::command]
pub fn audio_export_formats(original_format: Option<String>) -> Vec<&'static str> {
    available_export_formats(original_format.as_deref(), ffmpeg().is_some())
}
fn available_export_formats(original_format: Option<&str>, converter: bool) -> Vec<&'static str> {
    if converter {
        return vec!["wav", "mp3", "ogg", "flac"];
    }
    match original_format {
        Some("MP3" | "OGG" | "FLAC") => vec![],
        _ => vec!["wav"],
    }
}
pub async fn convert_file(
    source: &Path,
    format: &str,
    stage: &Path,
    stop: &Notify,
) -> Result<Vec<u8>, String> {
    if super::is_reparse(source)
        || !fs::metadata(source).is_ok_and(|m| {
            m.is_file() && m.len() > 44 && m.len() <= super::library::MAX_BYTES as u64
        })
    {
        return Err("audio_size".into());
    }
    let path = if format == "wav"
        && fs::read(source)
            .is_ok_and(|b| super::library::sniff(&b).is_ok_and(|(_, ext)| ext == "wav"))
    {
        source.to_path_buf()
    } else {
        let (codec, extension) = match format {
            "wav" => ("pcm_s16le", "wav"),
            "mp3" => ("libmp3lame", "mp3"),
            "ogg" => ("libopus", "ogg"),
            "flac" => ("flac", "flac"),
            _ => return Err("audio_format".into()),
        };
        let executable = ffmpeg().ok_or("audio_converter_missing")?;
        let destination = stage.join(format!("converted.{extension}"));
        let mut command = tokio::process::Command::new(executable);
        command
            .args([
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-n",
                "-protocol_whitelist",
                "file,pipe",
                "-i",
            ])
            .arg(source)
            .args(["-map", "0:a:0", "-vn", "-map_metadata", "-1", "-c:a", codec])
            .arg(&destination)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000 | 0x4000);
        let mut child = command.spawn().map_err(|_| "audio_converter_missing")?;
        let result = tokio::select! {biased;_=stop.notified()=>Err("audio_cancelled"),_=tokio::time::sleep(Duration::from_secs(120))=>Err("audio_timeout"),r=child.wait()=>r.map_err(|_|"audio_conversion")};
        if result.is_err() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        if !result.map_err(str::to_owned)?.success() {
            return Err("audio_conversion".into());
        }
        destination
    };
    if !fs::metadata(&path)
        .is_ok_and(|m| m.len() > 0 && m.len() <= super::library::MAX_BYTES as u64)
    {
        return Err("audio_size".into());
    }
    let bytes = fs::read(path).map_err(|_| "audio_storage")?;
    let (_, ext) = super::library::sniff(&bytes)?;
    if ext != format {
        return Err("audio_invalid_format".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_converter_does_not_advertise_impossible_wav_export() {
        assert_eq!(available_export_formats(Some("WAV"), false), vec!["wav"]);
        assert!(available_export_formats(Some("MP3"), false).is_empty());
        assert!(available_export_formats(Some("FLAC"), false).is_empty());
        assert_eq!(
            available_export_formats(Some("MP3"), true),
            vec!["wav", "mp3", "ogg", "flac"]
        );
    }
}
