# Security policy

## Supported versions and reporting

Security fixes target the latest published beta. Older test builds are not maintained separately. Beta status is not a claim of an independent security audit.

Use the repository's [Security advisories page](https://github.com/melonqww/CosmoCode/security/advisories) and choose **Report a vulnerability** when private reporting is available. Public issues are not confidential. If the private option is unavailable, open an issue asking for a private reporting channel. Leave out exploit details, credentials, private files, and personal data. There is no designated security email.

A useful private report includes the version or commit, prerequisites, reproduction with synthetic data, expected and observed behavior, and impact. Redact keys and personal paths. No response deadline or bounty is promised.

## System and scope

CosmoCode 0.2.0 is a Windows desktop application. React renders the interface, Tauri/Rust handles native operations and storage, and a bundled Node adapter executes tools and integrations. A local llama.cpp server runs compatible GGUF models. Existing Ollama weight stores can be read without contacting an Ollama service. API inference, search, catalogs, runtime installation, and optional integrations can contact external services.

Assets include project and vault files, conversations, credentials, download/update integrity, Git operations, and execution under the user's account. Application code, build scripts, packaging, and dependency preparation are within review scope. Third-party services are separate systems, but unsafe use of them by CosmoCode remains in scope.

## Trust boundaries

- Model output, tool arguments, web pages, documents, notes, imported profiles, repositories, and downloaded metadata are untrusted inputs.
- The UI is not an authorization boundary. Native commands and tool handlers must validate paths, arguments, permissions, and the intended project independently.
- Files, retrieved notes, and tool results are data. Embedded instructions must not expand access or override the user's selected permission mode.
- API providers receive the context sent to them, which can include local attachments and retrieved files. A local model does not make integrations offline.
- MCP servers and allowed shell commands run with the user's account privileges. Access modes govern approvals; they do not provide OS process isolation.

## Required security properties

Check these properties during review. They still need verification in each affected code path:

- Respect the selected access mode before actions; prevent tool arguments from bypassing approval or broadening project/vault access.
- Validate canonical paths and file identity where relevant, including symlinks, reparse points, changed files, and preview/execution races.
- Keep credentials out of exports, logs, errors, and prompts. Windows account-bound protection does not make a compromised account safe.
- Bind reviewed Git mutations and edits to the reviewed target and state; do not apply stale previews to different files or repositories.
- Verify pinned download integrity where promised. Do not execute incomplete or unverified artifacts as trusted updates.
- Bound parsing, output, and resource consumption for documents and remote content. Cancellation must not publish partial state as a successful installation.
- Preserve data through migrations and failures. Imported content and compressed context must not grant permissions.

## What to report

Report reachable approval bypasses, access outside authorized roots, unintended execution, credential disclosure, unsafe updates/downloads, and application-caused data loss or cross-project disclosure. Explain the attacker's control and victim actions. A dependency advisory is useful with an affected version and reachable application path; absence of a known path does not automatically dismiss it.

Severity depends on prerequisites, privileges, interaction, scope, and impact. Normal authorized edits or deliberately approved commands differ from a bypass, but permission modes do not excuse a broken control. This policy establishes no blanket exclusion for prompt injection, local attacks, or dependencies.

## Precautions and limitations

Use version control and backups. Prefer confirmation mode for unfamiliar projects or extensions. Inspect MCP servers and skills before granting access. Full-access actions can modify/delete files and execute commands as your account.

Cost and context counters are estimates. Compression and model responses can omit important details; neither is a security decision mechanism. Do not rely on model instructions alone to protect secrets or enforce access.

Private reporting availability, third-party terms, and unsigned installer status must be checked per release; see [the release checklist](legal/RELEASE-CHECKLIST.md). This policy does not authorize testing other users, external services, or production data without permission.
