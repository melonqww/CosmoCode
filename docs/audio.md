# Audio in CosmoCode 0.9.0

Audio generation supports music and sound effects through the optional CPU audio.cpp runtime. The curated catalog exposes 24 compatible GGUF packages across six engine families: Stable Audio, ACE-Step, HeartMuLa, MOSS SoundEffect, Magenta RealTime 2 and 3. The 24 primary weights are grouped into 12 model cards, with their actual compatible quantization variants and one localized file size using the same card layout as text, image and video models. Exact bytes, immutable revision and hash remain in the installation metadata. Selecting the model name opens technical details and local import. Stable Audio requires explicit acceptance of the Stability AI Community License in the download or import dialog, not on the card; permissively licensed ACE-Step, MOSS SoundEffect, HeartMuLa and Magenta models do not ask for an unnecessary acceptance. Downloads over 500 MB require separate exact-size approval, enforced by the native command. The three local runtime engines are managed together in Computer & context, separately from their model weights. An unavailable or unsupported model is not marked ready. The runtime and weights are separate from the installer and are never fetched automatically.

Music generation may support original lyrics when advertised by the selected model. Configure duration and output format in the lower model picker. CosmoCode can generate one to four independent local clips sequentially; cloud calls remain one clip per request. A duration slider is offered only where the selected model accepts duration. The player shows the actual result duration and file size. Small visible results load lazily for playback; large outputs require the playback click. Generative quality, runtime speed and memory vary by model and device.

While audio is being generated, the chat shows each clip and its current state. Stable Audio on pinned audio.cpp v0.9.9 reports actual conditioner, synthesis, and decoder completion: 25%, 50%, and 75% mean completed pipeline stages, not percentage of wall-clock time. Only a saved valid artifact is 100%. Other engines and synchronous cloud APIs without verified progress counters are indeterminate. A canceled series keeps completed clips and resumes remaining slots only. Historical successful native timings are stored in the existing speed database separately by device, model identity/runtime/provider, requested duration, format and series count; unknown settings show no estimated time until measured.

## Audio input

Attach a supported audio file in a chat or Obsidian. Compatible API multimodal models receive WAV/MP3 directly when their verified protocol and metadata allow it; otherwise CosmoCode uses the local Whisper speech recognition model to produce a transcript for a text model. Whisper is configured separately and serves transcription, not audio output. Audio context costs for direct API input are estimates.

The attachment size limit is 25 MiB. Local audio decoding is limited to ten minutes and up to two channels. The same checks apply to the picker and drag-and-drop. Speech transcription, token budgeting and native file-hash verification have cancellation boundaries.

## Storage and export

Generated audio is saved with managed identifiers and metadata, appears in chat, Storage and Created, and is opened with lazy playback. Download the original or export to WAV, MP3, OGG or FLAC when the system's existing FFmpeg converter supports the requested format. FFmpeg and model weights are not bundled.

If a managed audio.cpp model loses its weight, the catalog displays an incomplete installation. Confirm removal of those managed files, then import or download again. Files outside that installation and unexpected files inside it are not deleted.

The audio.cpp runtime archive is pinned, SHA-256 verified and installed on demand. Model and runtime licensing are independent; review the publisher's terms before installation. GPU inference and music or sound effects quality depend on the model and runtime; metadata checks are not proof of actual inference for every catalog entry.

## Cloud music and sound generation

The API provider settings also expose **ElevenLabs** and documented **Google Lyria** models. Configure your provider key, then check/load models and select one from the API model picker. No local audio.cpp engine or weight download is required. Model availability depends on the provider account; discovery does not verify paid generation entitlement.

- ElevenLabs `music_v1`, `music_v2`, `music_v2_5`: native music API, MP3, 3–120 seconds in CosmoCode. `eleven_text_to_sound_v2`, `eleven_text_to_sound_v3`: native SFX API, MP3, 0.5–30 seconds.
- Google `lyria-4`, `lyria-3.5`, `lyria-3-clip-preview`: music generation through v1beta Interactions, MP3. Duration is controlled by the prompt/model rather than a slider; the clip model generates short clips. Lyria is not advertised as an SFX or speech model. The older discontinued RealTime model is not available.
- Output bytes are validated and saved using the same chat-scoped audio storage, player, and Created panel as local models. Existing FFmpeg enables export to WAV/OGG/FLAC. Synchronous binary/typed base64 responses are supported according to the selected provider, not arbitrary media URLs or remote job IDs. Unsupported audio in ordinary chat streams fails explicitly.
- API generation can use paid credits. The app does not automatically retry on network failure or cancellation, since the provider may already have charged. API-generated audio is independent of local runtime availability. In ordinary and project chats, a text agent can delegate to a ready local audio model or a configured supported API audio model using `spawn_subagent`; the child audio is linked to the parent message and the Created panel. Cloud audio delegation requires explicit approval before the request.

Provider references: https://elevenlabs.io/docs/api-reference/music/compose , https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert , https://aistudio.google.com/docs/music-generation .

## Scope and verification

Generated files and metadata are stored in managed chat directories. Storage lists generated audio across the workspace; Created is limited to the current chat and explicitly linked subagent output. A chat belonging to a project retains its audio, but audio is not automatically copied into the connected project filesystem or shared as raw sound with unrelated chats. Other models see generated audio metadata in history; attach the downloaded file to a compatible audio-input model to analyze the sound. Whisper can transcribe speech, not reliably describe music or sound effects.

Real Stable Audio Small Music/SFX Q8 generation, native WAV/MP3/OGG/FLAC conversion and storage were checked on Windows. The later QA build generated a two-clip series through the lower model picker, recorded actual stage progress/timing and cancellation, and preserved files after restart. Provider binary/base64 and explicit API failure paths were checked with native local mocks; no live Google or ElevenLabs generation was verified. Project/subagent linkage is covered by the agent fixture; complete live project/raw-audio handoff is not verified. See the beta.2 build record.

Ordinary and project subagents can generate supported audio and return saved references to the parent. The parent may explicitly forward a saved audio ID/path or its own attachment to another child. The same input checks and native capability or speech transcription rules apply; a generated reference alone is not evidence the receiving model heard the file.
