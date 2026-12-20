import { buildConversationContext } from "../contextBuilder";
import type { TaskMemory } from "../taskMemory";
import type { InferenceMessage } from "../localInference";
import type { MemorySource } from "./types";

export function memoryMessages(
  systemPrompt: string,
  summary: string,
  previous: MemorySource[],
  historyStart: number,
  current: InferenceMessage[],
  taskMemory?: TaskMemory,
  referenceMessages?: InferenceMessage[],
): InferenceMessage[] {
  return buildConversationContext({ systemPrompt, summary, previous, historyStart, current, taskMemory, referenceMessages });
}

