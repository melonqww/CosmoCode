import { imagePayload } from "../imagePayload";
import type { InferenceMessage } from "./types";
import { normalizeSystemMessages } from "./messages";
import {videoPayload} from "../videoInput";
import {audioPayload} from "../audio/attachments";

export function toOpenAiMessages(messages: InferenceMessage[], preserveReasoning = false): unknown[] {
  const out: unknown[] = [];
  let pendingCallIds: Array<{ id: string; name: string }> = [];
  let syntheticCounter = 0;

  for (const m of normalizeSystemMessages(messages)) {
    if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      pendingCallIds = m.tool_calls.map((call, idx) => {
        const id = (call as { id?: string }).id || `call_${syntheticCounter++}_${idx}`;
        return { id, name: call.function.name };
      });
      out.push({
        role: "assistant",
        content: m.content || null,
        ...(preserveReasoning && m.thinking ? { reasoning_content: m.thinking } : {}),
        tool_calls: m.tool_calls.map((call, idx) => ({
          id: pendingCallIds[idx].id,
          type: "function",
          ...(call.extra_content !== undefined ? { extra_content: call.extra_content } : {}),
          function: {
            name: call.function.name,
            arguments:
              typeof call.function.arguments === "string"
                ? call.function.arguments
                : JSON.stringify(call.function.arguments ?? {}),
          },
        })),
      });
      continue;
    }

    if (m.role === "tool") {
      const matchIdx = m.tool_name
        ? pendingCallIds.findIndex((p) => p.name === m.tool_name)
        : 0;
      const matched =
        matchIdx >= 0
          ? pendingCallIds.splice(matchIdx, 1)[0]
          : pendingCallIds.shift();
      out.push({
        role: "tool",
        tool_call_id: matched?.id ?? `call_${syntheticCounter++}`,
        content: m.content,
      });
      continue;
    }

    if (m.images?.length || m.audios?.length || m.videos?.length) {
      const parts: unknown[] = [];
      if (m.content) parts.push({ type: "text", text: m.content });
      for (const img of m.images??[]) {
        const url = imagePayload(img).dataUrl;
        parts.push({ type: "image_url", image_url: { url } });
      }
      for(const video of m.videos??[])parts.push({type:"video_url",video_url:{url:videoPayload(video.dataUrl)}});
      for(const audio of m.audios??[])parts.push({type:"input_audio",input_audio:audioPayload(audio.dataUrl)});
      out.push({ role: m.role, content: parts });
      continue;
    }

    out.push({ role: m.role, content: m.content,
      ...(preserveReasoning && m.role === "assistant" && m.thinking ? { reasoning_content: m.thinking } : {}),
    });
  }
  return out;
}

