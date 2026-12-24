import type { GeneratedImageRecord } from "./imageGeneration";

// UI routing only; native commands still validate every image reference.
export const IMAGE_EDITOR_EVENT = "cosmocode-open-image-editor";
export function openImageEditor(image: GeneratedImageRecord) {
  window.dispatchEvent(new CustomEvent(IMAGE_EDITOR_EVENT, { detail: image }));
}
