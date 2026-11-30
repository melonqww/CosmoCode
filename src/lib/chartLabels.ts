export function chartLabelLayout(labels: string[]) {
  const limit = Math.min(14, Math.max(3, Math.floor(540 / Math.max(1, labels.length) / 7) - 2));
  const numbered = labels.length > 10 || labels.some((label) => Array.from(label).length > limit);
  const ticks =
    labels.length <= 10
      ? labels.map((_label, index) => index)
      : [...new Set([0, Math.floor((labels.length - 1) / 2), labels.length - 1])];
  return { numbered, ticks };
}
