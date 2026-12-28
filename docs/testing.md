# Building and testing

Read [AGENTS.md](../AGENTS.md) before replacing or launching a maintainer build. Preserve user work and settings. Use isolated fixtures for checks.

## Prerequisites

Use Windows x64, Node.js 24.13.1, Rust MSVC, Microsoft C++ Build Tools, and WebView2. CI pins Rust 1.98.1. Initial preparation needs Internet access:

```powershell
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
npm run build:adapters
node tools/prepare-skill-fixtures.mjs
```

Adapter preparation verifies pinned runtime assets and prepares notices. Avoid overwriting resources used by a running app. `COSMOCODE_ADAPTER_OUTPUT` selects a separate staging directory.

## Local regression checks

`npm run test:model-compatibility` checks the compatibility-history UI with real React hooks, including stale responses during model changes, previous runtime records, empty history and read failures. Native tests cover SQLite persistence, weights/runtime identity changes, unknown reasoning levels, preserved settings and runtime rollback. Live inference checks remain separate from these deterministic tests.

`npm run test:word-layout` checks Word page orientation, content-based column sizing, row-break control including oversized cells, common styles, page fields and layout retention when editing. Its private generated files and report are saved in `Architecture/validation/word-layout-regression/`. Rendering and real local-model trials remain separate checks.

`npm run test:docx` checks native list/link generation, structural readback, large-document search and continuation, notes and headers, malformed packages, bounded English agent guidance, and embedded-image preparation. Synthetic workspaces and reports are written under `Architecture/validation/docx-regression/`. Real local-model checks are separate; this deterministic suite does not call API providers.

`npm run test:image-transport` checks actual PNG/JPEG/WebP MIME types in API requests and the normalized local inference payload, older history entries, supported/unsupported/unknown image capabilities, cancellation during metadata lookup, and the PDF tool catalog. Provider transport and model-capability lookup are stubbed. Local GGUF metadata and native payload conversion have separate Rust tests. No real API model calls are made. Reports go to `Architecture/validation/image-transport/`.

The same suite checks DeepSeek-specific reasoning history, ordinary provider message compatibility, per-request thinking controls, output budgets, explicit provider selection and non-text-output overrides. `test:subagents` checks exact reasoning levels, toggle-only controls and mandatory local reasoning without changing saved preferences. For a live native run, set `COSMOCODE_TEST_GGUF` and run the ignored `llama_engine::tests::live_stream` Rust test. The separate `live_template_without_tools_keeps_plain_chat` test uses `COSMOCODE_TEST_TOOLLESS_GGUF` to verify that an explicitly unsupported template still permits plain chat. Both require installed weights and a compatible local llama-server; they do not call cloud providers.

Run `npm run test:pdf-read` for PDF extraction, form values, unread-page warnings, page ranges, and the extracted-text-to-model-message path. Synthetic PDF files and its local bundle are written under `Architecture/validation/pdf-read/`. Set `COSMOCODE_PDF_TEST_ADAPTER` and optionally `COSMOCODE_PDF_TEST_NODE` to check a separately prepared adapter bundle and Node runtime. This does not replace a native attachment import check in the built app. See [document support](documents.md) for format limits.

```powershell
npm run test:regression
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --offline --lib -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml --offline --lib
npm run audit:licenses -- --strict
npm run check:publish
```

`npm run test:document-stability` checks ordinary-chat saved-image references, foreign references and preflight outcomes, current-request result tracking, bounded active-tool history, and context overhead. `npm run test:created-capabilities` checks multi-output selection/recovery. `npm run test:image-workspace:browser` mounts real React components in dark/light/narrow/user-size layouts with synthetic IPC; it is not a test of the installed Tauri UI.

The offline regression suite covers the agent loop, context, storage, MCP events, task state, transfers, search, documents, Obsidian lifecycle, image generation, and write-only provider credentials. It does not download external packages. Skills and catalog updates use a separate explicit network/fixture lane; CI prepares skill fixtures and runs those checks explicitly. Some checks start real local Git/MCP processes or local HTTP servers. Run them with normal Windows process and loopback access.

Network installation/update checks are separate:

```powershell
npm run test:regression:live
```

Ignored native tests may require models, services, or manual interaction. Report them as skipped. `tests/fixtures/catalog-sources.json` is test input and stays in Git. Workspaces under `tests/.*-runtime/`, generated bundles, and reports are recreated locally and excluded.

`npm run test:provider-credentials` mounts the actual settings component with synthetic IPC, verifies write-only input, retry/deletion, provider routing, and absence of key fields in chat/image/speech/metadata transports. Native tests use isolated SQLite/DPAPI fixtures for legacy migration and atomic failures without reading real credentials.

