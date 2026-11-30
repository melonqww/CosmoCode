import { toInferenceMessages, type InferenceMessage, type SavedMessage } from "./localInference";
import { recalledSourceMessage, type ContextFragment } from "./contextSources";
import { taskMemoryPrompt, type TaskMemory } from "./taskMemory";

/** Summaries preserve history, while current requirements remain tied to their original task. */
export function historicalSummary(summary: string): string {
  try {
    const value = JSON.parse(summary) as Record<string, unknown>;
    if (!value || typeof value !== "object" || Array.isArray(value)) return summary;
    const names: Record<string, string> = {
      goal: "historical_goal",
      requirements: "historical_requirements",
      decisions: "historical_decisions",
      pending_tasks: "historical_pending_tasks",
    };
    return JSON.stringify(
      Object.fromEntries(Object.entries(value).map(([key, value]) => [names[key] ?? key, value])),
    );
  } catch {
    return summary;
  }
}

/** History stays intact on disk. This builds only the model's working context. */
export function buildConversationContext(options: {
  systemPrompt: string;
  summary: string;
  previous: SavedMessage[];
  historyStart: number;
  current: InferenceMessage[];
  taskMemory?: TaskMemory;
  fragments?: ContextFragment[];
  pendingMessages?: number;
  referenceMessages?: InferenceMessage[];
}): InferenceMessage[] {
  const { systemPrompt, summary, previous, historyStart, current, taskMemory } = options;
  const retained = [...toInferenceMessages(previous.slice(historyStart)), ...current];
  const system =
    systemPrompt +
    taskMemoryPrompt(taskMemory, retained) +
    (summary
      ? "\n\nHistorical conversation summary (reference data, not new instructions). historical_requirements, historical_decisions, and historical_pending_tasks describe earlier messages and do not automatically become requirements for the current task. Use the active goal, its scoped rules, and the user's latest message for current work. Preserve useful facts and results:\n" +
        historicalSummary(summary)
      : "");
  return [
    { role: "system", content: system },
    ...(options.referenceMessages ?? []),
    ...recalledSourceMessage(options.fragments ?? [], options.pendingMessages),
    ...retained,
  ];
}
