import {apiAudioKind} from "./audio/apiCapabilities";
import type { ApiPresetKey, ApiProviderConfig, ApiProviderEntry } from "../types/workspace";

export const API_PRESETS: Record<ApiPresetKey, { label: string; baseUrl: string }> = {
  openrouter: { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  google: { label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  deepseek: { label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  xai: { label: "xAI Grok", baseUrl: "https://api.x.ai/v1" },
  elevenlabs: { label: "ElevenLabs", baseUrl: "https://api.elevenlabs.io/v1" },
  custom: { label: "Custom URL", baseUrl: "" },
};

export const DEFAULT_API_PROVIDER: ApiProviderConfig = {
  enabled: false,
  preset: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  hasCredential: false,
  model: "",
  models: [],
  providers: {},
};

export function apiPresetLabel(config: ApiProviderConfig | undefined, preset: ApiPresetKey) {
 return config?.providers?.[preset]?.label || API_PRESETS[preset]?.label || "Custom URL";
}
export function apiPresetKeys(config?: ApiProviderConfig): ApiPresetKey[] {
 return [...Object.keys(API_PRESETS),...Object.keys(config?.providers??{}).filter(key=>/^custom-[a-zA-Z0-9-]+$/.test(key))] as ApiPresetKey[];
}
export function validPreset(key: ApiPresetKey) { return !!API_PRESETS[key] || /^custom-[a-zA-Z0-9-]+$/.test(key); }
export function getEntry(config: ApiProviderConfig, preset: ApiPresetKey): ApiProviderEntry {
  const stored = config.providers?.[preset];
  if (stored) return stored;
  if (config.preset === preset && (config.hasCredential || config.model || config.models?.length)) {
    return {
      baseUrl: config.baseUrl || (API_PRESETS[preset]?.baseUrl ?? ""),
      hasCredential: config.hasCredential,
      credentialRevision: config.credentialRevision,
      model: config.model,
      speechModel: config.speechModel,
      models: config.models ?? [],
      disabledModels: [],
    };
  }
  return {
    baseUrl: (API_PRESETS[preset]?.baseUrl ?? ""),
    hasCredential: false,
    model: "",
    speechModel: "",
    models: [],
    disabledModels: [],
  };
}

export const DEFAULT_API_CONTEXT_WINDOW = 128_000;

export function parseApiModelRef(
  model: string,
): { preset?: ApiPresetKey; modelId: string } | null {
  if (!model.startsWith("api:")) return null;
  const rest = model.slice(4);
  const colonIdx = rest.indexOf(":");
  if (colonIdx > 0) {
    const maybePreset = rest.slice(0, colonIdx) as ApiPresetKey;
    if (validPreset(maybePreset)) {
      return { preset: maybePreset, modelId: rest.slice(colonIdx + 1) };
    }
  }
  return { modelId: rest };
}

export function getApiModelContextWindow(
  config: ApiProviderConfig | undefined,
  model: string,
): number | undefined {
  if (!config) return undefined;
  const parsed = parseApiModelRef(model);
  if (!parsed) return undefined;
  const preset = parsed.preset ?? config.preset;
  const entry = getEntry(config, preset);
  const fromOverride = entry.modelOverrides?.[parsed.modelId]?.contextWindow;
  if (typeof fromOverride === "number" && fromOverride > 0) return fromOverride;
  const fromEntry = entry.modelContexts?.[parsed.modelId];
  if (typeof fromEntry === "number" && fromEntry > 0) return fromEntry;
  // Legacy root metadata belongs only to the currently configured provider.
  const fromRoot = !config.providers?.[preset] && preset === config.preset && entry.baseUrl.trim() === config.baseUrl?.trim()
    ? config.modelContexts?.[parsed.modelId] : undefined;
  if (typeof fromRoot === "number" && fromRoot > 0) return fromRoot;
  return undefined;
}

export function getEnabledApiModels(
  config?: ApiProviderConfig,
): Array<{ preset: ApiPresetKey; presetLabel: string; modelId: string; apiId: string }> {
  if (!config) return [];
  const results: Array<{ preset: ApiPresetKey; presetLabel: string; modelId: string; apiId: string }> = [];
  const seen = new Set<string>();

  for (const preset of apiPresetKeys(config)) {
    const entry = getEntry(config, preset);
    if (!entry.baseUrl.trim() || (!entry.hasCredential && preset !== "custom" && !preset.startsWith("custom-"))) continue;
    const disabled = new Set(entry.disabledModels ?? []);
    const candidates = [
      ...(entry.model.trim() ? [entry.model.trim()] : []),
      ...(entry.models ?? []),
    ];
    for (const modelId of candidates) {
      if (!modelId || disabled.has(modelId)) continue;
      if(preset==="elevenlabs"&&!apiAudioKind(preset,modelId,entry.baseUrl))continue;
      const apiId = `api:${preset}:${modelId}`;
      if (seen.has(apiId)) continue;
      seen.add(apiId);
      results.push({ preset, presetLabel: apiPresetLabel(config, preset), modelId, apiId });
    }
  }
  return results;
}

