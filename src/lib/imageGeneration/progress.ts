import type { GeneratedImageRecord, ImageGenerationState, ImageSlotProgress } from "./types";

/** Merge live events without losing an already saved image to a delayed progress event. */
export function updateImageProgress(state: ImageGenerationState, event: ImageSlotProgress): ImageGenerationState {
  if (!Number.isInteger(event.index) || event.index < 0 || event.index >= state.count) return state;
  const slots = [...state.slots];
  const previous = slots[event.index];
  if (previous?.status === "completed" && event.status !== "completed") return state;
  const percent = typeof event.percent === "number" && Number.isFinite(event.percent)
    ? Math.max(previous?.percent ?? 0, Math.max(0, Math.min(100, event.percent)))
    : previous?.percent ?? null;
  slots[event.index] = { ...previous, ...event, percent, image: event.image ?? previous?.image };
  return { ...state, slots };
}

export function availableGeneratedImages(images: GeneratedImageRecord[] = [], generation?: ImageGenerationState): GeneratedImageRecord[] {
  const seen = new Set<string>();
  return [...images, ...(generation?.slots.flatMap(slot => slot.image ? [slot.image] : []) ?? [])]
    .filter(image => { if (!image.id || seen.has(image.id)) return false; seen.add(image.id); return true; });
}

export function resumeImageSlots(state: ImageGenerationState): ImageGenerationState {
  return { ...state, active: true, slots: state.slots.map(slot => slot.image
    ? { index: slot.index, status: "completed", percent: 100, image: slot.image }
    : { index: slot.index, status: "queued", percent: null }) };
}
