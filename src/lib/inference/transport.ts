import type { InferenceMessage, StreamUpdate, ThinkingPreference } from "./types";

// Chat, compaction and subagents use this contract regardless of the executor.
export type InferenceRequest = {
  requestId: string;
  model: string;
  messages: InferenceMessage[];
  contextLimit: number;
  outputLimit: number;
  effort: string;
  purpose: "chat" | "compaction" | "validation" | "plan_progress";
  tools: unknown[];
  thinking?: ThinkingPreference;
  priority?: "urgent" | "normal" | "background";
  source?: "chat" | "obsidian" | "subagent" | "automation";
};

export interface InferenceTransport {
  stream(request: InferenceRequest, onUpdate: (update: StreamUpdate) => void): Promise<StreamUpdate>;
  stop(requestId: string): Promise<void>;
}

export function inferenceEffort(effort: string) {
  return effort === "Минимальное" ? "min" : effort === "Максимальное" ? "max" : "medium";
}
