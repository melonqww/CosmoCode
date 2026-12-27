//! Isolated native smoke: sound artifact pipeline, speech recognition and optional
//! generative audio runtime. No text-to-speech or model weight downloads.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{fs, path::PathBuf};

fn require(ok: bool, message: &str) -> Result<(), String> {
    if ok {
        Ok(())
    } else {
        Err(message.into())
    }
}

pub fn start(app: &tauri::AppHandle, fixtures: PathBuf) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result: Result<Value,String> = async {
            require(crate::verification_mode(),"Verification profile required")?;
            let root=crate::storage::root(&app)?;
            let speech=root.join("speech");
            fs::create_dir_all(&speech).map_err(|e|e.to_string())?;
            fs::copy(fixtures.join("models/ggml-base.bin"),speech.join("ggml-base.bin")).map_err(|e|e.to_string())?;
            // Existing recorded fixture is used solely to test input transcription,
            // artifact persistence and codec conversion, not speech generation.
            let wave=fs::read(fixtures.join("en-1-canonical.wav")).map_err(|e|e.to_string())?;
            let record=library::save(&app,"audio-smoke-chat","audio-gen:fixture","Audio storage verification fixture",&wave,None,library::wav_duration(&wave))?;
            let data=library::read_generated_audio(app.clone(),record.path.clone())?;
            require(data.starts_with("data:audio/wav;base64,"),"Invalid WAV read")?;
            require(library::list_stored_audio(app.clone(),Some("audio-smoke-chat".into()))?.iter().any(|v|v.path==record.path),"Artifact not persisted")?;
            require(library::list_stored_audio(app.clone(),Some("different-chat".into()))?.is_empty(),"Cross-chat leak")?;
            require(library::read_generated_audio(app.clone(),"../secret".into()).is_err(),"Traversal accepted")?;
            require(library::read_generated_audio(app.clone(),"audio-smoke-chat/deleted.wav".into()).is_err(),"Missing file accepted")?;
            require(crate::speech::transcribe_speech(app.clone(),"bad-audio".into(),STANDARD.encode(b"not a wave")).await.is_err(),"Corrupt audio accepted")?;
            let mut silence=wave.clone();silence[44..].fill(0);
            require(crate::speech::transcribe_speech(app.clone(),"silent-audio".into(),STANDARD.encode(silence)).await.as_ref().err().is_some_and(|e|e=="speech_empty"),"Silence produced fabricated speech")?;
            let transcript=crate::speech::transcribe_speech(app.clone(),"audio-smoke-asr".into(),STANDARD.encode(&wave)).await?;
            require(transcript.to_lowercase().contains("document"),"Actual audio not transcribed")?;
            let stop=Notify::new();stop.notify_one();
            require(hash_cancellable(std::path::Path::new("never-open"),&stop).await.as_ref().err().is_some_and(|e|e=="audio_cancelled"),"Cancelled hash opened file")?;
            let unsupported=AudioRequest{job_token: None, batch_count:None, request_id:"disabled-tts".into(),chat_id:"verify".into(),model:"piper:legacy".into(),prompt:"Test".into(),output_format:Some("wav".into()),duration:None,lyrics:None};
            require(generate_audio(app.clone(),unsupported).await.as_ref().err().is_some_and(|e|e=="audio_protocol_unsupported"),"Removed TTS route accepted")?;
            require(audio_model_capabilities(app.clone(),"api:openai:tts-1".into())["generator"]==false,"Dedicated speech model advertised")?;
            let audio_root=library::root(&app)?;
            let path=library::confined(&audio_root,&record.path)?;
            let conversion_root=crate::runtime_install::TempDir::new(&root,".verify-encoding-")?;
            let mut formats=vec![];
            for format in conversion::formats(){
                let stage=conversion_root.path().join(format);fs::create_dir(&stage).map_err(|e|e.to_string())?;
                let result=conversion::convert_file(&path,format,&stage,&Notify::new()).await?;
                require(library::sniff(&result)?.1==format,"Wrong converted format")?;
                formats.push(json!({"format":format,"bytes":result.len()}));
            }
            let runtime_report=generative::verify_native(&app,&fixtures).await?;
            fs::remove_file(path).map_err(|e|e.to_string())?;
            require(!library::list_stored_audio(app.clone(),None)?.iter().any(|v|v.path==record.path),"Deleted artifact remained usable")?;
            Ok(json!({"ok":true,"checks":["typed-wav-read","artifact-persistence","chat-scope","traversal-denial","missing-file","corrupt-audio","digital-silence","actual-transcription","native-hash-cancellation","retired-tts-rejection","api-tts-not-advertised","external-delete-recovery"],"fixtureArtifact":record,"transcript":transcript,"isolation":"verification-profile-only","scope":"native command path; artifact input fixture, no generated music","optionalMusicAndSound":runtime_report,"actualFormatConversions":formats}))
        }.await;
        let report = match result {
            Ok(v) => v,
            Err(e) => json!({"ok":false,"error":e}),
        };
        let _ = fs::write(
            fixtures.join("native-audio-report.json"),
            serde_json::to_vec_pretty(&report).unwrap_or_default(),
        );
        app.exit(if report["ok"] == true { 0 } else { 1 });
    });
}
