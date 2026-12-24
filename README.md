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

CosmoCode is currently in **beta (`0.5.1`)** and targets **Windows x64**.

1. **Download the installer** — get the `-setup.exe` from [GitHub Releases](https://github.com/melonqww/CosmoCode/releases) and verify its SHA-256 checksum against `SHA256SUMS.txt` from the same release. *(GitHub source archives contain source code only.)*
2. **Install** — setup includes bundled adapters and runtime resources. If WebView2 or the x64 Microsoft Visual C++ Runtime are missing or outdated, setup downloads hash-verified packages from Microsoft (requires Internet access and may require Windows administrator approval). You can choose whether CosmoCode starts at Windows sign-in.
3. **Connect a model**:
   - *Local:* install a compatible llama.cpp runtime from the application when prompted, then download a GGUF model from the built-in catalog. Existing compatible weights in a local Ollama store can also be reused without starting Ollama.
   - *Cloud API:* open **Settings → Model settings**, enter your provider URL, save the API key using the write-only field, and enable the models you want to use.
4. **Add a project folder** (optional) — attach one or more folders when you want the assistant to search or edit files. Review your access mode first and start with a test folder or a Git-tracked repository.

> **Beta notes:** Current beta installers may be unsigned; check the release notes for signing status and do not bypass Windows security warnings for unverified files. Export important chats and back up project files before testing new builds.

---

## What's new in 0.5.1

- **A focused image viewer** with centered images, a left thumbnail strip, navigation, zoom and a shared right-side editor.
- **Created materials in ordinary chats and projects**, with custom date, media-type, producing-model and author filters, user attachments and edit versions, without mixing conversations.
- **Images available to the assistant in their own chat**: ask to reuse a saved image in a document without a separate Use image control or a project folder. Confirmed vision models can inspect pixels; text-only models receive metadata.
- **Documents, charts and a saved plan together** through independent plus-menu selections, with separate verified completion checks.
- **Clearer document-tool recovery**, simpler schemas for models up to 4B, concrete validation feedback and bounded invalid-call retries. Unrelated document schemas are deferred, and conversation compaction retains active tool state and artifact references. Model/runtime compatibility still varies.
- **More reliable downloads** with bounded automatic retries, resumable partial files, integrity checks, model-readiness guards and completion notifications. Closing to the tray keeps transfers active; fully exiting asks for confirmation.
- **Distinct image variants** through per-image seeds for local generation and varied English instructions for API requests. Open completed images immediately and continue unfinished variants without losing completed outputs.
- **Windows CI path fixes** for temporary-directory aliases and better failure diagnostics.

Completion notifications are suppressed for the active visible chat. Image previews and rendering use bounded caches to reduce overhead without changing saved originals.

See [release notes](docs/release-notes/0.5.1.md) and the [image workflow](docs/images.md) for checks and limitations.

## Supported platforms and models

| Area | Current support |
| --- | --- |
| **Operating system** | Windows x64 (Tauri 2 + WebView2) |
| **Local inference** | Native CosmoCode engine powered by a [verified llama.cpp runtime](src-tauri/resources/llama/README.md) with direct GGUF library & Hugging Face support (and read-only reuse of existing local GGUF stores). Weights and optional runtime binaries are separate downloads. |
| **Cloud APIs** | OpenRouter, Google Gemini, OpenAI, DeepSeek, xAI Grok, and custom OpenAI-compatible endpoints (billed directly by your provider) |
| **Voice input** | Local Whisper CPU runtime or supported cloud speech APIs |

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
