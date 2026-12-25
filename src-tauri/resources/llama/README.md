# llama.cpp runtime for CosmoCode 0.6.2

Local text and image-input inference uses a compatible Windows x64 llama-server executable and its matching backend DLLs. A running Ollama service is not required. Model weights are downloaded separately.

## Install and discover

The application installs the pinned official ggml-org/llama.cpp `b13368` Windows x64 runtime into `UserData/runtime/llama`, verifying asset sizes and SHA-256 before bounded extraction and capability checks. CPU, Vulkan, and CUDA 12.4 with matching cudart assets are supported. Additional pinned CUDA 13.5, ROCm, SYCL and OpenVINO variants are selected only after compatible hardware/runtime checks; these variants have not all been hardware-tested. Alternatively, provide a compatible local installation. Do not mix executable and backend DLLs from different builds.

Runtime discovery checks COSMOCODE_LLAMA_SERVER, packaged resources/llama, the checkout's resources/llama in debug builds, UserData/runtime/llama, common Windows installation folders, and PATH. A llama-server executable installed with Ollama can also be reused without starting Ollama. COSMOCODE_DISABLE_OLLAMA_RUNTIME disables that candidate.

## Compatibility checks

The backend probes --help and --version, requires --api-key, --jinja and --alias, and rejects a detected build older than b4800. Other flags, including GPU selection and projector support, are detected from the installed executable. Model architecture support depends on that llama.cpp build.

The executable SHA-256 forms part of its runtime identity. The current implementation does not enforce the former compiled executable/DLL SHA-256 allowlist. Record the exact runtime build and source when preparing a distribution, and retain its required notices. Application dependency preparation has separate pinned assets and checks.

## Supported tasks

The active backend produces text and can accept images when both the runtime and the model have the required support and projector files. EngineCapabilities describes these abilities. Image creation uses a separate stable-diffusion.cpp backend, not this text runtime. Audio and video generation are not implemented by this backend; modality identifiers alone do not establish support.

No llama.cpp binaries are committed in this directory. See [architecture](../../../docs/architecture.md) and [release checks](../../../docs/releases.md) for packaging and validation.

Vision projectors are optional companions, not universal family-wide files. The app validates a declared model-specific pairing, immutable revision, actual file metadata and digest, or an explicitly confirmed local binding. It does not download a projector based on the model family or filename alone. The interface must not report confirmed image input if the file or runtime support is missing. Actual image inference requires suitable local hardware, weights and projector.

Optional MTP detection uses bounded GGUF metadata and actual runtime support. Separately downloadable heads require exact publisher pairing evidence and verified files; ordinary draft models are not advertised as MTP. Resource and quality gates apply even when a head is present. See [architecture](../../../docs/architecture.md) for context and KV precision limits.
