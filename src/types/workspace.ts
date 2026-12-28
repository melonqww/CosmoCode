import type { AgentDataAccess } from "../lib/agentAccess";
import type { ResponseStyle } from "../lib/modelPreferences";
import type { AgentEvent, AgentRun, ToolSource } from "../lib/chatLifecycle";
import type { ForkMetadata } from "../lib/chatFork";
import type { CompletionSoundPreference } from "../lib/completionSounds";
import type { ExecutionPlan } from "../lib/executionPlans";
import type { HotkeyMap } from "../lib/hotkeys";
import type { LinkedPage } from "../lib/messageLinks";
import type { InferenceMessage } from "../lib/localInference";
import type { MemoryVersion } from "../lib/contextMemory";
import type { PlanArtifact } from "../components/chat/PlanCard";
import type { RunCheckpoint } from "../lib/runCheckpoint";
import type { SkillInstruction } from "../lib/skills";
import type { SkillTextRange } from "../components/SkillComposerHighlight";
import type { TaskMemory } from "../lib/taskMemory";
import type { TokenUsage } from "../lib/tokenUsage";
import type { UserQuestion } from "../lib/userQuestions";
import type { GeneratedImageRecord, ImageGenerationState } from "../lib/imageGeneration/types";

export type Attachment = {
  videoDuration?:number;
  docxSource?: import('../../tools/docx-contract.mjs').DocxSource;
  xlsxSource?: import('../../tools/xlsx-contract.mjs').XlsxSource;
  pdfSource?: import('../../tools/pdf-contract.mjs').PdfSource;
  name: string;
  type: string;
  size: number;
  dataUrl: string;
  extractedText?: string;
  documentInfo?: {
    format: string;
    totalUnits: number;
    readUnits: number;
    truncated: boolean;
    warnings: string[];
  };
};

export type Message = {
  followUps?: import("../lib/liveFollowUps").LiveFollowUp[];
  videoGeneration?: import("../lib/video").VideoState;
  generatedVideo?: import("../lib/video").VideoRecord[];
  audioGeneration?: import("../lib/audio/types").AudioGenerationState;
  generatedAudio?: import("../lib/audio").AudioRecord[];
  visual?: boolean;
  document?: boolean;
  runCheckpoint?: RunCheckpoint;
  skillTextRanges?: SkillTextRange[];
  skillInstructions?: SkillInstruction[];
  planning?: boolean;
  plan?: PlanArtifact;
  revisesMessageId?: string;
  supersededBy?: string;
  webPages?: LinkedPage[];
  unloaded?: boolean;
  preview?: string;
  checkpointId?: string;
  rollbackFiles?: string[];
  toolTrace?: InferenceMessage[];
  sources?: ToolSource[];
  id?: string;
  run?: AgentRun;
  role: "user" | "assistant";
  text: string;
  sentAt?: number;
  automationName?: string;
  attachments?: Attachment[];
  errorDetails?: string;
  error?: string;
  recoveryOptions?: import("../lib/inferenceRecovery").RecoveryOptions;
  model?: string;
  activity?: AgentEvent[];
  generatedImages?: GeneratedImageRecord[];
  imageGeneration?: ImageGenerationState;
  auditReport?: import("../lib/securityAudit").AuditReport & {analysis?:string};
};

export type SubagentStatus = "queued" | "running" | "completed" | "failed" | "stopped";

export type SubagentParentMessage = {
  id: string;
  text: string;
  status?: "progress" | "info" | "blocked" | "done";
  sentAt: number;
};

export type SubagentMeta = {
  id: string;
  name: string;
  task: string;
  model: string;
  modelDisplayName: string;
  effort?: string;
  contextLimit: number;
  parentChatId: string;
  parentMessageId?: string;
  parentRequestId?: string;
  status: SubagentStatus;
  summary?: string;
  error?: string;
  messagesToParent?: SubagentParentMessage[];
  artifacts?: import("../lib/chatLifecycle").DocumentArtifact[];
  generatedImages?: GeneratedImageRecord[];
  generatedVideo?: import("../lib/video").VideoRecord[];
  generatedAudio?: import("../lib/audio").AudioRecord[];
  createdAt: number;
  finishedAt?: number;
};

export type Chat = {
  testEnvironmentUsed?:boolean;
  agentBrowserUsed?:boolean;
  agentBrowserId?:string;
  testEnvironmentId?:string;
  testEnvironmentRevision?:string;
  testEnvironmentProjectId?:string|null;
  agentAccess?: AgentDataAccess;
  forkRootId?: string;
  forkedFrom?: ForkMetadata;
  parentChatId?: string;
  subagent?: SubagentMeta;
  model?: string;
  localModel?: string;
  tokenUsage?: TokenUsage[];
  userQuestions?: UserQuestion[];
  hasUnreadCompletion?: boolean;
  executionPlans?: ExecutionPlan[];
  folderId?: string | null;
  taskMemory?: TaskMemory;
  effectiveContext?: number;
  restoredFiles?: string[];
  id: string;
  title: string;
  projectId: string | null;
  messages: Message[];
  archived?: boolean;
  archivedAt?: number;
  pinned?: boolean;
  contextUsed?: number;
  contextBreakdown?: import("../lib/contextBreakdown").ContextBreakdown;
  contextLimit?: number;
  contextSummary?: string;
  historyStart?: number;
  memoryVersions?: MemoryVersion[];
  contextEstimated?: boolean;
};

