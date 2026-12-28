import type { LinkedPage } from "../messageLinks";
import type { SkillInstruction } from "../skills";

export type ToolCall = {
  id?: string;
  extra_content?: unknown;
  function: { name: string; arguments: Record<string, unknown> };
};
export type ThinkingPreference = { enabled: boolean; level?: string };
export type InferenceMessage = {
  videos?: import("../videoInput").VideoInput[];
  audios?: import("../audio/attachments").AudioInput[];
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  thinking?: string;
  images?: string[];
  tool_calls?: ToolCall[];
  tool_name?: string;
  /** App-owned verified activity ID; never a tool-supplied identifier or authorization. */
  appVerifiedResultId?: string;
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
  performance?: {timeToFirstTokenMs?: number|null;prefillMs?: number|null;decodeMs?: number|null;cachedInputTokens?: number|null;newInputTokens?: number|null;draftTokens?: number|null;acceptedDraftTokens?: number|null;totalMs?: number|null};
};
export type MissingModelComponent = {
  role: string;
  label: string;
  filename: string;
  repo: string;
  repoPath: string;
  sizeBytes: number;
  localCandidate?: string;
};
export type LocalModel = {
  displayName?: string;
  digest?: string;
  name: string;
  size?: number;
  modified_at?: string;
  details?: { parameter_size?: string; quantization_level?: string; family?: string };
  capabilities?: string[];
  inputModalities?: import("../../types/workspace").ModelModality[];
  outputModalities?: import("../../types/workspace").ModelModality[];
  readiness?: string;
  audioKind?: "music"|"sound";
  hasProjector?: boolean;
  needsProjector?: boolean;
  needsAudioProjector?: boolean;
  missingComponents?: MissingModelComponent[];
  mtpStatus?: "embedded" | "available" | "installed" | "potential";
  mtpExternalFormat?: "assistant" | "nextn";
  optionalMtpComponent?: MissingModelComponent;
};
export type SavedMessage = {
  generatedVideo?: import("../video").VideoRecord[];
  generatedAudio?: import("../audio").AudioRecord[];
  generatedImages?: import("../imageGeneration/types").GeneratedImageRecord[];
  skillInstructions?: SkillInstruction[];
  revisesMessageId?: string;
  supersededBy?: string;
  webPages?: LinkedPage[];
  rollbackFiles?: string[];
  activity?: { kind: string; title: string; detail?: string; command?: string; output?: string; subagent?: {generatedImages?:import("../imageGeneration/types").GeneratedImageRecord[];generatedVideo?:import("../video").VideoRecord[];generatedAudio?:import("../audio").AudioRecord[]} }[];
  toolTrace?: InferenceMessage[];
  role: "user" | "assistant";
  text: string;
  run?: { demo: boolean };
  attachments?: {
    name: string;
    type: string;
    dataUrl: string;
    videoDuration?:number;
    extractedText?: string;
    documentInfo?: { warnings: string[]; truncated: boolean; totalUnits: number; readUnits: number };
  }[];
};

export type TokenCount = {
  tokens: number;
  estimated: boolean;
  source?: "installed_model_vocabulary" | "bundled_qwen35" | "utf8_upper_bound";
};
