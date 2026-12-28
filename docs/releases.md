# Windows releases

The early 0.1.0 installer used a debug build. Optimized Windows distribution now uses `src-tauri/tauri.release.conf.json` with the release Cargo profile: opt-level 3, LTO, one codegen unit, and symbol stripping. This is a compilation profile, not a guarantee that every function or hardware configuration has been tested.

## Prepare and build

Run from the repository root on Windows x64 with the pinned Node runtime and prepared Rust dependencies:

```powershell
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
npm run build:adapters
node tools/prepare-skill-fixtures.mjs
npm run test:regression
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --offline --lib -- -D warnings
cargo test --locked --manifest-path src-tauri/Cargo.toml --offline --lib
npm run audit:licenses -- --strict
npm run check:publish
npm run tauri -- build --no-bundle --config src-tauri/tauri.release.conf.json -- --offline
npm run tauri -- bundle --bundles nsis --config src-tauri/tauri.release.conf.json --ci
pwsh -File tools/checks/check-installer.ps1
pwsh -File tools/checks/check-installer-migration.ps1
pwsh -File tools/checks/check-installer-prerequisites.ps1
```

Resolve failed gates before publication. Bundling may download checksum-verified NSIS tools. The installer is written to `src-tauri/target/release/bundle/nsis/`. A standalone `target/release/CosmoCode.exe` needs adjacent resources and is not a portable distribution. Bundling patches executable metadata; calculate hashes afterwards.

## Installation and startup

Setup and uninstall use `icons/icon.ico`. The installer runs for the current Windows user. Its welcome page lets the user choose startup at Windows sign-in. Fresh installs default to off. Upgrades remember the previous choice or recognize an existing startup shortcut. Windows Startup Apps can independently disable a shortcut; setup does not reset that OS setting.

Silent setup accepts `/AUTOSTART=1` or `/AUTOSTART=0`. Without an explicit flag, it retains the saved choice. Uninstall removes a startup shortcut only when its target belongs to that installation. Upgrade paths retain the choice; a full uninstall clears the installer preference. The active publisher is CosmoCode. A legacy publisher key is read only to preserve a previous custom install location when no explicit `/D=` target is supplied.

The active bundle ID is `io.github.melonqww.cosmocode`. The shared `%LOCALAPPDATA%/CosmoCode/UserData` profile is unchanged. Preserve legacy migration identifiers and database keys. WebView2 is required; its bootstrapper may need Internet access.

Setup also checks the x64 Visual C++ Runtime and its OpenMP library, required by file search and voice input. For current source builds, the minimum x64 runtime is 14.52.37029.0, matching the verified pinned Microsoft redistributable and MSVC 14.52 used by Windows CI. If missing or older than this baseline, setup downloads that pinned Microsoft package, verifies SHA-256, and invokes Microsoft's installer. Published earlier installers retain the prerequisite baseline of their own build. Internet access and Windows administrator approval may be required for that system component. Existing suitable runtimes are reused. Setup never forces a restart; Microsoft's restart-required result is passed to the setup wizard. The package is downloaded from Microsoft, not bundled or licensed as MIT. Pin details are in `tools/windows-runtime-provenance.json`; review the minimum when changing MSVC.

The application version is 0.8.0 for this beta. Use `v0.8.0-beta` for this version; the existing 0.7.0 and 0.7.1 tags, packages and checksums remain historical. Keep the package, Cargo, Tauri, and public documentation versions consistent when preparing a new version. Use the artifact hash and build record to identify a particular local rebuild. Before its maintenance page runs, setup restores the previous publisher's installation-location record into the current publisher key. This lets the old uninstaller receive its actual directory; an explicit new installation target remains separate.

## Verify the built runtime

Use an isolated profile and synthetic project folder. Never point diagnostic mode at personal data:

```powershell
$env:COSMOCODE_VERIFICATION_PROFILE = Join-Path $PWD 'Architecture/validation/release/profile'
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $PWD 'Architecture/validation/release/webview'
$env:COSMOCODE_VERIFY_ADAPTER_ROOT = Join-Path $PWD 'Architecture/validation/release/project'
$env:COSMOCODE_VERIFY_ADAPTER_REPORT = Join-Path $PWD 'Architecture/validation/release/adapter-report.json'
$env:COSMOCODE_VERIFY_SPEED_MODEL = 'qwen3.5:4b'
$env:COSMOCODE_VERIFY_SPEED_REPORT = Join-Path $PWD 'Architecture/validation/release/inference-report.json'
```

