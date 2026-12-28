import type { Dispatch, SetStateAction } from "react";
import type { AgentEvent, DocumentArtifact } from "../chatLifecycle";
import type { GeneratedImageRecord } from "../imageGeneration/types";
import type { Hardware } from "../hardwareAdvisor";
import type { InferenceMessage, LocalModel, StreamUpdate } from "../localInference";
import type { Chat, Mode, Project, Settings, SubagentParentMessage, SubagentStatus } from "../../types/workspace";

export type SubagentEffort = "minimal" | "low" | "medium" | "high" | "xhigh";

export type SubagentModelOption = {
  id: string;
  displayName: string;
  kind: "local" | "api";
  providerLabel?: string;
  sizeGB?: number;
  maxContext: number;
  fitsNow: boolean;
  fitNote?: string;
  isImageGenerator?: boolean;
  isVideoGenerator?: boolean;
  audioKind?: "music"|"sound";
};

export type SubagentFitResult = {
  fits: boolean;
  kind: "local" | "api";
  requiresParentUnload?: boolean;
  reason?: string;
  alternatives?: string[];
};

export type SubagentHostContext = {
  flushHistory?:()=>Promise<void>;
  parentChatId: string;
  parentChatTitle: string;
  parentMessageId: string;
  parentRequestId: string;
  parentModel: string;
  parentContextLimit: number;
  parentEffort: string;
  project: Project | null;
  accessMode: Mode;
  settings: Settings;
  localModels: LocalModel[];
  hardware: Hardware | null;
  getChats: () => Chat[];
  setChats: Dispatch<SetStateAction<Chat[]>>;
  requestToolApproval: (
    request: {
      name: string;
      args: Record<string, unknown>;
      reason: string;
      paths?: string[];
      outsidePaths?: string[];
    },
    requestId: string,
    chatTitle: string,
  ) => Promise<boolean>;
  resolveToolApproval: (allowed: boolean, requestId?: string) => void;
  onProjectFilesChanged?: () => void;
};

export type SubagentLoopInput = {
  requestId: string;
  model: string;
  messages: InferenceMessage[];
  contextLimit: number;
  outputLimit: number;
  effort: string;
  thinkingPreference?: import("../localInference").ThinkingPreference;
  roots: string[];
  forwardedAttachments: import("../../types/workspace").Attachment[];
  query: string;
  tools: unknown[];
  canceled: () => boolean;
  approve: (request: {
    name: string;
    args: Record<string, unknown>;
    reason: string;
    paths?: string[];
    outsidePaths?: string[];
  }) => Promise<boolean>;
  onActivity: (event: AgentEvent) => void;
  onUpdate: (chunk: StreamUpdate) => void;
  onMessageParent: (message: string, status?: SubagentParentMessage["status"]) => void;
};

export type SubagentRunResult = {
  subagentId: string;
  chatId: string;
  name: string;
  model: string;
  modelDisplayName: string;
  effort: string;
  contextLimit: number;
  status: SubagentStatus;
  completed: boolean;
  filesCreated: string[];
  filesModified: string[];
  toolErrors: string[];
  answer: string;
  messagesToParent: SubagentParentMessage[];
  artifacts: DocumentArtifact[];
  generatedImages?: GeneratedImageRecord[];
  generatedVideo?: import("../video").VideoRecord[];
  generatedAudio?: import("../audio").AudioRecord[];
  error?: string;
  note: string;
};

