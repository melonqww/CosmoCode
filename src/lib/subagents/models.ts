import { apiPresetKeys, apiPresetLabel } from "../apiPresets";
import { contextChoices, formatApiModelName, modelDisplayName } from "../modelCatalog";
import type { Hardware } from "../hardwareAdvisor";
import type { LocalModel } from "../localInference";
import type { ApiProviderConfig } from "../../types/workspace";
import type { SubagentModelOption, SubagentFitResult } from "./types";
const GiB = 1024 ** 3;

export function normalizeModelLookupKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function resolveSubagentModelOption(
  requested: string | undefined,
  options: SubagentModelOption[],
): SubagentModelOption | undefined {
  if (!requested) return undefined;
  const trimmed = requested.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  // 1. Exact ID match (case-insensitive)
  const exact = options.find((o) => o.id.toLowerCase() === lower);
  if (exact) return exact;
  // 2. Exact display name match
  const byDisplay = options.find((o) => o.displayName.toLowerCase() === lower);
  if (byDisplay) return byDisplay;
  // 3. Normalized alphanumeric match (e.g. "qwen-3.5-4b" -> "qwen3.5:4b")
  const norm = normalizeModelLookupKey(trimmed);
  if (norm) {
    const byNorm = options.find(
      (o) => normalizeModelLookupKey(o.id) === norm || normalizeModelLookupKey(o.displayName) === norm,
    );
    if (byNorm) return byNorm;
    // 4. Unique suffix/substring match (e.g. "gemini-2.5-pro" -> "api:google:gemini-2.5-pro")
    const partials = options.filter(
      (o) =>
        normalizeModelLookupKey(o.id).endsWith(norm) ||
        normalizeModelLookupKey(o.id).includes(norm) ||
        normalizeModelLookupKey(o.displayName).includes(norm),
    );
    if (partials.length === 1) return partials[0];
  }
  return undefined;
}

export function mapSubagentEffort(effort?: string, fallback = "Среднее"): string {
  switch (String(effort ?? "").toLowerCase()) {
    case "minimal":
    case "low":
      return "Минимальное";
    case "medium":
      return "Среднее";
    case "high":
    case "xhigh":
    case "max":
      return "Максимальное";
    default:
      return fallback;
  }
}

export function resolveSubagentContextLimit(
  requested: unknown,
  modelId: string,
  maxContext: number,
  parentContextLimit: number,
): number {
  const numeric = typeof requested === "number" && Number.isFinite(requested) ? Math.round(requested) : undefined;
  const choices = contextChoices(modelId, true, maxContext > 0 ? maxContext : undefined);
  const marks = choices.length ? choices : [16000, 32000];
  const fallbackTarget = Math.min(parentContextLimit || 32000, marks[marks.length - 1]!);
  const target = numeric ?? fallbackTarget;
  // Snap strictly to the supported discrete marks (never allow arbitrary unsupported sizes like 15000).
  return marks.find((m) => m >= target) ?? marks[marks.length - 1]!;
}

function estimateLocalModelMemoryGB(model: LocalModel, contextLimit: number): number {
  const weightsGB = model.size !== undefined && model.size > 0 ? (model.size / GiB) * 1.12 : 4;
  const kvGB = Math.max(0.25, (contextLimit / 1000) * 0.024);
  return weightsGB + kvGB;
}

