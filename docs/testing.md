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

```powershell
npm run test:regression
cargo test --locked --manifest-path src-tauri/Cargo.toml --offline --lib
npm run audit:licenses -- --strict
npm run check:publish
```

The regression suite covers the agent loop, context, storage, skills, MCP events, task state, transfers, search, documents, and Obsidian lifecycle. After fixture preparation, it does not need external package downloads. Some checks start real local Git/MCP processes or local HTTP servers. Run them with normal Windows process and loopback access.

Network installation/update checks are separate:

```powershell
npm run test:regression:live
```

Ignored native tests may require models, services, or manual interaction. Report them as skipped. `tests/fixtures/catalog-sources.json` is test input and stays in Git. Workspaces under `tests/.*-runtime/`, generated bundles, and reports are recreated locally and excluded.

## Build profiles

For the maintainer's local debug build:

```powershell
npm run tauri -- build --debug --no-bundle --config output/autostart-build-config.json -- --offline
```

For optimized Windows distribution:

```powershell
npm run tauri -- build --no-bundle --config src-tauri/tauri.release.conf.json -- --offline
```

Offline compilation assumes that dependencies and prepared resources are cached. Compilation alone does not verify the adapter, inference, or installer. Follow [docs/releases.md](releases.md) for packaging and runtime checks.

## CI and publication

`.github/workflows/ci.yml` runs on pull requests, pushes to main, and manual dispatch. It uses Windows, pinned official actions, read-only repository permissions, and no API secrets. It checks regressions, native tests, distribution records, and optimized compilation. Main/manual runs also package an installer and check installer options. Artifact upload does not publish a GitHub Release.

Model inference and clean-machine installation are separate checks. A workflow definition is not evidence that GitHub has run it; inspect the actual workflow result for the intended commit.

`check:publish` checks the current Git index for tracked ignored files. It does not mutate the index, inspect the entire history, or certify that secrets are absent. `.gitignore` does not remove files from existing commits.
