# Working on CosmoCode

Work inside this repository's checkout. Preserve existing changes, user data, and settings. Leave sibling projects alone. Do not use Computer Use.

## Build

Keep the development version at 0.1.0 until the maintainer requests an official release or a version change. Identify local rebuilds by their SHA-256 and build record.

Prepare dependencies and adapters as described in `CONTRIBUTING.md`. After changes, build the application with this command:

```powershell
npm run tauri -- build --debug --no-bundle --config output/autostart-build-config.json -- --offline
```

Read `docs/releases.md` before packaging the compiled EXE. Ship the installer with its resources. Packaged apps use resources beside the EXE; unbundled debug builds can use `src-tauri/resources/adapters` from the checkout.

For optimized Windows distribution, after preparing and checking adapters, use the release build explicitly requested by the maintainer:

```powershell
npm run tauri -- build --no-bundle --config src-tauri/tauri.release.conf.json -- --offline
npm run tauri -- bundle --bundles nsis --config src-tauri/tauri.release.conf.json --ci
```

The release Cargo profile enables optimization and LTO. A debug installer is a development artifact; do not label it as an optimized release. Do not install over a running user's application.

## Replace a local development build

The maintainer's development copy is `output/autostart/CosmoCode.exe`. Use the current `src-tauri/target/debug/CosmoCode.exe` when updating it. Before replacement, make sure work is saved, safely close only the relevant CosmoCode processes, and back up the previous development EXE. Copy the new file, compare SHA-256, and launch it.

An installed app's Windows startup shortcut must point to its installed EXE. Keep it separate from the maintainer's development copy. Do not overwrite resources used by a running app or change a user's profile to make a check pass.

## Verify

Check the adapter catalog with an isolated project folder and obtain a short real response from a local model. Opening a window alone does not verify either operation. If a check fails or cannot run, report that limitation directly.

Keep source files, lockfiles, tests, build provenance, and required third-party notices in Git. Local archives belong in the ignored `Architecture/` directory; generated files and personal data must stay out of the published tree.
