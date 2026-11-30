# Changelog

Changes are recorded here before publication. A section under Unreleased does not mean that its installer has been published or independently tested on every supported machine.

## Unreleased

### Added

- Optional Windows startup on the installer's welcome page, remembered during upgrades. Silent setup accepts `/AUTOSTART=0` or `/AUTOSTART=1`.
- An optimized Windows release build configuration.
- Windows CI for local regression tests, native tests, license checks, and release compilation.
- English/Russian localization checks for missing keys, interpolation and language switching.
- Pull request and issue templates, contribution guidance, and a code of conduct.
- English architecture, storage, testing, and release documentation, with an English/Russian README pair.

### Changed

- Application ID is `io.github.melonqww.cosmocode`; the publisher is CosmoCode. Existing application data remains in the same profile directory. Legacy identifiers are retained only where required for migration.
- Project emblems use a compact picker with 120 emoji, bilingual search, categories, and saved recent choices.
- Welcome text on the empty chat screen is no longer selectable. Chat messages and input fields keep their normal selection behavior.
- Search results retain supplied author, credit, and license metadata. Stack Exchange queries use a short local cache and persistent API backoff in the native app.
- SearXNG now requires a user-configured authorized server. GDELT replaces Google News RSS in the free news backend; returned metadata retains its source citation.
- The distribution audit checks the current free MIT desktop scope separately from conditions for future hosted or paid offerings.

### Fixed

- Setup and uninstall use the CosmoCode icon.
- Reinstallation restores the previous publisher's install-location record before invoking its uninstaller.
- Windows startup targets the installed executable.
- Fresh profiles no longer receive a demonstration conversation.
- Choosing a project emoji saves it immediately, without saving other unfinished project edits.
- Setup detects missing or outdated Visual C++ Runtime components and installs a hash-verified package from Microsoft when needed.

## Earlier development builds

Version 0.1.0 remains the development version until the first official release. Earlier local installers used debug builds; current release-profile artifacts use optimized compilation. These local tests are not a public release history or a performance comparison.
