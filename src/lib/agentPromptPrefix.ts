import type { InferenceMessage } from "./inference/types";

/** Keep immutable policy, existing app-owned system context and then latest
 * trusted state in one system message. Qwen3.5 requires system at the beginning.
 * Never promote user/tool content or keep stale state. */
export function composeAgentPrompt(
  stablePolicy: string,
  liveState: string,
  history: readonly InferenceMessage[],
  traceStart: number,
): { messages: InferenceMessage[]; activeTraceStart: number } {
  const systems = history.filter((message) => message.role === "system").map((message) => message.content);
  const ordinary = history.filter((message) => message.role !== "system");
  const leading = [stablePolicy, ...systems, liveState].filter((part) => part.length > 0).join("\n\n");
  const activeTraceStart = 1 + history.slice(0, Math.max(0, Math.min(history.length, traceStart)))
    .filter((message) => message.role !== "system").length;
  return { messages: [{ role: "system", content: leading }, ...ordinary], activeTraceStart };
}
