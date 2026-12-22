import { t } from "../i18n";
import { modelDisplayName } from "./modelCatalog";
import { resolveApiTarget, type LocalModel } from "./localInference";
import { readPreference } from "./workspaceStorage";
import { getEnabledApiModels, getApiModelContextWindow, getEntry, parseApiModelRef } from "./apiPresets";
import type { ApiProviderConfig } from "../types/workspace";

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
      label: t("Локально · {{name}}", { name: modelDisplayName(model.name) }),
    });
  }

  for (const item of getEnabledApiModels(apiConfig)) {
    if (!seen.has(item.apiId)) { seen.add(item.apiId); options.push({value: item.apiId,label: "API · " + item.presetLabel + " · " + item.modelId}); }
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
    const parsed = parseApiModelRef(configured);
    if (options.apiConfig && parsed && getEntry(options.apiConfig, parsed.preset ?? options.apiConfig.preset).disabledModels?.includes(parsed.modelId)) {
      return { model: options.chatModel, limit: options.chatLimit, isCustom: false };
    }
    const target = resolveApiTarget(configured);
    if (!target || !target.modelId) {
      return { model: options.chatModel, limit: options.chatLimit, isCustom: false };
    }
    const apiLimit = getApiModelContextWindow(options.apiConfig, configured) ?? 64000;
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
