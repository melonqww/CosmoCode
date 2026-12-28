<p align="center">
  <a href="https://github.com/melonqww/CosmoCode">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="assets/banner-light.svg">
      <img src="assets/banner-dark.svg" alt="CosmoCode — Your personal AI workspace" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <strong>CosmoCode — Your personal AI workspace.</strong><br>
  <em>Local and cloud models. Your knowledge, your tools, your machine.</em>
</p>

<p align="center">
  <a href="README.md"><strong>English</strong></a> · <a href="README.ru.md">Русский</a>
</p>

<p align="center">
  <a href="https://github.com/melonqww/CosmoCode/releases"><strong>Download Windows Beta</strong></a> ·
  <a href="https://github.com/user-attachments/assets/43244bbf-8a09-4304-bd4d-6d29f17c5c48">Trailer</a> ·
  <a href="docs/architecture.md">Architecture</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="LICENSE">MIT License</a>
</p>

---

CosmoCode is an open-source Windows desktop workspace for everyday thinking, research, writing, documents, notes, and software work. Run local GGUF models through CosmoCode’s llama.cpp engine, or connect your own cloud API keys — all in one quiet interface that keeps your projects, files, and Obsidian vault close at hand.

https://github.com/user-attachments/assets/3afd367c-2689-47bc-bca4-0f52862e1fdf

<p align="center">
  <img src="assets/screenshots/workspace-en.png" alt="CosmoCode main workspace" width="100%">
</p>

---

## Why CosmoCode

CosmoCode is designed around the practical questions that actually matter on a personal machine: *Will this model run well on my hardware? What is inside my context window right now? What files did the assistant touch?*

### Hardware-aware model discovery

Picking a local model usually means guessing quantization names and waiting through multi-gigabyte downloads only to get two tokens per second.

CosmoCode includes a Hugging Face GGUF catalog that evaluates models against your hardware before you download them:

- **Estimated speed before download** — approximate tokens-per-second forecasts per quantization, refined over time using your own measured runs.
- **Filter by target speed and fit** — filter by minimum tok/s, parameter count, disk size, task type, and hide incompatible or gated quantizations.
- **Fine-grained runtime control** — adjust CPU threads, GPU layers, batch settings, memory reserves, and context limits.
- **Resumable downloads** — pause, resume, and verify downloaded weights with live throughput and ETA.

<p align="center">
  <img src="assets/screenshots/model-catalog-en.png" alt="CosmoCode model catalog with speed estimates and hardware filters" width="100%">
</p>

*Speed estimates are approximate and depend on context length, KV-cache placement, and system load.*

### A workspace, not just a chat

- **Local and cloud in one place** — switch freely between local GGUF models and API providers (OpenRouter, Google Gemini, OpenAI, DeepSeek, xAI Grok, or any OpenAI-compatible endpoint).
- **Structured organization** — group chats into folders and multi-folder projects, branch conversations into forks, and jump across long threads with the message rail.
- **Documents and personal notes** — keep important files in a central document and image library alongside rich personal notes, ready to reference in any conversation.

<p align="center">
  <img src="assets/screenshots/library-en.png" alt="CosmoCode document library, personal notes, and Obsidian tabs" width="100%">
</p>

### Native Obsidian integration

Connect your local Obsidian vault directly inside CosmoCode:

- Browse folders, search notes, edit Markdown with YAML frontmatter properties, and inspect rich previews (callouts, highlights, interactive checkboxes, clickable wikilinks, embedded images).
- Use the **Obsidian mini-chat** — a draggable, resizable assistant dock with dedicated vault tools to search, read, create, append, organize folders, and attach images to notes.
- Optionally recall relevant vault notes as background reference context in your main chats (can be disabled in settings).

<p align="center">
  <img src="assets/screenshots/obsidian-vault-en.jpg" alt="CosmoCode Obsidian vault integration and agentic mini-chat" width="100%">
</p>

### Beyond text conversations

