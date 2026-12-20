import { invoke } from "@tauri-apps/api/core";
import type { Dispatch, SetStateAction } from "react";
import { t } from "../i18n";
import { apiPresetKeys, apiPresetLabel } from "../components/settings/ApiProviderSettings";
import { mergeAgentActivity } from "./selectedSkillActivity";
import type { AgentEvent, DocumentArtifact, ToolSource } from "./chatLifecycle";
import type { Hardware } from "./hardwareAdvisor";
import { countLocalText, outputBudget, stopLocalChat, type InferenceMessage, type LocalModel, type StreamUpdate } from "./localInference";
import { contextChoices, formatApiModelName, modelDisplayName } from "./modelCatalog";
import type { ContextBreakdown } from "./contextBreakdown";
import {
  buildPersistentMemoryPrompt,
  getPersistentMemory,
  resolveProjectMemoryTarget,
} from "./persistentMemory";
import { projectFolders } from "./workspaceHelpers";
import type {
  ApiProviderConfig,
  Attachment,
  Chat,
  Message,
  Mode,
  Project,
  ProjectEntry,
  Settings,
  SubagentParentMessage,
  SubagentStatus,
} from "../types/workspace";

const GiB = 1024 ** 3;
const ALLOWED_SUBAGENT_CONTEXTS = [16000, 32000, 64000, 96000, 128000, 192000, 256000] as const;
const MAX_PARALLEL_API_SUBAGENTS = 4;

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
};

export type SubagentFitResult = {
  fits: boolean;
  kind: "local" | "api";
  reason?: string;
  alternatives?: string[];
};

export type SubagentHostContext = {
  parentChatId: string;
  parentChatTitle: string;
  parentMessageId: string;
  parentRequestId: string;
  parentModel: string;
  parentContextLimit: number;
  parentEffort: string;
  project: Project;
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
  thinkingPreference?: import("./localInference").ThinkingPreference;
  roots: string[];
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
  error?: string;
  note: string;
};

export const spawnSubagentTool = {
  type: "function" as const,
  function: {
    name: "spawn_subagent",
    description:
      "Spawn an isolated project subagent (or continue an existing one via subagentId) to perform a self-contained coding, research, or document creation task in the current project. Subagents have full project tools (read/edit code, commands, DOCX/PPTX/XLSX/PDF documents, web search, skills, MCP) but cannot spawn nested subagents. Only available in project chats.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Short descriptive name for this subagent (e.g. 'Backend API Worker', 'Deck Builder').",
        },
        task: {
          type: "string",
          description: "Clear, self-contained instructions describing what the subagent must do and return.",
        },
        model: {
          type: "string",
          description:
            "Optional exact model ID from available local or API models (defaults to the current chat model).",
        },
        effort: {
          type: "string",
          enum: ["minimal", "low", "medium", "high", "xhigh"],
          description:
            "Optional reasoning effort level ONLY for models that support discrete effort levels (e.g. Qwen 4 35B or level-capable API models). Omit for toggle-only thinking models.",
        },
        thinking: {
          type: "boolean",
          description:
            "Optional boolean to enable or disable thinking for toggle-only thinking models (e.g. Qwen3.5 4B/9B).",
        },
        contextLimit: {
          type: "integer",
          enum: [...ALLOWED_SUBAGENT_CONTEXTS],
          description:
            "Optional context window size in tokens for the subagent's own isolated context. Must be one of the supported discrete choices (16000, 32000, 64000, 96000, 128000, 192000, 256000).",
        },
        subagentId: {
          type: "string",
          description: "Optional existing subagent ID from this chat to continue its conversation with a follow-up task.",
        },
        files: {
          type: "array",
          items: { type: "string" },
          description:
            "Optional list of project file paths or filenames of documents/images attached earlier in the parent chat to attach to this subagent.",
        },
      },
      required: ["name", "task"],
      additionalProperties: false,
    },
  },
};

export const messageParentTool = {
  type: "function" as const,
  function: {
    name: "message_parent",
    description:
      "Send a concise status update, key finding, blocker, or created-artifact report to the parent coordinator chat.",
    parameters: {
      type: "object",
      properties: {
        message: {
          type: "string",
          description: "Message content to deliver to the parent chat.",
        },
        status: {
          type: "string",
          enum: ["progress", "info", "blocked", "done"],
          description: "Optional message category.",
        },
      },
      required: ["message"],
      additionalProperties: false,
    },
  },
};

export function normalizeModelLookupKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

export function resolveSubagentModelOption(
  requested: string | undefined,
  options: SubagentModelOption[],
): SubagentModelOption | undefined {
  if (!requested) return undefined;
  const trimmed = requested.trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  // 1. Exact ID match (case-insensitive)
  const exact = options.find((o) => o.id.toLowerCase() === lower);
  if (exact) return exact;
  // 2. Exact display name match
  const byDisplay = options.find((o) => o.displayName.toLowerCase() === lower);
  if (byDisplay) return byDisplay;
  // 3. Normalized alphanumeric match (e.g. "qwen-3.5-4b" -> "qwen3.5:4b")
  const norm = normalizeModelLookupKey(trimmed);
  if (norm) {
    const byNorm = options.find(
      (o) => normalizeModelLookupKey(o.id) === norm || normalizeModelLookupKey(o.displayName) === norm,
    );
    if (byNorm) return byNorm;
    // 4. Unique suffix/substring match (e.g. "gemini-2.5-pro" -> "api:google:gemini-2.5-pro")
    const partials = options.filter(
      (o) =>
        normalizeModelLookupKey(o.id).endsWith(norm) ||
        normalizeModelLookupKey(o.id).includes(norm) ||
        normalizeModelLookupKey(o.displayName).includes(norm),
    );
    if (partials.length === 1) return partials[0];
  }
  return undefined;
}

