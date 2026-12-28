import { t } from "../i18n";
export type ToolSource = {
  title: string;
  url: string;
  image?: string;
  license?: string;
  licenseUrl?: string;
  author?: string;
  attribution?: string;
};
export const ARCHIVE_RETENTION_MS = 20 * 24 * 60 * 60 * 1000;
export const CONTEXT_COMPACTION_THRESHOLD = 0.85;

export type DocumentArtifact = {
  model?: string;
  id: string;
  name: string;
  format: "pdf" | "docx" | "pptx" | "xlsx" | "csv" | "tsv";
  size: number;
  createdAt: number;
  requestId?: string;
  sourceId?: string;
};
export type ActionState =
  "proposed" | "approved" | "executing" | "verified" | "unverified" | "failed" | "denied" | "interrupted";
export type AgentEvent = {
  testEnvironment?:{id:string;revision?:string};
  agentBrowser?:{id:string};
  integration?: {
    kind: "skill" | "mcp";
    operation: "read" | "search" | "create" | "start" | "call" | "context";
    id?: string;
    name?: string;
    resource?: string;
    tool?: string;
    query?: string;
  };
  actionState?: ActionState;
  toolName?: string;
  evidence?: { status: string; reason: string };
  artifact?: DocumentArtifact;
  subagent?: {
    id: string;
    chatId: string;
    name: string;
    task: string;
    model: string;
    modelDisplayName: string;
    effort?: string;
    contextLimit: number;
    status: "queued" | "running" | "completed" | "failed" | "stopped";
    messagesToParent?: { id: string; text: string; status?: string; sentAt: number }[];
    artifacts?: DocumentArtifact[];
    generatedImages?: import("./imageGeneration/types").GeneratedImageRecord[];
    generatedVideo?: import("./video").VideoRecord[];
    videoGeneration?: import("./video").VideoState;
    generatedAudio?: import("./audio").AudioRecord[];
    audioGeneration?: import("./audio/types").AudioGenerationState;
    stepCount?: number;
  };
  id?: string;
  title: string;
  detail?: string;
  sources?: ToolSource[];
  kind: "reasoning" | "command" | "edit" | "compaction" | "tool" | "text";
  status?: "running" | "completed" | "failed" | "interrupted";
  startedAt?: number;
  finishedAt?: number;
  command?: string;
  output?: string;
  exitCode?: number;
  filePath?: string;
  added?: number;
  removed?: number;
};
export type AgentRun = {
  startedAt: number;
  elapsedMs?: number;
  activeElapsedMs?: number;
  activeClockAt?: number;
  activeClockRunning?: boolean;
  updatedAt?: number;
  finishedAt?: number;
  status: "running" | "waiting" | "compacting" | "completed" | "interrupted";
  interruptedReason?: "restart" | "user" | "memory" | "budget" | "error";
  demo: boolean;
  stage?: "thinking" | "answer";
};
/** elapsedMs contains finished segments; startedAt belongs to the current segment. */
export function runElapsed(run: AgentRun, now = Date.now()) {
  if(typeof run.activeElapsedMs==="number"&&Number.isFinite(run.activeElapsedMs))
    return Math.max(0,run.activeElapsedMs)+(isRunActive(run)&&run.activeClockRunning?Math.max(0,now-(run.activeClockAt??now)):0);
  return (
    Math.max(0, run.elapsedMs ?? 0) +
    Math.max(
      0,
      (run.finishedAt ?? (isRunActive(run) ? now : (run.updatedAt ?? run.startedAt))) - run.startedAt,
    )
  );
}
export function resumeRunTiming(previous: AgentRun | undefined, now = Date.now()) {
  return { startedAt: now, elapsedMs: previous ? runElapsed(recoverRun(previous, now), now) : 0 };
}
export type ArchiveRecord = { archived?: boolean; archivedAt?: number };

export function maintainArchive<T extends ArchiveRecord>(chats: T[], now = Date.now()): T[] {
  let changed = false;
  const result: T[] = [];
  for (const chat of chats) {
    if (!chat.archived) {
      result.push(chat);
      continue;
    }
    if (!Number.isFinite(chat.archivedAt)) {
      result.push({ ...chat, archivedAt: now });
      changed = true;
    } else if (now >= chat.archivedAt! + ARCHIVE_RETENTION_MS) {
      changed = true;
    } else result.push(chat);
  }
  return changed ? result : chats;
}
export function archiveRecord<T extends ArchiveRecord>(chat: T, now = Date.now()): T {
  return { ...chat, archived: true, archivedAt: chat.archived ? (chat.archivedAt ?? now) : now };
}
export function restoreRecord<T extends ArchiveRecord>(chat: T): T {
  return { ...chat, archived: false, archivedAt: undefined };
}
export function archiveDaysLeft(chat: ArchiveRecord, now = Date.now()) {
  return Math.max(0, Math.ceil(((chat.archivedAt ?? now) + ARCHIVE_RETENTION_MS - now) / 86400000));
}
export function isRunActive(run?: AgentRun) {
  return run?.status === "running" || run?.status === "compacting" || run?.status === "waiting";
}
export function formatDuration(milliseconds: number) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return seconds < 60
    ? `${seconds} ${t("с")}`
    : `${Math.floor(seconds / 60)} ${t("мин")}${seconds % 60 ? ` ${seconds % 60} ${t("с")}` : ""}`;
}
export function recoverRun(run: AgentRun, now = Date.now()): AgentRun {
  return isRunActive(run)
    ? { ...run, status: "interrupted", interruptedReason: "restart", finishedAt: run.updatedAt ?? now }
    : run;
}