export function checkLocalSubagentFit(params: {
  targetModel: string;
  parentModel: string;
  targetContext: number;
  localModels: LocalModel[];
  hardware: Hardware | null;
  reserveRAMGB: number;
  availableOptions?: SubagentModelOption[];
}): SubagentFitResult {
  const { targetModel, parentModel, targetContext, localModels, hardware, reserveRAMGB, availableOptions } = params;
  if (targetModel.startsWith("api:")) {
    return { fits: true, kind: "api" };
  }
  const found = localModels.find((m) => m.name === targetModel);
  if (!found) {
    return {
      fits: false,
      kind: "local",
      reason: `Local model '${targetModel}' is not installed.`,
      alternatives: (availableOptions ?? []).filter((o) => o.fitsNow).map((o) => o.id).slice(0, 8),
    };
  }
  // Same local model reuses already-resident weights in memory; queued sequentially behind parent/siblings.
  if (targetModel === parentModel) {
    return { fits: true, kind: "local" };
  }
  if (!hardware) {
    return { fits: true, kind: "local" };
  }
  const targetNeedGB = estimateLocalModelMemoryGB(found, targetContext);
  const dedicatedGpuFreeGB = hardware.gpus
    .filter((g) => g.dedicated)
    .reduce((sum, g) => sum + Math.max(0, g.freeGB ?? 0), 0);
  const dedicatedGpuTotalGB = hardware.gpus
    .filter((g) => g.dedicated)
    .reduce((sum, g) => sum + Math.max(0, g.totalGB ?? 0), 0);
  const usableFreeRamGB = Math.max(0, hardware.availableRAMGB - reserveRAMGB);
  const freeBudgetGB = dedicatedGpuFreeGB + usableFreeRamGB;

  const parentLocal = parentModel.startsWith("api:")
    ? undefined
    : localModels.find((m) => m.name === parentModel);
  const parentNeedGB = parentLocal ? estimateLocalModelMemoryGB(parentLocal, 32000) : 0;
  const totalBudgetGB = dedicatedGpuTotalGB + Math.max(0, hardware.ramGB - reserveRAMGB);

  // When a local parent model is active, the second distinct local model must fit into
  // remaining free memory AND combined total capacity without starving OS RAM reserve.
  const fitsFree = freeBudgetGB >= targetNeedGB;
  const fitsCombined = !parentLocal || totalBudgetGB >= parentNeedGB + targetNeedGB;
  if (fitsFree && fitsCombined) {
    return { fits: true, kind: "local" };
  }

  const alternatives = (availableOptions ?? [])
    .filter((o) => o.fitsNow && o.id !== targetModel)
    .map((o) => o.id)
    .slice(0, 8);
  return {
    fits: false,
    kind: "local",
    reason: `Insufficient free memory to load local model '${targetModel}' (~${targetNeedGB.toFixed(1)} GB needed; ~${freeBudgetGB.toFixed(1)} GB free after ${reserveRAMGB} GB reserve) alongside active model '${parentModel}'. Choose the same local model, a smaller fitting local model, or an enabled API model.`,
    alternatives,
  };
}

export function listSubagentModels(params: {
  parentModel: string;
  localModels: LocalModel[];
  apiConfig?: ApiProviderConfig;
  hardware: Hardware | null;
  reserveRAMGB: number;
  modelContexts?: Record<string, number>;
}): SubagentModelOption[] {
  const { parentModel, localModels, apiConfig, hardware, reserveRAMGB, modelContexts } = params;
  const options: SubagentModelOption[] = [];

  for (const m of localModels) {
    const maxContext = modelContexts?.[m.name] ?? 128000;
    const fit = checkLocalSubagentFit({
      targetModel: m.name,
      parentModel,
      targetContext: Math.min(32000, maxContext),
      localModels,
      hardware,
      reserveRAMGB,
    });
    options.push({
      id: m.name,
      displayName: modelDisplayName(m.name),
      kind: "local",
      sizeGB: m.size !== undefined && m.size > 0 ? Math.round((m.size / GiB) * 10) / 10 : undefined,
      maxContext,
      fitsNow: fit.fits,
      fitNote: m.name === parentModel ? "resident (same as parent)" : fit.fits ? "fits" : "insufficient memory",
    });
  }

  if (apiConfig) {
    const seen = new Set<string>();
    for (const preset of apiPresetKeys(apiConfig)) {
      const entry = apiConfig.providers?.[preset];
      if (!entry) continue;
      if (!entry.apiKey && !entry.baseUrl) continue;
      const disabled = new Set(entry.disabledModels ?? []);
      const models = entry.models?.length ? entry.models : entry.model ? [entry.model] : [];
      const label = apiPresetLabel(apiConfig, preset);
      for (const modelId of models) {
        if (!modelId || disabled.has(modelId)) continue;
        const fullId = `api:${preset}:${modelId}`;
        if (seen.has(fullId)) continue;
        seen.add(fullId);
        options.push({
          id: fullId,
          displayName: formatApiModelName(modelId),
          kind: "api",
          providerLabel: label,
          maxContext: entry.modelContexts?.[modelId] ?? apiConfig.modelContexts?.[modelId] ?? 128000,
          fitsNow: true,
        });
      }
    }
    if (!seen.size && apiConfig.enabled && (apiConfig.models?.length || apiConfig.model)) {
      const preset = apiConfig.preset ?? "openrouter";
      const label = apiPresetLabel(apiConfig, preset);
      const models = apiConfig.models?.length ? apiConfig.models : [apiConfig.model];
      for (const modelId of models) {
        if (!modelId) continue;
        const fullId = `api:${preset}:${modelId}`;
        if (seen.has(fullId)) continue;
        seen.add(fullId);
        options.push({
          id: fullId,
          displayName: formatApiModelName(modelId),
          kind: "api",
          providerLabel: label,
          maxContext: apiConfig.modelContexts?.[modelId] ?? 128000,
          fitsNow: true,
        });
      }
    }
  }

  return options;
}