- **Agent tools for local projects** — search code (`ripgrep`), read/edit files, apply multi-file unified diffs (`apply_patch`), inspect Git state, run background command sessions (`process_session`), and query semantic LSP navigation (`code_intelligence` for TypeScript/JavaScript and optional `rust-analyzer`).
- **Documents & structured output** — read and generate PDF, DOCX, PPTX, and XLSX files (typed cells, bounded range/search reads, cross-sheet formulas and verified totals); render interactive charts, tables, LaTeX math, and chemistry blocks.
- **Web search without mandatory API keys** — search via open public APIs or a user-configured SearXNG instance, plus direct web page reading.
- **MCP servers and Skills** — discover, install, and manage local Model Context Protocol servers and reusable instruction skills.

<p align="center">
  <img src="assets/screenshots/document-generation-en.jpg" alt="CosmoCode generating a formatted DOCX document with an inline artifact card" width="100%">
</p>

<p align="center">
  <img src="assets/screenshots/mcp-catalog-en.png" alt="CosmoCode MCP server catalog" width="100%">
</p>

### Transparency and control

- **Context visibility** — inspect how much of your context window is used by system instructions, memory summaries, and conversation history.
- **Dedicated compaction model** — configure a separate local or API model to summarize long conversations.
- **Usage and cost tracking** — monitor token counts, live local generation speed, and estimated API costs per request and per chat.
- **Explicit approvals and rollback** — choose tool access modes, review diffs, and restore files from automatic checkpoints before edits.

<p align="center">
  <img src="assets/screenshots/tokens-context-en.png" alt="CosmoCode context composition, token usage, and local generation speed" width="100%">
</p>

---

## Quick start (Windows x64 Beta)

CosmoCode is currently in **beta (`0.9.0`)** and targets **Windows x64**.

