import type {StorageMaterialScope} from "../agentAccess";
import type { AgentEvent } from "../chatLifecycle";
import type { InferenceMessage, StreamUpdate, ThinkingPreference } from "../inference/types";
import type { PdfAttachment } from "../pdfAttachments";
import type { TaskIntent } from "../activeTask";
import type { ExecutionPlan } from "../executionPlans";
import type { UserQuestionSession } from "../userQuestions";
import type { ToolLoopGuard } from "../toolLoopGuard";
import type { RunCheckpoint } from "../runCheckpoint";
import type { SubagentHostContext } from "../subagentRuntime";
import type { SubagentParentMessage } from "../../types/workspace";
import type { createVisual } from "../visualTool";

export type ToolCatalog = { tools: unknown[]; status: string[];allowedRoots?:string[] };
export type ToolApproval = {
  chatTitle?: string;
  requestId?: string;
  name: string;
  args: Record<string, unknown>;
  preview?: string;
  reason?: string;
  paths?: string[];
  outsidePaths?: string[];
};
export type ToolPolicy = {
  requiresApproval: boolean;
  reason: string;
  paths: string[];
  outsidePaths: string[];
  unconfinedCommand: boolean;
};

export type AgentRunOptions = {
  // Hosts without native tool sessions can retain local/read-only tools without advertising managed integrations.
  managedIntegrations?: boolean;
  materialScope?: {images:{id:string;prompt?:string;model?:string;width?:number;height?:number}[];documentIds:string[];allowNotes?:boolean};
  planRequested?: boolean;
  visualRequested?: boolean;
  onVisual?: (block: ReturnType<typeof createVisual>) => void;
  obsidianVaultPath?: string | null;
  obsidianPrimary?: boolean;
  obsidianMaterialChatId?: string;
  obsidianStorageScope?:StorageMaterialScope;
  obsidianExclusions?:string[];
  obsidianAllowAttachments?:boolean;
  obsidianMaterialAttachments?:boolean;
  obsidianMaterialGenerated?:boolean;
  restrictedScope?:boolean;
  obsidianAttachments?: { name: string; dataUrl: string }[];
  taskIntent?: () => TaskIntent | undefined;
  trackPlanProgress?: boolean;
  query?: string;
  taskQuery?: string;
  taskContext?: () => string;
  executionPlanIds?: () => string[];
  questions?: UserQuestionSession;
  selectedSkills?: { id: string; name: string; content: string }[];
  reportedSkillContexts?: Set<string>;
  planning?: boolean;
  executionPlans?: () => ExecutionPlan[];
  onPlan?: (args: Record<string, unknown>) => Record<string, unknown>;
  noteFiles?: { name: string; dataUrl: string }[];
  noteSource?: { sourceChatId: string; sourceChatTitle: string; sourceMessageId: string };
  guard?: ToolLoopGuard;
  profile?: string;
  documentRequested?: boolean;
  goalMode?: boolean;
  hasSources?: boolean;
  pdfAttachments?: PdfAttachment[];
  requestId: string;
  model: string;
  messages: InferenceMessage[];
  // Start of this request's saved tool trace; older conversation results do not fulfill a new task.
  currentTraceStart?: number;
  limit: number;
  budget: number;
  effort: string;
  thinkingPreference?: ThinkingPreference;
  catalog: ToolCatalog;
  canceled: () => boolean;
  onUpdate: (update: StreamUpdate) => void;
  onActivity: (event: AgentEvent) => void;
  repeatedAction?: (name: string, args: Record<string, unknown>) => boolean;
  approve: (request: ToolApproval) => Promise<boolean>;
  onCheckpoint?: (checkpoint: RunCheckpoint) => Promise<void>;
  restoredTools?: string[];
  onHistory?: () => void;
  takeFollowUps?: () => InferenceMessage[];
  persistentMemory?: {
    userEnabled: boolean;
    projectEnabled: boolean;
    projectKey?: string;
    projectName?: string;
  };
  automationMode?: boolean;
  automationProjectId?: string | null;
  subagentHost?: SubagentHostContext;
  isSubagent?: boolean;
  onMessageParent?: (message: string, status?: SubagentParentMessage["status"]) => void;
  onModelRequest?: (messages: InferenceMessage[], tools: unknown[]) => Promise<void>;
  queueMeta?: { priority?: "urgent" | "normal" | "background"; source?: "chat" | "obsidian" | "subagent" | "automation" };
};

// Shared lifecycle notifications keep failures and attempted effects in the owning loop.
export type ToolExecutionContext = {
  options: AgentRunOptions;
  name: string;
  args: Record<string, unknown>;
  event: AgentEvent;
  guard: ToolLoopGuard;
  onAttempt: () => void;
  onFailure: (kind: import("../toolRecovery").RecoveryKind, blocked?: boolean) => void;
};
