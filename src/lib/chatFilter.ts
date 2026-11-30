export type ChatFilter = "all" | "projects" | "standalone" | "pinned" | `project:${string}`;
export function matchesChatFilter(chat: { projectId: string | null; pinned?: boolean }, filter: ChatFilter) {
  if (filter === "projects") return chat.projectId !== null;
  if (filter === "standalone") return chat.projectId === null;
  if (filter === "pinned") return !!chat.pinned;
  if (filter.startsWith("project:")) return chat.projectId === filter.slice(8);
  return true;
}
