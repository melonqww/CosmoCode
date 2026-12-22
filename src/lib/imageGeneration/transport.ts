import { Channel, invoke } from "@tauri-apps/api/core";
import {flushPreferences} from "../workspaceStorage";
import {nativeErrorMessage} from "../nativeError";
import { resolveApiTarget } from "../localInference";
import type {
  ImageGenerationResult,
  ImageGenerationSettings,
  ImageModelCapabilities,
  ImageSlotProgress,
} from "./types";

const imageUrlCache = new Map<string, Promise<string>>();

export function readGeneratedImageUrl(path: string): Promise<string> {
  if (!path) return Promise.resolve("");
  if (path.startsWith("data:")) return Promise.resolve(path);
  let pending = imageUrlCache.get(path);
  if (!pending) {
    pending = invoke<string>("read_generated_image", { path }).catch((err) => {
      imageUrlCache.delete(path);
      throw err;
    });
    imageUrlCache.set(path, pending);
  }
  return pending;
}

export async function generateImages(params: {
  requestId: string;
  chatId: string;
  model: string;
  prompt: string;
  capabilities: ImageModelCapabilities;
  settings: ImageGenerationSettings;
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
      referenceImages: referenceImages?.length ? referenceImages : null,
      history: capabilities.supportsContext && history?.length ? history : null,
    },
    onEvent: channel,
  }).catch(reason => { throw new Error(nativeErrorMessage(reason)); });
}

export function stopImageGeneration(requestId: string): Promise<void> {
  if (!requestId) return Promise.resolve();
  return invoke<void>("stop_image_generation", { requestId }).catch(() => {});
}

// Preserve multimodal turns, including generated images with no accompanying text.
export async function prepareImageHistory(messages: import("../../types/workspace").Message[]) {
  const history: { role: string; content: string; images?: string[] }[] = [];
  for (const message of messages.filter(m => !m.unloaded && !m.supersededBy).slice(-12)) {
    const images = (message.attachments ?? []).filter(a => a.type.startsWith("image/") && a.dataUrl).map(a => a.dataUrl);
    for (const image of message.generatedImages ?? []) {
      if (image.path) images.push(await readGeneratedImageUrl(image.path));
    }
    if (message.text.trim() || images.length) history.push({ role: message.role, content: message.text, ...(images.length ? { images } : {}) });
  }
  return history;
}