export function mapSubagentEffort(effort?: string, fallback = "Среднее"): string {
  switch (String(effort ?? "").toLowerCase()) {
    case "minimal":
    case "low":
      return "Минимальное";
    case "medium":
      return "Среднее";
    case "high":
    case "xhigh":
    case "max":
      return "Максимальное";
    default:
      return fallback;
  }
}

export function resolveSubagentContextLimit(
  requested: unknown,
  modelId: string,
  maxContext: number,
  parentContextLimit: number,
): number {
  const numeric = typeof requested === "number" && Number.isFinite(requested) ? Math.round(requested) : undefined;
  const choices = contextChoices(modelId, true, maxContext > 0 ? maxContext : undefined);
  const marks = choices.length ? choices : [16000, 32000];
  const fallbackTarget = Math.min(parentContextLimit || 32000, marks[marks.length - 1]!);
  const target = numeric ?? fallbackTarget;
  // Snap strictly to the supported discrete marks (never allow arbitrary unsupported sizes like 15000).
  return marks.find((m) => m >= target) ?? marks[marks.length - 1]!;
}

function estimateLocalModelMemoryGB(model: LocalModel, contextLimit: number): number {
  const weightsGB = model.size !== undefined && model.size > 0 ? (model.size / GiB) * 1.12 : 4;
  const kvGB = Math.max(0.25, (contextLimit / 1000) * 0.024);
  return weightsGB + kvGB;
}

export function checkLocalSubagentFit(params: {
  targetModel: string;
  parentModel: string;
  targetContext: number;
  localModels: LocalModel[];
  hardware: Hardware | null;
  reserveRAMGB: number;
  availableOptions?: SubagentModelOption[];
}): SubagentFitResult {
  const { targetModel, parentModel, targetContext, localModels, hardware, reserveRAMGB, availableOptions } = params;
  if (targetModel.startsWith("api:")) {
    return { fits: true, kind: "api" };
  }
  const found = localModels.find((m) => m.name === targetModel);
  if (!found) {
    return {
      fits: false,
      kind: "local",
      reason: `Local model '${targetModel}' is not installed.`,
      alternatives: (availableOptions ?? []).filter((o) => o.fitsNow).map((o) => o.id).slice(0, 8),
    };
  }
  // Same local model reuses already-resident weights in memory; queued sequentially behind parent/siblings.
  if (targetModel === parentModel) {
    return { fits: true, kind: "local" };
  }
  if (!hardware) {
    return { fits: true, kind: "local" };
  }
  const targetNeedGB = estimateLocalModelMemoryGB(found, targetContext);
  const dedicatedGpuFreeGB = hardware.gpus
    .filter((g) => g.dedicated)
    .reduce((sum, g) => sum + Math.max(0, g.freeGB ?? 0), 0);
  const dedicatedGpuTotalGB = hardware.gpus
    .filter((g) => g.dedicated)
    .reduce((sum, g) => sum + Math.max(0, g.totalGB ?? 0), 0);
  const usableFreeRamGB = Math.max(0, hardware.availableRAMGB - reserveRAMGB);
  const freeBudgetGB = dedicatedGpuFreeGB + usableFreeRamGB;

  const parentLocal = parentModel.startsWith("api:")
    ? undefined
    : localModels.find((m) => m.name === parentModel);
  const parentNeedGB = parentLocal ? estimateLocalModelMemoryGB(parentLocal, 32000) : 0;
  const totalBudgetGB = dedicatedGpuTotalGB + Math.max(0, hardware.ramGB - reserveRAMGB);

  // When a local parent model is active, the second distinct local model must fit into
  // remaining free memory AND combined total capacity without starving OS RAM reserve.
  const fitsFree = freeBudgetGB >= targetNeedGB;
  const fitsCombined = !parentLocal || totalBudgetGB >= parentNeedGB + targetNeedGB;
  if (fitsFree && fitsCombined) {
    return { fits: true, kind: "local" };
  }

  const alternatives = (availableOptions ?? [])
    .filter((o) => o.fitsNow && o.id !== targetModel)
    .map((o) => o.id)
    .slice(0, 8);
  return {
    fits: false,
    kind: "local",
    reason: `Insufficient free memory to load local model '${targetModel}' (~${targetNeedGB.toFixed(1)} GB needed; ~${freeBudgetGB.toFixed(1)} GB free after ${reserveRAMGB} GB reserve) alongside active model '${parentModel}'. Choose the same local model, a smaller fitting local model, or an enabled API model.`,
    alternatives,
  };
}

