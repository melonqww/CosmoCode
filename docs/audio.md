# Audio in CosmoCode 0.7.0

Audio generation supports music and sound effects through the optional CPU audio.cpp runtime. The curated catalog exposes 24 compatible GGUF packages across six engine families: Stable Audio, ACE-Step, HeartMuLa, MOSS SoundEffect, Magenta RealTime 2 and 3. The catalog previews exact file size, immutable revision, hash and license before downloading or importing compatible weights. An unavailable or unsupported model is not marked ready. The runtime and weights are separate from the installer and are never fetched automatically.

Music generation may support original lyrics when advertised by the selected model. Configure duration and output format in the model controls. Generative quality, runtime speed and memory vary by model and device.

## Audio input

Attach a supported audio file in a chat or Obsidian. Compatible API multimodal models receive WAV/MP3 directly when their verified protocol and metadata allow it; otherwise CosmoCode uses the local Whisper speech recognition model to produce a transcript for a text model. Whisper is configured separately and serves transcription, not audio output. Audio context costs for direct API input are estimates.

The attachment size limit is 25 MiB. Local audio decoding is limited to ten minutes and up to two channels. The same checks apply to the picker and drag-and-drop. Speech transcription, token budgeting and native file-hash verification have cancellation boundaries.

## Storage and export

Generated audio is saved with managed identifiers and metadata, appears in chat, Storage and Created, and is opened with lazy playback. Download the original or export to WAV, MP3, OGG or FLAC when the system's existing FFmpeg converter supports the requested format. FFmpeg and model weights are not bundled.

If a managed audio.cpp model loses its weight, the catalog displays an incomplete installation. Confirm removal of those managed files, then import or download again. Files outside that installation and unexpected files inside it are not deleted.

The audio.cpp runtime archive is pinned, SHA-256 verified and installed on demand. Model and runtime licensing are independent; review the publisher's terms before installation. GPU inference and music or sound effects quality depend on the model and runtime; metadata checks are not proof of actual inference for every catalog entry.
