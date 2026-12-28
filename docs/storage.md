# Storage and data transfer

`src-tauri/src/storage.rs` owns the native profile. Installed and development builds share `%LOCALAPPDATA%/CosmoCode/UserData`; the EXE location does not select a different profile.

## Profile contents

| Path | Contents |
| --- | --- |
| `database/workspace.sqlite3` | Projects, settings, and access preferences |
| `database/chat-history.sqlite3` | Conversations, task memory, drafts, and attachments |
| `database/personal-notes.sqlite3` | Notes and file-block metadata |
| `database/mcp.sqlite3`, `config/` | Integration configuration |
| `skills/`, `mcp/` | Installed packages, environments, and persistent integration data |
| `documents/`, `personal-note-files/`, `library-uploads/` | Documents and imported attachments |
| `plans/`, `file-checkpoints/`, `speech/` | Plans, file checkpoints, and voice resources |
| `memory/user-memory.md`, `memory/projects/` | Editable persistent user and project memory |
| `models/` | Application-managed model installations and manifests |
| `runtime/llama/`, `sd/` | User-installed llama.cpp and verified stable-diffusion.cpp runtimes |
| `generated-images/` | Generated raster originals, separately saved edits, and edit recipes |
| `updates/` | Downloaded application updates |
| `backups/`, `cache/`, `staging/`, `logs/` | Backups and working data |

Project folders and Obsidian vaults remain at their original locations; the profile stores references. CosmoCode can read compatible existing weights from an Ollama store selected through `OLLAMA_MODELS` or its default location. The store remains separate from application-managed downloads; using these weights does not require a running Ollama service.

Automation definitions and recent run history use workspace preferences under `cosmocode.automations.v1`. Scheduling requires the application to be running. A history entry records dispatch or an error and does not certify successful task completion.

Image originals are never overwritten by editor saves. Derived versions retain a source reference and bounded edit recipe; export creates a separate file in Downloads. Generated-image storage accepts raster PNG, JPEG, WebP, and GIF, not SVG or XML disguised by an extension. Embedded Word/PowerPoint snapshots remain available even if their original image is removed.

## Protection and writes

Windows DPAPI protects API keys for the current account. Native bootstrap exposes only credential-presence and revision metadata. Provider identifiers select stored keys in native chat/image/speech/metadata requests; saved keys are not read back into the interface. A new key is sent only through the explicit write-only credential command. Changing an authenticated endpoint requires saving the key for that address again. Portable exports omit keys, so users enter them again after import. Old exports and backups are not rewritten automatically. Copying encrypted keys to another machine does not make them portable.

Read or decryption failures must not replace existing data with empty defaults. The settings queue retains failed writes for retry; resolve save errors before a normal exit. A profile lock prevents simultaneous writers.

Changing the bundle ID does not move the shared profile or rename its database keys. Previous Tauri directories can remain migration sources for older installations. Migration retains the original data and verifies a copied profile before publication.

## Backups and restore

Data management is available in application settings. Consistent backups use SQLite's backup API and verify ordinary files. Pending writes must finish; running tasks may block the operation. A partial copy is not a completed backup.

Rebuildable MCP installation environments and caches are excluded from normal backups. Persistent MCP data is retained. Packages may need reinstallation after restore. Keep the original backup until the restored profile has been checked.

## Runtime verification profiles

`--verify-runtime` requires an absolute `COSMOCODE_VERIFICATION_PROFILE` path. The directory must be empty or carry the diagnostic marker created by CosmoCode. The mode uses its own profile, skips normal single-instance activation and notification registration, and must not be pointed at personal data. It does not change the normal application's profile location.

Keep profiles, databases, keys, private notes, logs, and conversation exports out of Git. The ignored `Architecture/` archive can contain test data and is not part of the public source distribution.

## Agent storage scopes

The `test-environments/` directory contains app-owned per-chat receipts and scoped test files, created lazily; payload bytes are limited independently of temporary execution staging. User deletion is reconciled instead of silently recreating files or environments. Browser `agent-browser-runs/` contains only short-lived, receipt-identified snapshot profiles, cleaned after processing. These directories are not ordinary project roots or import sources.

Stored generated/edited images, documents and eligible attachments have stable material IDs and provenance. Obsidian can resolve permitted materials by a bounded Storage query, preserve original bytes when copying to a vault, and attach relative links/embeds. Access settings and exclusions govern what the model retrieves, not what the user can manually browse or edit.
Standalone Obsidian mini-chat automatically queries eligible ordinary-chat Storage materials without a source-chat selector. Previously selected explicit sources are cleared before new requests; affected historical context is not replayed. Project-private data remains scoped to its project, and category restrictions/exclusions are enforced by native retrieval.

## Audio and in-progress messages

Generated audio bytes and JSON metadata are saved under managed `UserData/generated-audio/<chat-id>/` identifiers. Global Storage includes generated audio; the current chat’s Created panel lists its own files and explicitly linked subagent output, with filters, player and export. Project chats retain their files, but generated audio is not copied to connected project folders or automatically shared as raw bytes between unrelated chats. History automatically contains generated audio metadata; attach a saved file to pass audio bytes to a verified supported model. Whisper speech transcripts are not a classifier for music or effects. Audio settings and validated timing observations persist in the workspace; unfinished clip slots and text follow-ups remain in chat history. Bootstrap uses an immediate SQLite write transaction before reading/migrating settings, allowing the existing bounded busy timeout to wait for concurrent writers without a stale WAL snapshot or data reset.

## Video and durable cloud jobs

Generated video and validated metadata are saved under `UserData/generated-video/<chat-id>/`. WebM/MP4 clips stay linked to the chat and parent-linked child output; the user can view them in Storage or Created, download a separate file, attach the original or reveal the real file in Explorer. Scoped native identifiers prevent arbitrary file paths. Local model packages use `video-models/` with shared immutable companions. Cloud video job receipts persist in `database/workspace.sqlite3`; credentials remain in native credential storage. Recovery can poll an existing receipt, but cannot blindly resubmit a billable job. See [Video](video.md) for limits and explicit upload/approval rules.

Created materials from delegated tasks remain stored under the originating child and linked to the current parent conversation. A sibling conversation cannot enumerate those children or their results. In ordinary chats, an explicitly selected attachment or generated-media reference is needed before forwarding it; enabled persistent user memory is a separate shared feature.