Image checks include `npm run test:image-generation`, `npm run test:image-security`, `node tools/checks/check-image-editor.mjs`, `node tools/checks/check-image-materials.mjs`, and `node tools/checks/check-image-regressions.mjs`. They cover gallery/editor events, both themes, small layouts, raster-only embedding, document snapshots, subagent failures, and budget gates. Runtime tests use synthetic ZIP/HTTP fixtures for bounded expansion, CRC, hashes, cancellation, and rollback. These fixtures do not certify a live cloud provider, GPU runtime, or installer execution.

## Build profiles

`npm run test:presentation-features` checks templates/fonts, palette contrast, native image snapshots and path confinement, native process shapes, speaker notes and design retention through edits. For visual checks, render portrait and landscape images, short and dense content, all selected fonts and all templates. Measure schema size separately from real model latency and retries; report created files separately from a completed agent conversation. No EXE is built when the maintainer defers it.

`npm run test:presentation-layout` verifies PPTX layout planning and editable content independently of the model. Reuse the exact same slide inputs for visual before/after comparisons. Inspect every rendered slide, including continuation pages; compare all table rows, chart categories/values and embedded workbook values. Check visible text beyond the slide edge as well as XML frame bounds, because a table can expand during rendering. Record model-created artifacts separately from successful completion of the requested slide count and data requirements. Keep diagnostic fixtures, timing records and renders in `Architecture/`.

`npm run test:word-edit` covers native DOCX edits independently from model behavior. Verify that only the requested paragraphs change and that all other ZIP parts retain their contents. Compare original source bytes as well. Real-model checks should include a date, table-cell text and one selected occurrence of duplicated text. Keep fixtures, renderings and reports in `Architecture/`; report unsupported formatting and model failures separately. A maintainer request to defer a new EXE means source/test validation does not deploy these changes into the running application.

Word generation checks are available as `npm run test:word-layout`, `npm run test:word-features`, and `npm run test:docx`. The feature suite covers contents bookmarks/fields, running headers and footers, table captions, embedded PNG/JPEG media, image proportions and snapshots, limits and project-path confinement. It records an explicit skip if the environment prohibits creating a junction fixture; ordinary outside-root rejection is still checked. Visual diagnostics belong in ignored `Architecture/`. A model failing to supply valid Markdown or requested metadata must be reported separately from generator defects.

For the maintainer's local optimized build:

```powershell
npm run tauri -- build --no-bundle --config src-tauri/tauri.release.conf.json -- --offline
```

For optimized Windows distribution:

```powershell
npm run tauri -- build --no-bundle --config src-tauri/tauri.release.conf.json -- --offline
```

Offline compilation assumes that dependencies and prepared resources are cached. Compilation alone does not verify the adapter, inference, or installer. Follow [docs/releases.md](releases.md) for packaging and runtime checks.

## CI and publication

Empty-response recovery is covered by `test:runtime-regressions`: a thinking-only turn before creation retains permitted tools and document guidance for one retry; two empty turns report unconfirmed completion; a verified document is not recreated during summary recovery; and a refusal cannot re-enable denied writes. Real-model comparisons should keep the project path, prompt, catalog, inference options and seed identical, record offered tools for each request, and compare request hashes before interpreting small success-rate changes.

`.github/workflows/ci.yml` runs on pull requests, pushes to main, and manual dispatch. It uses Windows, pinned official actions, read-only repository permissions, and no API secrets. It checks regressions, native tests, distribution records, and optimized compilation. Main/manual runs also package an installer and check installer options. Artifact upload does not publish a GitHub Release.

Model inference and clean-machine installation are separate checks. A workflow definition is not evidence that GitHub has run it; inspect the actual workflow result for the intended commit.

`check:publish` checks the current Git index for tracked ignored files. It does not mutate the index, inspect the entire history, or certify that secrets are absent. `.gitignore` does not remove files from existing commits.

## 0.6.0 knowledge, scoped environment and browser checks

Run `npm run test:regression`, which includes focused task/context, access, Obsidian, Test environment and browser fixture checks. Use `node tools/checks/check-agent-access-browser.mjs` for actual React components in dark English, light Russian and narrow layouts, and `node tools/checks/check-agent-browser.mjs --live-chrome` or `--live-edge` only with those already-installed browsers. The live fixture uses a synthetic page and checks that a controlled local listener receives no requests. It is not a universal browser isolation proof. The explicit native opt-in signature test is `cargo test --offline --lib agent_browser::tests::actual_installed_browser_publisher_and_priority -- --ignored`. Do not install a new browser solely for these checks.

For real program/browser model tests, use the same installed weights and isolated profiles; report native results separately from the model's conclusions. Successful Qwen3.5 4B/9B basic standalone Node programs and approved page snapshots do not imply every coding task will succeed. Record negative tool arguments, code mistakes, unsupported runtime modes and probe failures.
## 0.6.1 catalog and access checks

