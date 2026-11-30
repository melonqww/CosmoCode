import { countLocalText, type InferenceMessage } from "./localInference";

export type ContextBreakdown = { system: number; memory: number; messages: number; requestId: string };

/** Estimates the actual material passed to the last model request, without saving its contents. */
export async function measureContextBreakdown(
  model: string, requestId: string, messages: InferenceMessage[], tools: unknown[], memorySuffix: string,
  countText: (model: string, text: string) => Promise<{ tokens: number }> = countLocalText,
): Promise<ContextBreakdown> {
  const parts = { system: [] as string[], memory: [] as string[], messages: [] as string[] };
  if (tools.length) parts.system.push(JSON.stringify(tools));
  for (const message of messages) {
    let content = message.content || "";
    if (message.role === "system") {
      if (memorySuffix && content.includes(memorySuffix)) {
        content = content.replace(memorySuffix, "");
        parts.memory.push(memorySuffix);
      }
      parts.system.push(content);
    } else if (message.role === "user" && (content.startsWith("Retrieved excerpts from previous sources") || content.startsWith("Найденные фрагменты прошлых источников") || content.startsWith("Obsidian source records"))) {
      parts.memory.push(content);
    } else {
      parts.messages.push(content);
    }
    if (message.tool_calls?.length) parts.messages.push(JSON.stringify(message.tool_calls));
  }
  // Cloud providers do not expose their tokenizer here; Qwen's bundled vocabulary
  // is an approximation, unlike the UTF-8 byte upper bound used for safety budgets.
  const countingModel = model.startsWith("api:") ? "qwen3.5:context-estimate" : model;
  const count = async (texts: string[]) => texts.length ? (await countText(countingModel, texts.join("\n"))).tokens : 0;
  const [system, memory, conversation] = await Promise.all([count(parts.system), count(parts.memory), count(parts.messages)]);
  return { system, memory, messages: conversation, requestId };
}
