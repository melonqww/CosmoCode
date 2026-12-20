import { Channel, invoke } from "@tauri-apps/api/core";
import type { StreamUpdate } from "./types";

// Only this bridge knows how native stream events are delivered.
export async function invokeStream(
  command: "local_chat" | "api_stream_chat",
  args: Record<string, unknown>,
  onUpdate: (update: StreamUpdate) => void,
): Promise<StreamUpdate> {
  const channel = new Channel<StreamUpdate>();
  let active = true;
  channel.onmessage = update => { if (active) onUpdate(update); };
  try {
    return await invoke<StreamUpdate>(command, { ...args, onEvent: channel });
  } finally {
    active = false;
  }
}
