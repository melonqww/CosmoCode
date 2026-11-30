import { isRunActive, type AgentRun } from "./chatLifecycle";
type SidebarChat = {
  userQuestions?: { status: string }[];
  archived?: boolean;
  hasUnreadCompletion?: boolean;
  folderId?: string | null;
  messages: { supersededBy?: string; run?: AgentRun }[];
};
export type SidebarActivity = "running" | "waiting" | "completed" | null;
export function chatSidebarActivity(chat: SidebarChat): SidebarActivity {
  if (chat.archived) return null;
  if (
    chat.messages.some(
      (message) =>
        !message.supersededBy &&
        !message.run?.demo &&
        isRunActive(message.run) &&
        message.run?.status !== "waiting",
    )
  )
    return "running";
  if (chat.userQuestions?.some((q) => q.status === "pending")) return "waiting";
  return chat.hasUnreadCompletion ? "completed" : null;
}
export function aggregateSidebarActivity(chats: SidebarChat[]): SidebarActivity {
  let completed = false,
    waiting = false;
  for (const chat of chats) {
    const state = chatSidebarActivity(chat);
    if (state === "running") return state;
    if (state === "waiting") waiting = true;
    if (state === "completed") completed = true;
  }
  return waiting ? "waiting" : completed ? "completed" : null;
}
export function chatInFolder(
  chat: SidebarChat,
  id: string,
  folders: { id: string; parentId: string | null }[],
) {
  const seen = new Set<string>();
  let current = chat.folderId;
  while (current && !seen.has(current)) {
    if (current === id) return true;
    seen.add(current);
    current = folders.find((folder) => folder.id === current)?.parentId;
  }
  return false;
}
