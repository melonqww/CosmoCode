import type { AgentEvent } from "./chatLifecycle";
import type { InferenceMessage, StreamUpdate } from "./localInference";
type SelectedSkill = { id: string; name: string; content: string };
/** Report delivered context only after inference has produced output from that request. */
export function selectedSkillReporter(
  skills: SelectedSkill[],
  reported: Set<string>,
  emit: (event: AgentEvent) => void,
) {
  return (chunk: StreamUpdate, messages: InferenceMessage[]) => {
    if (
      chunk.resetContent ||
      !(chunk.content || chunk.thinking || chunk.toolCalls?.length || (chunk.done && chunk.outputTokens > 0))
    )
      return;
    for (const skill of skills) {
      if (
        reported.has(skill.id) ||
        !messages.some((message) =>
          message.content.includes("<selected_skill>\n" + skill.content + "\n</selected_skill>"),
        )
      )
        continue;
      reported.add(skill.id);
      const now = Date.now();
      emit({
        id: crypto.randomUUID(),
        kind: "tool",
        title: "Скилл передан модели",
        integration: {
          kind: "skill",
          operation: "context",
          id: skill.id,
          name: skill.name,
          resource: "SKILL.md",
        },
        status: "completed",
        startedAt: now,
        finishedAt: now,
      });
    }
  };
}
export function mergeAgentActivity(events: AgentEvent[], event: AgentEvent) {
  // A fresh tool read supersedes delivery metadata for the same root instructions.
  if (
    event.integration?.kind === "skill" &&
    event.integration.operation === "read" &&
    event.integration.resource === "SKILL.md"
  ) {
    const context = events.findIndex(
      (item) =>
        item.integration?.kind === "skill" &&
        item.integration.operation === "context" &&
        item.integration.id === event.integration?.id,
    );
    if (context >= 0) events.splice(context, 1);
  }
  const index = events.findIndex((item) => item.id === event.id);
  if (index < 0) events.push({ ...event });
  else events[index] = { ...event };
}
