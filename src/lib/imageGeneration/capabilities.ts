import {knownVideoModel} from "../video";
import {knownAudioModelRef} from "../audio/apiCapabilities";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { resolveApiTarget } from "../localInference";
import type { ApiProviderConfig } from "../../types/workspace";
import { EMPTY_IMAGE_CAPABILITIES, type ImageModelCapabilities } from "./types";

const capsCache = new Map<string, Promise<ImageModelCapabilities>>();

function sanitizeCapabilities(raw: Partial<ImageModelCapabilities> | null | undefined): ImageModelCapabilities {
  if (!raw || raw.isImageGenerator !== true) return EMPTY_IMAGE_CAPABILITIES;
  return {
    isImageGenerator: true,
    isPureImageModel: raw.isPureImageModel === true,
    supportsContext: raw.supportsContext === true,
    contextWindow: typeof raw.contextWindow === "number" && raw.contextWindow > 0 ? raw.contextWindow : null,
    supportsReasoning: raw.supportsReasoning === true,
    reasoningMode: raw.reasoningMode ?? "none",
    reasoningLevels: Array.isArray(raw.reasoningLevels) ? raw.reasoningLevels : [],
    supportsImageInput: raw.supportsImageInput === true,
    apiProtocol: raw.apiProtocol ?? "images",
    imageBaseUrl: raw.imageBaseUrl ?? null,
    aspectRatios: Array.isArray(raw.aspectRatios) ? raw.aspectRatios : [],
    resolutions: Array.isArray(raw.resolutions) ? raw.resolutions : [],
    sizes: Array.isArray(raw.sizes) ? raw.sizes : [],
    qualities: Array.isArray(raw.qualities) ? raw.qualities : [],
    outputFormats: Array.isArray(raw.outputFormats) ? raw.outputFormats : [],
    maxCount: typeof raw.maxCount === "number" && raw.maxCount > 0 ? raw.maxCount : null,
    supportsStreamingProgress: raw.supportsStreamingProgress === true,
    sources: Array.isArray(raw.sources) ? raw.sources : [],
  };
}

export function clearImageCapabilitiesCache() {
  capsCache.clear();
}

export async function loadImageModelCapabilities(
  model: string,
  apiConfig?: ApiProviderConfig,
): Promise<ImageModelCapabilities> {
  if (!model || !model.trim() || knownAudioModelRef(model) || knownVideoModel(model,apiConfig) || model.startsWith("audio-gen:")) return EMPTY_IMAGE_CAPABILITIES;
  if (model.startsWith("api:")) {
    const target = resolveApiTarget(model);
    const baseUrl = target?.baseUrl?.trim().replace(/\/+$/, "") ?? "";
    const modelId = target?.modelId ?? "";
    if (!baseUrl || !modelId) return EMPTY_IMAGE_CAPABILITIES;
    // Respect explicit user override if outputModalities was configured manually
    const overrideOut = target?.override?.outputModalities;
    if (overrideOut && overrideOut.length > 0 && !overrideOut.includes("image")) {
      return EMPTY_IMAGE_CAPABILITIES;
    }
    const key = `api::${baseUrl}::${modelId}`;
    let req = capsCache.get(key);
    if (!req) {
      req = invoke<ImageModelCapabilities>("models_image_capabilities", {
        baseUrl,
        model: modelId,
      })
        .then((res) => {
          const clean = sanitizeCapabilities(res);
          // If user explicitly enabled image output override on an unrecognized custom model, mark it image-capable
          if (!clean.isImageGenerator && overrideOut?.includes("image")) {
            return {
              ...EMPTY_IMAGE_CAPABILITIES,
              isImageGenerator: true,
              isPureImageModel: !overrideOut.includes("text"),
              supportsContext: overrideOut.includes("text"),
              apiProtocol: "images" as const,
              sources: ["user-override"],
            };
          }
          return clean;
        })
        .catch(() => {
          capsCache.delete(key);
          return EMPTY_IMAGE_CAPABILITIES;
        });
      capsCache.set(key, req);
    }
    void apiConfig;
    return req;
  }

  const key = `local::${model}`;
  let req = capsCache.get(key);
  if (!req) {
    req = invoke<ImageModelCapabilities>("local_image_capabilities", { model })
      .then(sanitizeCapabilities)
      .catch(() => {
        capsCache.delete(key);
        return EMPTY_IMAGE_CAPABILITIES;
      });
    capsCache.set(key, req);
  }
  return req;
}

export function useImageModelCapabilities(
  model: string,
  apiConfig?: ApiProviderConfig,
): ImageModelCapabilities {
  const [state, setState] = useState<{ model: string; caps: ImageModelCapabilities }>({
    model: "",
    caps: EMPTY_IMAGE_CAPABILITIES,
  });

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    const run = () => {
      void loadImageModelCapabilities(model, apiConfig).then((caps) => {
        if (alive) setState({ model, caps });
      });
    };
    run();
    void listen("cosmocode-thinking-registry-updated", () => {
      clearImageCapabilitiesCache();
      run();
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [model, apiConfig]);

  return state.model === model ? state.caps : EMPTY_IMAGE_CAPABILITIES;
}
