# Images in CosmoCode 0.5.0

## Generate and view

Choose an image-capable API or local model, set the parameters offered for that model, and send the request. Main chat and project subagents show per-image progress, retain completed images on partial failure, and support cancellation. API spending gates include parent/subagent image usage; unknown prior billing requires confirmation. Provider availability, charges, sizes, reference images, and conversation context depend on the selected model.

Local generation uses a separate stable-diffusion.cpp CLI and compatible downloaded weights, not the llama.cpp chat server. Install the pinned verified engine through Model settings; required companion files depend on the model family. CPU, Vulkan, and CUDA runtimes are available. Automatic CUDA selection requires a successful NVIDIA memory probe; a GPU name alone is not proof of support. No model weights or image runtime binaries are committed in the source repository.

Click a generated image to open the in-app viewer without launching another photo application. Previous/next controls browse a batch, wheel input changes zoom, the folder action reveals the file, and the editor action opens the right-side mini-editor. Controls have localized tooltips and support the light and dark themes.

## Edit, save, and export

The mini-editor supports crop/resize, rotation/flips, brightness/contrast/saturation, undo/redo, and original comparison. Save writes a separate image version with provenance; the original is not overwritten. Export writes a separate PNG/JPEG/WebP file to the user's Downloads folder.

The basic object/background mode removes pixels by similarity to a selected color across the image, with erase/restore brush masks, edge preview, and transparent, solid-color, or user-selected raster backgrounds. It is a basic pixel-editing tool, not AI subject segmentation or a guarantee of clean edges on complex photographs. Source pixels and edit recipes are retained for subsequent editing where available.

## Library and document materials

The library includes generated originals and saved user edits with links to their source. `place_saved_image` inserts or replaces a selected saved image in generated Word documents, PowerPoint slides, or personal-note file blocks. It validates references, target indexes, and access before publishing a new artifact. Word/PowerPoint embed image snapshots rather than external links, preserving their images after source removal. Other document content and the original artifact stay unchanged.

Models receive English instructions. Models up to 4B parameters receive a smaller material schema and simpler guidance; larger or unknown models use their corresponding profiles. Storage supports raster PNG, JPEG, WebP, and GIF; individual document/export targets can support fewer formats. SVG/XML and extension-spoofed non-raster input are rejected by the saved-image embedding boundary.

## Trust and verification

Runtime downloads use pinned official assets with SHA-256 and size checks before extraction or capability probes. ZIP parsing bounds directory memory and actual output bytes, validates CRC and paths, and rejects duplicate destinations and unsupported entries. SD executable discovery requires a verified app-owned inventory. Provider response bodies are bounded; provider-supplied image URLs require HTTPS, public resolved addresses, DNS pinning, and validated redirects. Stored API keys stay in native code and are not accepted as ordinary image-request IPC fields.

Offline tests cover gallery/editor events, theme/layout variants, source/version preservation, real DOCX/PPTX package readback, invalid references, budget/cancellation paths, credential isolation, and synthetic runtime/HTTP integrity failures. These checks do not establish live provider behavior, GPU compatibility on every machine, or independent security certification.
