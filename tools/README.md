# Tools

`tools/` contains the Node adapter and the scripts used to prepare, build, and check CosmoCode.

- Adapter and access: `adapter.mjs`, `access-policy.mjs`, `tool-contracts.mjs`, and `verify-tool-result.mjs`.
- Files and documents: `code-search.mjs`, `document-reader.mjs`, `documents.mjs`, `project-git.mjs`, and `checkpoints.mjs`.
- Development tools: `development-worker.mjs`, `development-tools.mjs`, `lsp-client.mjs`, `process-sessions.mjs`, `process-host.mjs`, and `multi-file-patch.mjs`.
- MCP and catalogs: `local-mcp.mjs`, `local-mcp-host.mjs`, `mcp-packages.mjs`, `catalog-sources.mjs`, and the pinned JSON catalogs.
- Build and licensing: `build-adapters.mjs`, `audit-licenses.mjs`, `canvas-notices.mjs`, `prepare-ripgrep.mjs`, and `prepare-whisper.mjs`.

`checks/` contains regression and integration checks. Run them through the scripts in `package.json`; setup and requirements are described in [CONTRIBUTING.md](../CONTRIBUTING.md) and [docs/testing.md](../docs/testing.md).

Runtime preparation can download verified dependencies. Generated adapters, vendor caches, test workspaces, and reports are excluded from Git.

Audio: `checks/check-audio.mjs` tests audio input routing, generated clip settings, serial batch cancellation/retry, measured timing scopes, storage and UI; the pinned optional audio.cpp manifest and generation family specs are under `src-tauri/src/audio_inference/`.
