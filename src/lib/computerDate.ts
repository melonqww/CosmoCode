export function computerDateInstruction(now = new Date()): string {
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const readable = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(now);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `Current date on the user's computer: ${date} (${readable}). Current year: ${now.getFullYear()}. Time zone: ${zone}. This is the date of the current request, not the model's training cutoff. For time-sensitive questions, verify fresh sources and publication dates. Do not claim information is current based only on prior knowledge. If sources conflict, explain the discrepancy and check the primary source.`;
}
// Capture the computer date at startup; refresh it for each new request, including after midnight.
export const startupDateInstruction = computerDateInstruction();
