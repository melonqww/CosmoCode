import { ToolLoopGuard } from "./toolLoopGuard";
import type { InferenceMessage } from "./localInference";

export type RunCheckpoint = {
  version: 1;
  guard: ReturnType<ToolLoopGuard["snapshot"]>;
  enabledTools: string[];
  inFlight?: { name: string; args: Record<string, unknown> };
  paidRequestPending?: { model: string; sentAt: number };
  savedAt: number;
};
const mutations = new Set([
  "write_file",
  "edit_file",
  "apply_patch",
  "process_session",
  "delete_path",
  "create_directory",
  "create_skill",
  "create_document",
  "edit_document",
  "create_personal_note",
  "place_saved_image",
  "run_command",
  "obsidian_write_note",
  "obsidian_append_note",
  "obsidian_create_folder",
  "obsidian_attach_image",
]);
export function pendingCheckpointResults(trace: InferenceMessage[]): InferenceMessage[] {
  const pending: string[] = [];
  for (const message of trace) {
    for (const call of message.tool_calls ?? []) pending.push(call.function.name);
    if (message.role === "tool") {
      const index = pending.indexOf(message.tool_name ?? "");
      if (index >= 0) pending.splice(index, 1);
    }
  }
  return pending.map((name) => ({
    role: "tool",
    tool_name: name,
    content: JSON.stringify({ pending: true, executed: false }),
  }));
}
function uncertain(guard: ToolLoopGuard, name: string, args: Record<string, unknown>) {
  if (name.startsWith("mcp_")) guard.uncertainMcp.add(name);
  else if (mutations.has(name)) guard.markUncertain(name, args);
}
/** Restores restrictions, never old approvals. No actions are replayed here. */
export function restoreRunCheckpoint(
  guard: ToolLoopGuard,
  checkpoint: RunCheckpoint | undefined,
  trace: InferenceMessage[],
) {
  if (checkpoint) {
    if (checkpoint.version !== 1 || !Array.isArray(checkpoint.enabledTools))
      throw Error("Unsupported task checkpoint.");
    guard.restore(checkpoint.guard);
    if (checkpoint.inFlight) uncertain(guard, checkpoint.inFlight.name, checkpoint.inFlight.args);
    return;
  }
  // Legacy runs: reconstruct refusals and effects from the original saved trace.
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  for (const message of trace) {
    for (const call of message.tool_calls ?? [])
      calls.push({ name: call.function.name, args: call.function.arguments });
    if (message.role !== "tool") continue;
    const index = calls.findIndex((call) => call.name === message.tool_name);
    if (index < 0) continue;
    const [{ name, args }] = calls.splice(index, 1);
    let result: Record<string, unknown>;
    try {
      result = JSON.parse(message.content);
    } catch {
      uncertain(guard, name, args);
      continue;
    }
    guard.begin(name, args);
    if (result.actionState === "denied" || (result.recovery as { kind?: string })?.kind === "refused")
      guard.deny(name, args);
    if (result.pending || result.interrupted || result.resultMayHaveChanged || (result.recovery as { kind?: string })?.kind === "uncertain") uncertain(guard, name, args);
    else guard.complete(name, args, result);
  }
  for (const call of calls) uncertain(guard, call.name, call.args);
}
