import {isVideoApi} from "./video";
import {apiAudioKind} from "./audio/apiCapabilities";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ApiPresetKey, ApiProviderConfig, ModelModalities, ModelModality } from "../types/workspace";
import type { LocalModel } from "./localInference";

export type ResolvedModalities = {
  input: ModelModality[];
  output: ModelModality[];
  inputFormats?: Partial<Record<ModelModality, string[]>>;
  outputFormats?: Partial<Record<ModelModality, string[]>>;
  missingMmproj?: boolean;
};

const registryCache = new Map<string, Promise<Record<string, ModelModalities>>>();
const invalidated = new Map<string, number>();

function uniqueModalities(list?: readonly string[]): ModelModality[] {
  if (!Array.isArray(list)) return [];
  const out: ModelModality[] = [];
  for (const item of list) {
    if ((item === "text" || item === "image" || item === "audio" || item === "video") && !out.includes(item)) {
      out.push(item);
    }
  }
  return out;
}

function cacheKey(baseUrl: string, models?: readonly string[]): string {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (!models || models.length === 0) return clean;
  const sorted = [...new Set(models.filter(Boolean))].sort();
  return `${clean}::${sorted.join(",")}`;
}

export function loadRegistryModalities(
  baseUrl: string,
  models?: readonly string[],
): Promise<Record<string, ModelModalities>> {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (!clean) return Promise.resolve({});
  const key = cacheKey(clean, models);
  let req = registryCache.get(key);
  if (!req) {
    const modelList = models && models.length > 0 ? [...new Set(models.filter(Boolean))] : undefined;
    req = invoke<Record<string, ModelModalities>>("models_dev_modalities", {
      baseUrl: clean,
      models: modelList,
    }).catch(() => {
      registryCache.delete(key);
      return {};
    });
    registryCache.set(key, req);
  }
  return req;
}

export function useProviderRegistryModalities(
  baseUrl: string,
  models?: readonly string[],
): Record<string, ModelModalities> {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  const key = cacheKey(clean, models);
  const [state, setState] = useState<{ key: string; rows: Record<string, ModelModalities> }>({
    key: "",
    rows: {},
  });

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    const load = () => {
      if (!clean) {
        if (alive) setState({ key: "", rows: {} });
        return;
      }
      void loadRegistryModalities(clean, models).then((rows) => {
        if (alive) setState({ key, rows });
      });
    };
    load();
    void listen("cosmocode-thinking-registry-updated", () => {
      const now = Date.now();
      if (now - (invalidated.get(clean) ?? 0) > 500) {
        invalidated.set(clean, now);
        for (const k of [...registryCache.keys()]) {
          if (k === clean || k.startsWith(`${clean}::`)) {
            registryCache.delete(k);
          }
        }
      }
      load();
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
  }, [clean, key]);

  return state.key === key ? state.rows : {};
}

export function restrictedFormatsFor(
  mod: ModelModality,
  formats?: Partial<Record<ModelModality, string[]>>,
): string[] | null {
  const list = formats?.[mod];
  if (!Array.isArray(list) || list.length === 0) return null;
  if (mod === "image") {
    // Standard image support covers at least both PNG and JPEG.
    if (list.includes("PNG") && list.includes("JPEG")) return null;
    return list;
  }
  if (mod === "audio") {
    // Standard broad audio support covers at least 3 formats including WAV or MP3.
    if (list.length >= 3 && (list.includes("WAV") || list.includes("MP3"))) return null;
    return list;
  }
  if (mod === "video") {
    // Standard broad video support covers at least 3 formats including MP4.
    if (list.length >= 3 && list.includes("MP4")) return null;
    return list;
  }
  return null;
}

export function resolveApiModelModalities(
  preset: ApiPresetKey,
  modelId: string,
  config?: ApiProviderConfig,
  registryRows?: Record<string, ModelModalities>,
): ResolvedModalities {
  const entry = config?.providers?.[preset];
  if(isVideoApi(preset,modelId,entry?.baseUrl??(config?.preset===preset?config.baseUrl:""),config))return {input:preset==="openrouter"?(entry?.modelModalities?.[modelId]?.input??["text"]):["text","image"],output:["video"]};
  const audioKind=apiAudioKind(preset,modelId,entry?.baseUrl??(config?.preset===preset?config.baseUrl:""));
  if(audioKind)return {input:["text"],output:["audio"]};
  const override = entry?.modelOverrides?.[modelId];
  const discovered = entry?.modelModalities?.[modelId];
  const fromRegistry = registryRows?.[modelId];

  const hasOverrideIn = uniqueModalities(override?.inputModalities).length > 0;
  const hasOverrideOut = uniqueModalities(override?.outputModalities).length > 0;
  const hasDiscoveredIn = uniqueModalities(discovered?.input).length > 0;
  const hasDiscoveredOut = uniqueModalities(discovered?.output).length > 0;
  const hasRegistryIn = uniqueModalities(fromRegistry?.input).length > 0;
  const hasRegistryOut = uniqueModalities(fromRegistry?.output).length > 0;

  // Prefer models.dev / OpenRouter detailed formats when discovered has only generic labels
  // (e.g. OpenRouter /models gives ["image","audio"] without MIME formats while models.dev gives exact MIME formats).
  const input = hasOverrideIn
    ? uniqueModalities(override?.inputModalities)
    : hasRegistryIn && !hasDiscoveredIn
      ? uniqueModalities(fromRegistry?.input)
      : hasDiscoveredIn
        ? uniqueModalities(discovered?.input)
        : (["text"] as ModelModality[]);

  const output = hasOverrideOut
    ? uniqueModalities(override?.outputModalities)
    : hasRegistryOut && !hasDiscoveredOut
      ? uniqueModalities(fromRegistry?.output)
      : hasDiscoveredOut
        ? uniqueModalities(discovered?.output)
        : (["text"] as ModelModality[]);

  const inputFormats = hasOverrideIn
    ? undefined
    : discovered?.inputFormats ?? (hasDiscoveredIn?undefined:fromRegistry?.inputFormats);
  const outputFormats = hasOverrideOut
    ? undefined
    : discovered?.outputFormats ?? (hasDiscoveredOut?undefined:fromRegistry?.outputFormats);

  return { input, output, inputFormats, outputFormats };
}

export function resolveLocalModelModalities(model: LocalModel): ResolvedModalities {
  const isImageGen = model.capabilities?.includes("image-generation") === true;
  if (isImageGen) {
    const input = uniqueModalities(model.inputModalities);
    const output = uniqueModalities(model.outputModalities).filter((m) => m !== "text");
    if (!output.includes("image")) output.push("image");
    return {
      input: input.length > 0 ? input : ["text", "image"],
      output,
      missingMmproj: false,
    };
  }
  const input = uniqueModalities(model.inputModalities);
  const output = uniqueModalities(model.outputModalities);
  if (input.length === 0) {
    input.push("text");
    if (model.capabilities?.includes("vision")) {
      input.push("image");
    }
  }
  if (output.length === 0) {
    output.push("text");
  }
  return {
    input,
    output,
    missingMmproj: model.readiness === "text_only_missing_mmproj" && !input.includes("image"),
  };
}