The native curated catalog tests in 0.6.1 exercised offline image category filtering, exact primary/companion pins and missing or corrupt files. Image speed tests check successful sample deduplication, separate devices/runtimes/settings and unavailable measurements. The rendered agent-access fixture checks hidden source selection, inherited access, styled keyboard-dismissable dialog and vertical utility layout in English/dark, Russian/light and narrow modes. Catalog metadata checks do not download or execute newly listed weights.

## 0.6.2 companion discovery, context and local tuning

Run the existing full offline regression suite and Rust tests, including `model_library`, the MTP runtime tuning guard and scoped audit fixtures. The explicit ignored tests `live_dynamic_image_vision_metadata` and `live_dynamic_mtp_metadata` fetch bounded public metadata only, not weights. They verify representative publisher and engine sources, not generation compatibility of all catalog models. The primary catalog check covers all 168 variants even while companion sizes are unknown; a forged primary-recipe indicator for an unrecognized repository must still fail.

Inference experiments distinguish configured app context, effective engine allocation, actual prompt/output tokens, new and cached input, prefill, decode, wall time and physical working set versus private commit and whole-device VRAM. Optional precision and MTP profiles are not universal performance guarantees. Preserve model weights and quality/error controls; check exact IDs and tool output, not just tokens/s. Audit tests do not exploit external targets or establish comprehensive security.

Representative earlier 0.6.2 native development observations on RTX 4060 Ti (8 GB), Qwen3.5-4B, configured app context 32,000 and long input 23,931 tokens: Q8 rather than F16 KV reduced sampled whole-device GPU usage (5,057 to 4,751 MiB) and process private commit (5,390 to 5,053 MiB); decode was 61.81 versus 62.74 tokens/s and TTFT 5,243 versus 5,863 ms. This is a specific workload and sampled memory, not a cross-device speedup; observed physical worker working set was similar. The long Q8+MTP combination failed an exact source-ID check in raw-engine testing and is guarded. Separate testing confirmed synthetic exact-ID recovery after context compaction. No additional model hardware benchmarks were repeated for this installer.

## 0.7.1 audio and live follow-ups

Run `npm run test:audio`, `npm run test:agent-loop`, `npm run test:chat-continuity` and `npm run test:localization`. Audio coverage includes MIME normalization, transcript and provider routing, context estimates, model recovery and the timeline. Agent tests use isolated fixtures for local and API transports, repeat messages, tool pairing and cancellation; native audio checks use the audio_inference test filter.

For beta.2, additionally run the audio and subagent fixture suites and the SQLite bootstrap concurrency regression. The latter reproduces the original deferred WAL upgrade failure with a controlled competing writer and verifies immediate-transaction startup without resetting preferences. Native tests cover real stage events, model/device/duration/count/format timing scopes, cancellation before invocation, retained partial series, disabled API models, cloud audio response MIME/limits and long WAV export. Cloud contracts are tested using native localhost fixtures, not paid endpoints.

A Windows QA build exercised real Small Music and SFX weights previously approved for download, and the final SFX build generated two one-second clips through the model picker, then a single clip, canceled a further series, and retained all saved records and separated measurements after restart. RU/EN light/dark and narrow UI fixtures cover model catalog, settings, progress, timelines and material error recovery. Do not describe these fixtures as real packaged installation or complete live project/audio provider end-to-end tests. See the beta.2 build record for exact scope and results.

## 0.8.0 video and model compatibility

`npm run test:video` and `npm run test:video-input` are part of the normal offline regression lane. Native video tests cover exact recipe/capability validation, persisted settings and timing, cancellation, media/container bounds, scoped file reveal, durable job receipt recovery, provider transport, and wrong-model or cross-chat rejection. A 0.7.1 synthetic isolated profile was migrated to 0.8.0; direct and linked child scopes were verified without modifying personal data. Local Wan 2.1 1.3B verification used explicitly approved existing weights and produced an actual short silent WebM. Browser/native tests check the stored original in both themes/languages, fractional timing, controls, and exact Windows Explorer selection. Google and OpenRouter generation/understanding contracts were tested with isolated fixtures, not live paid provider calls. All other listed local variants are recipe/metadata-verified, not inference-tested individually.

## 0.9.0 daily-use and subagent verification

The ordinary and project hosts run the same subagent orchestration and drawer. Tests cover fresh local inventory after a cached miss, actual missing model, inventory failure, navigation during refresh, explicit in-scope media forwarding, duplicate continuation, cancellation and deleted-parent recovery. Windows QA used separate profiles, multi-turn local Qwen3.5 4B/2B conversations, TXT attachments, DOCX creation, scoped project-file reads, actual local SFX/images/video delegated from an ordinary chat, restart and saved playback, resource measurements, Russian/English and light/dark. No real API credentials or paid requests were used. This is bounded verification, not a claim of absence of every defect.
