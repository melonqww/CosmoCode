import { buildConversationContext } from "./contextBuilder";
import { sourceExcerpt, type ContextFragment } from "./contextSources";
import { countLocalPrompt, countLocalText, type InferenceMessage } from "./localInference";

export function contextInputBudget(limit: number, outputTokens: number, toolTokens: number): number {
  // Reserve space for the reply + backend instructions/template,
  // without starving small windows (16K-32K) or prematurely compacting large ones (128K-256K).
  const reservedOutput = Math.min(outputTokens, Math.max(1024, Math.floor(limit * 0.28)), 32768);
  return Math.max(256, Math.floor(limit * 0.85) - reservedOutput - toolTokens - 512);
}

const readableTools = new Set([
  "read_text_file",
  "read_multiple_files",
  "read_document",
  "read_pdf",
  "read_docx",
  "read_web_page",
  "code_search",
  "run_command",
  "web_search",
  "news_search",
  "image_search",
]);
function boundedResult(content: string, query: string, characters: number): string {
  if (content.length <= characters) return content;
  try {
    const value: unknown = JSON.parse(content);
    const shrink = (item: unknown, key = "", depth = 0): unknown => {
      if (depth > 24) return item;
      if (typeof item === "string" && ["text", "content", "stdout", "stderr", "snippet"].includes(key))
        return sourceExcerpt(item, query, characters);
      if (Array.isArray(item)) return item.map((value) => shrink(value, key, depth + 1));
      if (item && typeof item === "object")
        return Object.fromEntries(
          Object.entries(item).map(([name, value]) => [name, shrink(value, name, depth + 1)]),
        );
      return item;
    };
    return JSON.stringify(shrink(value));
  } catch {
    return sourceExcerpt(content, query, characters);
  }
}
function workingMessages(
  messages: InferenceMessage[],
  query: string,
  characters: number,
): InferenceMessage[] {
  const seen = new Set<string>();
  return messages.map((message) => {
    if (message.role !== "tool" || !readableTools.has(message.tool_name ?? "")) return message;
    const key = (message.tool_name ?? "") + ":" + message.content;
    if (seen.has(key))
      return {
        ...message,
        content: JSON.stringify({
          contextNote:
            "Repeated result: use its earlier occurrence in this request. The complete result remains saved in history.",
        }),
      };
    seen.add(key);
    return { ...message, content: boundedResult(message.content, query, characters) };
  });
}

export async function fitToolContext(options: {
  model: string;
  messages: InferenceMessage[];
  limit: number;
  outputTokens: number;
  toolTokens: number;
  query: string;
}) {
  const maximum = contextInputBudget(options.limit, options.outputTokens, options.toolTokens);
  let result = workingMessages(options.messages, options.query, 6000);
  let tokens = (await countLocalPrompt(options.model, result)).tokens;
  if (tokens > maximum) {
    result = workingMessages(options.messages, options.query, 1200);
    tokens = (await countLocalPrompt(options.model, result)).tokens;
  }
  return { messages: result, tokens, requiresCompaction: tokens > maximum };
}

export async function fitConversationContext(
  options: Parameters<typeof buildConversationContext>[0] & {
    model: string;
    limit: number;
    outputTokens: number;
    toolTokens: number;
    query: string;
    fragments: ContextFragment[];
    pendingMessages?: number;
  },
) {
  const maximum = contextInputBudget(options.limit, options.outputTokens, options.toolTokens);
  const sourceBudget = Math.min(6000, Math.floor(maximum * 0.2));
  const existing = buildConversationContext({ ...options, fragments: [], pendingMessages: 0 });
  const fragments: ContextFragment[] = [];
  let sourceTokens = 0;
  for (const fragment of options.fragments) {
    if (existing.some((message) => message.content.includes(fragment.text.trim()))) continue;
    const tokens = (await countLocalText(options.model, JSON.stringify(fragment))).tokens;
    if (sourceTokens + tokens > sourceBudget) continue;
    fragments.push(fragment);
    sourceTokens += tokens;
    if (fragments.length >= 6) break;
  }
  let result = await fitToolContext({
    ...options,
    messages: buildConversationContext({ ...options, fragments }),
  });
  while (result.requiresCompaction && fragments.length) {
    fragments.pop();
    result = await fitToolContext({
      ...options,
      messages: buildConversationContext({ ...options, fragments }),
    });
  }
  return { ...result, fragments };
}
