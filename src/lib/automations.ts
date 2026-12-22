import { readPreference, writePreference } from "./workspaceStorage";

export const AUTOMATIONS_STORAGE_KEY = "cosmocode.automations.v1";
export const AUTOMATIONS_CHANGED_EVENT = "cosmocode-automations-changed";

export type AutomationSchedule =
  | { kind: "daily"; time: string } // HH:MM (24h local time)
  | { kind: "weekly"; days: number[]; time: string } // 1=Mon..7=Sun
  | { kind: "interval"; everyMinutes: number }
  | { kind: "once"; runAt: string }; // ISO datetime or YYYY-MM-DDTHH:MM

export type AutomationRunRecord = {
  id: string;
  startedAt: string;
  status: "started" | "error";
  chatId?: string;
  error?: string;
};

export type AutomationChatMode = "new_each_run" | "reuse_new" | "existing";

export type AutomationMissedRun = {
  id: string;
  scheduledAt: string;
  detectedAt: string;
};

export const MISSED_AUTOMATION_GRACE_MS = 15 * 60_000;

export type Automation = {
  id: string;
  name: string;
  description?: string;
  prompt: string;
  enabled: boolean;
  goalMode?: boolean;
  notifyOnStart?: boolean;
  projectId: string | null;
  chatMode?: AutomationChatMode;
  targetChatId?: string | null;
  schedule: AutomationSchedule;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError?: string | null;
  missedRuns?: AutomationMissedRun[];
  history: AutomationRunRecord[];
};

const AUTOMATION_COMMAND_RE = /^\/automation(?:\s+([\s\S]*))?$/i;

export function parseAutomationCommand(text: string): { isAutomation: boolean; body: string } {
  const match = text.trim().match(AUTOMATION_COMMAND_RE);
  if (!match) return { isAutomation: false, body: text };
  return { isAutomation: true, body: (match[1] ?? "").trim() };
}

export const AUTOMATION_MODE_SYSTEM_INSTRUCTION = [
  "## Automation Creation Mode (/automation)",
  "The user wants to design and create a scheduled automation in CosmoCode.",
  "- Understand what task should run, when it should run (daily at HH:MM, weekly on specific weekdays 1..7 at HH:MM, every N minutes, or once at a specific date/time), and whether it should run in autonomous `/goal` marathon mode (recommended for multi-step coding, research, or overnight jobs).",
  "- If the user already gave enough details (task + schedule), create the automation immediately by calling `create_automation`.",
  "- If either the task or the schedule is missing or ambiguous, ask 1-2 short, clear clarifying questions first, and call `create_automation` once confirmed.",
  "- Keep the saved automation `prompt` self-contained and actionable so it runs cleanly without extra context when triggered later.",
  "- After `create_automation` succeeds, confirm the automation name, schedule, next run time, and whether `/goal` mode is enabled.",
].join("\n");

export const createAutomationTool = {
  type: "function" as const,
  function: {
    name: "create_automation",
    description:
      "Create and save a scheduled CosmoCode automation that will run automatically on the user's computer according to the configured schedule.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Short human-readable title for the automation (2-6 words).",
        },
        prompt: {
          type: "string",
          description: "Self-contained instruction prompt that CosmoCode will execute on each scheduled run.",
        },
        scheduleKind: {
          type: "string",
          enum: ["daily", "weekly", "interval", "once"],
          description: "Schedule type: daily, weekly, interval (every N minutes), or once.",
        },
        time: {
          type: "string",
          description: "Local 24-hour time in HH:MM format (for 'daily' and 'weekly', e.g. '09:00' or '02:00').",
        },
        days: {
          type: "array",
          items: { type: "integer", minimum: 1, maximum: 7 },
          description: "Weekdays for 'weekly' schedule: 1=Monday, 2=Tuesday, ..., 7=Sunday.",
        },
        everyMinutes: {
          type: "integer",
          minimum: 5,
          maximum: 10080,
          description: "Interval in minutes for 'interval' schedule (e.g. 60 for every hour, 360 for every 6 hours).",
        },
        runAt: {
          type: "string",
          description: "ISO local date-time string for 'once' schedule (e.g. '2026-12-05T02:00').",
        },
        goalMode: {
          type: "boolean",
          description: "Set true to run as an autonomous `/goal` marathon with Windows keep-awake and llama-server auto-recovery.",
        },
        enabled: {
          type: "boolean",
          description: "Whether the automation starts enabled (default true).",
        },
      },
      required: ["name", "prompt", "scheduleKind"],
      additionalProperties: false,
    },
  },
};

function parseTimeHm(raw: string | undefined): { hours: number; minutes: number } {
  const match = String(raw ?? "09:00").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return { hours: 9, minutes: 0 };
  const hours = Math.min(23, Math.max(0, Number(match[1])));
  const minutes = Math.min(59, Math.max(0, Number(match[2])));
  return { hours, minutes };
}

