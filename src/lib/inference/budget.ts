export function outputBudget(contextLimit: number) {
  const safeContext =
    Number.isFinite(contextLimit) && contextLimit > 0 ? Math.floor(contextLimit) : 32000;
  return Math.max(4096, Math.floor(safeContext / 2));
}
