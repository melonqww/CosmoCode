import { contextChoices, modelDisplayName } from "./modelCatalog";
import type { LocalModel } from "./inference/types";
import type { ApiProviderConfig } from "../types/workspace";
import { getEnabledApiModels } from "./apiPresets";

export type RecoveryOptions = {
  kind: "memory" | "context";
  smallerContext?: number;
  largerContext?: number;
  lighterModel?: { id: string; label: string };
};

const MEMORY_ERROR_RE =
  /out of memory|cudamalloc|failed to allocate|not enough memory|outofdevicememory|unable to allocate|ggml_backend_.*alloc|не хватает памяти|не хватило оперативной памяти|не хватило памяти для контекста|недостаточно свободной ram/i;

const CONTEXT_TOO_SMALL_RE =
  /не хватает размера контекста|не помещается в выбранный контекст|занимают почти весь контекст|не остаётся места для сжатия истории|не удалось освободить достаточно места в контексте|история превышает доступный контекст/i;

const RECOVERABLE_ENGINE_RE =
  /llama|llama-server|connection refused|ECONNREFUSED|reset by peer|broken pipe|channel closed|error sending request|timed out|timeout|unexpected eof/i;

export function isMemoryError(err: unknown): boolean {
  return MEMORY_ERROR_RE.test(String(err));
}

export function isContextTooSmallError(err: unknown): boolean {
  return CONTEXT_TOO_SMALL_RE.test(String(err));
}

export function isMemoryOrContextError(err: unknown): boolean {
  return isMemoryError(err) || isContextTooSmallError(err);
}

/**
 * Only transient engine/transport crashes may trigger automatic retries.
 * Memory/OOM/context failures must NEVER loop endlessly retrying a doomed model load.
 */
export function isRecoverableLocalEngineError(
  err: unknown,
  model: string,
  canceled: boolean,
): boolean {
  if (model.startsWith("api:") || canceled) return false;
  if (isMemoryOrContextError(err)) return false;
  return RECOVERABLE_ENGINE_RE.test(String(err));
}

export function suggestRecoveryOptions(params: {
  error: unknown;
  model: string;
  currentContext: number;
  maxModelContext?: number;
  isStandalone?: boolean;
  localModels: LocalModel[];
  apiConfig?: ApiProviderConfig;
}): RecoveryOptions | undefined {
  const { error, model, currentContext, maxModelContext, isStandalone = true, localModels, apiConfig } = params;
  const mem = isMemoryError(error);
  const ctxSmall = !mem && isContextTooSmallError(error);
  if (!mem && !ctxSmall) return undefined;

  const choices = contextChoices(model, isStandalone, maxModelContext);
  let smallerContext: number | undefined;
  let largerContext: number | undefined;
  if (mem) {
    const smaller = choices.filter((c) => c < currentContext);
    smallerContext = smaller.length ? smaller[smaller.length - 1] : undefined;
  } else if (ctxSmall) {
    largerContext = choices.find((c) => c > currentContext);
  }

  let lighterModel: { id: string; label: string } | undefined;
  if (!model.startsWith("api:")) {
    const currentLocal = localModels.find((m) => m.name === model);
    const currentSize = currentLocal?.size ?? Number.POSITIVE_INFINITY;
    const smallerLocal = localModels
      .filter((m) => m.name !== model && (m.size ?? 0) > 0 && (m.size ?? 0) < currentSize)
      .sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0];
    if (smallerLocal) {
      lighterModel = { id: smallerLocal.name, label: modelDisplayName(smallerLocal.name) };
    } else {
      const api = getEnabledApiModels(apiConfig)[0];
      if (api) {
        lighterModel = { id: api.apiId, label: modelDisplayName(api.apiId) };
      }
    }
  }

  if (!smallerContext && !largerContext && !lighterModel) return undefined;
  return {
    kind: mem ? "memory" : "context",
    ...(smallerContext ? { smallerContext } : {}),
    ...(largerContext ? { largerContext } : {}),
    ...(lighterModel ? { lighterModel } : {}),
  };
}
