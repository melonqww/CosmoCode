import type { Chat } from "../types/workspace";

// A chat's explicit choice wins, then its last actual generation. Global defaults
// belong to new chats and must never silently switch an existing conversation.
export function chatModel(chat: Chat | null | undefined, fallback?: string): string {
  return chat?.localModel || [...(chat?.messages ?? [])].reverse().find((message) => message.role === "assistant" && message.model)?.model || fallback || "qwen3.5:4b";
}
