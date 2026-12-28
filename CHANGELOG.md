# Changelog

Changes are recorded here before publication. A section under Unreleased does not mean that its installer has been published or independently tested on every supported machine.

## 0.9.0 (beta)

- **Subagents in every chat:** ordinary conversations and projects share the Subagents and Created panels. Delegate to compatible local or configured API text, image, sound and video models; inspect status, progress, replies and saved results from the parent chat.
- **Scoped delegation:** explicit attachments and saved media references only; ordinary children do not inherit project roots or sibling chats. Verified native video input and cloud approval remain required. The parent receives real artifact references without silently treating metadata as media.
- **Continuity and stability:** correctly persist child progress, prevent simultaneous continuation and late resurrection after deletion, retain completed outputs when stopping or switching chats, and refresh the local model inventory before reporting a model missing on startup.
- **Model and catalog fixes:** recognize the verified Qwen Image 2.1 GGUF architecture, correct restored MCP catalog status without removing installed packages, and improve regression coverage of scope, recovery and media handoff.
- See the [0.9.0 beta release notes](docs/release-notes/0.9.0.md).

## 0.8.0 (beta)

- **Video generation:** optional local stable-diffusion.cpp video recipes (10 curated model recipes, 115 pinned variants) and supported Google Gemini Omni and OpenRouter video APIs; no bundled weights or automatic paid requests. Text-to-video and reference-image generation are offered only where supported.
- **Video workspace:** model-specific output and sampling controls, real progress or indeterminate waiting, measured timing, a themed WebM/MP4 player, download, scoped attachment, and Open in File Explorer. Saved video appears in chat, Created and Storage.
- **Native video understanding:** attach supported MP4/WebM clips only to verified video-capable local or cloud models. The app does not silently substitute frames, transcripts or another model. Cloud disclosure requires approval.
- **Projects and recovery:** delegate video generation to a compatible subagent; saved clips link back to the parent. Durable provider job receipts support recovery without blind duplicate paid submissions.
- **Reliability and compatibility:** metadata-driven provider discovery and supported local-engine checks, safer media/job handling, consistent model settings, and stronger cancellation, scope and resource scheduling checks.

- See the [0.8.0 beta release notes](docs/release-notes/0.8.0.md).

## 0.7.1 (beta)

The application version advances to 0.7.1. This release supersedes the locally built, unpublished 0.7.0 beta.2 candidate; the original 0.7.0 beta release and checksum are retained.

- **Music and sound effects:** optional local audio.cpp v0.9.9 (CPU), 24 pinned GGUF variants in 12 model cards across six families, and supported cloud ElevenLabs Music/SFX and Google Lyria music. Install only the applicable model and runtime; cloud generation may incur charges.
- **Audio generation in chat:** choose format, supported duration and up to four sequential local clips from the bottom model picker. Actual Stable Audio pipeline progress, saved result players and measured per-model timing; other engines/synchronous APIs show indeterminate progress unless counters are verified.
- **Audio input and files:** compatible OpenAI/OpenRouter audio inputs receive validated WAV/MP3 attachments; other models can receive a local Whisper speech transcript. Saved audio appears in Storage and the chat's Created panel, supports original download and optional FFmpeg conversion. Generated audio metadata, not raw sound, is included automatically in model history.
- **Unified model catalog:** common text/image/audio cards, real quantization choices, one localized size, separate publisher-required consent and large-download confirmation. All three local engines share Computer & context. Includes 39 image recipes and 177 primary variants and wider MTP companion discovery.
- **Project agents:** delegate to a ready local audio model or supported configured API audio model; audio is stored in its child chat and linked to the parent. Cloud delegation requires approval. Cross-chat audio bytes are not automatically shared.
- **Reliability:** cancel preparation, inference and series safely, preserve completed outputs, reject disabled API models and unsupported/empty audio replies, fix long WAV exports, material loading, native SQLite startup contention and Windows CI checks.
- **Live text follow-ups:** add instructions while a text-model task is working; requests are retained and delivered at safe model/tool boundaries with measured active durations.

- See the [0.7.1 beta release notes](docs/release-notes/0.7.1.md).

## 0.7.0 (beta)

