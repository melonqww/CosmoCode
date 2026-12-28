import { invoke } from "@tauri-apps/api/core";
import { toOpenAiMessages } from "./apiMessages";
import type { ApiTarget } from "./apiProvider";
import { invokeStream } from "./nativeStream";
import { inferenceEffort, type InferenceTransport } from "./transport";

export function apiTransport(target: ApiTarget | null): InferenceTransport {
  return {
    stream(request, onUpdate) {
      if (!target?.modelId) return Promise.reject(new Error("API target is not configured"));
      let preserveReasoning = false;
      try { preserveReasoning = new URL(target.baseUrl).hostname === "api.deepseek.com"; }
      catch { /* Native validation reports malformed endpoints. */ }
      const override = target.override;
      const allowThinking = override?.supportsThinking !== false;
      const overrideMaxOut = override?.maxOutputTokens && override.maxOutputTokens > 0 ? override.maxOutputTokens : undefined;
      const maxTokens = request.purpose === "chat"
        ? overrideMaxOut
        : request.outputLimit > 0 ? Math.min(request.outputLimit, overrideMaxOut ?? request.outputLimit) : overrideMaxOut;
      return invokeStream("api_stream_chat", {
        requestId: request.requestId,
        baseUrl: target.baseUrl,
        providerId: target.providerId,
        model: target.modelId,
        messages: toOpenAiMessages(request.messages, preserveReasoning),
        approvedVideo:request.messages.some(m=>m.videos?.length),
        tools: override?.supportsTools !== false && request.tools.length > 0 ? request.tools : undefined,
        // Normal chat uses the provider's output limit unless explicitly overridden.
        maxTokens,
        contextLimit: request.contextLimit > 0 ? request.contextLimit : undefined,
        purpose: request.purpose,
        effort: inferenceEffort(request.effort),
        thinkingEnabled: !allowThinking ? false : request.thinking?.enabled,
        thinkingLevel: allowThinking && request.thinking?.enabled ? request.thinking.level : undefined,
        disableStreamOptions: target.disableStreamOptions || undefined,
      }, onUpdate);
    },
    stop: requestId => invoke<void>("api_stop_chat", { requestId }),
  };
}