export function listSubagentModels(params: {
  parentModel: string;
  localModels: LocalModel[];
  apiConfig?: ApiProviderConfig;
  hardware: Hardware | null;
  reserveRAMGB: number;
  modelContexts?: Record<string, number>;
}): SubagentModelOption[] {
  const { parentModel, localModels, apiConfig, hardware, reserveRAMGB, modelContexts } = params;
  const options: SubagentModelOption[] = [];

  for (const m of localModels) {
    const maxContext = modelContexts?.[m.name] ?? 128000;
    const fit = checkLocalSubagentFit({
      targetModel: m.name,
      parentModel,
      targetContext: Math.min(32000, maxContext),
      localModels,
      hardware,
      reserveRAMGB,
    });
    options.push({
      id: m.name,
      displayName: modelDisplayName(m.name),
      kind: "local",
      sizeGB: m.size !== undefined && m.size > 0 ? Math.round((m.size / GiB) * 10) / 10 : undefined,
      maxContext,
      fitsNow: fit.fits,
      fitNote: m.name === parentModel ? "resident (same as parent)" : fit.fits ? "fits" : "insufficient memory",
    });
  }

  if (apiConfig) {
    const seen = new Set<string>();
    for (const preset of apiPresetKeys(apiConfig)) {
      const entry = apiConfig.providers?.[preset];
      if (!entry) continue;
      if (!entry.apiKey && !entry.baseUrl) continue;
      const disabled = new Set(entry.disabledModels ?? []);
      const models = entry.models?.length ? entry.models : entry.model ? [entry.model] : [];
      const label = apiPresetLabel(apiConfig, preset);
      for (const modelId of models) {
        if (!modelId || disabled.has(modelId)) continue;
        const fullId = `api:${preset}:${modelId}`;
        if (seen.has(fullId)) continue;
        seen.add(fullId);
        options.push({
          id: fullId,
          displayName: formatApiModelName(modelId),
          kind: "api",
          providerLabel: label,
          maxContext: entry.modelContexts?.[modelId] ?? apiConfig.modelContexts?.[modelId] ?? 128000,
          fitsNow: true,
        });
      }
    }
    if (!seen.size && apiConfig.enabled && (apiConfig.models?.length || apiConfig.model)) {
      const preset = apiConfig.preset ?? "openrouter";
      const label = apiPresetLabel(apiConfig, preset);
      const models = apiConfig.models?.length ? apiConfig.models : [apiConfig.model];
      for (const modelId of models) {
        if (!modelId) continue;
        const fullId = `api:${preset}:${modelId}`;
        if (seen.has(fullId)) continue;
        seen.add(fullId);
        options.push({
          id: fullId,
          displayName: formatApiModelName(modelId),
          kind: "api",
          providerLabel: label,
          maxContext: apiConfig.modelContexts?.[modelId] ?? 128000,
          fitsNow: true,
        });
      }
    }
  }

  return options;
}

