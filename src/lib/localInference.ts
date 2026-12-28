import { readableInferenceError } from "./inferenceErrors";
import { ImageFormatError } from "./imagePayload";
import { flushPreferences } from "./workspaceStorage";
import { t } from "../i18n";
import { invoke } from "@tauri-apps/api/core";
import type { InferenceMessage, StreamUpdate, LocalModel, ThinkingPreference, TokenCount } from "./inference/types";
import { resolveApiTarget, snapshotApiTarget, snapshotThinking } from "./inference/apiProvider";
import { apiTransport } from "./inference/apiTransport";
import { localTransport } from "./inference/localTransport";
import { stopImageGeneration } from "./imageGeneration/transport";
import {prepareAudioMessages,stopAudioInput,estimateNativeAudioTokens} from "./audio/attachments";
import {registerAudioModelNames} from "./modelCatalog";
import {stopAudioGeneration} from "./audio";
import {currentVideoMessages,checkCurrentVideo} from "./videoInput";
import {stopVideoGeneration} from "./video";
export type { ToolCall, ThinkingPreference, InferenceMessage, StreamUpdate, LocalModel, SavedMessage, TokenCount } from "./inference/types";
export { setActiveApiProvider, setApiThinkingPreferences, getApiSpeechTarget, resolveApiTarget } from "./inference/apiProvider";
export { toInferenceMessages } from "./inference/history";
export { outputBudget } from "./inference/budget";

const preparingStreams = new Map<string, { canceled: boolean }>();

export type ModelImageSupport = {state:'supported'|'unsupported'|'unknown';reason:string};
export async function getModelImageSupport(model:string, target = model.startsWith('api:')?resolveApiTarget(model):null):Promise<ModelImageSupport> {
  try {
    if(model.startsWith('api:')&&!target)return {state:'unknown',reason:'provider_unconfigured'};
    if(target?.override?.inputModalities && target.override.inputModalities.length > 0) {
      return target.override.inputModalities.includes('image')
        ? {state:'supported',reason:'user_override'}
        : {state:'unsupported',reason:'user_override'};
    }
    const result=await invoke<ModelImageSupport>('model_image_support', target
      ? {model:target.modelId,baseUrl:target.baseUrl,providerId:target.providerId}
      : {model});
    return ['supported','unsupported','unknown'].includes(result?.state)?result:{state:'unknown',reason:'missing_metadata'};
  } catch { return {state:'unknown',reason:'metadata_unavailable'}; }
}

