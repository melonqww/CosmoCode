import type { SavedMessage, ToolCall } from "./localInference";
export type MessageRevision = { chatId: string; id: string; text: string; originalText: string };
const mutations = new Set([
  "run_command",
  "write_file",
  "edit_file",
  "create_directory",
  "delete_path",
  "move_file",
  "create_document",
  "edit_document",
  "create_personal_note",
  "place_saved_image",
]);
function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value && typeof value === "object")
    return (
      "{" +
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => JSON.stringify(key) + ":" + canonical(item))
        .join(",") +
      "}"
    );
  return JSON.stringify(value) ?? "null";
}
export function completedRevisionActions(messages: SavedMessage[]) {
  const completed = new Set<string>();
  for (const message of messages) {
    const pending: ToolCall[] = [];
    for (const item of message.toolTrace ?? []) {
      if (item.role === "assistant") pending.push(...(item.tool_calls ?? []));
      if (item.role !== "tool") continue;
      const index = pending.findIndex((call) => call.function.name === item.tool_name);
      if (index < 0) continue;
      const [call] = pending.splice(index, 1);
      if (!mutations.has(call.function.name)) continue;
      try {
        const result = JSON.parse(item.content);
        if (
          (result.actionOutcome && result.actionOutcome.status !== "verified") ||
          result.verification?.changed === false ||
          result.pending === true ||
          result.executed === false ||
          (call.function.name === "run_command" && result.exitCode !== 0)
        )
          continue;
        if (
          result.error != null ||
          result.isError === true ||
          result.interrupted === true ||
          (typeof result.exitCode === "number" && result.exitCode !== 0)
        )
          continue;
        completed.add(call.function.name + ":" + canonical(call.function.arguments));
      } catch {
        /* Unconfirmed results must not be treated as completed. */
      }
    }
  }
  return (name: string, args: Record<string, unknown>) => completed.has(name + ":" + canonical(args));
}
