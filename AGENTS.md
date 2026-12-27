# Working on CosmoCode

Work inside this repository's checkout. Preserve existing changes, user data, and settings. Leave sibling projects alone. Do not use Computer Use.

## Build

The current version is 0.7.1 (beta). Keep it unchanged until the maintainer requests another version change. Identify local rebuilds by their SHA-256 and build record. Keep public documentation consistent with the application manifests.

Prepare dependencies and adapters as described in `CONTRIBUTING.md`. After changes, build the application with this command:

```powershell
npm run tauri -- build --no-bundle --config src-tauri/tauri.release.conf.json -- --offline
```

Read `docs/releases.md` before packaging the compiled EXE. Ship the installer with its resources. Packaged apps use resources beside the EXE; unbundled debug builds can use `src-tauri/resources/adapters` from the checkout.

For optimized Windows distribution, after preparing and checking adapters, use the release build explicitly requested by the maintainer:

```powershell
npm run tauri -- build --no-bundle --config src-tauri/tauri.release.conf.json -- --offline
npm run tauri -- bundle --bundles nsis --config src-tauri/tauri.release.conf.json --ci
```

The release Cargo profile enables optimization and LTO. A debug installer is a development artifact; do not label it as an optimized release. Do not install over a running user's application.

## Replace a local development build

The maintainer's development copy is `output/autostart/CosmoCode.exe`. Use the current `src-tauri/target/release/CosmoCode.exe` when updating it. Before replacement, make sure work is saved, safely close only the relevant CosmoCode processes, and back up the previous development EXE. Copy the new file, compare SHA-256, and launch it.

An installed app's Windows startup shortcut must point to its installed EXE. Keep it separate from the maintainer's development copy. Do not overwrite resources used by a running app or change a user's profile to make a check pass.

## Verify

Keep PDF system instructions, tool descriptions, and model-facing guidance in English. Preserve the original language of source documents and user-facing localization.

Check the adapter catalog with an isolated project folder and obtain a short real response from a local model. Opening a window alone does not verify either operation. If a check fails or cannot run, report that limitation directly.

Keep source files, lockfiles, reusable regression tests, build provenance, and required third-party notices in Git. Put personal files, local plans, one-off scripts and tests, diagnostic reports, and archives in the ignored `Architecture/` directory, even when they contain code. Never commit or push that directory. Standard dependency, build, and runtime resource directories retain their required locations and remain ignored. Remove obsolete generated files when safe; preserve user data, backups, and files whose purpose is uncertain.

Prepare optimized release builds only. Synchronize the release version and current public documentation when the maintainer requests a commit and push. Keep historical release notes and required provenance accurate. Remove replaced generated application copies after the new build is verified, preserving user data and backups.
