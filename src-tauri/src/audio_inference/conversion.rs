//! On-demand audio encoding with an existing system FFmpeg. No codec runtime is
//! bundled or downloaded automatically. Outputs are validated before publishing.
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::Notify;
pub(crate) fn ffmpeg() -> Option<PathBuf> {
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
pub(super) fn read_bounded_audio(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    if super::is_reparse(path)
        || !fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() > 0 && m.len() <= limit as u64)
    {
        return Err("audio_size".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| "audio_storage")?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "audio_storage")?;
    if bytes.len() > limit {
        return Err("audio_size".into());
    }
    super::library::sniff(&bytes)?;
    Ok(bytes)
}
const EXPORT_MAX_BYTES: usize = 128 * 1024 * 1024;
pub async fn convert_file(
    source: &Path,
    format: &str,
    stage: &Path,
    stop: &Notify,
) -> Result<Vec<u8>, String> {
    convert_with_limit(source, format, stage, stop, super::library::MAX_BYTES).await
}
pub async fn convert_file_for_export(
    source: &Path,
    format: &str,
    stage: &Path,
    stop: &Notify,
) -> Result<Vec<u8>, String> {
    convert_with_limit(source, format, stage, stop, EXPORT_MAX_BYTES).await
}
async fn convert_with_limit(
    source: &Path,
    format: &str,
    stage: &Path,
    stop: &Notify,
    limit: usize,
) -> Result<Vec<u8>, String> {
    tokio::select! {biased;_=stop.notified()=>return Err("audio_cancelled".into()),_=std::future::ready(())=>{}}
    let input = read_bounded_audio(source, super::library::MAX_BYTES)?;
    let (_, source_format) = super::library::sniff(&input)?;
    if source_format == format {
        return Ok(input);
    }
    let input_path = stage.join(format!("verified-input.{source_format}"));
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&input_path)
        .and_then(|mut f| f.write_all(&input))
        .map_err(|_| "audio_storage")?;
    drop(input);
    let path = {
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
                "-f",
                source_format,
                "-i",
            ])
            .arg(&input_path)
            .args(["-map", "0:a:0", "-vn", "-map_metadata", "-1", "-c:a", codec])
            .args(["-fs", &(limit + 65536).to_string()])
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
    let bytes = read_bounded_audio(&path, limit)?;
    let (_, ext) = super::library::sniff(&bytes)?;
    if ext != format {
        return Err("audio_invalid_format".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn rejects_playlist_and_preserves_bounded_large_wav_export() {
        let directory =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), ".audio-export-test-")
                .unwrap();
        let fake = directory.path().join("playlist.mp3");
        fs::write(&fake, b"#EXTM3U\nfile:///unrelated/private/file.wav\n").unwrap();
        assert!(
            convert_file_for_export(&fake, "wav", directory.path(), &Notify::new())
                .await
                .is_err()
        );
        let Some(ffmpeg) = ffmpeg() else {
            eprintln!("FFmpeg unavailable: skipped real silence fixture");
            return;
        };
        let mp3 = directory.path().join("silence.mp3");
        let mut cmd = std::process::Command::new(ffmpeg);
        cmd.args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=44100:cl=stereo",
            "-t",
            "300",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "64k",
        ])
        .arg(&mp3);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        assert!(cmd.status().unwrap().success());
        let stage =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), ".audio-export-test-")
                .unwrap();
        let result = convert_file_for_export(&mp3, "wav", stage.path(), &Notify::new())
            .await
            .unwrap();
        assert!(result.len() > super::super::library::MAX_BYTES);
        assert!(result.len() <= EXPORT_MAX_BYTES);
        assert_eq!(super::super::library::sniff(&result).unwrap().1, "wav");
        let stage =
            crate::runtime_install::TempDir::new(&std::env::temp_dir(), ".audio-export-test-")
                .unwrap();
        assert_eq!(
            convert_file(&mp3, "wav", stage.path(), &Notify::new())
                .await
                .unwrap_err(),
            "audio_size"
        );
    }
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