- **Local audio:** generate original music and sound effects with the optional audio.cpp runtime. Download compatible model files on demand; no weights are bundled.
- **Audio input:** attach audio in chat or Obsidian; compatible API models receive supported audio formats, other models receive a local Whisper transcript. Context sizing includes an approximate audio allowance.
- **Audio library:** listen to generated files, save the original or convert with an existing FFmpeg installation, and reopen results in Storage and the Created panel.
- **Live task follow-ups:** send more text while a text-model task is working. Additional requests are retained and delivered at safe model/tool boundaries, with segment and total active durations.
- **Expanded model catalog:** 39 image recipes and 177 primary variants, broader MTP compatibility evidence and verified optional audio packages. Incomplete downloads and unavailable combinations are not presented as ready.
- **Reliability:** corrected audio preference storage, drag-and-drop, cancellation, model recovery and packaging checks.
- See the [release notes](docs/release-notes/0.7.0.md).

## 0.6.2 (beta)

- Scoped read-only defensive audit of connected projects, disposable test environments, and explicitly authorized public HTTPS endpoints.
- Bounded local static findings with source references and no source snippets or secret values; optional redacted model analysis without tools.
- Dynamic exact model companion discovery for MTP, vision, and image components, including local selection and fail-closed unknown sources.
- Capability-gated local inference tuning: MTP, KV precision, MoE resource planning, bounded image residency, optional verified runtime variants and accurate cache/prefill/decode timings.
- Stable prompt prefix and corrected context compaction/recovery, preserving exact active IDs and excerpt boundaries.
- See the [release notes](docs/release-notes/0.6.2.md).

## 0.6.1 (beta)

- 33 curated local image recipes (168 variants) and pinned model-specific VAE/CLIP/T5/LLM downloads.
- Measured successful image-generation time, separated by model, device, runtime and settings.
- Automatic scoped Obsidian Storage lookup; ordered data-access icon and styled accessible dialog.
- See the [release notes](docs/release-notes/0.6.1.md).

## 0.6.0 (beta)

- Focused initial tool schemas and bounded context sources, preserving active operation state, exact artifact references, and denied-scope filtering.
- Optional, model-specific vision projector download and validation for supported GGUF sources; compatible text-only fallback.
- Obsidian hybrid retrieval across permitted notes and graph links; primary-source references and reusable app Storage images/documents.
- Independent project/chat access settings, inherited denials, and file/vault exclusions enforced before agent retrieval and tool execution.
- Disposable per-chat Test environment with selected logical capacity, native file guards, typed isolated Windows Node/Node test/Python execution, and approved bounded HTTPS text fetching.
- Read-only browser snapshots through existing verified Chrome/Edge, conditional Brave probe, scoped approvals, disposable profiles and bounded process resources.
- See the [release notes](docs/release-notes/0.6.0.md) and [agent workspace](docs/agent-workspace.md) for evidence and limitations.

## 0.5.1 (beta)

- Redesigned the image viewer with centered images, left-side thumbnails, zoom and the shared right-side mini-editor.
- Added Created materials in ordinary chats and projects, date sorting, user attachments and edit versions without mixing conversations.
- Added bounded download retry, resumable partial files, integrity checks, model-readiness guards, background transfer retention and completion notifications.
- Gave local image variants distinct seeds and compatible API variants different English instructions; prevented output-name collisions.
- Fixed Windows temporary-directory aliases in CI and improved regression failure diagnostics.
- Aligned image-viewer navigation icons and fixed the Obsidian storage icon from first paint.
- Added app-styled date, media-type, actual producing-model and author filters to Created materials.
- Removed the separate Use image control; scoped saved-image discovery and safe document placement now work through natural-language requests. Confirmed vision models can inspect pixels; text-only models receive metadata.
- Allowed documents, charts and a saved plan to be selected together in the plus menu; track each requested output independently.
- Simplified document/new-plan schemas for models up to 4B, added precise validation diagnostics and bounded invalid-call recovery, and removed a false incomplete-plan warning after a successful save.

- Fixed real local-image step progress from both process output streams; open completed photos while the remaining batch generates.
- Suppressed completion toasts and unread dots for the active visible chat; acknowledge automatically on focus.
- Fit portrait previews and keep the editor accessible in narrow windows; unified close SVGs and aligned model/effort text.

