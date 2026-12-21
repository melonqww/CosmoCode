import { invoke } from "@tauri-apps/api/core";
import { imagePayload } from "../imagePayload";
import { invokeStream } from "./nativeStream";
import { inferenceEffort, type InferenceTransport } from "./transport";

export const localTransport: InferenceTransport = {
  stream(request, onUpdate) {
    return invokeStream("local_chat", {
      request: {
        requestId: request.requestId,
        model: request.model,
        messages: request.messages.map(message => message.images?.length
          ? { ...message, images: message.images.map(image => imagePayload(image).base64) }
          : message),
        contextLimit: request.contextLimit,
        outputLimit: request.outputLimit,
        purpose: request.purpose,
        tools: request.tools,
        ...(request.thinking ? { thinking: request.thinking.enabled ? request.thinking.level ?? true : false } : {}),
        ...(request.priority ? { priority: request.priority } : {}),
        ...(request.source ? { source: request.source } : {}),
        effort: inferenceEffort(request.effort),
      },
    }, onUpdate);
  },
  stop: requestId => invoke<void>("cancel_local_chat", { requestId }),
};
