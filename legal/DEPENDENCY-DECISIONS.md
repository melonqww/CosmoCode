# Dependency distribution records

Original application code remains MIT. Runtime dependencies retain their own licenses; MIT is not a blanket replacement for their terms.

## Verified records

- **Node:** official pinned 24.13.1 win-x64 runtime, upstream license and checksum provenance.
- **ripgrep:** controlled source build without PCRE2, component/runtime notices and binary/source/inventory hashes. See `legal/ripgrep/` and the pinned provenance in `tools/`.
- **Voice:** pinned upstream whisper.cpp/ggml CPU binaries and notices. Model weights are downloaded separately. See `legal/whisper/`.
- **Canvas/Skia (2026-11-28):** official npm archive matches the lockfile and bundled module/ICU bytes. Pinned source-derived records cover 111 components and 206 notices; complete upstream source archives for four MPL crates are included. FreeType uses FTL, and FreeType/IJG credits are in NOTICE. See [canvas/README.md](canvas/README.md). This is conservative notice coverage, not an exact linker SBOM or a claim of a reproducible upstream build.

`npm run audit:licenses` verifies the prepared records against current dependencies and reports unresolved items in [REPORT.md](REPORT.md). A changed or missing canvas notice, source archive, package pin, or binary reopens its check. The inventory also includes build and other-platform packages conservatively.

## Service-use review and future offerings

Windows setup may download the unmodified Microsoft Visual C++ Runtime directly from Microsoft when the required x64 runtime is absent or outdated. Its URL, hash, signature verification record and minimum version are in `tools/windows-runtime-provenance.json`. It is an external system prerequisite, not a bundled MIT dependency. Microsoft's terms apply: [runtime downloads](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist/) and [redistribution guidance](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files).

- Enabled search services were reviewed on 2026-11-28 for free desktop distribution, including local result storage, attribution, access restrictions, and throttling. The public SearXNG pool and Google News RSS were removed. See [SEARCH-REPLACEMENT.md](SEARCH-REPLACEMENT.md) and its hash-bound review record; changes reopen the audit.
- Before a future paid or contractual offering, establish the actual seller/licensor, contact, and applicable terms.

Historical notes about removed fontkit/dfa/brotli JavaScript paths, the PCRE2-enabled ripgrep binary, and an API-only search configuration do not describe the current dependency tree. The previous decision note is retained in the local Architecture archive.