Create the project folder and launch the built EXE with `--verify-runtime` from a directory containing its packaged resources. Check that the catalog includes file access and that inference returns a completed, nonempty answer. The example reuses an installed model through the native llama.cpp engine; no running Ollama service is required. To check direct GGUF inference, put a completed library installation under the isolated profile’s UserData/models directory and set COSMOCODE_VERIFY_SPEED_MODEL to its gguf:<installation-id>/<file> identifier. Provide a compatible llama.cpp runtime when absent from resources; see [runtime discovery and installation](../src-tauri/resources/llama/README.md). Diagnostic mode does not register notification shortcuts or activate a user's existing app. Clear the variables after the check. Running the EXE from a resource-free build directory is not a packaging test.

The separate WebView2 directory isolates browser storage as well as the native profile. Microsoft documents this environment override in the [WebView2 environment reference](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/webview2-idl).

Test actual install, upgrade, startup choice, notifications, and uninstall on a separate Windows machine/account without the checkout. Record what was checked and what remains untested. An installed development-machine test does not replace that test.

## Publish

### Windows code signing

The current build is unsigned. For public Authenticode signing, obtain a trusted signing identity and complete the provider's identity checks. Current certificates generally use hardware-backed or hosted key storage; follow the issuer's current instructions rather than an old PFX-export guide.

For an open-source project, [SignPath Foundation](https://signpath.org/terms) offers a free program with project eligibility checks, verifiable CI builds, a signing policy, and manual release approval. Acceptance is not automatic. The certificate identifies SignPath Foundation as publisher. [Azure Artifact Signing](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options) is another option with geographic eligibility restrictions. A certificate authority is an alternative when that service is unavailable. A self-signed certificate does not provide public Windows trust.

Connect the selected signing client using Tauri's `bundle.windows.signCommand`, following the [Windows signing guide](https://v2.tauri.app/distribute/sign/windows/). Configure it before packaging so the app, NSIS uninstaller, and final installer pass through the signing flow. Keep signing credentials in the provider's protected storage or CI secrets, outside the repository. Do not re-sign bundled third-party binaries as your own.

After packaging, verify the app and setup file with `Get-AuthenticodeSignature`, check the timestamp and publisher, and regenerate SHA-256 sums. Signing identifies the publisher and detects changes; a new signed release may still receive SmartScreen reputation warnings. GitHub commit signatures and Tauri updater signatures serve different purposes and do not replace Authenticode.

### Release assets

Use [the release checklist](../legal/RELEASE-CHECKLIST.md). Record the source commit, dirty-tree status, version, build profile, checks, signing status, and known limitations. The current local installer is unsigned unless a signing certificate has been configured; do not describe it as signed or instruct users to disable Windows security.

Attach the installer, `SHA256SUMS.txt`, and release notes to GitHub Releases. Keep a release as a draft until its applicable checks are complete. A private repository's assets are visible only to authorized users. CI artifacts are not automatically published releases. The dependency audit's PASS result covers its stated license/distribution scope, not all product validation.

The agent browser does not distribute Chrome, Edge, Brave, Firefox or another browser binary. It uses verified compatible machine-installed candidates. The Test environment uses the existing bundled Node runtime and supported local Python when available; no Python installation or virtual machine is bundled. Record the separate runtime probes and limitations; a successful archive extraction is not a clean-machine installation.

### Optional audio and video generation

The verified audio.cpp runtime and compatible music/sound weights are installed separately on explicit request. The setup includes neither audio-generation runtime nor model weights. Existing FFmpeg may be used for conversion but is not bundled. Supported Google Lyria and ElevenLabs cloud audio routes require provider configuration, do not require local audio.cpp, and may incur charges. Verify licenses, consent, model integrity, local and mock API scope, and report untested live endpoints.

Local video uses the optional pinned stable-diffusion.cpp engine. Model weights and additional companion weights are not bundled; downloads remain explicitly confirmed. Video input for local compatible models requires a verified llama.cpp runtime and existing FFmpeg/FFprobe. Supported Google and OpenRouter cloud video paths require provider configuration and separate consent. Validate exact release metadata, scoped storage and user-visible player/reveal controls. Do not claim live provider generation based on loopback fixtures.