- Preserve completed outputs, generation settings and actual progress when continuing interrupted image batches; restart only unfinished variants.
- Reduce rendering and memory overhead with bounded image preview caches, scoped history/image lookup, exact tool-token caching and coalesced background checks.
- Resolve exact current-chat saved-image references in ordinary-chat DOCX without needing a project folder; preserve document versions and fail clearly on invalid or out-of-scope references.
- Distinguish verified preflight failures from unknown write outcomes; bound retries, check only current-request outputs, and retain active artifact, tool and clarification state through context compaction.
- Defer unrelated initial document schemas while retaining on-demand capabilities.

## 0.5.0 (beta)

- Added image generation in main chat and project subagents through supported API protocols or a separately installed local stable-diffusion.cpp runtime, with capability-driven parameters, progress, cancellation, and API budget gates.
- Added the in-app image gallery/viewer, right-side mini-editor, crop/resize and color adjustments, undo/redo, basic color-based cutout and erase/restore masks, separate edit versions, source links, both themes, and Downloads export. Basic cutout is not AI subject segmentation.
- Added saved-image materials for personal notes, Word, and PowerPoint with embedded snapshots and English-only model instructions adapted for models up to 4B and larger models.
- Kept stored API keys in native DPAPI-backed storage with write-only replacement/deletion, provider/endpoint binding, metadata-only bootstrap, and tested legacy migration.
- Pinned SD and llama.cpp installer assets by size/SHA-256, shared bounded transfers and safe ZIP extraction, restricted SD executable discovery to verified inventories, and bounded image-provider bodies and returned URLs.
- Resolved image companion downloads through immutable Hugging Face revisions and digests; added native updater manifests and integrity receipts, raster-only embedding, owned staging cleanup, and per-image scheduler leases.
- Fixed silent update-check failures using public GitHub fallback discovery, visible localized retry errors, beta/stable selection, installer-only assets, and cached-download integrity.
- Added image/credential regression coverage, strict Rust formatting and Clippy CI gates, and explicit separation of offline checks from external skill fixtures.

## 0.4.1 (beta)

- Added model memory retention presets in Model settings (`Unload immediately (0s)`, `60s`, `5 min`, `30 min`), immediate process unload when `keep_alive = 0`, and staged local model handoff (`unload_idle_model`) when switching models mid-chat or returning from a local subagent.
- Excluded memory/OOM and context-size failures from automatic retry loops and added inline recovery actions on interrupted messages to adjust context size or resume on a lighter model without losing progress.
- Added a floating background-tasks indicator pill, explicit restart and budget pause statuses, crash-recovery checks for interrupted tools and pending paid API requests (`paidRequestPending`), missed-automation review banners (15-minute grace window) with duplicate-run prevention, combined main + subagent token/cost totals, provider-confirmed (`confirmedCostUSD`) vs estimated billing separation, and per-chat API spend limits (`apiBudgetLimitUSD`) with interactive confirmation prompts.
- Improved local inference runtime stability: added MoE resident memory estimation (`scheduler_weights_gb`), removed the legacy `8192` context step in favor of `16K`/`32K` floors, fixed always-thinking model finalization and context planning (`deepseek-r1:8b`), awaited previous `llama-server` exit before re-probing VRAM on model switch, fixed a scheduler busy-spin while waiting behind local Whisper, aligned subagent `reserveRAMGB` defaults, and switched local output limits to parameter-based tiers (`12K` for `< 12B`, `30K` for `>= 12B`).

## 0.4.0 (beta)

- Unified local resource scheduling across main chat, Obsidian, subagents, automations, and local Whisper speech transcription with separate RAM and VRAM accounting, image-buffer overhead, same-model reuse detection, and pre-launch memory unfitness checks.
- Added model queue management with priorities, anti-starvation aging for background tasks, inline wait diagnostics (`model_busy`, RAM/VRAM, context resize, paused), and Pause / Move to front / Cancel actions inside the chat activity block across main chat, Obsidian, and subagents.
- Added automatic local parent model unload and reload during subagent handoff (`suspend_model_task` / `resume_model_task`), explicit handoff entries and subagent model names in the activity log, and direct-execution guidance when a subagent cannot fit in memory.
- Fixed `:compact:` token usage tracking so cloud compaction calls are recorded in chat usage history, and added a dedicated Context Compaction Cost item in the Tokens panel when compaction uses a priced API model.
- Fixed the subagent Tokens dialog closing during live streaming updates and improved plain-language error messages for context overflow and out-of-memory failures.

## 0.3.0 (beta)

