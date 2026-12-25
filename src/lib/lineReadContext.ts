/** Bounded working view of a native line-range reply. Full tool data stays saved. */
export function boundedLineRead(value: unknown, maxCharacters: number): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const page = value as Record<string, unknown>;
  const { startLine, endLine, text } = page;
  if (typeof startLine !== "number" || !Number.isSafeInteger(startLine) || startLine < 1 ||
      typeof endLine !== "number" || !Number.isSafeInteger(endLine) || endLine < startLine ||
      typeof text !== "string") return null;
  const lines = text.split("\n");
  if (lines.length !== endLine - startLine + 1 || text.length <= maxCharacters) return page;
  let count = 0, used = 0;
  for (const line of lines) {
    const next = used + line.length + (count ? 1 : 0);
    if (next > maxCharacters) break;
    used = next;
    count++;
  }
  const last = count ? startLine + count - 1 : null;
  return {
    ...page,
    // Source range and native cursor are diagnostics, not proof of visible coverage.
    sourceRange: page.sourceRange ?? { startLine, endLine, nextStartLine: page.nextStartLine, partial: page.partial, truncated: page.truncated },
    contextPruned: true,
    startLine,
    endLine: last,
    visibleRanges: last === null ? [] : [{ startLine, endLine: last }],
    text: count ? lines.slice(0, count).join("\n") : text.slice(0, maxCharacters),
    partial: true,
    truncated: true,
    nextStartLine: count ? last! + 1 : null,
    note: count
      ? "Working context contains only the complete visible lines above, numbered in the original file. The saved native result is larger. If more evidence is needed, read from nextStartLine with a smaller lineCount; do not repeat the original range."
      : "One source line exceeds the working budget. Text is only a prefix of that line. Use code_search; repeating this line will not progress.",
  };
}
