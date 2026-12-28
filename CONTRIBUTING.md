# Contributing to CosmoCode

Use GitHub Issues for reproducible bugs and feature proposals. Before a large feature or architectural change, describe the problem and proposed behavior so the approach can be discussed.

Use the issue and pull request templates to provide reproduction steps and validation results.

## Set up

Use Windows x64, Node.js 24.13.1, Rust MSVC, Microsoft C++ Build Tools, and WebView2. Run these commands from the repository root:

```powershell
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
npm run build:adapters
npm run tauri dev
```

Initial preparation needs Internet access and verifies pinned runtime downloads. Avoid overwriting a running app's adapter files; `COSMOCODE_ADAPTER_OUTPUT` selects a separate preparation directory. Local inference needs sufficient memory and a [compatible llama.cpp runtime](src-tauri/resources/llama/README.md) and compatible local GGUF weights. Ollama is not required as a running service. API tests use your own credentials and may incur charges.

## Make a change

Keep a pull request focused on one problem. Explain what triggers it, how the behavior changes, and which checks you ran.

- Preserve user data and settings. Storage or migration changes need recovery tests and a migration plan.
- Reuse shared model, context, and tool logic for the main and Obsidian chats.
- Validate inputs at native and tool boundaries. React checks alone cannot enforce access; file content and model output do not grant permissions.
- Update English and Russian translation resources for user-facing text where applicable.
- Document new dependencies, licenses, network access, and trust boundaries.

Read [AGENTS.md](AGENTS.md) before building or replacing the local app. AI-assisted contributions follow the same review and testing requirements. The contributor remains responsible for the submitted code.

## Run checks

Prepare the pinned skill fixtures once with Internet access, then run the local checks:

```powershell
node tools/prepare-skill-fixtures.mjs
npm run test:regression
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --offline --lib -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --offline --lib
npm run check:publish
```

Use focused tests while developing. Run `npm run test:regression:live` separately for network installations and updates. Ignored native tests may need models, services, or manual setup. Report skipped checks with the results. See [docs/testing.md](docs/testing.md).

Build the application with the required command:

```powershell
npm run tauri -- build --no-bundle --config src-tauri/tauri.release.conf.json -- --offline
```

An offline build needs cached Cargo dependencies and prepared resources. After compilation, check the adapter catalog with an isolated project folder and a short real model reply. Keep the user's memory reserve and private files unchanged during testing.

For an optimized distribution build and installer, use the release commands in [docs/releases.md](docs/releases.md). Debug builds are development artifacts. The Windows CI workflow runs offline regressions, native tests, distribution checks, and release compilation; model inference and manual installation checks are separate.

## Submit a pull request

Include relevant checks and their results. Use synthetic examples instead of personal documents. Put personal materials, one-off scripts and tests, local reports, and archives under the ignored `Architecture/` directory; never commit or push it. Reusable regression tests belong in the published source. Keep keys, profiles, weights, caches, and bundles out of Git. Remove obsolete generated files when safe, preserving user data and backups. `check:publish` checks tracked ignored paths; it does not inspect secrets or the full Git history.

For dependency changes, run `npm run audit:licenses` and review the notices and unresolved questions. Preserve attribution and required source snapshots. Follow [the release checklist](legal/RELEASE-CHECKLIST.md) when packaging a build.

Contributions use the project's [MIT license](LICENSE). Third-party material needs compatible, documented terms. Review and response times are not guaranteed. Follow [SECURITY.md](SECURITY.md) for vulnerabilities; keep exploit details out of public issues.

For 0.7.1 audio changes, run `npm run test:audio`, `npm run test:subagents`, and the targeted Rust audio, model timing and SQLite bootstrap tests. Report synthetic provider fixtures separately from live paid API tests. Keep local model weights and optional codecs out of committed or bundled resources. See [Audio](docs/audio.md).

For video changes, run `npm run test:video`, `npm run test:video-input`, the native `video_inference` and `video_input` tests, and the normal offline regression suite. Use isolated profiles for artifact recovery, native video input, job cancellation and Windows file reveal verification; keep model downloads, personal profiles and paid provider calls separate. See [Video](docs/video.md).

For ordinary and project subagent changes, run `npm run test:subagents` and `npm run test:chat-hosts`. Use an isolated profile for startup inventory refresh, explicit attachment forwarding, scope isolation, cancellation, restart recovery and retained media. Check both interface languages and themes; do not infer live provider success from offline fixtures.
