import type { Dispatch, SetStateAction } from "react";
import { t } from "../../i18n";
import type { Chat } from "../../types/workspace";

/** A selected parent never falls back to sibling chats, even when its list is empty. */
export function scopedSubagents(chats: Chat[], projectId: string | null, parentChatId: string | null): Chat[] {
  return chats.filter(c => c.subagent && c.projectId === projectId
    && (parentChatId !== null ? c.parentChatId === parentChatId : projectId !== null))
    .sort((a,b) => (b.subagent?.createdAt ?? 0) - (a.subagent?.createdAt ?? 0));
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
                      ? { ...e, title: t("Субагент создан: {{name}}", { name: clean }), subagent: { ...e.subagent, name: clean } }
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

