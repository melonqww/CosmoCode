import { buildConversationContext } from "./contextBuilder";
import { sourceExcerpt, type ContextFragment } from "./contextSources";
import { compactActiveToolContext } from "./activeToolContext";
import { boundedLineRead } from "./lineReadContext";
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
function boundedResult(content: string, query: string, characters: number, toolName?: string): string {
  if (content.length <= characters) return content;
  try {
    const value: unknown = JSON.parse(content);
    if (toolName === "read_text_file") {
      const page = boundedLineRead(value, characters);
      if (page) return JSON.stringify(page);
    }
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
/** Run-local working views, not a second history. Weak keys identify actual
 * input records. Changed/removed messages or query cannot restore old text. */
export class ToolContextViews {
  private query = "";
  private views = new WeakMap<InferenceMessage, { original: string; rendered: string }>();

  prior(query: string, source: InferenceMessage): string | undefined {
    if (query !== this.query) return undefined;
    const entry = this.views.get(source);
    return entry?.original === source.content ? entry.rendered : undefined;
  }

  remember(query: string, original: readonly InferenceMessage[], rendered: readonly InferenceMessage[]) {
    this.reset();
    if (original.length !== rendered.length) return;
    this.query = query;
    for (let i = 0; i < original.length; i++) {
      const source = original[i], view = rendered[i];
      if (source.role === "tool" && source.tool_name === "read_text_file" &&
          view.role === source.role && view.tool_name === source.tool_name) {
        this.views.set(source, { original: source.content, rendered: view.content });
      }
    }
  }

  reset() {
    this.views = new WeakMap();
    this.query = "";
  }
}

function workingMessages(
  messages: InferenceMessage[],
  query: string,
  characters: number,
  recentCharacters = characters,
  recentCount = 1,
  workingViews?: ToolContextViews,
): InferenceMessage[] {
  const recentReads = new Set<number>();
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "tool" && messages[i].tool_name === "read_text_file") {
      // Only actual native line pages can use the exact pagination-aware recent budget.
      try {
        const page = JSON.parse(messages[i].content);
        if (page && typeof page.text === "string" && Number.isSafeInteger(page.startLine) && Number.isSafeInteger(page.endLine)) {
          recentReads.add(i);
          if (recentReads.size >= recentCount) break;
        }
      } catch { /* Generic adapter results use the ordinary excerpt budget. */ }
    }
  }
  const seen = new Set<string>();
  // At most 4 KiB more already-visible exact page text, subject to actual token admission.
  let carryover = 4096;
  return messages.map((message, index) => {
    if (message.role !== "tool" || !readableTools.has(message.tool_name ?? "")) return message;
    const key = (message.tool_name ?? "") + ":" + message.content;
    if (seen.has(key) && (!recentReads.has(index) || message.content.length <= characters))
      return {
        ...message,
        content: JSON.stringify({
          contextNote:
            "Repeated result: use its earlier occurrence in this request. The complete result remains saved in history.",
        }),
      };
    seen.add(key);
    const content = boundedResult(message.content, query, recentReads.has(index) ? recentCharacters : characters, message.tool_name);
    if (message.tool_name === "read_text_file" && !recentReads.has(index) && workingViews) {
      const prior = workingViews.prior(query, message);
      if (prior !== undefined && prior.length >= content.length && prior.length - content.length <= carryover) {
        try {
          const page = JSON.parse(prior);
          if (typeof page.text === "string" && Number.isSafeInteger(page.startLine) && Number.isSafeInteger(page.endLine)) {
            carryover -= prior.length - content.length;
            return { ...message, content: prior };
          }
        } catch { /* not a native read page */ }
      }
    }
    return { ...message, content };
  });
}

export async function fitToolContext(options: {
  model: string;
  requestId?:string;
  messages: InferenceMessage[];
  limit: number;
  outputTokens: number;
  toolTokens: number;
  query: string;
  activeTraceStart?: number;
  workingViews?: ToolContextViews;
}) {
  const maximum = contextInputBudget(options.limit, options.outputTokens, options.toolTokens);
  let result = workingMessages(options.messages, options.query, 6000, Number.MAX_SAFE_INTEGER, 2, options.workingViews);
  let tokens = (await countLocalPrompt(options.model, result,true,options.requestId)).tokens;
  if (tokens > maximum && options.workingViews) {
    result = workingMessages(options.messages, options.query, 6000, Number.MAX_SAFE_INTEGER, 2);
    tokens = (await countLocalPrompt(options.model, result,true,options.requestId)).tokens;
  }
  if (tokens > maximum) {
    result = workingMessages(options.messages, options.query, 1200, Number.MAX_SAFE_INTEGER, 2);
    tokens = (await countLocalPrompt(options.model, result,true,options.requestId)).tokens;
  }
  if (tokens > maximum) {
    result = workingMessages(options.messages, options.query, 1200, 6000);
    tokens = (await countLocalPrompt(options.model, result,true,options.requestId)).tokens;
  }
  if (tokens > maximum) {
    result = workingMessages(options.messages, options.query, 1200);
    tokens = (await countLocalPrompt(options.model, result,true,options.requestId)).tokens;
  }
  let compacted = false;
  if (tokens > maximum && options.activeTraceStart !== undefined) {
    // Never replace the persisted trace with this working copy. Exact active results
    // and the native execution guard remain authoritative across compaction/resume.
    const start = Math.max(1, Math.min(result.length, options.activeTraceStart));
    const smaller = [...result.slice(0, start), ...compactActiveToolContext(result.slice(start))];
    const smallerTokens = (await countLocalPrompt(options.model, smaller,true,options.requestId)).tokens;
    if (smallerTokens < tokens) { result = smaller; tokens = smallerTokens; compacted = true; }
  }
  if (tokens <= maximum && !compacted) options.workingViews?.remember(options.query, options.messages, result);
  else options.workingViews?.reset();
  return { messages: result, tokens, requiresCompaction: tokens > maximum };
}

export async function fitConversationContext(
  options: Parameters<typeof buildConversationContext>[0] & {
    model: string;
  requestId?:string;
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