export function buildSubagentCoordinatorInstruction(options: SubagentModelOption[], parentModel: string): string {
  const localFitting = options
    .filter((o) => o.kind === "local" && o.fitsNow)
    .map((o) => `${o.id}${o.sizeGB ? ` (${o.sizeGB}GB)` : ""}${o.id === parentModel ? " [current]" : ""}`)
    .slice(0, 12);
  const apiModels = options
    .filter((o) => o.kind === "api")
    .map((o) => `${o.id} (${o.providerLabel ?? "API"})`)
    .slice(0, 16);

  return [
    "\nSubagent delegation (project chat only):",
    "- Use spawn_subagent to delegate independent coding, research, analysis, or document-creation tasks into isolated subagent chats so the main context stays clean.",
    "- Subagents have full project tools (files, commands, DOCX/PPTX/XLSX/PDF, web search, skills, MCP) and report back via message_parent and their final answer. Subagents cannot spawn nested subagents.",
    "- Each subagent runs in its own isolated context window and memory. Only a compact summary, modified file list, and message_parent notes are returned to you.",
    "- You may choose any available model, contextLimit (strictly one of: 16000, 32000, 64000, 96000, 128000, 192000, 256000), and files (project paths or filenames of attachments from earlier messages in this chat) for each subagent.",
    "- Thinking controls: for toggle-only thinking models (e.g. Qwen3.5 4B/9B), pass thinking: true or false (do not pass effort). For models with discrete effort levels (e.g. Qwen 4 35B or level-capable API models), pass effort ('minimal'|'low'|'medium'|'high'|'xhigh').",
    "- spawn_subagent waits until the subagent finishes and returns its final status and file changes. Never claim a finished subagent is still running.",
    "- API subagents can run in parallel; local subagents run sequentially in a memory-safe queue. When delegating parallel file edits, assign non-overlapping files/modules to each subagent.",
    localFitting.length ? `- Fitting local models: ${localFitting.join(", ")}` : "",
    apiModels.length ? `- Enabled API models: ${apiModels.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

class AsyncSemaphore {
  private active = 0;
  private waiters: Array<() => void> = [];
  constructor(private readonly max: number) {}

  async acquire(canceled: () => boolean): Promise<() => void> {
    if (canceled()) throw new Error(t("Генерация остановлена"));
    if (this.active < this.max) {
      this.active += 1;
      return this.releaseOnce();
    }
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const timer = setInterval(() => {
        if (!done && canceled()) {
          done = true;
          clearInterval(timer);
          this.waiters = this.waiters.filter((w) => w !== wake);
          reject(new Error(t("Генерация остановлена")));
        }
      }, 150);
      const wake = () => {
        if (done) return;
        done = true;
        clearInterval(timer);
        if (canceled()) {
          this.active -= 1;
          this.pump();
          reject(new Error(t("Генерация остановлена")));
          return;
        }
        resolve();
      };
      this.waiters.push(wake);
    });
    return this.releaseOnce();
  }

  private releaseOnce(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.pump();
    };
  }

  private pump() {
    while (this.active < this.max && this.waiters.length > 0) {
      this.active += 1;
      const next = this.waiters.shift()!;
      next();
    }
  }
}

const activeSubagentQueues = new Map<string, SubagentExecutionQueue>();

export function stopSubagentById(subagentId: string): boolean {
  const queue = activeSubagentQueues.get(subagentId);
  if (!queue) return false;
  queue.stop(subagentId);
  return true;
}

export function renameSubagentChat(
  setChats: Dispatch<SetStateAction<Chat[]>>,
  subagentId: string,
  newName: string,
) {
  const clean = newName.trim().slice(0, 80);
  if (!clean) return;
  setChats((current) =>
    current.map((chat) => {
      if (chat.id === subagentId && chat.subagent) {
        return {
          ...chat,
          title: clean,
          subagent: { ...chat.subagent, name: clean },
        };
      }
      if (chat.messages.some((m) => m.activity?.some((e) => e.subagent?.id === subagentId))) {
        return {
          ...chat,
          messages: chat.messages.map((m) =>
            m.activity?.some((e) => e.subagent?.id === subagentId)
              ? {
                  ...m,
                  activity: m.activity.map((e) =>
                    e.subagent?.id === subagentId
                      ? { ...e, title: `Субагент создан: ${clean}`, subagent: { ...e.subagent, name: clean } }
                      : e,
                  ),
                }
              : m,
          ),
        };
      }
      return chat;
    }),
  );
}

export class SubagentExecutionQueue {
  private readonly localQueue = new AsyncSemaphore(1);
  private readonly apiPool = new AsyncSemaphore(MAX_PARALLEL_API_SUBAGENTS);
  private readonly controllers = new Map<string, { canceled: boolean; requestId: string }>();
  private seq = 0;

  nextSequence(): number {
    this.seq += 1;
    return this.seq;
  }

  register(subagentId: string, requestId: string) {
    const ctrl = { canceled: false, requestId };
    this.controllers.set(subagentId, ctrl);
    return ctrl;
  }

  unregister(subagentId: string) {
    this.controllers.delete(subagentId);
  }

  stop(subagentId: string) {
    const ctrl = this.controllers.get(subagentId);
    if (!ctrl) return;
    ctrl.canceled = true;
    void stopLocalChat(ctrl.requestId).catch(() => {});
  }

  stopAll() {
    for (const ctrl of this.controllers.values()) {
      ctrl.canceled = true;
      void stopLocalChat(ctrl.requestId).catch(() => {});
    }
  }

  acquire(kind: "local" | "api", canceled: () => boolean) {
    return kind === "local" ? this.localQueue.acquire(canceled) : this.apiPool.acquire(canceled);
  }
}

export const globalSubagentQueue = new SubagentExecutionQueue();

export async function runSubagentTask(params: {
  host: SubagentHostContext;
  args: Record<string, unknown>;
  parentCanceled: () => boolean;
  onParentEventUpdate: (patch: Partial<NonNullable<AgentEvent["subagent"]>>, status?: AgentEvent["status"]) => void;
  executeLoop: (input: SubagentLoopInput) => Promise<StreamUpdate>;
  queue?: SubagentExecutionQueue;
}): Promise<SubagentRunResult> {
  const { host, args, parentCanceled, onParentEventUpdate, executeLoop } = params;
  const queue = params.queue ?? globalSubagentQueue;

  const rawName = String(args.name ?? "").trim().slice(0, 80);
  const rawTask = String(args.task ?? "").trim();
  if (!rawName || !rawTask) {
    throw new Error("Both 'name' and 'task' are required for spawn_subagent.");
  }

  const reserveRAMGB = host.settings.reserveRAMGB ?? 4;
  const availableModels = listSubagentModels({
    parentModel: host.parentModel,
    localModels: host.localModels,
    apiConfig: host.settings.apiProvider,
    hardware: host.hardware,
    reserveRAMGB,
    modelContexts: host.settings.modelContexts,
  });

  const existingSubagentId = typeof args.subagentId === "string" && args.subagentId.trim() ? args.subagentId.trim() : undefined;
  const existingChat = existingSubagentId
    ? host.getChats().find((c) => c.id === existingSubagentId && c.parentChatId === host.parentChatId)
    : undefined;
  if (existingSubagentId && !existingChat) {
    throw new Error(`Subagent '${existingSubagentId}' was not found in this chat.`);
  }

  const requestedModel = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
  const resolvedOption = resolveSubagentModelOption(requestedModel, availableModels);
  const targetModel = resolvedOption?.id ?? requestedModel ?? existingChat?.subagent?.model ?? host.parentModel;
  const matchedOption = resolvedOption ?? availableModels.find((o) => o.id === targetModel);
  const targetDisplayName =
    matchedOption?.displayName ??
    (targetModel.startsWith("api:") ? formatApiModelName(targetModel.split(":").slice(2).join(":")) : modelDisplayName(targetModel));
  const maxContext = matchedOption?.maxContext ?? (targetModel.startsWith("api:") ? 128000 : 128000);
  const contextLimit = resolveSubagentContextLimit(
    args.contextLimit,
    targetModel,
    maxContext,
    existingChat?.subagent?.contextLimit ?? host.parentContextLimit,
  );

  // Respect whether the target model supports toggle-only thinking vs discrete effort levels.
  let requestedEffort = typeof args.effort === "string" ? args.effort.trim().toLowerCase() : undefined;
  let requestedThinking = typeof args.thinking === "boolean" ? args.thinking : undefined;
  let thinkingModeLabel: string | undefined;
  if (!targetModel.startsWith("api:")) {
    try {
      const support = await invoke<{ mode?: string; values?: unknown[]; default?: unknown }>(
        "model_thinking_support",
        { model: targetModel },
      );
      const stringLevels = Array.isArray(support?.values)
        ? support.values.filter((v): v is string => typeof v === "string")
        : [];
      if (support?.mode === "always" && requestedThinking === false) requestedThinking = true;
      if (support?.mode === "none") requestedThinking = false;
      if (stringLevels.length === 0) {
        // Toggle-only local model (e.g. Qwen3.5 4B): do not pass discrete effort levels.
        requestedEffort = undefined;
        thinkingModeLabel = requestedThinking === false ? "off" : "on";
      } else if (requestedEffort && !stringLevels.includes(requestedEffort)) {
        requestedEffort =
          typeof support?.default === "string" && stringLevels.includes(support.default)
            ? support.default
            : stringLevels[0];
      }
    } catch {
      /* fallback to default mapping */
    }
  }
  const effort =
    thinkingModeLabel === "off"
      ? "Минимальное"
      : mapSubagentEffort(
          requestedEffort ?? existingChat?.subagent?.effort,
          host.parentEffort,
        );
  const thinkingPreference = requestedThinking === false
    ? { enabled: false }
    : requestedEffort
      ? { enabled: true, level: requestedEffort }
      : requestedThinking === true ? { enabled: true } : undefined;

  // Validate API model availability or local model memory fit before creating a child chat
  if (targetModel.startsWith("api:")) {
    if (requestedModel && !matchedOption) {
      const apiIds = availableModels.filter((o) => o.kind === "api").map((o) => o.id);
      throw new Error(
        `API model '${targetModel}' is not enabled.${apiIds.length ? ` Available API models: ${apiIds.slice(0, 8).join(", ")}` : ""}`,
      );
    }
  } else {
    const fit = checkLocalSubagentFit({
      targetModel,
      parentModel: host.parentModel,
      targetContext: contextLimit,
      localModels: host.localModels,
      hardware: host.hardware,
      reserveRAMGB,
      availableOptions: availableModels,
    });
    if (!fit.fits) {
      throw new Error(
        fit.reason +
          (fit.alternatives?.length ? ` Available fitting models: ${fit.alternatives.join(", ")}` : ""),
      );
    }
  }

  queue.nextSequence();
  const subagentChatId = existingChat?.id ?? crypto.randomUUID();
  // Use a clean UUID (ASCII alphanumeric + hyphens only, NO colons) so Windows filesystem checkpoints work
  // and stopping the parent chat does NOT cancel running subagents via prefix cancellation.
  const subagentRequestId = crypto.randomUUID();
  const ctrl = queue.register(subagentChatId, subagentRequestId);
  // Detached from parentCanceled so stopping the parent chat keeps subagents running independently.
  const isCanceled = () => ctrl.canceled;
  void parentCanceled;

  const requestedFiles = Array.isArray(args.files)
    ? args.files.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((s) => s.trim())
    : [];
  const parentChat = host.getChats().find((c) => c.id === host.parentChatId);
  const parentAttachments: Attachment[] = parentChat
    ? parentChat.messages.flatMap((m) => m.attachments ?? [])
    : [];
  const forwardedAttachments: Attachment[] = [];
  const forwardedProjectPaths: string[] = [];
  for (const ref of requestedFiles) {
    const base = ref.split(/[\\/]/).pop()?.toLowerCase() ?? ref.toLowerCase();
    const matched = parentAttachments.find(
      (att) => att.name.toLowerCase() === ref.toLowerCase() || att.name.toLowerCase() === base,
    );
    if (matched) {
      if (!forwardedAttachments.some((a) => a.name === matched.name && a.size === matched.size)) {
        forwardedAttachments.push(matched);
      }
    } else if (!forwardedProjectPaths.includes(ref)) {
      forwardedProjectPaths.push(ref);
    }
  }

  const now = Date.now();
  const userMessageId = crypto.randomUUID();
  // Match assistantMessageId to subagentRequestId so cosmocode-token-usage records into this subagent's own chat.tokenUsage.
  const assistantMessageId = subagentRequestId;
  const userMessage: Message = {
    id: userMessageId,
    role: "user",
    text: rawTask,
    sentAt: now,
    ...(forwardedAttachments.length > 0 ? { attachments: forwardedAttachments } : {}),
  };
  const assistantActivity: AgentEvent[] = [];
  const collectedSources: ToolSource[] = [];
  const filesCreated = new Set<string>();
  const filesModified = new Set<string>();
  const toolErrors: string[] = [];
  const messagesToParent: SubagentParentMessage[] = [...(existingChat?.subagent?.messagesToParent ?? [])];
  const collectedArtifacts: DocumentArtifact[] = [...(existingChat?.subagent?.artifacts ?? [])];
  let answer = "";
  let thinking = "";
  let liveContext = existingChat?.contextUsed ?? 0;
  let contextBreakdown: ContextBreakdown | undefined = existingChat?.contextBreakdown;
  let reasoningEvent: AgentEvent | undefined;
  let stepCount = 0;

  const buildAssistantMessage = (status: "waiting" | "running" | "completed" | "interrupted", finishedAt?: number): Message => ({
    id: assistantMessageId,
    role: "assistant",
    text: answer,
    model: targetModel,
    sentAt: finishedAt ?? now,
    run: {
      startedAt: now,
      updatedAt: Date.now(),
      finishedAt,
      status,
      demo: false,
      stage: answer ? "answer" : "thinking",
    },
    activity: assistantActivity.map((e) => ({ ...e })),
    ...(projectFolders(host.project).length > 0 ? { checkpointId: subagentRequestId } : {}),
    ...(collectedSources.length > 0 ? { sources: [...collectedSources] } : {}),
  });

  const syncChildChat = (subStatus: SubagentStatus, errorText?: string, finishedAt?: number) => {
    const runStatus =
      subStatus === "queued"
        ? "waiting"
        : subStatus === "running"
          ? "running"
          : subStatus === "completed"
            ? "completed"
            : "interrupted";
    const assistantMsg = buildAssistantMessage(runStatus, finishedAt);
    if (errorText) assistantMsg.error = errorText;

    host.setChats((current) => {
      const exists = current.some((c) => c.id === subagentChatId);
      if (!exists) {
        const newChat: Chat = {
          id: subagentChatId,
          title: rawName,
          projectId: host.project.id,
          parentChatId: host.parentChatId,
          model: targetDisplayName,
          localModel: targetModel,
          contextLimit,
          contextUsed: Math.min(contextLimit, liveContext),
          ...(contextBreakdown ? { contextBreakdown } : {}),
          messages: [userMessage, assistantMsg],
          subagent: {
            id: subagentChatId,
            name: rawName,
            task: rawTask,
            model: targetModel,
            modelDisplayName: targetDisplayName,
            effort,
            contextLimit,
            parentChatId: host.parentChatId,
            parentMessageId: host.parentMessageId,
            parentRequestId: host.parentRequestId,
            status: subStatus,
            summary: answer ? answer.slice(0, 400) : undefined,
            error: errorText,
            messagesToParent: [...messagesToParent],
            artifacts: [...collectedArtifacts],
            createdAt: now,
            finishedAt,
          },
        };
        return [...current, newChat];
      }
      return current.map((c) => {
        if (c.id !== subagentChatId) return c;
        const baseMessages = c.messages.some((m) => m.id === userMessageId)
          ? c.messages.map((m) => (m.id === assistantMessageId ? assistantMsg : m))
          : [...c.messages, userMessage, assistantMsg];
        return {
          ...c,
          title: rawName,
          model: targetDisplayName,
          localModel: targetModel,
          contextLimit,
          contextUsed: Math.min(contextLimit, liveContext),
          ...(contextBreakdown ? { contextBreakdown } : {}),
          messages: baseMessages,
          subagent: {
            ...(c.subagent ?? {
              id: subagentChatId,
              name: rawName,
              task: rawTask,
              model: targetModel,
              modelDisplayName: targetDisplayName,
              effort,
              contextLimit,
              parentChatId: host.parentChatId,
              parentMessageId: host.parentMessageId,
              parentRequestId: host.parentRequestId,
              createdAt: now,
            }),
            name: rawName,
            task: rawTask,
            model: targetModel,
            modelDisplayName: targetDisplayName,
            effort,
            contextLimit,
            status: subStatus,
            summary: answer ? answer.slice(0, 400) : c.subagent?.summary,
            error: errorText,
            messagesToParent: [...messagesToParent],
            artifacts: [...collectedArtifacts],
            finishedAt,
          },
        };
      });
    });

    onParentEventUpdate(
      {
        id: subagentChatId,
        chatId: subagentChatId,
        name: rawName,
        task: rawTask,
        model: targetModel,
        modelDisplayName: targetDisplayName,
        effort,
        contextLimit,
        status: subStatus,
        messagesToParent: [...messagesToParent],
        artifacts: [...collectedArtifacts],
        stepCount,
      },
      subStatus === "completed"
        ? "completed"
        : subStatus === "failed"
          ? "failed"
          : subStatus === "stopped"
            ? "interrupted"
            : "running",
    );
  };

  activeSubagentQueues.set(subagentChatId, queue);
  syncChildChat("queued");

  let releaseSlot: (() => void) | undefined;
  let toolsPrepared = false;
  let modelRegistered = false;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleSync = (status: SubagentStatus) => {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = undefined;
      syncChildChat(status);
    }, 250);
  };

  try {
    releaseSlot = await queue.acquire(targetModel.startsWith("api:") ? "api" : "local", isCanceled);
    if (isCanceled()) throw new Error(t("Генерация остановлена"));
    syncChildChat("running");

    const roots = projectFolders(host.project);
    await invoke("begin_model_task", { requestId: subagentRequestId, model: targetModel }).catch(() => {});
    modelRegistered = true;

    const prepared = await invoke<{ tools: unknown[] }>("prepare_agent_tools", {
      requestId: subagentRequestId,
      roots,
      mode: "auto",
      planning: false,
    });
    toolsPrepared = true;

    // Load project context, user memory, and initial project file listing so the subagent has full project awareness.
    let memorySection = "";
    const userMemoryEnabled = host.settings.userMemoryEnabled !== false;
    const projectMemoryEnabled = host.settings.projectMemoryEnabled !== false;
    const memoryTarget = resolveProjectMemoryTarget(host.project, roots[0]);
    if (userMemoryEnabled || (projectMemoryEnabled && memoryTarget.projectKey)) {
      try {
        const memState = await getPersistentMemory(memoryTarget.projectKey, memoryTarget.projectName);
        memorySection = buildPersistentMemoryPrompt({
          userMemoryEnabled,
          projectMemoryEnabled,
          hasProject: Boolean(memoryTarget.projectKey),
          projectName: memoryTarget.projectName,
          state: memState,
        });
      } catch {
        memorySection = "";
      }
    }
    let rootListingSection = "";
    if (roots[0]) {
      try {
        const entries = await invoke<ProjectEntry[]>("read_project_directory", {
          root: roots[0],
          relativePath: null,
        });
        if (entries.length > 0) {
          const listing = entries
            .slice(0, 60)
            .map((e) => (e.isDirectory ? `${e.relativePath}/` : e.relativePath))
            .join(", ");
          rootListingSection = `Top-level entries in ${roots[0]}: ${listing}`;
        } else {
          rootListingSection = `Project root directory ${roots[0]} is currently empty.`;
        }
      } catch {
        rootListingSection = "";
      }
    }

    let repoMapSection = "";
    let projectRulesSection = "";
    if (roots.length > 0) {
      try {
        const mapBudget = contextLimit <= 16000 ? 2200 : contextLimit > 64000 ? 7500 : 4200;
        const rulesBudget = contextLimit <= 16000 ? 1800 : contextLimit <= 32000 ? 3000 : contextLimit <= 64000 ? 5000 : 8000;
        const [mapped, rules] = await Promise.all([
          invoke<{ mapText: string }>("project_repo_map", {
            roots,
            query: rawTask,
            maxChars: mapBudget,
          }).catch(() => ({ mapText: "" })),
          invoke<string>("project_rules", {
            roots,
            query: rawTask,
            maxChars: rulesBudget,
          }).catch(() => ""),
        ]);
        if (mapped?.mapText?.trim()) {
          repoMapSection = `<repo_map>\n${mapped.mapText.trim()}\n</repo_map>`;
        }
        if (rules?.trim()) {
          projectRulesSection = `<project_rules>\n${rules.trim()}\n</project_rules>`;
        }
      } catch {
        repoMapSection = "";
        projectRulesSection = "";
      }
    }

    const priorHistory: InferenceMessage[] = existingChat
      ? existingChat.messages
          .filter((m) => !m.unloaded && m.text?.trim())
          .map((m) => ({ role: m.role, content: m.text }))
      : [];

    const systemPrompt = [
      `You are an isolated CosmoCode project subagent named "${rawName}" working inside project "${host.project.name}".`,
      roots.length > 0
        ? `Project root folder(s): ${roots.join(" ; ")}. ALWAYS pass absolute paths inside "${roots[0]}" (or exact paths accepted by the file tools) when reading, creating, or editing project files.`
        : "No project folder is configured on disk.",
      rootListingSection,
      repoMapSection,
      projectRulesSection,
      memorySection,
      "Focus strictly on the assigned task. You have full project tools (files, code search/edit, commands, documents DOCX/PPTX/XLSX/PDF, web search, skills, MCP).",
      "Always verify that files you create or edit actually succeeded before reporting completion. If a tool returns an error, inspect the error and fix the path/arguments.",
      "You cannot spawn nested subagents. Use message_parent to report progress, key findings, blockers, or your completed result to the parent coordinator.",
      "You may either provide a concise final report in your last response or deliver your result via message_parent and finish immediately.",
    ]
      .filter(Boolean)
      .join("\n\n");

    const attachmentContextParts: string[] = [];
    const forwardedImages: string[] = [];
    for (const att of forwardedAttachments) {
      if (att.type.startsWith("image/") && att.dataUrl) {
        const b64 = att.dataUrl.includes(",") ? att.dataUrl.split(",").pop()! : att.dataUrl;
        if (b64) forwardedImages.push(b64);
        attachmentContextParts.push(`[Attached image from parent chat: ${att.name}]`);
      } else if (att.extractedText) {
        attachmentContextParts.push(
          `[Attached file from parent chat: ${att.name}]\n${att.extractedText.slice(0, 24000)}`,
        );
      } else {
        attachmentContextParts.push(`[Attached file from parent chat: ${att.name}]`);
      }
    }
    if (forwardedProjectPaths.length > 0) {
      attachmentContextParts.push(
        `[Referenced project files to inspect: ${forwardedProjectPaths.join(", ")}]`,
      );
    }
    const taskPrompt = attachmentContextParts.length
      ? `${rawTask}\n\n${attachmentContextParts.join("\n\n")}`
      : rawTask;

    const messages: InferenceMessage[] = [
      { role: "system", content: systemPrompt },
      ...priorHistory,
      {
        role: "user",
        content: taskPrompt,
        ...(forwardedImages.length > 0 ? { images: forwardedImages } : {}),
      },
    ];

    // Measure isolated context composition so the subagent's Tokens dialog shows full context breakdown.
    try {
      const [sysCount, memCount, msgCount] = await Promise.all([
        countLocalText(targetModel, systemPrompt + "\n" + JSON.stringify(prepared.tools ?? [])),
        memorySection ? countLocalText(targetModel, memorySection) : Promise.resolve({ tokens: 0 }),
        countLocalText(
          targetModel,
          [...priorHistory.map((m) => m.content), taskPrompt].join("\n"),
        ),
      ]);
      const memTokens = Math.min(sysCount.tokens, memCount.tokens);
      contextBreakdown = {
        requestId: subagentRequestId,
        system: Math.max(0, sysCount.tokens - memTokens),
        memory: memTokens,
        messages: msgCount.tokens,
      };
      liveContext = Math.max(liveContext, sysCount.tokens + msgCount.tokens);
      syncChildChat("running");
    } catch {
      /* fallback estimate if tokenizer is unavailable */
      const sysEst = Math.ceil((systemPrompt.length + JSON.stringify(prepared.tools ?? []).length) / 4);
      const memEst = Math.ceil(memorySection.length / 4);
      const msgEst = Math.ceil(taskPrompt.length / 4);
      contextBreakdown = {
        requestId: subagentRequestId,
        system: Math.max(0, sysEst - memEst),
        memory: memEst,
        messages: msgEst,
      };
      liveContext = Math.max(liveContext, sysEst + msgEst);
      syncChildChat("running");
    }

    const finalUpdate = await executeLoop({
      requestId: subagentRequestId,
      model: targetModel,
      messages,
      contextLimit,
      outputLimit: outputBudget(contextLimit),
      effort,
      thinkingPreference,
      roots,
      query: rawTask,
      tools: prepared.tools ?? [],
      canceled: isCanceled,
      approve: (req) =>
        host.requestToolApproval(req, subagentRequestId, t("Субагент «{{name}}»", { name: rawName })),
      onActivity: (event) => {
        if (event.kind !== "reasoning") {
          stepCount = assistantActivity.filter((e) => e.kind !== "reasoning").length + 1;
        }
        if (event.artifact && !collectedArtifacts.some((a) => a.id === event.artifact!.id)) {
          collectedArtifacts.push(event.artifact);
        }
        if (event.sources?.length) {
          for (const src of event.sources) {
            if (src.url && !collectedSources.some((s) => s.url === src.url)) {
              collectedSources.push(src);
            }
          }
        }
        if (event.status === "completed" && event.actionState === "verified") {
          const isWriteTool =
            event.kind === "edit" ||
            [
              "write_file",
              "edit_file",
              "apply_patch",
              "create_directory",
              "delete_file",
              "move_file",
              "create_document",
              "create_spreadsheet",
            ].includes(event.toolName ?? "");
          if (isWriteTool) {
            host.onProjectFilesChanged?.();
            const targetPath = event.filePath || event.artifact?.name;
            if (targetPath) {
              if (event.toolName === "write_file" || event.toolName === "create_document" || event.toolName === "create_spreadsheet") {
                filesCreated.add(targetPath);
              } else {
                filesModified.add(targetPath);
              }
            }
          }
        } else if (event.status === "failed" && event.toolName) {
          const errLine = `${event.toolName}: ${(event.evidence?.reason ?? event.title).slice(0, 140)}`;
          if (!toolErrors.includes(errLine) && toolErrors.length < 10) {
            toolErrors.push(errLine);
          }
        }
        mergeAgentActivity(assistantActivity, event);
        scheduleSync("running");
      },
      onUpdate: (chunk) => {
        if (isCanceled()) return;
        const ts = Date.now();
        if (chunk.contextTokens) {
          liveContext = Math.max(liveContext, chunk.contextTokens);
        }
        if (chunk.resetContent) {
          answer = "";
          if (reasoningEvent) {
            reasoningEvent.status = "completed";
            reasoningEvent.finishedAt = ts;
            reasoningEvent = undefined;
          }
        }
        if (chunk.thinking) {
          thinking += chunk.thinking;
          if (!reasoningEvent) {
            reasoningEvent = {
              id: crypto.randomUUID(),
              kind: "reasoning",
              title: t("Рассуждение"),
              detail: "",
              startedAt: ts,
              status: "running",
            };
            assistantActivity.push(reasoningEvent);
          }
          reasoningEvent.detail = (reasoningEvent.detail ?? "") + chunk.thinking;
        }
        if (chunk.content) {
          answer += chunk.content;
        }
        if (chunk.done && reasoningEvent) {
          reasoningEvent.status = "completed";
          reasoningEvent.finishedAt = ts;
        }
        scheduleSync("running");
      },
      onMessageParent: (message, status) => {
        messagesToParent.push({
          id: crypto.randomUUID(),
          text: message,
          status: status ?? "info",
          sentAt: Date.now(),
        });
        syncChildChat("running");
      },
    });

    if (finalUpdate.content) answer = finalUpdate.content;
    if (!answer.trim() && messagesToParent.length > 0) {
      answer = messagesToParent[messagesToParent.length - 1]!.text;
    }
    if (finalUpdate.promptTokens || finalUpdate.outputTokens) {
      liveContext = Math.max(liveContext, finalUpdate.promptTokens + finalUpdate.outputTokens);
    }
    if (finalUpdate.thinking) thinking = finalUpdate.thinking;
    void thinking;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    const finishedAt = Date.now();
    syncChildChat("completed", undefined, finishedAt);
    const createdList = [...filesCreated];
    const modifiedList = [...filesModified].filter((p) => !filesCreated.has(p));
    return {
      subagentId: subagentChatId,
      chatId: subagentChatId,
      name: rawName,
      model: targetModel,
      modelDisplayName: targetDisplayName,
      effort,
      contextLimit,
      status: "completed",
      completed: true,
      filesCreated: createdList,
      filesModified: modifiedList,
      toolErrors,
      answer: answer.trim().slice(0, 1000),
      messagesToParent: messagesToParent.slice(-5).map((m) => ({
        ...m,
        text: m.text.slice(0, 400),
      })),
      artifacts: collectedArtifacts,
      note:
        createdList.length || modifiedList.length
          ? "Subagent has finished execution. Report the verified results and created/modified files to the user; do not say it is still running."
          : "Subagent has finished execution. Report the actual outcome above to the user; do not claim it is still running or that files were written if none are listed.",
    };
  } catch (err) {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    const stopped = isCanceled();
    const errorText = err instanceof Error ? err.message : String(err);
    const finalStatus: SubagentStatus = stopped ? "stopped" : "failed";
    const finishedAt = Date.now();
    if (reasoningEvent && reasoningEvent.status === "running") {
      reasoningEvent.status = "interrupted";
      reasoningEvent.finishedAt = finishedAt;
    }
    syncChildChat(finalStatus, stopped ? undefined : errorText, finishedAt);
    if (stopped && parentCanceled()) {
      throw err;
    }
    return {
      subagentId: subagentChatId,
      chatId: subagentChatId,
      name: rawName,
      model: targetModel,
      modelDisplayName: targetDisplayName,
      effort,
      contextLimit,
      status: finalStatus,
      completed: false,
      filesCreated: [...filesCreated],
      filesModified: [...filesModified].filter((p) => !filesCreated.has(p)),
      toolErrors: [...toolErrors, errorText.slice(0, 200)],
      answer: answer.trim().slice(0, 1000),
      messagesToParent: messagesToParent.slice(-5).map((m) => ({
        ...m,
        text: m.text.slice(0, 400),
      })),
      artifacts: collectedArtifacts,
      error: errorText,
      note: `Subagent did not complete (status=${finalStatus}). Report the actual error/status to the user.`,
    };
  } finally {
    activeSubagentQueues.delete(subagentChatId);
    queue.unregister(subagentChatId);
    host.resolveToolApproval(false, subagentRequestId);
    if (toolsPrepared) {
      void invoke("finish_agent_tools", { requestId: subagentRequestId }).catch(() => {});
    }
    if (modelRegistered) {
      void invoke("finish_model_task", { requestId: subagentRequestId }).catch(() => {});
    }
    releaseSlot?.();
  }
}