export type QuestionResume = {
  original: Message;
  message: Message;
  previous: Message[];
  questions: UserQuestion[];
};

export type ProjectChatFolder = {
  pinned?: boolean;
  id: string;
  name: string;
  parentId: string | null;
};

export type Project = {
  agentAccess?: AgentDataAccess;
  agentExcludedPaths?: string[];
  pinned?: boolean;
  chatFolders?: ProjectChatFolder[];
  id: string;
  name: string;
  emoji: string;
  rootPath?: string | null;
  folderPaths?: string[];
};

export type ProjectEditorDraft = {
  agentAccess?: AgentDataAccess;
  agentExcludedPaths?: string[];
  id: string;
  name: string;
  emoji: string;
  folders: string[];
};

export type Mode = "confirm" | "auto" | "full";

export type ApiPresetKey = "openrouter" | "google" | "openai" | "deepseek" | "xai" | "elevenlabs" | "custom" | `custom-${string}`;

export type ModelModality = "text" | "image" | "audio" | "video";

export type ModelModalities = {
  input: ModelModality[];
  output: ModelModality[];
  inputFormats?: Partial<Record<ModelModality, string[]>>;
  outputFormats?: Partial<Record<ModelModality, string[]>>;
};

export type ApiModelOverride = {
  contextWindow?: number;
  maxOutputTokens?: number;
  inputModalities?: ModelModality[];
  outputModalities?: ModelModality[];
  supportsTools?: boolean;
  supportsThinking?: boolean;
};

export type ApiProviderEntry = {
  label?: string;
  baseUrl: string;
  hasCredential?: boolean;
  credentialRevision?: string;
  model: string;
  speechModel?: string;
  models?: string[];
  modelContexts?: Record<string, number>;
  modelModalities?: Record<string, ModelModalities>;
  modelOverrides?: Record<string, ApiModelOverride>;
  disableStreamOptions?: boolean;
  thinkingModels?: string[];
  disabledModels?: string[];
};

export type ApiProviderConfig = {
  enabled: boolean;
  speechUseApi?: boolean;
  preset: ApiPresetKey;
  baseUrl: string;
  hasCredential?: boolean;
  credentialRevision?: string;
  model: string;
  speechModel?: string;
  models?: string[];
  modelContexts?: Record<string, number>;
  thinkingModels?: string[];
  providers?: Partial<Record<ApiPresetKey, ApiProviderEntry>>;
};

export type Settings = {
  agentExcludedVaultPaths?: string[];
  obsidianVaultPath?: string | null;
  obsidianMemoryEnabled?: boolean;
  userMemoryEnabled?: boolean;
  projectMemoryEnabled?: boolean;
  apiProvider?: ApiProviderConfig;
  responseStyle?: ResponseStyle;
  hotkeys?: HotkeyMap;
  modelContexts?: Record<string, number>;
  completionSound?: CompletionSoundPreference;
  reserveRAMGB?: number;
  apiBudgetLimitUSD?: number | null;
  linkHelpEnabled?: boolean;
  hardwareWarningsEnabled?: boolean;
  accentColor?: string;
  secondaryAccentColor?: string;
  skillAccentColor?: string;
  theme: "dark" | "light" | "system";
  notifications: boolean;
  minimizeToTray?: boolean;
  prompt: string;
  model: string;
  effort: string;
  effortPosition?: number;
  mode: Mode;
  defaultContext?: number;
  localModel?: string;
};

export type ProjectEntry = {
  name: string;
  relativePath: string;
  isDirectory: boolean;
};

export type ContextMenu = {
  x: number;
  y: number;
  kind: "chat" | "project" | "folder";
  id: string;
};

export const defaults: Settings = {
  reserveRAMGB: 7,
  theme: "dark",
  notifications: false,
  prompt: "",
  model: "Qwen3.5 4B",
  effort: "Среднее",
  effortPosition: 50,
  mode: "confirm",
  defaultContext: 32000,
  localModel: "qwen3.5:4b",
};

export const modes: Record<Mode, string> = {
  confirm: "Подтверждать всё",
  auto: "Подтверждать за меня",
  full: "Полный доступ",
};

export const modeDescriptions: Record<Mode, string> = {
  confirm: "Спрашивать разрешение перед каждым действием.",
  auto: "Искать, читать и менять файлы проекта без вопросов. Удаление, работа вне проекта и команды требуют разрешения.",
  full: "Свободно менять и удалять файлы проекта. Для работы вне проекта и команд, границы которых нельзя определить, потребуется разрешение.",
};
