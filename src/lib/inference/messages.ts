import type { InferenceMessage } from "./types";

// OpenAI-compatible local servers often require a single leading system message.
// Only application-owned system roles are merged; user/tool content keeps its role.
export function normalizeSystemMessages(messages: InferenceMessage[]): InferenceMessage[] {
  const system = messages.filter(message => message.role === "system")
    .map(message => message.content).filter(Boolean).join("\n\n");
  return [
    ...(system ? [{ role: "system" as const, content: system }] : []),
    ...messages.filter(message => message.role !== "system"),
  ];
}
