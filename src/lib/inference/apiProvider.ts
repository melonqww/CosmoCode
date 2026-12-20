import type { ApiModelOverride, ApiPresetKey, ApiProviderConfig } from "../../types/workspace";
import type { ThinkingPreference } from "./types";

let activeApiConfig: ApiProviderConfig | null = null;
let apiThinkingPrefs: Record<string, { enabled: boolean; level?: string }> = {};
export function setActiveApiProvider(provider?: ApiProviderConfig | null) {
  activeApiConfig = provider ?? null;
}

export function setApiThinkingPreferences(
  prefs: Record<string, { enabled: boolean; level?: string }>,
) {
  apiThinkingPrefs = prefs ?? {};
}

export function getApiSpeechTarget(): { baseUrl: string; apiKey: string; model: string } | null {
  if (!activeApiConfig?.speechUseApi) return null;
  const entry = activeApiConfig.providers?.[activeApiConfig.preset];
  const baseUrl = (entry?.baseUrl || activeApiConfig.baseUrl || "").trim();
  const apiKey = (entry?.apiKey ?? activeApiConfig.apiKey ?? "").trim();
  const model = (entry?.speechModel || activeApiConfig.speechModel || "").trim();
  if (!baseUrl || !model) return null;
  return { baseUrl, apiKey, model };
}

export type ApiTarget = {
  baseUrl: string;
  apiKey: string;
  modelId: string;
  override?: ApiModelOverride;
  disableStreamOptions?: boolean;
};

export function resolveApiTarget(model: string): ApiTarget | null {
  if (!model.startsWith("api:") || !activeApiConfig) return null;
  const rest = model.slice(4); // strip "api:"
  const colonIdx = rest.indexOf(":");
  if (colonIdx > 0) {
    const preset = rest.slice(0, colonIdx) as ApiPresetKey;
    const modelId = rest.slice(colonIdx + 1);
    const entry = activeApiConfig.providers?.[preset];
    if (preset.startsWith("custom-") && !entry?.baseUrl?.trim()) return null;
    if (entry?.baseUrl?.trim()) {
      return {
        baseUrl: entry.baseUrl.trim(),
        apiKey: entry.apiKey ?? "",
        modelId,
        override: entry.modelOverrides?.[modelId],
        disableStreamOptions: entry.disableStreamOptions,
      };
    }
    if (["openrouter", "google", "openai", "deepseek", "xai", "custom"].includes(preset)) {
      if (preset !== activeApiConfig.preset || !activeApiConfig.baseUrl?.trim()) return null;
      return {
        baseUrl: activeApiConfig.baseUrl.trim(),
        apiKey: activeApiConfig.apiKey ?? "",
        modelId,
        override: entry?.modelOverrides?.[modelId],
        disableStreamOptions: entry?.disableStreamOptions,
      };
    }
  }
  if (activeApiConfig.baseUrl?.trim()) {
    const modelId = rest || activeApiConfig.model;
    const entry = activeApiConfig.providers?.[activeApiConfig.preset];
    return {
      baseUrl: activeApiConfig.baseUrl.trim(),
      apiKey: activeApiConfig.apiKey ?? "",
      modelId,
      override: entry?.modelOverrides?.[modelId],
      disableStreamOptions: entry?.disableStreamOptions,
    };
  }
  return null;
}


// Each turn owns a snapshot, including arrays in mutable model overrides.
export function snapshotApiTarget(model: string): ApiTarget | null {
  const target = resolveApiTarget(model);
  if (!target) return null;
  const override = target.override;
  return { ...target, override: override ? { ...override,
    inputModalities: override.inputModalities ? [...override.inputModalities] : undefined,
    outputModalities: override.outputModalities ? [...override.outputModalities] : undefined,
  } : undefined };
}
export function snapshotThinking(model: string, preference?: ThinkingPreference): ThinkingPreference | undefined {
  const selected = preference ?? apiThinkingPrefs[model];
  return selected ? { ...selected } : undefined;
}
