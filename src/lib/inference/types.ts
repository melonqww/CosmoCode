import type { LinkedPage } from "../messageLinks";
import type { SkillInstruction } from "../skills";

export type ToolCall = {
  id?: string;
  extra_content?: unknown;
  function: { name: string; arguments: Record<string, unknown> };
};
export type ThinkingPreference = { enabled: boolean; level?: string };
export type InferenceMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  thinking?: string;
  images?: string[];
  tool_calls?: ToolCall[];
  tool_name?: string;
};
export type StreamUpdate = {
  warning?: string;
  effectiveContext?: number;
  content: string;
  thinking: string;
  done: boolean;
  promptTokens: number;
  outputTokens: number;
  doneReason: string;
  stage: "thinking" | "answer";
  resetContent: boolean;
  contextTokens: number;
  toolCalls?: ToolCall[];
};
export type MissingModelComponent = {
  role: string;
  label: string;
  filename: string;
  repo: string;
  repoPath: string;
  sizeBytes: number;
};
export type LocalModel = {
  digest?: string;
  name: string;
  size?: number;
  modified_at?: string;
  details?: { parameter_size?: string; quantization_level?: string; family?: string };
  capabilities?: string[];
  inputModalities?: import("../../types/workspace").ModelModality[];
  outputModalities?: import("../../types/workspace").ModelModality[];
  readiness?: string;
  hasProjector?: boolean;
  needsProjector?: boolean;
  needsAudioProjector?: boolean;
  missingComponents?: MissingModelComponent[];
};
export type SavedMessage = {
  generatedImages?: import("../imageGeneration/types").GeneratedImageRecord[];
  skillInstructions?: SkillInstruction[];
  revisesMessageId?: string;
  supersededBy?: string;
  webPages?: LinkedPage[];
  rollbackFiles?: string[];
  activity?: { kind: string; title: string; detail?: string; command?: string; output?: string }[];
  toolTrace?: InferenceMessage[];
  role: "user" | "assistant";
  text: string;
  run?: { demo: boolean };
  attachments?: {
    name: string;
    type: string;
    dataUrl: string;
    extractedText?: string;
    documentInfo?: { warnings: string[]; truncated: boolean; totalUnits: number; readUnits: number };
  }[];
};

export type TokenCount = {
  tokens: number;
  estimated: boolean;
  source?: "installed_model_vocabulary" | "bundled_qwen35" | "utf8_upper_bound";
};
