import { Channel, invoke } from "@tauri-apps/api/core";
import {flushPreferences} from "../workspaceStorage";
import {nativeErrorMessage} from "../nativeError";
import {t} from "../../i18n";
import { resolveApiTarget } from "../localInference";
import type {
  ImageGenerationResult,
  ImageGenerationSettings,
  ImageModelCapabilities,
  ImageSlotProgress,
} from "./types";

import { ImageUrlCache } from "./urlCache";
import { collectImageHistory } from "./historyImages";
export { automaticVisionReferences } from "./historyImages";
const imageUrlCache = new ImageUrlCache(48 * 1024 * 1024, 24);
const thumbnailCache = new ImageUrlCache(12 * 1024 * 1024, 180);
let thumbnailQueue = Promise.resolve();
let previewQueue = Promise.resolve();

export function readGeneratedImageUrl(path: string): Promise<string> {
  if (!path || path.startsWith("data:")) return Promise.resolve(path);
  return imageUrlCache.read(path, () => invoke<string>("read_generated_image", { path }));
}

// Only thumbnails are downsampled. The viewer and editor always read the full original.
export function readGeneratedImageThumbnail(path: string, maxSide = 160): Promise<string> {
  if (!path) return Promise.resolve("");
  return thumbnailCache.read(maxSide + ":" + path, () => {
    const work = (maxSide > 160 ? previewQueue : thumbnailQueue).then(async () => {
      const url = await readGeneratedImageUrl(path);
      if (typeof Image === "undefined") return url;
      const image = new Image(); image.src = url; await image.decode();
      const scale = Math.min(1,maxSide / Math.max(image.naturalWidth,image.naturalHeight));
      if (scale === 1) return url;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1,Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1,Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext("2d"); if (!ctx) return url;
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      return canvas.toDataURL("image/png");
    });
    const tail = work.then(() => {}, () => {});
    if (maxSide > 160) previewQueue = tail; else thumbnailQueue = tail;
    return work;
  });
}

export async function generateImages(params: {
  requestId: string;
  chatId: string;
  model: string;
  prompt: string;
  capabilities: ImageModelCapabilities;
  settings: ImageGenerationSettings;
  variantOffset?: number;
  referenceImages?: string[];
  history?: { role: string; content: string; images?: string[] }[];
  onProgress: (event: ImageSlotProgress) => void;
}): Promise<ImageGenerationResult> {
  const { requestId, chatId, model, prompt, capabilities, settings, referenceImages, history, onProgress } = params;
  const apiTarget = model.startsWith("api:") ? resolveApiTarget(model) : null;
  if (model.startsWith("api:") && !apiTarget) {
    throw new Error("API provider is not configured for the selected image model.");
  }

  const channel = new Channel<ImageSlotProgress>();
  channel.onmessage = (event) => {
    onProgress(event);
  };

  await flushPreferences();
  return invoke<ImageGenerationResult>("generate_images", {
    request: {
      requestId,
      chatId,
      model,
      providerModelId: apiTarget?.modelId ?? null,
      baseUrl: apiTarget?.baseUrl ?? null,
      imageBaseUrl: capabilities.imageBaseUrl ?? null,
      providerId: apiTarget?.providerId ?? null,
      apiProtocol: capabilities.apiProtocol,
      prompt,
      aspectRatio: settings.aspectRatio ?? null,
      resolution: settings.resolution ?? null,
      size: settings.size ?? null,
      quality: settings.quality ?? null,
      outputFormat: settings.outputFormat ?? null,
      count: settings.count ?? 1,
      variantOffset: params.variantOffset ?? 0,
      referenceImages: referenceImages?.length ? referenceImages : null,
      history: capabilities.supportsContext && history?.length ? history : null,
    },
    onEvent: channel,
  }).catch(reason => { const detail=nativeErrorMessage(reason);throw new Error(detail.startsWith("IMAGE_COMPONENTS_REQUIRED:")?t("Для генерации не хватает файлов модели: {{files}}. Установите их в настройках моделей.",{files:detail.slice("IMAGE_COMPONENTS_REQUIRED:".length).trim()}):detail); });
}

export function stopImageGeneration(requestId: string): Promise<void> {
  if (!requestId) return Promise.resolve();
  return invoke<void>("stop_image_generation", { requestId }).catch(() => {});
}

// Preserve multimodal turns, including generated images with no accompanying text.
export async function prepareImageHistory(messages: import("../../types/workspace").Message[]) {
  return collectImageHistory(messages, readGeneratedImageUrl);
}
