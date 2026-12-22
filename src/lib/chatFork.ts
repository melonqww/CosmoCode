import { t } from "../i18n";
import { isRunActive, recoverRun, type AgentRun } from "./chatLifecycle";

export const MAX_FORKS_PER_CHAT = 5;

export type ForkMetadata = {
  chatId: string;
  messageId?: string;
  messageIndex: number;
  forkedAt: number;
};

export type ForkableMessage = {
  id?: string;
  role: "user" | "assistant";
  text: string;
  unloaded?: boolean;
  run?: AgentRun;
  revisesMessageId?: string;
  supersededBy?: string;
};

export type ForkableChat<M extends ForkableMessage = ForkableMessage> = {
  id: string;
  title: string;
  projectId: string | null;
  folderId?: string | null;
  messages: M[];
  contextLimit?: number;
  archived?: boolean;
  forkRootId?: string;
  forkedFrom?: ForkMetadata;
};

export function getForkRootId<M extends ForkableMessage, C extends ForkableChat<M>>(chat: C): string {
  return chat.forkRootId ?? chat.id;
}

export function getForkFamily<M extends ForkableMessage, C extends ForkableChat<M>>(
  chats: C[],
  activeChat: C | null,
): { root: C; forks: C[]; tabs: C[] } | null {
  if (!activeChat) return null;
  const rootId = getForkRootId(activeChat);
  const root = chats.find((c) => c.id === rootId && !c.archived) ?? activeChat;
  const forks = chats
    .filter((c) => !c.archived && c.forkRootId === root.id && c.id !== root.id)
    .sort((a, b) => (a.forkedFrom?.forkedAt ?? 0) - (b.forkedFrom?.forkedAt ?? 0));
  return { root, forks, tabs: [root, ...forks] };
}

/**
 * Headless chat branching (fork) logic: clones visible messages up to `upToIndex`
 * into a standalone new chat with fresh message IDs and recovered/inactive runs.
 */
export function createForkedChat<M extends ForkableMessage, C extends ForkableChat<M>>(
  source: C,
  upToIndex: number,
  visibleIndices: Set<number>,
  options?: { title?: string; newId?: string; now?: number; forkRootId?: string },
): C {
  if (!Number.isInteger(upToIndex) || upToIndex < 0 || upToIndex >= source.messages.length) {
    throw new Error("Invalid fork message index");
  }

  const now = options?.now ?? Date.now();
  const newId = options?.newId ?? crypto.randomUUID();
  const sliced: M[] = [];

  for (let i = 0; i <= upToIndex; i += 1) {
    if (!visibleIndices.has(i)) continue;
    const original = source.messages[i];
    if (original.unloaded) {
      throw new Error("Cannot fork while target history range is unloaded");
    }
    const nextRun = original.run && isRunActive(original.run) ? recoverRun(original.run, now) : original.run;
    const { revisesMessageId: _rev, supersededBy: _sup, ...rest } = original;
    const cloned = JSON.parse(JSON.stringify(rest)) as Omit<M, "revisesMessageId" | "supersededBy">;
    sliced.push({
      ...cloned,
      id: `${newId}-m-${sliced.length + 1}`,
      ...(nextRun ? { run: { ...nextRun } } : {}),
    } as M);
  }

  if (sliced.length === 0) {
    throw new Error("No visible messages to fork");
  }

  const baseTitle = source.title.trim() || t("Чат");
  const title = options?.title ?? t("{{title}} (ветка)", { title: baseTitle });

  return {
    id: newId,
    title,
    projectId: source.projectId,
    ...(source.folderId !== undefined ? { folderId: source.folderId } : {}),
    ...(source.contextLimit !== undefined ? { contextLimit: source.contextLimit } : {}),
    messages: sliced,
    forkRootId: options?.forkRootId ?? getForkRootId(source),
    forkedFrom: {
      chatId: source.id,
      messageId: source.messages[upToIndex]?.id,
      messageIndex: upToIndex,
      forkedAt: now,
    },
  } as C;
}
