# Canvas / Skia distribution records

This directory concerns **`@napi-rs/canvas`**, the native drawing dependency used by PDF.js. It is unrelated to the Canva online service. No Canva integration was found in the application source or integration catalogs during this review.

## Pinned artifacts and evidence

- Package: `@napi-rs/canvas-win32-x64-msvc@1.0.10`.
- Official npm tarball was verified against the SHA-512 integrity in the application's `package-lock.json`. Its native `.node` module and `icudtl.dat` match both the installed dependency and the prepared application resources byte for byte.
- The wrapper's npm metadata and registry-published provenance statement identify canvas commit `7d19abed029287e7c26b14eaa6e67d560a37d853`.
- That source pins Skia submodule commit `95ee33d7ec7791ab9c071675710a14fe6408ae4f`. Build scripts, Cargo.lock, DEPS, URLs, and SHA-256 records are preserved in `evidence/` and `inventory.json`.
- The registry attestation is retained as source evidence. Its signature was not independently verified here. This is an upstream binary, not a locally reproduced build.

## Notice coverage

`notices/` contains the pinned Skia license and notices for skcms, ETC1, Skia's third-party wrappers, and the external libraries selected by the upstream Windows build: Brotli, Expat, FreeType, HarfBuzz, Highway, ICU, libjpeg-turbo, JPEG XL, libpng, libwebp, Wuffs, and zlib. FreeType's separately licensed BDF/PCF, gzip, hashing, and HarfBuzz-derived files are also retained. FreeType uses the permissive FTL option. NOTICE includes the FreeType and IJG acknowledgements.

The inventory also conservatively includes **all 93 registry packages in the upstream canvas Cargo.lock**, including build-time and other-platform dependencies. Nested notices from vendored libaom/libavif/mimalloc sources are preserved. Seven missing crate-local MIT files were obtained from the exact upstream commits recorded in their published `.cargo_vcs_info.json` files.

Four MPL-2.0 crates have complete, unmodified upstream source archives in `sources/`: cssparser 0.38.0, cssparser-color 0.6.0, cssparser-macros 0.7.0, and dtoa-short 0.3.5. Archive hashes match Cargo.lock. Recipients may obtain and modify these sources under their included MPL terms; CosmoCode's MIT license does not replace those terms.

This is a conservative source-derived notice inventory, **not an exact linker map or legal clearance**. Inclusion does not assert that every listed component is linked on Windows. It addresses the previously missing binary provenance and component-notice records; remaining application release checks are separate.

## Verification and updates

`tools/canvas-notices.mjs` runs offline as part of `npm run audit:licenses`. It checks the pinned package/integrity, installed and bundled binary hashes, every collected notice/evidence/source hash, and Cargo.lock coverage. Missing or changed records reopen the release question instead of silently reusing old notices.

For an upgrade, repeat the official tarball/lockfile comparison, identify the source commit and Skia revision, review changed build flags and dependency revisions, collect notices from those exact sources, preserve required sources, and update the inventory. Do not merely change the version field or remove a failing check. Downloaded source and build scripts were inspected as data and were not executed during notice collection.