- Transitioned the Rust backend (`src-tauri/src/*`), TypeScript runtime (`src/lib/*`), and bundled Node adapters (`tools/adapter/*`) to a modular architecture with stable facades and preserved IPC contracts.
- Isolated platform-specific boundaries (`platform.rs`, `desktop.rs`, `hardware/windows.rs`, `speech/platform.rs`, `tools/platform.mjs`) in preparation for future Linux and macOS releases in 0.7.0.
- Expanded automated module-boundary, chat-host, agent, adapter, platform, and recovery regression suites.
- General stability improvements across Windows auto-updates (UTF-8 BOM script handling and cancelable downloads), API voice transcription, subagent permission inheritance, and API streaming validation.

## 0.2.1 (beta)

- Add per-model compatibility history scoped to exact weights and runtime. Unknown capabilities remain unknown, and background probes are bounded.
- Use only known reasoning levels for unfamiliar templates and validate a staged llama.cpp runtime before replacement, restoring the previous installation on activation failure.


- Forward per-subagent thinking toggles and exact reasoning levels to local and API requests without changing saved model preferences. Mandatory local reasoning remains enabled when required by the model.
- Preserve DeepSeek API reasoning history during tool continuation, keep service-request output budgets within per-model limits, and prevent an explicitly selected unconfigured provider from falling back to a different account.
- Read llama-server template capabilities and stop tool requests when the template explicitly cannot receive tool definitions or produce calls. Plain requests remain supported; arbitrary model text is not executed as a tool call.
- Explain disabled API tools and reject chat requests to models explicitly configured for non-text output. Add shared transport and subagent regression coverage.

## 0.2.0 (beta)

### Added

- Unified GGUF capability passport (`inputModalities`, `outputModalities`, `readiness`, `hasProjector`, `needsProjector`, `shards`) with explicit `text_only_missing_mmproj` detection and clear missing-shard diagnostics.
- Streaming `<think>`/`<thought>` tag splitting, `thinking_always` Jinja template detection, and leaked control/stop-token filtering (`<|im_end|>`, `<|endoftext|>`, `<|eot_id|>`, `<｜end▁of▁sentence｜>`, `<|end|>`) inside `llama_engine::Decoder`.
- Direct GGUF-header tokenizer loading (`gguf::read_tokenizer_metadata` + `tokenizer_registry::prepare_from_gguf`) for accurate cold-start token counts without running an inference server.
- Extensible `EngineCapabilities` / `Modality` runtime contract in `llama_engine` (`local_runtime_status`) prepared for future local text, image, audio, and video backends.
- Unified vector modality icons with custom tooltips separating analysis (input) vs creation (output) for text, image, audio, and video — including MIME-aware format restriction details (e.g. PNG-only, WAV/MP3-only, MP4-only) backed by the full `models.dev` v2.0 catalog (812 models bundled with automatic v2 cache upgrade) and public OpenRouter catalog fallback, column-aligned via CSS Grid `subgrid` in the API models list and compactly displayed in `ModelPicker` and `ObsidianMiniChat` for both local GGUF and API models.
- Per-model API overrides for custom servers and providers (context window, max output tokens, input/output modalities, tool calling, reasoning parameters, and `disableStreamOptions`), plus automatic retry without `stream_options` when rejected with HTTP 400/422.

### Changed

- Removed all remaining Ollama HTTP (`127.0.0.1:11434`) calls across `model_compatibility.rs`, `model_vision.rs`, `tokenizer_registry.rs`, `resource_scheduler.rs`, `verify_note_tools.rs`, and `catalog_mini_tests.rs`; thinking probes now run directly on the warm native `llama.cpp` slot.
- Improved API error classification (`401/403` auth, `402` balance, `429` rate/quota limit, `400/422` unsupported feature, `404`, `5xx`) and flushed partial streamed text on mid-stream disconnect/timeout with a clear warning about possible re-billing.
- Added localized RU/EN guidance when attaching an image to a multimodal GGUF model missing its `mmproj` projector file.

### Fixed

