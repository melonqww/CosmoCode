import { modelDisplayName } from "./modelCatalog";
import { resolveApiTarget, type LocalModel } from "./localInference";
import { readPreference } from "./workspaceStorage";
import type { ApiPresetKey, ApiProviderConfig } from "../types/workspace";

export const COMPACTION_SETTINGS_KEY = "cosmocode.compaction-settings.v1";

export type CompactionModelSettings = {
  useSharedModel: boolean;
  sharedModel: string;
  localModel: string;
  apiModel: string;
};

export const DEFAULT_COMPACTION_SETTINGS: CompactionModelSettings = {
  useSharedModel: false,
  sharedModel: "",
  localModel: "",
  apiModel: "",
};

export function normalizeCompactionSettings(value: unknown): CompactionModelSettings {
  if (!value || typeof value !== "object") return { ...DEFAULT_COMPACTION_SETTINGS };
  const raw = value as Partial<CompactionModelSettings>;
  return {
    useSharedModel: raw.useSharedModel === true,
    sharedModel: typeof raw.sharedModel === "string" ? raw.sharedModel.trim() : "",
    localModel: typeof raw.localModel === "string" ? raw.localModel.trim() : "",
    apiModel: typeof raw.apiModel === "string" ? raw.apiModel.trim() : "",
  };
}

export function readCompactionSettings(): CompactionModelSettings {
  return normalizeCompactionSettings(
    readPreference<CompactionModelSettings>(COMPACTION_SETTINGS_KEY, DEFAULT_COMPACTION_SETTINGS),
  );
}

const PRESET_LABELS: Record<ApiPresetKey, string> = {
  openrouter: "OpenRouter",
  google: "Google",
  openai: "OpenAI",
  deepseek: "DeepSeek",
  xai: "xAI",
  custom: "Custom",
};

export type CompactionModelOption = {
  value: string;
  label: string;
};

export function buildCompactionModelOptions(
  localModels: LocalModel[],
  apiConfig?: ApiProviderConfig,
  defaultLabel = "Текущая модель чата (по умолчанию)",
): CompactionModelOption[] {
  const options: CompactionModelOption[] = [{ value: "", label: defaultLabel }];
  const seen = new Set<string>([""]);

  for (const model of localModels) {
    if (!model.name || seen.has(model.name)) continue;
    seen.add(model.name);
    options.push({
      value: model.name,
      label: `Локально · ${modelDisplayName(model.name)}`,
    });
  }

  if (apiConfig) {
    const presets: ApiPresetKey[] = [...new Set<ApiPresetKey>(["openrouter", "google", "openai", "deepseek", "xai", "custom",...Object.keys(apiConfig.providers??{}) as ApiPresetKey[]])];
    for (const preset of presets) {
      const entry = apiConfig.providers?.[preset];
      if (!entry || !entry.baseUrl?.trim()) continue;
      const disabled = new Set(entry.disabledModels ?? []);
      const models = entry.models?.length ? entry.models : entry.model ? [entry.model] : [];
      for (const modelId of models) {
        if (!modelId || disabled.has(modelId)) continue;
        const fullId = `api:${preset}:${modelId}`;
        if (seen.has(fullId)) continue;
        seen.add(fullId);
        options.push({
          value: fullId,
          label: `API · ${apiConfig.providers?.[preset]?.label || PRESET_LABELS[preset] || "Custom URL"} · ${modelId}`,
        });
      }
    }
    if (apiConfig.baseUrl?.trim() && apiConfig.model?.trim()) {
      const preset = apiConfig.preset ?? "custom";
      const fullId = `api:${preset}:${apiConfig.model.trim()}`;
      if (!seen.has(fullId)) {
        seen.add(fullId);
        options.push({
          value: fullId,
          label: `API · ${apiConfig.providers?.[preset]?.label || PRESET_LABELS[preset] || "Custom URL"} · ${apiConfig.model.trim()}`,
        });
      }
    }
  }

  return options;
}

export function resolveCompactionTarget(options: {
  chatModel: string;
  chatLimit: number;
  modelContexts?: Record<string, number>;
  apiConfig?: ApiProviderConfig;
  settings?: CompactionModelSettings;
}): { model: string; limit: number; isCustom: boolean } {
  const settings = options.settings ?? readCompactionSettings();
  const isApiChat = options.chatModel.startsWith("api:");
  const configured = settings.useSharedModel
    ? settings.sharedModel
    : isApiChat
      ? settings.apiModel
      : settings.localModel;

  if (!configured || configured === options.chatModel) {
    return { model: options.chatModel, limit: options.chatLimit, isCustom: false };
  }

  if (configured.startsWith("api:")) {
    const target = resolveApiTarget(configured);
    if (!target || !target.modelId) {
      return { model: options.chatModel, limit: options.chatLimit, isCustom: false };
    }
    const parts = configured.split(":");
    const preset = parts.length >= 3 ? (parts[1] as ApiPresetKey) : options.apiConfig?.preset;
    const rawLimit =
      (preset ? options.apiConfig?.providers?.[preset]?.modelContexts?.[target.modelId] : undefined) ??
      options.apiConfig?.modelContexts?.[target.modelId];
    const apiLimit = typeof rawLimit === "number" && rawLimit > 0 ? rawLimit : 64000;
    return {
      model: configured,
      limit: Math.max(1, Math.floor(Math.min(apiLimit, 128000))),
      isCustom: true,
    };
  }

  const savedLocalContext = options.modelContexts?.[configured] ?? 32000;
  return {
    model: configured,
    limit: Math.max(1, Math.floor(savedLocalContext)),
    isCustom: true,
  };
}
