export type RailSourceMessage = {
  id?: string;
  role: string;
  text: string;
  preview?: string;
  sentAt?: number;
  attachments?: unknown[];
  error?: string;
  checkpointId?: string;
  activity?: Array<{ kind?: string }>;
};

export type RailTurn = {
  id: string;
  messageIndex: number;
  text: string;
  sentAt?: number;
  hasAttachments?: boolean;
  hasEdits?: boolean;
  hasError?: boolean;
};

export type RailDotItem = {
  kind: "dot";
  key: string;
  turn: RailTurn;
};

export type RailOvalItem = {
  kind: "oval";
  key: string;
  title: string;
  turns: RailTurn[];
  startAt?: number;
  endAt?: number;
};

export type RailItem = RailDotItem | RailOvalItem;

const MIN_TURNS_FOR_RAIL = 2;
const UNGROUPED_DOT_LIMIT = 14;
const RECENT_DOT_COUNT = 5;
const OVAL_GROUP_SIZE = 10;

function normalizeTurnText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function cleanGroupTitle(raw: string): string {
  const stripped = raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_#>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped.length <= 44) return stripped;
  const slice = stripped.slice(0, 44);
  const space = slice.lastIndexOf(" ");
  return `${(space >= 20 ? slice.slice(0, space) : slice).trim()}…`;
}

function deriveGroupTitle(turns: RailTurn[]): string {
  const candidate = turns.find((turn) => turn.text.length >= 12) ?? turns[0];
  return candidate?.text ? cleanGroupTitle(candidate.text) : "";
}

export function extractRailTurns(messages: RailSourceMessage[], visibleIndices: Set<number>): RailTurn[] {
  const turns: RailTurn[] = [];
  let current: RailTurn | null = null;
  messages.forEach((message, index) => {
    if (!visibleIndices.has(index)) return;
    if (message.role === "user") {
      const text = normalizeTurnText(message.text || message.preview || "");
      current = {
        id: message.id ?? `legacy:${index}`,
        messageIndex: index,
        text,
        sentAt:
          typeof message.sentAt === "number" && Number.isFinite(message.sentAt) ? message.sentAt : undefined,
        hasAttachments: !!message.attachments?.length,
        hasEdits: false,
        hasError: !!message.error,
      };
      turns.push(current);
    } else if (current) {
      if (message.attachments?.length) current.hasAttachments = true;
      if (message.error) current.hasError = true;
      if (message.checkpointId || message.activity?.some((event) => event.kind === "edit")) {
        current.hasEdits = true;
      }
    }
  });
  return turns;
}

export function buildMessageRailItems(turns: RailTurn[]): RailItem[] {
  if (turns.length < MIN_TURNS_FOR_RAIL) return [];
  if (turns.length <= UNGROUPED_DOT_LIMIT) {
    return turns.map((turn) => ({ kind: "dot", key: `dot:${turn.id}`, turn }));
  }

  const splitIndex = Math.floor((turns.length - RECENT_DOT_COUNT) / OVAL_GROUP_SIZE) * OVAL_GROUP_SIZE;
  const earlier = turns.slice(0, splitIndex);
  const recent = turns.slice(splitIndex);

  const ovalCount = earlier.length / OVAL_GROUP_SIZE;

  const items: RailItem[] = [];
  let cursor = 0;
  for (let i = 0; i < ovalCount; i += 1) {
    const size = OVAL_GROUP_SIZE;
    const group = earlier.slice(cursor, cursor + size);
    cursor += size;
    if (group.length === 0) continue;
    const timestamps = group
      .map((turn) => turn.sentAt)
      .filter((value): value is number => value !== undefined);
    items.push({
      kind: "oval",
      key: `oval:${group[0].id}:${group[group.length - 1].id}`,
      title: deriveGroupTitle(group),
      turns: group,
      startAt: timestamps.length ? Math.min(...timestamps) : undefined,
      endAt: timestamps.length ? Math.max(...timestamps) : undefined,
    });
  }

  for (const turn of recent) {
    items.push({ kind: "dot", key: `dot:${turn.id}`, turn });
  }
  return items;
}

export function formatRailTime(timestamp: number | undefined, loc: string): string {
  if (timestamp === undefined || !Number.isFinite(timestamp)) return "";
  return new Date(timestamp).toLocaleTimeString(loc, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatRailRange(
  startAt: number | undefined,
  endAt: number | undefined,
  countText: string,
  loc: string,
): string {
  if (startAt === undefined || endAt === undefined) return countText;
  const startDate = new Date(startAt);
  const endDate = new Date(endAt);
  const sameDay =
    startDate.getFullYear() === endDate.getFullYear() &&
    startDate.getMonth() === endDate.getMonth() &&
    startDate.getDate() === endDate.getDate();
  const startDay = startDate.toLocaleDateString(loc, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const endDay = endDate.toLocaleDateString(loc, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  const startTime = formatRailTime(startAt, loc);
  const endTime = formatRailTime(endAt, loc);
  if (!sameDay) return `${startDay}, ${startTime} – ${endDay}, ${endTime} · ${countText}`;
  const timePart = startTime === endTime ? startTime : `${startTime} – ${endTime}`;
  return `${startDay}, ${timePart} · ${countText}`;
}
