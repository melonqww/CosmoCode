export const LOCAL_SMALL_OUTPUT_LIMIT = 12000;
export const LOCAL_LARGE_OUTPUT_LIMIT = 30000;
export const LOCAL_LARGE_MODEL_BILLIONS = 12;

export function modelBillions(model?: string): number | null {
  if (!model) return null;
  const match = /(?:^|[^a-z0-9])(\d+(?:\.\d+)?)b(?![a-z0-9])/i.exec(model);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function outputBudget(contextLimit: number, model?: string) {
  const safeContext =
    Number.isFinite(contextLimit) && contextLimit > 0 ? Math.floor(contextLimit) : 32000;
  const billions = modelBillions(model);
  const tierCap =
    billions !== null && billions >= LOCAL_LARGE_MODEL_BILLIONS
      ? LOCAL_LARGE_OUTPUT_LIMIT
      : LOCAL_SMALL_OUTPUT_LIMIT;
  return Math.min(tierCap, safeContext);
}

/** Match an explicit native/API output cap. Without a valid override retain the existing default. */
export function configuredOutputBudget(contextLimit: number, model: string, cap: unknown): number {
  if (typeof cap === "number" && Number.isSafeInteger(cap) && cap >= 256 && cap <= 32768)
    return Math.min(contextLimit, cap);
  return outputBudget(contextLimit, model);
}
