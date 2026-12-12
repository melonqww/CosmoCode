# Architecture

CosmoCode is a Windows desktop application for everyday tasks, development, and notes. Ollama runs local models; the selected API provider serves cloud models. The application stores conversations, assembles context, and supplies tools. Model weights are downloaded separately.

## Subsystems

- `src/main.tsx` and `src/App.tsx`: React startup and routing. UI components are in `src/components/`; shared logic is in `src/lib/`.
- `src-tauri/src/`: native commands, storage, filesystem access, inference, transfers, and Windows integration. Native handlers validate inputs independently of React.
- `tools/`: the Node adapter, MCP, skill catalogs, search, document handling, and build scripts. Checks are in `tools/checks/`.
- `src-tauri/resources/`: application resources. Preparation scripts create adapters and download verified runtimes. The tokenizer in `resources/qwen35/` is required by the native token counter and remains in source control.
- `legal/`, `LICENSE`, and `NOTICE`: component provenance, licenses, notices, and required source archives.

## Models and context

The Hugging Face catalog works independently of Ollama availability. Installing a compatible Ollama model and downloading files into the library are different operations. A downloaded file still needs a compatible engine.

For API models, context and reasoning capabilities combine provider metadata with registries such as models.dev. Local models use local engine metadata and compatibility checks. Unknown capability must remain distinct from confirmed lack of support.

A request can include instructions, tool schemas, history, attachments, and retrieved task memory. Estimated context usage can differ from provider token counts. Compression can lose information, so original goals and constraints need separate protection.

## Agent and tool boundaries

`src/lib/agentTools.ts` and its shared modules implement the agent loop. Calls pass through native commands and the Node adapter; MCP servers and skills are separate integrations. Access modes control confirmation behavior. File, web, note, and tool-result content must not expand permissions. Allowed commands run with the user's OS privileges; these modes do not create an OS sandbox.

The main chat and Obsidian chat reuse model, context, tool, and token-accounting modules. Obsidian sessions belong to a vault. Hiding a panel or navigating away must not cancel a running request. Note changes are checked against the original vault and file version.

PDF attachments use `tools/pdf-source.mjs` for indexing, OCR, and bounded page rendering. `tools/pdf-contract.mjs` shares deterministic retrieval and English tool instructions with the frontend. `src/lib/pdfAttachments.ts` binds read requests to attached sources; model arguments never choose a filesystem path. The agent receives bounded excerpts and selected images rather than the complete index. Native history can recover PDF indexes after compression without unpacking binary attachments. DOCX attachments use `tools/docx-source.mjs` for bounded package validation, structural indexing and embedded-image preparation. `tools/docx-contract.mjs` and `src/lib/docxAttachments.ts` share bounded retrieval with the agent. Small complete documents avoid extra text tools; larger documents use block search and continuation. The history source loader restores both PDF and DOCX indexes from the selected chat. See [document support](documents.md) for limits.

Search attribution is retained in tool results and source displays. The native bridge gives the adapter an application-owned metadata cache so Stack Exchange cache and backoff state can survive separate adapter processes. API keys are passed only to the selected keyed provider.

## Application identity and builds

The current application version is 0.1.2. Persistent user/project memory is shared through `src/lib/persistentMemory.ts` and native `persistent_memory.rs`. `/goal` uses the agent loop to continue multi-step work. Scheduled automations are stored through workspace preferences and dispatched by the running React application; they are not a standalone Windows scheduling service. Native `app_updater.rs` checks and downloads the project's GitHub releases.

The active bundle ID is `io.github.melonqww.cosmocode`, with CosmoCode as the Windows publisher. The shared profile remains at `%LOCALAPPDATA%/CosmoCode/UserData`. Old bundle IDs and preference-key names remain only where needed for data compatibility. Renaming them blindly would disconnect existing settings and conversations.

Debug builds support local development. The release Cargo profile enables optimization, LTO, one codegen unit, and symbol stripping. Vite prepares the frontend for production. These build settings affect the application; Ollama and the model's inference performance still depend on their own settings and hardware.

## Local artifacts

`Architecture/` holds personal materials, local plans, archives, one-off scripts and tests, and diagnostic reports. It is ignored by Git and must never be committed or pushed. Reusable regression checks remain in the source tree. Standard dependency, build, and runtime resource directories retain their required locations and remain ignored. Historical reports do not verify the current commit.