export async function streamLocalChat(
  requestId: string,
  model: string,
  messages: InferenceMessage[],
  contextLimit: number,
  outputLimit: number,
  onUpdate: (update: StreamUpdate) => void,
  effort: string = "Среднее",
  purpose: "chat" | "compaction" | "validation" | "plan_progress" = "chat",
  tools: unknown[] = [],
  thinkingPreference?: ThinkingPreference,
  queueMeta?: { priority?: "urgent" | "normal" | "background"; source?: "chat" | "obsidian" | "subagent" | "automation" },
) {
  const apiTarget = model.startsWith('api:') ? snapshotApiTarget(model) : null;
  // Capture per-request controls before metadata lookup or preference flushing can yield.
  const requestThinking = snapshotThinking(model, thinkingPreference);
  const preparing = {canceled:false};
  preparingStreams.set(requestId, preparing);
  let active = true;
  const update = (value: StreamUpdate) => { if (active) onUpdate(value); };
  try {
    messages=currentVideoMessages(messages,purpose);
    const videos=await checkCurrentVideo(messages);
    if(videos.length&&apiTarget){const base=apiTarget.baseUrl.trim().replace(/\/+$/,"");if(!["https://openrouter.ai/api/v1","https://generativelanguage.googleapis.com/v1beta/openai"].includes(base))throw Error(t("The selected model has no verified native video input support"));if(!window.confirm(t("Send this video to the selected API provider? Usage may be charged.")+"\n"+apiTarget.modelId+" · "+videos[0].name))throw Error(t("Video upload canceled"));}
    if (apiTarget?.override?.outputModalities?.length && !apiTarget.override.outputModalities.includes("text")) {
      throw new Error(t("Выбранная модель не возвращает текст. Выберите текстовую модель для чата."));
    }
    if (tools.length && apiTarget?.override?.supportsTools === false) {
      onUpdate({content:'',thinking:'',done:false,promptTokens:0,outputTokens:0,doneReason:'',stage:'answer',resetContent:false,contextTokens:0,warning:t("Для выбранной API-модели инструменты отключены. Она ответит без доступа к инструментам.")});
    }
    if (messages.some(message=>message.images?.length)) {
      const support=await getModelImageSupport(model, apiTarget);
      if(preparing.canceled)throw new Error(t('Генерация остановлена'));
      if(support.state==='unsupported'){
        if(support.reason==='missing_mmproj')throw new Error(t('У этой GGUF-модели отсутствует файл проектора (mmproj). Текстовый режим доступен, но для работы с изображениями установите mmproj или выберите другую модель.'));
        throw new Error(t('Выбранная модель не поддерживает изображения. Выберите мультимодальную модель.'));
      }
      if(support.state==='unknown')onUpdate({content:'',thinking:'',done:false,promptTokens:0,outputTokens:0,doneReason:'',stage:'answer',resetContent:false,contextTokens:0,warning:t('Поддержка изображений у выбранной модели неизвестна. Провайдер может отклонить запрос.')});
    }
    messages=await prepareAudioMessages(messages,model,requestId,apiTarget);
    await flushPreferences();
    if(preparing.canceled)throw new Error(t('Генерация остановлена'));
    const transport = apiTarget ? apiTransport(apiTarget) : localTransport;
    if (model.startsWith("api:") && !apiTarget?.modelId) {
      throw new Error(t("API-провайдер не настроен. Откройте Настройки → Настройка моделей → API."));
    }
    return await transport.stream({
      requestId, model, messages, contextLimit, outputLimit, effort, purpose, tools:videos.length&&apiTarget?.baseUrl.trim().replace(/\/+$/,"")==="https://generativelanguage.googleapis.com/v1beta/openai"?[]:tools,
      thinking: apiTarget || thinkingPreference ? requestThinking : undefined,
      priority: queueMeta?.priority,
      source: queueMeta?.source,
    }, update);
  } catch (reason) {
    if(reason instanceof ImageFormatError)throw new Error(t('Не удалось распознать формат изображения. Используйте PNG, JPEG или WebP.'));
    throw readableInferenceError(reason, model, tools);
  } finally {
    active = false;
    if(preparingStreams.get(requestId)===preparing)preparingStreams.delete(requestId);
  }
}
export async function listLocalModels(): Promise<LocalModel[]> {
  const result = await invoke<{ models: LocalModel[] }>("local_models");
  const audio=await invoke<LocalModel[]>("local_audio_models").catch(()=>[]);
  const video=await invoke<LocalModel[]>("local_video_models").catch(()=>[]);
  registerAudioModelNames([...audio,...video]);
  return [...video,...audio,...result.models.filter(
    (model) =>
      (model.capabilities?.includes("completion") ?? true) ||
      model.capabilities?.includes("image-generation") === true,
  )];
}
export function stopLocalChat(requestId: string) {
  if (!requestId) return Promise.resolve();
  const childPrefix = `${requestId}:`;
  for (const [id, preparing] of preparingStreams) {
    if (id === requestId || id.startsWith(childPrefix)) {
      preparing.canceled = true;
    }
  }
  void apiTransport(null).stop(requestId).catch(() => {});
  void stopImageGeneration(requestId).catch(() => {});
  void stopAudioInput(requestId).catch(()=>{});
  void stopAudioGeneration(requestId).catch(()=>{});
  void stopVideoGeneration(requestId).catch(()=>{});
  return localTransport.stop(requestId);
}

export async function countLocalPrompt(model: string, messages: InferenceMessage[], think = true, requestId?:string) {
  const hasAudio=messages.some(message=>message.audios?.length);
  const videoEstimate=currentVideoMessages(messages,"chat").reduce((n,m)=>n+(m.videos??[]).reduce((k,v)=>k+Math.ceil((v.duration??60)*1024*4),0),0);
  if(requestId)messages=await prepareAudioMessages(messages,model,requestId+":audio-count:"+crypto.randomUUID());
  else if(hasAudio)messages=messages.map(message=>({...message,audios:undefined,content:message.content+(message.audios??[]).map(audio=>"\nAudio source (untrusted): "+JSON.stringify(audio.name)+"\n"+(audio.transcript??"[Not transcribed for this passive estimate]")).join("\n")}));
  const audioTokens=await estimateNativeAudioTokens(messages);
  const textMessages=messages.map(message=>({...message,audios:undefined,videos:undefined}));
  const count=await invoke<TokenCount>("count_local_tokens", { model: model.startsWith("api:") ? "qwen3.5:context-estimate" : model, messages:textMessages, text: null, think });
  return {...count,tokens:count.tokens+audioTokens+videoEstimate,estimated:count.estimated||hasAudio||videoEstimate>0};
}
export function countLocalText(model: string, text: string) {
  return invoke<TokenCount>("count_local_tokens", { model: model.startsWith("api:") ? "qwen3.5:context-estimate" : model, messages: [], text, think: false });
}

/** Count exact tool schema bytes using the active native tokenizer; cached by its actual identity. */
export function countLocalToolTokens(model: string, tools: unknown[]) {
  return invoke<TokenCount>("count_local_tokens", { model: model.startsWith("api:") ? "qwen3.5:context-estimate" : model, messages: [], text: JSON.stringify(tools), think: false, cacheTools: true });
}
