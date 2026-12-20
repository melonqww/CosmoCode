# llama.cpp runtime for CosmoCode 0.3.0

Local text and image-input inference uses a compatible Windows x64 llama-server executable and its matching backend DLLs. A running Ollama service is not required. Model weights are downloaded separately.

## Install and discover

The application can install a Windows runtime from the official ggml-org/llama.cpp GitHub releases into UserData/runtime/llama. Alternatively, provide a compatible local installation. Do not mix executable and backend DLLs from different builds.

Runtime discovery checks COSMOCODE_LLAMA_SERVER, packaged resources/llama, the checkout's resources/llama in debug builds, UserData/runtime/llama, common Windows installation folders, and PATH. A llama-server executable installed with Ollama can also be reused without starting Ollama. COSMOCODE_DISABLE_OLLAMA_RUNTIME disables that candidate.

## Compatibility checks

The backend probes --help and --version, requires --api-key, --jinja and --alias, and rejects a detected build older than b4800. Other flags, including GPU selection and projector support, are detected from the installed executable. Model architecture support depends on that llama.cpp build.

The executable SHA-256 forms part of its runtime identity. The current implementation does not enforce the former compiled executable/DLL SHA-256 allowlist. Record the exact runtime build and source when preparing a distribution, and retain its required notices. Application dependency preparation has separate pinned assets and checks.

## Supported tasks

The active backend produces text and can accept images when both the runtime and the model have the required support and projector files. EngineCapabilities describes these abilities. Image, audio and video generation remain future backends; their modality identifiers do not mean that generation is implemented.

No llama.cpp binaries are committed in this directory. See [architecture](../../../docs/architecture.md) and [release checks](../../../docs/releases.md) for packaging and validation.
