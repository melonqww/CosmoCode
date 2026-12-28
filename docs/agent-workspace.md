# Agent workspace in CosmoCode 0.9.0

The **Test environment** is a disposable, app-managed workspace for a chat or agent. It is not a VM and does not replace the normal project shell.

- The environment is created only when needed. The agent selects 1–1024 MiB of logical payload capacity; this is not preallocated disk space. Program runtime staging and temporary browser profiles are accounted separately.
- File operations use bounded app APIs, exact environment IDs, relative paths and SHA-256 for version-sensitive mutations. The native boundary checks ownership, exclusions, file identity, quota and deletion. Manually deleted data is not silently recreated.
- Approved typed Node script, Node test and supported local Python calls use a Windows AppContainer with a sanitized environment, bounded Job, read-only input snapshots and bounded stdout. No arbitrary executable, PowerShell/cmd, subprocesses, package installation, credentials or raw network are available within these modes. System resources may remain readable; this is limited isolation, not an OS virtualization guarantee.
- The native broker permits an exact approved public HTTPS GET and bounded text result. Private/loopback targets, redirects and credential URLs are rejected. External API model disclosure requires its own authorization. Untrusted content does not grant new permission.

## Read-only agent browser

The browser retrieves the approved HTTPS page through the native broker, reconstructs inert semantic markup, and renders it locally with an already installed Windows Chromium browser in a fresh disposable profile. It returns current URL, title, bounded text, permitted links and Chromium diagnostic logs. It does not run website JavaScript, navigate the user's tabs, retain their cookies, submit forms, upload files or provide unrestricted browser control. Chromium flags, CSP and Job limits are not equivalent to OS egress virtualization.

| Browser | Status |
| --- | --- |
| Google Chrome | Real Windows native snapshot and controlled DOM fixture verified |
| Microsoft Edge | Real Windows native snapshot and controlled DOM fixture verified |
| Brave | Conditional 64-bit machine-installed candidate; exact Authenticode publisher, fixed path and offline local DOM probe required. Discovery/probe fixtures checked; no real Brave execution on this machine. |
| Vivaldi, Opera, Yandex Browser, Firefox and other browsers | Not supported by this renderer; use ordinary page reading when available. |

No browser is downloaded or bundled for this feature. The native selector accepts only fixed machine-install paths and verifies the Windows code-signing chain and expected publisher using cached trust, not arbitrary user/model paths. A failed probe or missing verified renderer produces no browser result and directs the model to the ordinary reader if enabled. The separate reader is not a browser session.

Source basis for the conditional Brave candidate: [Brave's machine-install path review](https://github.com/brave/brave-browser/issues/39029), [Windows headless QA](https://github.com/brave/brave-browser/issues/42111), and the vendor's [Windows signing identity](https://github.com/brave/bravebot/blob/main/docs/development/releasing.md). This is compatibility evidence, not a live test of the installed Brave executable.

## Security audit (0.6.2)

Request a defensive security audit naturally in chat. The isolated model route offers a single security-audit tool and only the current connected folder, current Test environment, or exact user-supplied HTTPS URL. The app asks for ownership or explicit permission before collecting evidence; ambiguous targets require clarification. Native checks read bounded regular text files with inherited exclusions. Potential credentials are never tested or included in results; sensitive-looking credential files are identified by presence only. Findings describe fixed observations and recommendations, not proven exploitability. Dependency checks inspect reproducibility signals only; no advisory database or online package scan is performed.

A site review issues a single TLS-validated HEAD through the existing DNS-pinned HTTPS broker, with no redirect following, response body, credentials or cookies sent. Only known header-policy observations, counts and status are retained. No external endpoint is accessed without an explicit user target and confirmation.

A local report maps IDs to relative source locations. Optional model analysis receives only redacted IDs, rule descriptions, severities and line numbers, with no agent tools, prior chat, raw paths, URLs or source content. API analysis requires separate disclosure consent. Revoked project access or a deleted Test environment invalidates the current evidence. Audit is not penetration testing or an assurance of security; the normal project shell remains separate and is not an isolation boundary.

## Subagents in ordinary conversations and projects

The same Subagents drawer is available in ordinary chats and project chats. The coordinator delegates with `spawn_subagent` to a compatible text, image, audio or video model and receives the child's verified result or error. The drawer lists only children of the current conversation, shows progress and history, and supports explicit stopping and continuing a completed or interrupted child. Children cannot spawn further children or run two simultaneous continuations. Stopping only the parent leaves detached child work running; deleting the owner stops its children.

Ordinary children have no project file roots or access to unrelated chat history. Forwarding media or documents requires an explicit reference from the parent: exact named attachments or saved generated image, audio and video IDs/paths. Unsupported video input is refused rather than replaced by unrelated inference. Cloud media or data disclosure remains separately authorized. Completed media is stored under its child, linked into the parent transcript and Created panel; a saved reference is metadata, not automatic native understanding. Persistent user memory, if enabled, is shared across chats by design.

## Audio generation through subagents

Choose a ready local audio model or a supported configured API audio model with `spawn_subagent`. Local audio subagents can generate a bounded sequence of clips; a cloud generation delegates one request and requires explicit approval. Output is stored in the child chat, linked to the parent message and shown in Created. Generated audio is not automatically written into the project folder or sent as raw content to another model. Attach audio explicitly for analysis by a verified compatible input model; Whisper fallback is for speech. The local parent/child SFX workflow and saved result playback were exercised in an isolated Windows profile; API contracts were exercised without live cloud calls.

## Live text follow-ups

During text inference, send further text in the same chat. Instructions are queued, saved and included at a safe boundary; the running model call is not interrupted. Stop remains a separate action. Queued instructions remain visible after interruption and can be delivered on resume. Model/tool timing excludes explicit user approval waits. Files, special modes and image/audio generation require a separate request.

## Video generation through subagents

Select a ready local video model or an explicitly enabled API video model for delegation. The same model-specific settings and approval rules apply as in direct chat; local generation is resource-scheduled. Files stay in the child chat and the parent receives linked result metadata and playback. Raw video is supplied only through an explicit attachment to a verified video-capable model. Recovery of a stored provider job preserves the child/parent scope. See [video capabilities and limits](video.md).