export function formatTimeHm(hours: number, minutes: number): string {
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function computeNextRunAt(schedule: AutomationSchedule, now = new Date()): string | null {
  if (schedule.kind === "interval") {
    const mins = Math.max(5, Math.min(10080, Math.round(schedule.everyMinutes || 60)));
    return new Date(now.getTime() + mins * 60_000).toISOString();
  }
  if (schedule.kind === "once") {
    const target = new Date(schedule.runAt);
    if (Number.isNaN(target.getTime())) return null;
    return target.getTime() > now.getTime() ? target.toISOString() : null;
  }
  const { hours, minutes } = parseTimeHm(schedule.time);
  if (schedule.kind === "daily") {
    const candidate = new Date(now);
    candidate.setSeconds(0, 0);
    candidate.setHours(hours, minutes, 0, 0);
    if (candidate.getTime() <= now.getTime()) {
      candidate.setDate(candidate.getDate() + 1);
    }
    return candidate.toISOString();
  }
  if (schedule.kind === "weekly") {
    const days = [...new Set((schedule.days ?? []).filter((d) => d >= 1 && d <= 7))].sort((a, b) => a - b);
    const activeDays = days.length ? days : [1];
    for (let offset = 0; offset <= 7; offset++) {
      const candidate = new Date(now);
      candidate.setSeconds(0, 0);
      candidate.setDate(candidate.getDate() + offset);
      candidate.setHours(hours, minutes, 0, 0);
      const isoDay = candidate.getDay() === 0 ? 7 : candidate.getDay();
      if (activeDays.includes(isoDay) && candidate.getTime() > now.getTime()) {
        return candidate.toISOString();
      }
    }
  }
  return null;
}

export function notifyAutomationsChanged() {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(AUTOMATIONS_CHANGED_EVENT));
  }
}

export function loadAutomations(): Automation[] {
  const saved = readPreference<Automation[]>(AUTOMATIONS_STORAGE_KEY, []);
  return Array.isArray(saved) ? saved : [];
}

export function saveAutomations(items: Automation[]): void {
  void writePreference(AUTOMATIONS_STORAGE_KEY, items);
  notifyAutomationsChanged();
}

export function createAutomationRecord(input: {
  name: string;
  description?: string;
  prompt: string;
  schedule: AutomationSchedule;
  goalMode?: boolean;
  notifyOnStart?: boolean;
  enabled?: boolean;
  projectId?: string | null;
  chatMode?: AutomationChatMode;
  targetChatId?: string | null;
}): Automation {
  const now = new Date();
  const enabled = input.enabled !== false;
  const rawPrompt = input.prompt.trim();
  const normalizedPrompt =
    input.goalMode && !/^\/goal\b/i.test(rawPrompt) ? `/goal ${rawPrompt}` : rawPrompt;
  return {
    id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `auto-${Date.now()}`,
    name: input.name.trim().slice(0, 120),
    description: (input.description ?? "").trim().slice(0, 300),
    prompt: normalizedPrompt,
    enabled,
    goalMode: /^\/goal\b/i.test(normalizedPrompt),
    notifyOnStart: input.notifyOnStart !== false,
    projectId: input.projectId ?? null,
    chatMode: input.chatMode ?? (input.targetChatId ? "existing" : "new_each_run"),
    targetChatId: input.targetChatId ?? null,
    schedule: input.schedule,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    lastRunAt: null,
    nextRunAt: enabled ? computeNextRunAt(input.schedule, now) : null,
    lastError: null,
    history: [],
  };
}

export function addAutomation(input: Parameters<typeof createAutomationRecord>[0]): Automation {
  const record = createAutomationRecord(input);
  const next = [record, ...loadAutomations()];
  saveAutomations(next);
  return record;
}

export function updateAutomation(id: string, patch: Partial<Omit<Automation, "id" | "createdAt">>): Automation[] {
  const now = new Date();
  const next = loadAutomations().map((item) => {
    if (item.id !== id) return item;
    const merged: Automation = {
      ...item,
      ...patch,
      updatedAt: now.toISOString(),
    };
    if (patch.schedule !== undefined || patch.enabled !== undefined) {
      merged.nextRunAt = merged.enabled ? computeNextRunAt(merged.schedule, now) : null;
    }
    return merged;
  });
  saveAutomations(next);
  return next;
}

export function deleteAutomation(id: string): Automation[] {
  const next = loadAutomations().filter((item) => item.id !== id);
  saveAutomations(next);
  return next;
}

export function markAutomationTriggered(id: string, chatId: string, now = new Date()): Automation[] {
  const next = loadAutomations().map((item) => {
    if (item.id !== id) return item;
    const isOnce = item.schedule.kind === "once";
    const stillEnabled = isOnce ? false : item.enabled;
    const runRecord: AutomationRunRecord = {
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `run-${Date.now()}`,
      startedAt: now.toISOString(),
      status: "started",
      chatId,
    };
    return {
      ...item,
      enabled: stillEnabled,
      targetChatId:
        item.chatMode === "reuse_new" ? chatId : item.targetChatId ?? null,
      lastRunAt: now.toISOString(),
      nextRunAt: stillEnabled ? computeNextRunAt(item.schedule, now) : null,
      lastError: null,
      missedRuns: [],
      updatedAt: now.toISOString(),
      history: [runRecord, ...(item.history ?? [])].slice(0, 10),
    };
  });
  saveAutomations(next);
  return next;
}

