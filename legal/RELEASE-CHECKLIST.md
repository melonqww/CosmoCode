# Release checklist

A successful build is not a release approval. Record evidence for the exact source snapshot and artifact being distributed.

## Source

- [ ] Review the final Git tree and history for credentials, personal documents, exports, generated files, and unintended weights. `check:publish` covers only tracked ignored paths.
- [ ] Keep LICENSE, NOTICE, dependency notices, and required MPL source snapshots.
- [ ] Run relevant regression tests and record skipped or failed checks.
- [ ] Link release notes to the actual source commit and label the release as beta.

## Windows artifact

- [ ] Prepare the pinned adapter dependencies with `npm run build:adapters`. Separately provide and record the compatible llama.cpp runtime used for inference, including its source, version, hash and notices.
- [ ] Run `npm run audit:licenses -- --strict` and resolve distribution questions for the exact artifact. A non-strict inventory is not clearance.
- [x] Verify pinned canvas/Skia binary provenance and collect source-derived component notices: [records](canvas/README.md), 2026-11-28. Repeat on dependency changes; this is a conservative inventory, not an exact linker map.
- [x] Review current terms for enabled search backends and display/storage of returned content: [review](SEARCH-REPLACEMENT.md), 2026-11-28. API access does not grant rights to every result; repeat when the implementation or terms change.
- [ ] Follow the build and bundle procedure in [docs/releases.md](../docs/releases.md). Ship the installer with resources, not a standalone development EXE.
- [ ] Verify the included adapter, Node, ripgrep, voice binaries, license files, and source snapshots.
- [ ] Test installation, launch, adapter catalog, short real inference, upgrade, and uninstall on a separate Windows test machine/account without a developer checkout. Check that uninstall preserves or explicitly asks about user data.
- [ ] State Windows architecture, debug/optimized status, code-signing status, prerequisites, and known limitations. Do not tell users to disable security software.
- [ ] Generate SHA-256 sums after final packaging. Upload the exact verified files as release assets; do not commit installers to Git.

## Publication

- [ ] Confirm repository visibility and intended audience. A release in a private repository is not publicly downloadable.
- [ ] Configure a working private vulnerability-reporting channel. SECURITY.md must not invent a contact or promise an unavailable channel.
- [ ] Create a draft prerelease, attach the installer, SHA256SUMS.txt, and release notes, then review the download and installation instructions.
- [ ] Publish only after the applicable gates above are satisfied. Test the download as the intended audience.

Before a paid or contractual offering, separately determine the licensor/seller, contact, and applicable terms. Original application code is MIT; external services and models retain their own terms. No company registration or legal clearance is asserted by this checklist.

For 0.9.0 check the optional audio.cpp license manifest. No audio-generation runtime, model weights or FFmpeg are bundled; optional downloads retain publisher-specific terms. Check the separate required Stability AI Community License acceptance and large-download confirmation. Cloud music and sound providers retain their account, content and billing terms; the app does not bundle their credentials or imply music ownership.

The optional video models and diffusion runtime are not part of the installer. Verify publisher/model license evidence and separately approved large weights. Existing FFmpeg/FFprobe can be required for local video input; they are not included. Verify the pinned provider contracts, explicit disclosure and paid-call approval; provider terms and billing remain independent.