1. **Download the installer** — get the `-setup.exe` from [GitHub Releases](https://github.com/melonqww/CosmoCode/releases) and verify its SHA-256 checksum against `SHA256SUMS.txt` from the same release. *(GitHub source archives contain source code only.)*
2. **Install** — setup includes bundled adapters and runtime resources. If WebView2 or the x64 Microsoft Visual C++ Runtime are missing or outdated, setup downloads hash-verified packages from Microsoft (requires Internet access and may require Windows administrator approval). You can choose whether CosmoCode starts at Windows sign-in.
3. **Connect a model**:
   - *Local:* install a compatible llama.cpp runtime from the application when prompted, then download a GGUF model from the built-in catalog. Existing compatible weights in a local Ollama store can also be reused without starting Ollama.
   - *Local image/audio/video:* install the respective optional engines in **Computer & context** and choose compatible model variants in the catalog.
   - *Cloud API:* open **Settings → Model settings**, enter your provider URL, save the API key using the write-only field, and enable the models you want to use.
4. **Add a project folder** (optional) — attach one or more folders when you want the assistant to search or edit files. Review your access mode first and start with a test folder or a Git-tracked repository.

> **Beta notes:** Current beta installers may be unsigned; check the release notes for signing status and do not bypass Windows security warnings for unverified files. Export important chats and back up project files before testing new builds.

---

## What's new in 0.9.0

- **Subagents in every chat:** ordinary conversations and projects share the Subagents and Created panels. Delegate to compatible local or configured API text, image, sound and video models; inspect status, progress, replies and saved results from the parent chat.
- **Scoped delegation:** explicit attachments and saved media references only; ordinary children do not inherit project roots or sibling chats. Verified native video input and cloud approval remain required. The parent receives real artifact references without silently treating metadata as media.
- **Continuity and stability:** correctly persist child progress, prevent simultaneous continuation and late resurrection after deletion, retain completed outputs when stopping or switching chats, and refresh the local model inventory before reporting a model missing on startup.
- **Model and catalog fixes:** recognize the verified Qwen Image 2.1 GGUF architecture, correct restored MCP catalog status without removing installed packages, and improve regression coverage of scope, recovery and media handoff.

See the [0.9.0 beta release notes](docs/release-notes/0.9.0.md) and [agent workspace guide](docs/agent-workspace.md).

## What's new in 0.8.0

- **Video generation:** optional local stable-diffusion.cpp video recipes (10 curated model recipes, 115 pinned variants) and supported Google Gemini Omni and OpenRouter video APIs; no bundled weights or automatic paid requests. Text-to-video and reference-image generation are offered only where supported.
- **Video workspace:** model-specific output and sampling controls, real progress or indeterminate waiting, measured timing, a themed WebM/MP4 player, download, scoped attachment, and Open in File Explorer. Saved video appears in chat, Created and Storage.
- **Native video understanding:** attach supported MP4/WebM clips only to verified video-capable local or cloud models. The app does not silently substitute frames, transcripts or another model. Cloud disclosure requires approval.
- **Projects and recovery:** delegate video generation to a compatible subagent; saved clips link back to the parent. Durable provider job receipts support recovery without blind duplicate paid submissions.
- **Reliability and compatibility:** metadata-driven provider discovery and supported local-engine checks, safer media/job handling, consistent model settings, and stronger cancellation, scope and resource scheduling checks.

See the [0.8.0 beta release notes](docs/release-notes/0.8.0.md) and [video guide](docs/video.md).

## What's new in 0.7.1

- **Music and sound effects:** optional local audio.cpp v0.9.9 (CPU), 24 pinned GGUF variants in 12 model cards across six families, and supported cloud ElevenLabs Music/SFX and Google Lyria music. Install only the applicable model and runtime; cloud generation may incur charges.
- **Audio generation in chat:** choose format, supported duration and up to four sequential local clips from the bottom model picker. Actual Stable Audio pipeline progress, saved result players and measured per-model timing; other engines/synchronous APIs show indeterminate progress unless counters are verified.
- **Audio input and files:** compatible OpenAI/OpenRouter audio inputs receive validated WAV/MP3 attachments; other models can receive a local Whisper speech transcript. Saved audio appears in Storage and the chat's Created panel, supports original download and optional FFmpeg conversion. Generated audio metadata, not raw sound, is included automatically in model history.
- **Unified model catalog:** common text/image/audio cards, real quantization choices, one localized size, separate publisher-required consent and large-download confirmation. All three local engines share Computer & context. Includes 39 image recipes and 177 primary variants and wider MTP companion discovery.
- **Project agents:** delegate to a ready local audio model or supported configured API audio model; audio is stored in its child chat and linked to the parent. Cloud delegation requires approval. Cross-chat audio bytes are not automatically shared.
- **Reliability:** cancel preparation, inference and series safely, preserve completed outputs, reject disabled API models and unsupported/empty audio replies, fix long WAV exports, material loading, native SQLite startup contention and Windows CI checks.
- **Live text follow-ups:** add instructions while a text-model task is working; requests are retained and delivered at safe model/tool boundaries with measured active durations.

See the [0.7.1 beta release notes](docs/release-notes/0.7.1.md) and [original 0.7.0 beta notes](docs/release-notes/0.7.0.md).

## What's new in 0.6.1

- Curated local image catalog: 33 documented recipes, 168 GGUF/checkpoint/split weight variants, exact model-specific companion files.
- Measured per-image generation time (instead of token throughput), with no estimate before valid local observations.
- Automatic permitted Storage retrieval in Obsidian, plus ordered data-access controls and a styled keyboard-accessible dialog.

See the [0.6.1 release notes](docs/release-notes/0.6.1.md).

## What's new in 0.6.0
- **More compact model context** with relevant tool schemas, bounded retrieval, exact source and artifact references, and retained active-task recovery state.
- **Model-specific optional vision projectors**: compatible catalog Qwen3.5 2B/4B/9B GGUF installations can identify and retrieve pinned companion files. Missing or invalid projectors leave compatible text inference available instead of falsely advertising image understanding.
- **Obsidian knowledge and Storage**: bounded lexical and corpus-local semantic retrieval with linked-note context, exact source references, and reuse of permitted saved images/documents in notes without manually attaching the originating chat.
- **Fine-grained agent access**: project, chat and vault exclusions, attachment/material and knowledge access controls, and user-editable notes even when the assistant cannot access them. Restricted routes fail closed or disable incompatible unrestricted tools.
- **On-demand Test environment**: per-chat disposable files, 1–1024 MiB logical payload capacity, isolated typed Node.js/Node tests and supported local Python, exact approved HTTPS text fetch, no arbitrary shell or package installation inside the environment.
- **Read-only agent browser**: uses an already installed, verified machine-wide Chrome or Microsoft Edge, with conditional Brave compatibility probing. A fresh disposable profile renders reconstructed inert markup; missing or incompatible browsers leave the ordinary page reader available. No browser binary is included in setup.

See the [0.6.0 release notes](docs/release-notes/0.6.0.md), [architecture](docs/architecture.md), [agent workspace](docs/agent-workspace.md) and [storage documentation](docs/storage.md) for actual checks and limitations.

## Supported platforms and models

| Area | Current support |
| --- | --- |
| **Operating system** | Windows x64 (Tauri 2 + WebView2) |
| **Local inference** | Native CosmoCode engine powered by a [verified llama.cpp runtime](src-tauri/resources/llama/README.md) with direct GGUF library & Hugging Face support (and read-only reuse of existing local GGUF stores). Weights and optional runtime binaries are separate downloads. |
| **Cloud APIs** | OpenRouter, Google Gemini, OpenAI, DeepSeek, xAI Grok, and custom OpenAI-compatible endpoints (billed directly by your provider) |
| **Voice and audio** | Local Whisper CPU speech transcription, verified provider audio input, optional audio.cpp and supported cloud music/sound generation, playback and export. See [Audio](docs/audio.md). |

Model capabilities — including tool calling, reasoning controls, and context limits — depend on the selected model, provider, and runtime version. Speed and cost figures shown in the app are estimates and may differ from actual performance or provider billing.

---

## Privacy, data, and security boundaries

- **Local-first storage:** Chats, notes, preferences, and checkpoints are stored locally in `%LOCALAPPDATA%/CosmoCode/UserData` (SQLite). API keys are protected using Windows DPAPI tied to your Windows account and selected by provider identifier in native code rather than returned to the interface. Portable profile exports intentionally omit API keys.
- **External network access:** Cloud API requests can include your conversation, attachments, project files, and retrieved Obsidian notes. Web search, Hugging Face catalog queries, model downloads, and external integrations also contact network services even when chat inference runs locally.
- **Not an OS sandbox:** Tool access modes control confirmation prompts, not operating-system isolation. Approved shell commands, LSP servers, and MCP servers run with your Windows user account's privileges. Review unfamiliar skills, MCP servers, documents, and web content before granting access.

For full details, see [SECURITY.md](SECURITY.md) and [docs/storage.md](docs/storage.md).

---

## Build from source

Prerequisites on **Windows x64**: Node.js **24.13.1** (pinned by adapter preparation), Rust MSVC toolchain, Microsoft C++ Build Tools, and WebView2 Runtime. Initial setup requires Internet access.

```powershell
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
npm run build:adapters
npm run tauri dev
```

For testing, offline regression suites, and release packaging, see [CONTRIBUTING.md](CONTRIBUTING.md), [docs/testing.md](docs/testing.md), and [docs/releases.md](docs/releases.md).

---

## Contributing and documentation

Contributions, bug reports, and thoughtful feedback are welcome.

- **Start here:** [CONTRIBUTING.md](CONTRIBUTING.md) · [CHANGELOG.md](CHANGELOG.md)
- **Technical docs:** [Architecture](docs/architecture.md) · [Storage](docs/storage.md) · [Testing](docs/testing.md) · [Releases](docs/releases.md) · [Media & release visuals](docs/github-media-kit.md)
- **Bug reports:** Open a reproducible issue in [GitHub Issues](https://github.com/melonqww/CosmoCode/issues) with your app version, model/provider, steps to reproduce, and redacted errors (never include API keys, private notes, or full profiles). Report security vulnerabilities privately following [SECURITY.md](SECURITY.md).

---

## License and third-party components

Original CosmoCode application code is licensed under the [MIT License](LICENSE). Bundled dependencies, fonts, runtimes, model weights, and external services remain under their respective licenses and terms.

See [NOTICE](NOTICE), [third-party legal records](legal/), [dependency inventory](legal/inventory.json), and [distribution report](legal/REPORT.md).

Local format conversion and CSV/TSV support are described in [document conversion](docs/conversion.md).