export function markAutomationError(id: string, errorMessage: string, now = new Date()): Automation[] {
  const next = loadAutomations().map((item) => {
    if (item.id !== id) return item;
    const isOnce = item.schedule.kind === "once";
    const stillEnabled = isOnce ? false : item.enabled;
    const runRecord: AutomationRunRecord = {
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `run-${Date.now()}`,
      startedAt: now.toISOString(),
      status: "error",
      error: errorMessage,
    };
    return {
      ...item,
      enabled: stillEnabled,
      lastRunAt: now.toISOString(),
      nextRunAt: stillEnabled ? computeNextRunAt(item.schedule, now) : null,
      lastError: errorMessage,
      updatedAt: now.toISOString(),
      history: [runRecord, ...(item.history ?? [])].slice(0, 10),
    };
  });
  saveAutomations(next);
  return next;
}

export function clearAutomationError(id: string): Automation[] {
  return updateAutomation(id, { lastError: null });
}

/**
 * Detect automations whose scheduled run was missed beyond the grace window (e.g. while the app
 * was closed or the PC slept). Advances nextRunAt to the next future slot without auto-running
 * stale jobs, recording the missed timestamp so the user can decide whether to run or dismiss it.
 */
export function collectMissedAutomations(
  items: Automation[],
  now = new Date(),
  graceMs = MISSED_AUTOMATION_GRACE_MS,
): {
  updated: Automation[];
  newlyMissed: { automationId: string; name: string; scheduledAt: string }[];
} {
  const nowMs = now.getTime();
  const newlyMissed: { automationId: string; name: string; scheduledAt: string }[] = [];
  let changed = false;
  const updated = items.map((item) => {
    if (!item.enabled || !item.nextRunAt) return item;
    const dueMs = new Date(item.nextRunAt).getTime();
    if (Number.isNaN(dueMs) || nowMs - dueMs <= graceMs) return item;
    const scheduledAt = item.nextRunAt;
    const existing = item.missedRuns ?? [];
    if (existing.some((m) => m.scheduledAt === scheduledAt)) {
      const nextSlot = item.schedule.kind === "once" ? null : computeNextRunAt(item.schedule, now);
      if (nextSlot !== item.nextRunAt) {
        changed = true;
        return {
          ...item,
          enabled: item.schedule.kind === "once" ? false : item.enabled,
          nextRunAt: nextSlot,
          updatedAt: now.toISOString(),
        };
      }
      return item;
    }
    changed = true;
    newlyMissed.push({ automationId: item.id, name: item.name, scheduledAt });
    const missedEntry: AutomationMissedRun = {
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `missed-${nowMs}`,
      scheduledAt,
      detectedAt: now.toISOString(),
    };
    const isOnce = item.schedule.kind === "once";
    return {
      ...item,
      enabled: isOnce ? false : item.enabled,
      nextRunAt: isOnce ? null : computeNextRunAt(item.schedule, now),
      missedRuns: [missedEntry, ...existing].slice(0, 5),
      updatedAt: now.toISOString(),
    };
  });
  return { updated: changed ? updated : items, newlyMissed };
}

export function recordMissedAutomations(now = new Date()): {
  items: Automation[];
  newlyMissed: { automationId: string; name: string; scheduledAt: string }[];
} {
  const current = loadAutomations();
  const { updated, newlyMissed } = collectMissedAutomations(current, now);
  if (updated !== current) saveAutomations(updated);
  return { items: updated, newlyMissed };
}

export function dismissMissedAutomation(id: string, missedId?: string): Automation[] {
  const next = loadAutomations().map((item) => {
    if (item.id !== id) return item;
    const remaining = missedId
      ? (item.missedRuns ?? []).filter((m) => m.id !== missedId)
      : [];
    return { ...item, missedRuns: remaining, updatedAt: new Date().toISOString() };
  });
  saveAutomations(next);
  return next;
}

export function buildScheduleFromToolArgs(args: Record<string, unknown>): AutomationSchedule {
  const kind = String(args.scheduleKind ?? "daily").trim();
  if (kind === "interval") {
    const mins = Math.max(5, Math.min(10080, Number(args.everyMinutes) || 60));
    return { kind: "interval", everyMinutes: mins };
  }
  if (kind === "once") {
    const runAt = String(args.runAt ?? "").trim();
    if (!runAt || Number.isNaN(new Date(runAt).getTime())) {
      throw new Error("Invalid 'runAt' date-time for 'once' schedule. Provide an ISO datetime like '2026-12-05T02:00'.");
    }
    return { kind: "once", runAt: new Date(runAt).toISOString() };
  }
  const { hours, minutes } = parseTimeHm(typeof args.time === "string" ? args.time : "09:00");
  const time = formatTimeHm(hours, minutes);
  if (kind === "weekly") {
    const rawDays = Array.isArray(args.days)
      ? args.days.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7)
      : [1];
    return { kind: "weekly", days: rawDays.length ? [...new Set(rawDays)].sort((a, b) => a - b) : [1], time };
  }
  return { kind: "daily", time };
}
