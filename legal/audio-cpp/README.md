# Optional audio.cpp adapter provenance

audio.cpp v0.9.9 by ShugoAI LLC, Apache-2.0; see LICENSE. The pinned upstream
source is [commit 488cdc6](https://github.com/0xShug0/audio.cpp/tree/488cdc6f4b2e16ce01f000c5d93e717e70c0ff76).
The included Stable Audio package spec comes from that commit's
`model_specs/stable_audio.json`. The remaining included package specs (ACE-Step, MOSS-SoundEffect, HeartMuLa, Magenta RT 3 and RT 2) also come from the same pinned distribution. The optional Windows CPU portable archive is
`audio-v0.9.9-bin-windows-x64-cpu-portable.zip` from the official
[release](https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.9).
It is 42,075,187 bytes, SHA-256
`ff5bd6f59d5ab11b765f0b1253df74da63b4edf153845d68064ddfa2decc410f`.
The exact retained CLI/DLL/spec/LICENSE hashes are recorded in
`src-tauri/src/audio_inference/audiocpp_runtime_manifest.json`.
The application does not redistribute this runtime in the installer; it
downloads the official archive only on explicit request, verifies it, and
retains the license alongside the executable. The runtime's dependencies
remain subject to their own license terms.

The separately downloaded Stable Audio 3 weights are subject to the applicable
[Stability AI license](https://github.com/Stability-AI/stable-audio-3).
Powered by Stability AI. The repository and immutable file revision, exact
byte count/SHA-256 and model-specific license link are presented before
download. No model weights or generated audio examples are distributed here.

System FFmpeg may be used only if already installed; it is not bundled
or silently installed, and its applicable distribution/license terms remain
separate.

The individual publisher licenses are independent of the runtime: [ACE-Step](https://github.com/ace-step/ACE-Step-1.5) (MIT), [MOSS-SoundEffect](https://github.com/OpenMOSS/MOSS-SoundEffect) (Apache-2.0), [HeartMuLa](https://github.com/HeartMuLa/heartlib) (Apache-2.0), [Magenta RT](https://github.com/magenta/magenta-realtime) (CC BY 4.0 for model weights). Review the precise selected model license shown before download. No automatic model download is performed.