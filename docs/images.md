# Images in CosmoCode 0.6.0

## Generate and view

Choose an image-capable API or local model, set the parameters offered for that model, and send the request. Main chat and project subagents show real per-image sampling progress, let you open each completed image before the rest of its batch finishes, retain completed images on partial failure, and support cancellation. Local SD progress drains both output streams and carriage-return updates; preparation and non-streaming providers use an indeterminate indicator rather than invented percentages. API spending gates include parent/subagent image usage; unknown prior billing requires confirmation. Provider availability, charges, sizes, reference images, and conversation context depend on the selected model.

Local generation uses a separate stable-diffusion.cpp CLI and compatible downloaded weights, not the llama.cpp chat server. Install the pinned verified engine through Model settings; required companion files depend on the model family. CPU, Vulkan, and CUDA runtimes are available. Automatic CUDA selection requires a successful NVIDIA memory probe; a GPU name alone is not proof of support. No model weights or image runtime binaries are committed in the source repository.

Click a generated image to open the in-app viewer without launching another photo application. A left thumbnail strip and previous/next controls browse a batch, wheel input changes zoom, the folder action reveals the file, and the editor action opens the mini-editor in the shared resizable right panel. Controls have localized tooltips and support the light and dark themes.

## Edit, save, and export

The mini-editor supports crop/resize, rotation/flips, brightness/contrast/saturation, undo/redo, and original comparison. Save writes a separate image version with provenance; the original is not overwritten. Export writes a separate PNG/JPEG/WebP file to the user's Downloads folder.

The basic object/background mode removes pixels by similarity to a selected color across the image, with erase/restore brush masks, edge preview, and transparent, solid-color, or user-selected raster backgrounds. It is a basic pixel-editing tool, not AI subject segmentation or a guarantee of clean edges on complex photographs. Source pixels and edit recipes are retained for subsequent editing where available.

## Library and document materials

The library includes generated originals and saved user edits with links to their source. `place_saved_image` inserts or replaces a selected saved image in generated Word documents, PowerPoint slides, or personal-note file blocks. It validates references, target indexes, and access before publishing a new artifact. Word/PowerPoint embed image snapshots rather than external links, preserving their images after source removal. Other document content and the original artifact stay unchanged.

There is no separate Use image button. Ask the assistant to reuse an image from the current chat: scoped discovery exposes saved IDs and metadata, while confirmed vision models can inspect actual pixels through a bounded tool. Text-only models do not gain visual understanding. Images and target documents from other chats are not silently exposed. Ordinary-chat Word creation can embed exact current-chat references without a project folder. When inserting into an existing document more than once, subsequent placements must use the latest returned artifact version.

Models receive English instructions. Models up to 4B parameters receive a smaller material schema and simpler guidance; larger or unknown models use their corresponding profiles. Storage supports raster PNG, JPEG, WebP, and GIF; individual document/export targets can support fewer formats. SVG/XML and extension-spoofed non-raster input are rejected by the saved-image embedding boundary.

## Trust and verification

Runtime downloads use pinned official assets with SHA-256 and size checks before extraction or capability probes. ZIP parsing bounds directory memory and actual output bytes, validates CRC and paths, and rejects duplicate destinations and unsupported entries. SD executable discovery requires a verified app-owned inventory. Provider response bodies are bounded; provider-supplied image URLs require HTTPS, public resolved addresses, DNS pinning, and validated redirects. Stored API keys stay in native code and are not accepted as ordinary image-request IPC fields.

Offline tests cover gallery/editor events, theme/layout variants, source/version preservation, real DOCX/PPTX package readback, invalid references, budget/cancellation paths, credential isolation, and synthetic runtime/HTTP integrity failures. The 0.5.1 checks also generated two distinct 512×512 PNGs using the real local Qwen Image stable-diffusion.cpp CLI, and local Qwen3.5 4B/9B created Word files containing two original saved photos. The diffusion check did not exercise the installed GUI or its scheduler. These checks do not establish live provider behavior, GPU compatibility on every machine, or independent security certification.

## Chat materials, variants, and transfers

The Created panel is available in ordinary chats as well as projects. It collects documents, generated images, user attachments and saved edit versions from the selected conversation, with app-styled newest/oldest date, media-type, actual producing-model and author filters. Legacy materials without producer metadata remain unknown. Switching away from unsaved editor changes asks for confirmation. Portrait previews fit the available area without clipping or stretching; narrow windows keep the editor in a visible overlay.

Local variants use distinct per-image seeds; an explicit base seed preserves batch reproducibility. Compatible API requests receive distinct English variation guidance. Output identifiers remain unique across concurrent requests. Actual provider output diversity still depends on the selected model.

Required model files are checked natively before image generation. Failed transfers retain resumable partial files and use bounded retry with Range and integrity validation. Closing the window to the tray keeps active transfers alive; complete exit asks for confirmation. Completion notifications have a separate preference. Operating-system notification permissions still apply.

Chat-response notifications and unread completion dots are suppressed while that chat is visible in the active application window. Returning to the already selected chat acknowledges its completion without another sidebar click; unrelated unread chats remain marked. On Windows the foreground top-level window, visibility and minimized state determine activity rather than WebView keyboard focus alone.

Image listing for chat materials is scoped to the selected conversation before scanning disk. Generated-image previews use bounded full-image and thumbnail caches; the viewer and saved exports use the full original. Pixel-edit previews render at a reduced resolution and coalesce updates per frame; the exported image uses the requested full dimensions. Interrupted direct image batches retain completed slots and restart only unfinished variants, not an interrupted diffusion step. Local SD still uses separate processes and scheduler leases per image to preserve early availability and cancellation.

## Visual context efficiency

Implicit previews for the two latest saved-chat images are prepared only after confirming image-input support. Exactly identical original bytes may share a single automatic preview with both saved image IDs explicitly identified; distinct originals remain separate even when their previews look identical. Large automatic previews can use up to a 1600-pixel longest side when the resulting raster data URL is smaller, within the existing 8-million-character per-image bound. The model is told when a preview was reduced and may inspect a full original by exact saved ID within the explicit inspection limit. Explicit attachments, image-generation reference inputs, document placement, stored originals and editor exports retain their original detail. Generation history shares repeated reads and removes repeated copies of the same generated record within one turn, while preserving distinct IDs, order, deliberate explicit attachments and repeated images in different turns.

The optional vision-projector workflow is separate from image generation. Compatible catalog text/vision GGUF installations have pinned model-specific companion files; missing or invalid projectors cannot silently activate vision. The selected llama.cpp runtime and model must confirm image support. The release tests validate companion discovery and checks, not live visual inference with newly downloaded projectors. Previously generated and edited photos remain available through permitted Storage lookups and note embeds without altering originals.
