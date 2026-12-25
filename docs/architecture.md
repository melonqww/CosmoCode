# Architecture

CosmoCode is a Windows desktop application for everyday tasks, development, and notes. Rust resolves compatible GGUF weights from the application library or existing local Ollama manifests and runs them through a local llama.cpp server. Ollama HTTP is not used for inference, model compatibility, vision metadata, or resource scheduling. The selected API provider serves cloud models. The application stores conversations, assembles context, and supplies tools. Model weights are downloaded separately.

## Subsystems

- `src/main.tsx` and `src/App.tsx`: React startup and routing. UI components are in `src/components/`; shared logic is in `src/lib/`.
- `src-tauri/src/`: native commands, storage, filesystem access, inference, transfers, and Windows integration. Native handlers validate inputs independently of React.
- `tools/`: the Node adapter, MCP, skill catalogs, search, document handling, and build scripts. Checks are in `tools/checks/`.
- `src-tauri/resources/`: application resources. Preparation scripts create adapters and download verified runtimes. The tokenizer assets in `resources/qwen35/` remain in source control; the tokenizer registry can also prepare tokenizers directly from GGUF metadata.
- `legal/`, `LICENSE`, and `NOTICE`: component provenance, licenses, notices, and required source archives.

## Models and context

The Hugging Face catalog works independently of Ollama availability. Application-managed GGUF downloads and read-only reuse of an existing Ollama store are separate sources of local weights. A completed library manifest can expose a chat model as `gguf:<installation-id>/<file>`. Only the first file of a complete shard group is selectable. A compatible, verified model-specific mmproj can supply image input. Supported catalog sources declare pinned projector files; exact GGUF identity, placement, size, SHA-256 and metadata are checked. Missing/invalid projectors withhold image capability while compatible text inference remains available. The runtime resolves the identifier through the manifest and rejects unlisted paths.

The [llama-server runtime](../src-tauri/resources/llama/README.md) is required for local inference and can be installed from the application when absent. Discovery checks an explicit COSMOCODE_LLAMA_SERVER path, application resources, UserData/runtime/llama, common Windows installation folders, and PATH. An installed Ollama llama-server binary is also a candidate unless COSMOCODE_DISABLE_OLLAMA_RUNTIME is set; this does not contact the Ollama service. The backend probes executable version and required flags, rejects detected builds older than b4800, and includes the executable SHA-256 in its runtime identity. It does not enforce the former compiled executable/DLL hash allowlist.

The resource scheduler uses GGUF layer and KV metadata. The direct backend owns one slot on a private loopback port. Windows closes a kill-on-close Job Object on exit. Cancelling a turn drops its HTTP stream. A resident process can serve later requests, including different thinking preferences. Idle expiry and resource pressure coordinate with active model tasks. The token meter consumes stream usage and llama.cpp timings. Tokenizers can be prepared from GGUF headers before inference starts. Counts remain estimates when an exact tokenizer is unavailable. Image processing costs depend on the projector.

For API models, context and reasoning capabilities combine provider metadata with registries such as models.dev. Local models use local engine metadata and compatibility checks. Unknown capability must remain distinct from confirmed lack of support.

Per-request thinking controls can override saved preferences for a subagent without changing the model profile. Local controls are normalized against confirmed model support. At runtime, explicit negative tool capabilities from llama-server's chat template stop tool requests before generation; unknown template capabilities remain eligible for execution. DeepSeek API tool continuation retains assistant reasoning content as required by its [thinking-mode contract](https://api-docs.deepseek.com/guides/thinking_mode/); other API message schemas remain unchanged.

Local model settings expose compatibility history stored in the workspace database. Observations are scoped to exact weights and runtime identity, with older records displayed separately. The history stores operation, status, context and timestamp without prompt contents. A received response or structured call confirms transport behavior, not answer accuracy or successful tool execution. Missing reasoning metadata remains unknown; unverified effort levels are not invented. Runtime installation validates staged files before replacement and restores the previous installation if activation fails.

A request can include instructions, tool schemas, history, attachments, and retrieved task memory. Estimated context usage can differ from provider token counts. Compression can lose information, so original goals and constraints need separate protection. The current task receives relevant initial document schemas and counts the tools actually offered per turn; other capabilities remain discoverable. A bounded active-tool trace preserves paired calls/results, exact artifact/version IDs, verified outcomes, outstanding errors and clarification answers through compaction without rewriting stored originals. Completion checks are scoped to the current request; known preflight failures and uncertain writes have different recovery paths.

## Agent and tool boundaries

`src/lib/agentTools.ts` and its shared modules implement the agent loop. Calls pass through native commands and the Node adapter; MCP servers and skills are separate integrations. Access modes control confirmation behavior. File, web, note, and tool-result content must not expand permissions. Allowed commands run with the user's OS privileges; these modes do not create an OS sandbox.

The main chat and Obsidian chat reuse model, context, tool, and token-accounting modules. Obsidian sessions belong to a vault. Hiding a panel or navigating away must not cancel a running request. Note changes are checked against the original vault and file version.

