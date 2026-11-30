# Local voice input

Whisper.cpp 1.8.3 Windows x64 CPU binaries from the official upstream release.
Only whisper-cli and its whisper/ggml CPU DLLs are distributed. SDL2, GPU DLLs, server and streaming executables are excluded.

Whisper.cpp/ggml: MIT; miniaudio and stb_vorbis: MIT options selected. Their upstream headers are preserved with full license texts.
Multilingual Whisper base weights originate from OpenAI Whisper (MIT), converted to ggml by ggerganov. Weights download separately into user application data, with SHA-256 verification. They are not CosmoCode-trained weights.

Exact URLs and binary/archive/model checksums: tools/whisper-provenance.json. This records official binary provenance; it is not a claim of a locally reproduced upstream build.