- Fixed GitHub auto-updater (`app_updater.rs`) missing beta pre-releases: now queries `/releases?per_page=15` instead of `/releases/latest` (which returned HTTP 404 when all published releases are marked pre-release), skips drafts, selects the highest semver release with a Windows installer asset, and strips `\\?\` extended path prefixes before launching the silent installer.

## 0.1.3 (beta)

### Changed

- Reduced initial prompt overhead (~44% fewer tokens on non-document turns) by loading heavy document/spreadsheet schemas on demand through `request_tools` or directly when Document mode (`+`) is enabled.
- Clarified `Confirm all` access mode instructions so models invoke tools directly to trigger CosmoCode's native approval dialog instead of asking in plain chat text.
- Raised default tool batch size for 5B–13B local models from 3 to 4 (matching `MAX_PARALLEL_READS`), and refined `create_spreadsheet` schema guidance and error messages.

### Fixed

- Preserved Windows `CRLF` line endings in `edit_file` when editing existing `CRLF` files.
- Added working-directory preflight validation to `run_command` so missing/invalid `cwd` (`ENOENT`/`ENOTDIR`) returns `executed: false` instead of permanently marking `run_command` as uncertain.
- Retained tools and switched to minimal effort on bounded recovery after `length`-truncated thinking following read-only steps, resetting retry state on subsequent tool calls.
- Repaired `context_harness`, `check-plan-progress` (`.png` loader), `check-development-tools` (relative `./source` LSP fixture), `check-obsidian-sessions` (non-empty SVG stub), and `smoke-adapters` (`searchReady: true`).

## 0.1.2 (beta)

### Added

- Native `llama-server` local inference engine (replacing Ollama HTTP dependency), with automatic `llama-server` discovery (`b4800+`), one-click Windows installation from official `ggml-org/llama.cpp` releases, direct Hugging Face GGUF downloads, prompt caching, dynamic GPU device selection, and automatic OOM recovery (`q8_0` KV cache, context step-down, and CPU fallback).
- Isolated project subagents (`spawn_subagent` / `message_parent`) with dedicated context, persistent memory and repo map, resource-aware local/API scheduling, fuzzy model matching, real file edits with Diff & rollback support, persistent history and renaming, independent parent Stop, and a dedicated Subagents panel.
- GitHub skill imports now support one collection with direct section commands, a combined skill with a selective index, or independent installs. Group updates preserve selected folders and replace the package only after validation. Root skills include nested text resources while excluding nested skills.
- Local document conversion without LibreOffice: Office files to PDF through WebView2, PDF text to editable Word, PDF page images to Word/PowerPoint, typed CSV/TSV import and selected-sheet export. Source files remain unchanged and fidelity limits are reported.

- XLSX themes, smart tables, conditional formatting, dropdown and numeric validation; native editable charts and simple PivotTables; budget/inventory/project starter workbooks with dashboards. Exact cell/formula edits create immutable versions, refresh generated linked objects and support snapshot-based undo.

- Native XLSX creation and indexed reading through ExcelJS: typed cells, dates, hyperlinks, bounded search/ranges, whole-range aggregates and a verified subset of 41 formula functions with cross-sheet references. Workbook contents stay outside the model context until requested.

- Precise DOCX text edits in generated artifacts and connected project files, with bounded paragraph search, source hash checks, unambiguous replacements and preservation of existing package contents. Sources remain unchanged.
- Optional Word headers/footers, linked native contents fields and table captions; embedded project PNG/JPEG images with proportional sizing, captions, alternative text and image snapshots retained across replacement edits.
- Indexed DOCX attachments with bounded block search, structured tables and lists, notes and headers, local image OCR, and selected embedded images for confirmed vision-capable models.
- Indexed PDF attachments with bounded search and page reading, model-specific text chunk limits, local Windows OCR, and selected-page images for vision-capable models.
- PDF source recovery from the same chat after context compression without unpacking attachment binary data until needed.

### Changed

- Generation output limits are decoupled from reasoning effort: cloud API chats use each provider's native maximum output limit without `max_tokens` throttling, while local models scale output budgets with context size (`contextLimit / 2`, respecting `models.dev` limits and manual overrides) alongside balanced history compaction.
- PDF finalization resolves the pending artifact manifest before the PDF binary exists and applies source page dimensions.

- PPTX adds classic/editorial/minimal templates, ten palettes and six font choices, native process/section/quote layouts, local PNG/JPEG image snapshots with alternative text and captions, and speaker notes. Compact local-model PPTX requests receive a smaller creation schema while full execution validation remains in place.

- Word documents share native text, heading, code and table styles, with shaded headers, numeric alignment and page fields for long files.

- Aligned version guidance and both READMEs with 0.1.2; documented automations, persistent memory, goal mode, and document format limits.
- Clarified that personal materials, one-off scripts and tests, and local reports belong in the ignored `Architecture/` directory.

### Fixed

- Fixed Windows completion toast delivery (`0x80070490`), GGUF effort-level parsing from chat templates, thinking toggle vs effort-level controls, subagent checkpoint IDs, detached subagent status updates after parent Stop, failed subagent reasoning spinners, and per-chunk API stream idle timeouts.
- A thinking-only model turn no longer removes tools before an unfinished document request can retry. Empty-response recovery is bounded, preserves refusal guards, avoids duplicate document writes and reports unconfirmed completion instead of inventing saved changes.
- PPTX uses shared rich-text/list/table handling for Markdown and structured slides; keeps exhibit explanations visible, lays out table columns and continuation pages by content, and checks actual slide counts before exact-count requests run. Pie categories have a legend, long bar labels remain readable, and exported paragraph/table structure is verified.
- DOCX honors page orientation, allocates table columns by content, keeps ordinary rows together and lets oversized rows flow. Markdown separators use native rules; PDF-only cover flags are reported when supplied for Word.
- Document tool guidance clarifies that downloadable artifacts do not require a project folder.

- Large DOCX contents remain searchable beyond the former 60,000-character cutoff. Short complete documents avoid unnecessary retrieval tools.
- DOCX generation preserves nested native lists, hyperlink targets, code fonts and strikethrough. Structural verification rejects malformed Word packages.
- Image requests preserve actual PNG/JPEG/WebP types, including older raw-base64 histories and PDF page images; local Ollama requests retain raw base64.
- PDF image inspection requires confirmed model image-input support. Known text-only models reject image requests, while unknown support is reported separately. Provider capability lookup uses cached metadata rather than generation probes.
- PDF reading now includes supported filled form values, identifies pages without readable text even in mixed documents, and reports clearer password and invalid-file errors.
- Expanded PDF regression checks to cover Cyrillic form values, page ranges, unread-page warnings, a 120-page document, chunk limits, English PDF instructions, and transfer into model messages.

## 0.1.1 (beta)

### Added

- Scheduled automations with daily, weekly, interval, and one-time schedules, a dedicated workspace, and the `/automation` command.
- Editable persistent user and project memory.
- `/goal` mode for continued multi-step tasks, with Windows keep-awake and local engine recovery support.
- In-app GitHub release checks and downloads, and Windows tray controls.

## 0.1.0 (beta)

### Added

- Optional Windows startup on the installer's welcome page, remembered during upgrades. Silent setup accepts `/AUTOSTART=0` or `/AUTOSTART=1`.
- An optimized Windows release build configuration.
- Windows CI for local regression tests, native tests, license checks, and release compilation.
- English/Russian localization checks for missing keys, interpolation and language switching.
- Pull request and issue templates, contribution guidance, and a code of conduct.
- English architecture, storage, testing, and release documentation, with an English/Russian README pair.

### Changed

- Application ID is `io.github.melonqww.cosmocode`; the publisher is CosmoCode. Existing application data remains in the same profile directory. Legacy identifiers are retained only where required for migration.
- Project emblems use a compact picker with 120 emoji, bilingual search, categories, and saved recent choices.
- Welcome text on the empty chat screen is no longer selectable. Chat messages and input fields keep their normal selection behavior.
- Search results retain supplied author, credit, and license metadata. Stack Exchange queries use a short local cache and persistent API backoff in the native app.
- SearXNG now requires a user-configured authorized server. GDELT replaces Google News RSS in the free news backend; returned metadata retains its source citation.
- The distribution audit checks the current free MIT desktop scope separately from conditions for future hosted or paid offerings.

### Fixed

- Setup and uninstall use the CosmoCode icon.
- Reinstallation restores the previous publisher's install-location record before invoking its uninstaller.
- Windows startup targets the installed executable.
- Fresh profiles no longer receive a demonstration conversation.
- Choosing a project emoji saves it immediately, without saving other unfinished project edits.
- Setup detects missing or outdated Visual C++ Runtime components and installs a hash-verified package from Microsoft when needed.

## Earlier development builds

Earlier local installers used debug builds; current release-profile artifacts use optimized compilation. Version entries describe source changes; installer availability, checks, and hashes are recorded separately in GitHub Releases and build records. Local tests are not a performance comparison.