PDF attachments use `tools/pdf-source.mjs` for indexing, OCR, and bounded page rendering. `tools/pdf-contract.mjs` shares deterministic retrieval and English tool instructions with the frontend. `src/lib/pdfAttachments.ts` binds read requests to attached sources; model arguments never choose a filesystem path. The agent receives bounded excerpts and selected images rather than the complete index. Native history can recover PDF indexes after compression without unpacking binary attachments. DOCX attachments use `tools/docx-source.mjs` for bounded package validation, structural indexing and embedded-image preparation. `tools/docx-contract.mjs` and `src/lib/docxAttachments.ts` share bounded retrieval with the agent. Small complete documents avoid extra text tools; larger documents use block search and continuation. The history source loader restores both PDF and DOCX indexes from the selected chat. See [document support](documents.md) for limits.

Search attribution is retained in tool results and source displays. The native bridge gives the adapter an application-owned metadata cache so Stack Exchange cache and backoff state can survive separate adapter processes. API keys are passed only to the selected keyed provider.

## Images and provider credentials

`src/lib/imageGeneration/` and `src-tauri/src/image_inference/` route image requests to declared API protocols or a separate stable-diffusion.cpp CLI. The gallery/viewer/editor stay inside the application, support both themes, and keep edits as separate raster versions with source and recipe metadata. Basic cutout uses color similarity and user mask strokes, not a downloaded segmentation model. `tools/saved-images.mjs` and `tools/image-materials.mjs` confine saved-image references and embed snapshots into Word/PowerPoint; notes use native file blocks. See [image support](images.md).

Stored API credentials remain DPAPI-protected in native preferences. Bootstrap returns credential-presence/revision metadata, not keys. Chat, image, speech, and provider-metadata commands select credentials by provider identifier and validate their configured endpoint. New key input is write-only; portable exports omit keys. Legacy preference migration preserves saved credentials and rejects incomplete decryption atomically.

`runtime_install.rs` shares bounded verified transfers, ZIP parsing, and owned staging between SD and llama installers. Executable releases are pinned by asset size and SHA-256; Hugging Face model components use immutable repository revisions and LFS digests. Updates require native release metadata, matching downloaded contents, and an integrity receipt before installer launch. These checks do not establish an independent audit or protect against a compromised Windows account.

## Application identity and builds

The current application version is 0.6.1. Persistent user/project memory is shared through `src/lib/persistentMemory.ts` and native `persistent_memory.rs`. `/goal` uses the agent loop to continue multi-step work. Scheduled automations are stored through workspace preferences and dispatched by the running React application; they are not a standalone Windows scheduling service. Native `app_updater.rs` checks and downloads the project's GitHub releases.

The active bundle ID is `io.github.melonqww.cosmocode`, with CosmoCode as the Windows publisher. The shared profile remains at `%LOCALAPPDATA%/CosmoCode/UserData`. Old bundle IDs and preference-key names remain only where needed for data compatibility. Renaming them blindly would disconnect existing settings and conversations.

Debug builds support local development. The release Cargo profile enables optimization, LTO, one codegen unit, and symbol stripping. Vite prepares the frontend for production. These build settings affect the application; model inference performance still depends on the selected llama.cpp build, model settings, and hardware.

## Local artifacts

`Architecture/` holds personal materials, local plans, archives, one-off scripts and tests, and diagnostic reports. It is ignored by Git and must never be committed or pushed. Reusable regression checks remain in the source tree. Standard dependency, build, and runtime resource directories retain their required locations and remain ignored. Historical reports do not verify the current commit.

## GitHub skill collections

Select two or more skills during GitHub import to choose a collection, a combined skill or independent installations. A collection exposes a command such as `/studio` for its index and `/studio:motion` for a specific member. A combined skill uses one command and asks the model to combine relevant sections. Both grouped modes store one versioned package. Independent installations keep their own commands and may succeed individually.

The generated index lists exact `read_skill` arguments. Each member keeps its original instructions and text resources under `sections/<id>/`. Only the selected member's resources are listed on a section read. Imports remain text-only. Discovery shows up to 40 skills per scope. A group accepts up to 256 upstream files and 16 MiB, subject to individual skill and manifest limits. Refresh matches the original folders and preserves user-defined section IDs. A missing member aborts the update. See [the collection implementation](../src-tauri/src/skill_collection.rs).

## Restricted knowledge, test workspaces and browser

Project, chat and vault rules are enforced across native scoped file operations, agent retrieval and material selection. Chat restrictions inherit project denials; scopes may reduce access without erasing the user's visible history. The Obsidian engine combines lexical evidence, corpus-local semantic matching and bounded permitted graph expansion with exact source locations; it does not send the whole vault by default. Existing permitted app Storage material IDs can be resolved and copied into a vault as relative embeds while preserving source bytes and note edits.

The Test environment is an on-demand per-chat storage scope, distinct from the normal project shell. Native path, quota, identity and lifecycle checks govern file operations and user deletion. Supported Node, Node test and local Python programs run with a Windows AppContainer and bounded Job; source snapshots are read-only, stdout is brokered, and direct network and child execution are unavailable. An approved exact public HTTPS broker retrieves bounded text. The browser uses the same broker, reconstructs offline inert markup in a disposable installed Chromium profile and returns verified title/text/links and bounded Chromium diagnostics. Chrome/Edge tested; Brave is conditional and requires a local compatibility probe. See [Agent workspace](agent-workspace.md) for details and limits.
