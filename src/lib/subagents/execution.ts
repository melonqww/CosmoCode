import { audioPayload, MAX_AUDIO_SECONDS } from "../audio/attachments";
import { toInferenceMessages } from "../inference/history";
import {knownVideoModel,loadVideoCapabilities,readVideoSettings,normalizedVideoSettings,videoApiEstimate,mergeVideoUsage,markVideoAttempt,createVideoState,generateVideoBatch,finishVideoState,type VideoRecord,type VideoState} from "../video";
import {generateAudioBatch,createAudioGeneration,loadAudioCapabilities,inheritedAudioSettings,type AudioRecord,type AudioGenerationState} from "../audio";
import {mergeTokenUsage} from "../tokenUsage";
import {knownAudioModelRef} from "../audio/apiCapabilities";
import {imageBudgetState} from "../imageGeneration/budget";
import { resolveSubagentReasoning } from "./reasoning";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import { mergeAgentActivity } from "../selectedSkillActivity";
import type { AgentEvent, DocumentArtifact, ToolSource } from "../chatLifecycle";
import { countLocalText, outputBudget, type InferenceMessage, type StreamUpdate } from "../localInference";
import { formatApiModelName, modelDisplayName } from "../modelCatalog";
import { parseApiModelRef } from "../apiPresets";
import type { ContextBreakdown } from "../contextBreakdown";
import {
  buildPersistentMemoryPrompt,
  getPersistentMemory,
  resolveProjectMemoryTarget,
} from "../persistentMemory";
import { projectFolders } from "../workspaceHelpers";
import type {
  Attachment,
  Chat,
  Message,
  ProjectEntry,
  SubagentParentMessage,
  SubagentStatus,
} from "../../types/workspace";

import type { SubagentHostContext, SubagentLoopInput, SubagentRunResult } from "./types";
import { listSubagentModels, resolveSubagentModelOption, resolveSubagentContextLimit, checkLocalSubagentFit } from "./models";
import { globalSubagentQueue, SubagentExecutionQueue, registerActiveQueue, unregisterActiveQueue } from "./queue";
import {
  generateImages,
  updateImageProgress,
  prepareImageHistory,
  loadImageModelCapabilities,
  normalizeImageSettings,
  type GeneratedImageRecord,
  type ImageGenerationState,
} from "../imageGeneration";

export async function runSubagentTask(params: {
  host: SubagentHostContext;
  args: Record<string, unknown>;
  parentCanceled: () => boolean;
  onParentEventUpdate: (patch: Partial<NonNullable<AgentEvent["subagent"]>>, status?: AgentEvent["status"]) => void;
  executeLoop: (input: SubagentLoopInput) => Promise<StreamUpdate>;
  queue?: SubagentExecutionQueue;
}): Promise<SubagentRunResult> {
  const { host, args, parentCanceled, onParentEventUpdate, executeLoop } = params;
  const queue = params.queue ?? globalSubagentQueue;

  const rawName = String(args.name ?? "").trim().slice(0, 80);
  const rawTask = String(args.task ?? "").trim();
  if (!rawName || !rawTask) {
    throw new Error("Both 'name' and 'task' are required for spawn_subagent.");
  }

  const reserveRAMGB = host.settings.reserveRAMGB ?? 7;
  const availableModels = listSubagentModels({
    parentModel: host.parentModel,
    localModels: host.localModels,
    apiConfig: host.settings.apiProvider,
    hardware: host.hardware,
    reserveRAMGB,
    modelContexts: host.settings.modelContexts,
  });

  const existingSubagentId = typeof args.subagentId === "string" && args.subagentId.trim() ? args.subagentId.trim() : undefined;
  const projectId = host.project?.id ?? null;
  const roots = host.project ? projectFolders(host.project) : [];
  const existingChat = existingSubagentId
    ? host.getChats().find((c) => c.id === existingSubagentId && !!c.subagent && c.parentChatId === host.parentChatId && c.projectId === projectId)
    : undefined;
  if (existingSubagentId && !existingChat) {
    throw new Error(`Subagent '${existingSubagentId}' was not found in this chat.`);
  }

  const requestedModel = typeof args.model === "string" && args.model.trim() ? args.model.trim() : undefined;
  const resolvedOption = resolveSubagentModelOption(requestedModel, availableModels);
  const targetModel = resolvedOption?.id ?? requestedModel ?? existingChat?.subagent?.model ?? host.parentModel;
  const matchedOption = resolvedOption ?? availableModels.find((o) => o.id === targetModel);
  const targetDisplayName =
    matchedOption?.displayName ??
    (targetModel.startsWith("api:")
      ? formatApiModelName(parseApiModelRef(targetModel)?.modelId ?? targetModel.slice(4))
      : modelDisplayName(targetModel));
  const maxContext = matchedOption?.maxContext ?? (targetModel.startsWith("api:") ? 128000 : 128000);
  const contextLimit = resolveSubagentContextLimit(
    args.contextLimit,
    targetModel,
    maxContext,
    existingChat?.subagent?.contextLimit ?? host.parentContextLimit,
  );

  const { effort, thinkingPreference } = await resolveSubagentReasoning(args, targetModel, existingChat?.subagent?.effort, host.parentEffort);

  // Validate API model availability or local model memory fit before creating a child chat
  if (targetModel.startsWith("api:")) {
    if (requestedModel && !matchedOption) {
      const apiIds = availableModels.filter((o) => o.kind === "api").map((o) => o.id);
      throw new Error(
        `API model '${targetModel}' is not enabled.${apiIds.length ? ` Available API models: ${apiIds.slice(0, 8).join(", ")}` : ""}`,
      );
    }
  } else {
    const fit = checkLocalSubagentFit({
      targetModel,
      parentModel: host.parentModel,
      targetContext: contextLimit,
      localModels: host.localModels,
      hardware: host.hardware,
      reserveRAMGB,
      availableOptions: availableModels,
    });
    if (!fit.fits) {
      throw new Error(
        fit.reason +
          (fit.alternatives?.length ? ` Available fitting models: ${fit.alternatives.join(", ")}` : ""),
      );
    }
  }

  const requestedFiles = Array.isArray(args.files)
    ? args.files.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((s) => s.trim())
    : [];
  const parentChat = host.getChats().find((c) => c.id === host.parentChatId);
  if (!parentChat || parentChat.parentChatId || parentChat.projectId !== projectId) throw new Error("Parent chat is no longer available in this scope.");
  const parentAudio=parentChat.messages.flatMap(m=>[...(m.generatedAudio??[]),...(m.activity??[]).flatMap(a=>a.subagent?.generatedAudio??[])]);
  const parentImages=parentChat.messages.flatMap(m=>[...(m.generatedImages??[]),...(m.activity??[]).flatMap(a=>a.subagent?.generatedImages??[])]);
  const parentAttachments: Attachment[] = parentChat
    ? parentChat.messages.flatMap((m) => m.attachments ?? [])
    : [];
  const parentVideos=parentChat?.messages.flatMap(m=>[...(m.generatedVideo??[]),...(m.activity??[]).flatMap(a=>a.subagent?.generatedVideo??[])])??[];
  const forwardedAttachments: Attachment[] = [];
  const forwardedProjectPaths: string[] = [];
  for (const ref of requestedFiles) {
    const candidates = parentAttachments.filter(a => a.name.toLowerCase() === ref.toLowerCase());
    if (new Set(candidates.map(a => a.dataUrl)).size > 1) throw new Error(`Ambiguous attachment name: ${ref}`);
    const matched = candidates[0];
    if (matched) {
      if (!forwardedAttachments.some((a) => a.name === matched.name && a.size === matched.size)) {
        forwardedAttachments.push(matched);
      }
    } else if(parentImages.some(item=>item.path===ref || item.id===ref)){
      const item=parentImages.find(item=>item.path===ref || item.id===ref)!;
      if(!["image/png","image/jpeg","image/webp"].includes(item.mimeType) || (item.bytes??0)>20*1024*1024) throw Error("Unsupported or oversized image reference.");
      const dataUrl=await invoke<string>("read_generated_image",{path:item.path});
      if(!dataUrl.startsWith("data:"+item.mimeType+";base64,") || dataUrl.length>28*1024*1024)throw Error("Invalid image reference.");
      if(!forwardedAttachments.some(a=>a.dataUrl===dataUrl))forwardedAttachments.push({name:item.path.split("/").pop()??item.id,type:item.mimeType,size:item.bytes??Math.ceil(dataUrl.length*0.75),dataUrl});
    } else if(parentAudio.some(a=>a.path===ref || a.id===ref)){
      const item=parentAudio.find(a=>a.path===ref || a.id===ref)!;
      if(!item.mimeType.startsWith("audio/") || item.bytes>25*1024*1024 || (item.duration??0)>MAX_AUDIO_SECONDS)throw Error(t("Некорректный или слишком большой аудиофайл."));
      const dataUrl=await invoke<string>("read_generated_audio",{path:item.path});
      audioPayload(dataUrl); // Same MIME and size checks as a normal user attachment.
      if(!forwardedAttachments.some(a=>a.dataUrl===dataUrl))forwardedAttachments.push({name:item.path.split("/").pop()??item.id,type:item.mimeType,size:item.bytes,dataUrl});
    } else if(parentVideos.some(v=>v.path===ref || v.id===ref)){
      const video=parentVideos.find(v=>v.path===ref || v.id===ref)!;
      if(video.bytes>12*1024*1024||(video.duration??61)>60)throw Error(t("Video attachments are limited to 12 MiB and 60 seconds"));
      const dataUrl=await invoke<string>("read_generated_video",{path:video.path});
      if(!forwardedAttachments.some(a=>a.dataUrl===dataUrl))forwardedAttachments.push({name:video.path.split("/").pop()??"video."+video.format,type:video.mimeType,size:video.bytes,dataUrl,videoDuration:video.duration});
    } else if (!host.project || !roots.length) {
      throw new Error(`The requested file is not an attachment or generated item in the parent chat: ${ref}`);
    } else if (!forwardedProjectPaths.includes(ref)) {
      forwardedProjectPaths.push(ref);
    }
  }

  queue.nextSequence();
  const subagentChatId = existingChat?.id ?? crypto.randomUUID();
  // Use a clean UUID (ASCII alphanumeric + hyphens only, NO colons) so Windows filesystem checkpoints work
  // and stopping the parent chat does NOT cancel running subagents via prefix cancellation.
  const subagentRequestId = crypto.randomUUID();
  const ctrl = queue.register(subagentChatId, subagentRequestId);
  // Detached from parentCanceled so stopping the parent chat keeps subagents running independently.
  const isCanceled = () => ctrl.canceled || !host.getChats().some(c => c.id === host.parentChatId && c.projectId === projectId);
  void parentCanceled;

  const now = Date.now();
  const userMessageId = crypto.randomUUID();
  // Match assistantMessageId to subagentRequestId so cosmocode-token-usage records into this subagent's own chat.tokenUsage.
  const assistantMessageId = subagentRequestId;
  const userMessage: Message = {
    id: userMessageId,
    role: "user",
    text: rawTask,
    sentAt: now,
    ...(forwardedAttachments.length > 0 ? { attachments: forwardedAttachments } : {}),
  };
  const assistantActivity: AgentEvent[] = [];
  const collectedSources: ToolSource[] = [];
  const filesCreated = new Set<string>();
  const filesModified = new Set<string>();
  const toolErrors: string[] = [];
  const messagesToParent: SubagentParentMessage[] = [...(existingChat?.subagent?.messagesToParent ?? [])];
  const collectedArtifacts: DocumentArtifact[] = [...(existingChat?.subagent?.artifacts ?? [])];
  const collectedImages: GeneratedImageRecord[] = [...(existingChat?.subagent?.generatedImages ?? [])];
  const collectedVideo:VideoRecord[]=[...(existingChat?.subagent?.generatedVideo??[])];
  let liveVideoGeneration:VideoState|undefined;
  const collectedAudio:AudioRecord[]=[...(existingChat?.subagent?.generatedAudio??[])];
  let liveImageGeneration: ImageGenerationState | undefined;
  let liveAudioGeneration:AudioGenerationState|undefined;
  let answer = "";
  let thinking = "";
  let liveContext = existingChat?.contextUsed ?? 0;
  let contextBreakdown: ContextBreakdown | undefined = existingChat?.contextBreakdown;
  let reasoningEvent: AgentEvent | undefined;
  let stepCount = 0;

  const buildAssistantMessage = (status: "waiting" | "running" | "completed" | "interrupted", finishedAt?: number): Message => ({
    id: assistantMessageId,
    role: "assistant",
    text: answer,
    model: targetModel,
    sentAt: finishedAt ?? now,
    run: {
      startedAt: now,
      updatedAt: Date.now(),
      finishedAt,
      status,
      demo: false,
      stage: answer ? "answer" : "thinking",
    },
    activity: assistantActivity.map((e) => ({ ...e })),
    ...(liveImageGeneration ? { imageGeneration: liveImageGeneration } : {}),
    ...(liveVideoGeneration ? { videoGeneration: liveVideoGeneration } : {}),
    ...(liveAudioGeneration?{audioGeneration:liveAudioGeneration}:{}),
    ...(collectedImages.length > 0 ? { generatedImages: [...collectedImages] } : {}),
    ...(collectedVideo.length?{generatedVideo:[...collectedVideo]}:{}),
    ...(collectedAudio.length?{generatedAudio:[...collectedAudio]}:{}),
    ...(roots.length > 0 ? { checkpointId: subagentRequestId } : {}),
    ...(collectedSources.length > 0 ? { sources: [...collectedSources] } : {}),
  });

  const syncChildChat = (subStatus: SubagentStatus, errorText?: string, finishedAt?: number) => {
    const runStatus =
      subStatus === "queued"
        ? "waiting"
        : subStatus === "running"
          ? "running"
          : subStatus === "completed"
            ? "completed"
            : "interrupted";
    const assistantMsg = buildAssistantMessage(runStatus, finishedAt);
    if (errorText) assistantMsg.error = errorText;

    host.setChats((current) => {
      if (!current.some(c => c.id === host.parentChatId && c.projectId === projectId && !c.parentChatId)) return current;
      const exists = current.some((c) => c.id === subagentChatId);
      if (!exists) {
        const newChat: Chat = {
          id: subagentChatId,
          title: rawName,
          projectId: projectId,
          parentChatId: host.parentChatId,
          model: targetDisplayName,
          localModel: targetModel,
          contextLimit,
          contextUsed: Math.min(contextLimit, liveContext),
          ...(contextBreakdown ? { contextBreakdown } : {}),
          messages: [userMessage, assistantMsg],
          subagent: {
            id: subagentChatId,
            name: rawName,
            task: rawTask,
            model: targetModel,
            modelDisplayName: targetDisplayName,
            effort,
            contextLimit,
            parentChatId: host.parentChatId,
            parentMessageId: host.parentMessageId,
            parentRequestId: host.parentRequestId,
            status: subStatus,
            summary: answer ? answer.slice(0, 400) : undefined,
            error: errorText,
            messagesToParent: [...messagesToParent],
            artifacts: [...collectedArtifacts],
            ...(collectedImages.length > 0 ? { generatedImages: [...collectedImages] } : {}),
    ...(collectedVideo.length?{generatedVideo:[...collectedVideo]}:{}),
    ...(collectedAudio.length?{generatedAudio:[...collectedAudio]}:{}),
            createdAt: now,
            finishedAt,
          },
        };
        return [...current, newChat];
      }
      return current.map((c) => {
        if (c.id !== subagentChatId) return c;
        const baseMessages = c.messages.some((m) => m.id === userMessageId)
          ? c.messages.map((m) => (m.id === assistantMessageId ? assistantMsg : m))
          : [...c.messages, userMessage, assistantMsg];
        return {
          ...c,
          title: rawName,
          model: targetDisplayName,
          localModel: targetModel,
          contextLimit,
          contextUsed: Math.min(contextLimit, liveContext),
          ...(contextBreakdown ? { contextBreakdown } : {}),
          tokenUsage:mergeVideoUsage(c.tokenUsage??[],collectedVideo,subagentRequestId),
          messages: baseMessages,
          subagent: {
            ...(c.subagent ?? {
              id: subagentChatId,
              name: rawName,
              task: rawTask,
              model: targetModel,
              modelDisplayName: targetDisplayName,
              effort,
              contextLimit,
              parentChatId: host.parentChatId,
              parentMessageId: host.parentMessageId,
              parentRequestId: host.parentRequestId,
              createdAt: now,
            }),
            name: rawName,
            task: rawTask,
            model: targetModel,
            modelDisplayName: targetDisplayName,
            effort,
            contextLimit,
            status: subStatus,
            summary: answer ? answer.slice(0, 400) : c.subagent?.summary,
            error: errorText,
            messagesToParent: [...messagesToParent],
            artifacts: [...collectedArtifacts],
            ...(collectedImages.length > 0 ? { generatedImages: [...collectedImages] } : {}),
    ...(collectedVideo.length?{generatedVideo:[...collectedVideo]}:{}),
    ...(collectedAudio.length?{generatedAudio:[...collectedAudio]}:{}),
            finishedAt,
          },
        };
      });
    });

    onParentEventUpdate(
      {
        id: subagentChatId,
        chatId: subagentChatId,
        name: rawName,
        task: rawTask,
        model: targetModel,
        modelDisplayName: targetDisplayName,
        effort,
        contextLimit,
        status: subStatus,
        messagesToParent: [...messagesToParent],
        artifacts: [...collectedArtifacts],
        ...(collectedImages.length > 0 ? { generatedImages: [...collectedImages] } : {}),
    ...(collectedVideo.length?{generatedVideo:[...collectedVideo]}:{}),
    ...(collectedAudio.length?{generatedAudio:[...collectedAudio]}:{}),
        videoGeneration:liveVideoGeneration,
        audioGeneration:liveAudioGeneration,
        stepCount,
      },
      subStatus === "completed"
        ? "completed"
        : subStatus === "failed"
          ? "failed"
          : subStatus === "stopped"
            ? "interrupted"
            : "running",
    );
  };

  registerActiveQueue(subagentChatId, queue);
  syncChildChat("queued");

  let releaseSlot: (() => void) | undefined;
  let toolsPrepared = false;
  let modelRegistered = false;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleSync = (status: SubagentStatus) => {
    if (flushTimer) return;
    flushTimer = setTimeout(() => {
      flushTimer = undefined;
      syncChildChat(status);
    }, 250);
  };

  try {
    releaseSlot = await queue.acquire(targetModel.startsWith("api:") ? "api" : "local", isCanceled);
    if (isCanceled()) throw new Error(t("Генерация остановлена"));
    syncChildChat("running");

    const audioCaps=await loadAudioCapabilities(targetModel);
    const videoCaps=await loadVideoCapabilities(targetModel,host.settings.apiProvider);
    if(knownVideoModel(targetModel,host.settings.apiProvider)&&!videoCaps.generator)throw Error(t("Video model or runtime unavailable"));
    if(!audioCaps.generator&&!videoCaps.generator){await invoke("begin_model_task", { requestId: subagentRequestId, model: targetModel }).catch(() => {});modelRegistered=true;}
    if((targetModel.startsWith("audio-gen:")||knownAudioModelRef(targetModel))&&!audioCaps.generator)throw new Error(t("Selected audio model is unavailable. Choose a music or sound model."));
    if(videoCaps.generator){
      const references=forwardedAttachments.filter(a=>a.type==="image/png"||a.type==="image/jpeg");
      if(forwardedProjectPaths.length||references.length!==forwardedAttachments.length||references.length>1||(!videoCaps.image&&references.length)||(!videoCaps.text&&!references.length))throw Error(t("Video generation accepts only a compatible image reference"));
      const videoSettings=normalizedVideoSettings({...readVideoSettings(targetModel,videoCaps),...(typeof args.aspectRatio==="string"?{aspect:args.aspectRatio}:{}),...(typeof args.resolution==="string"?{resolution:args.resolution}:{}),...(typeof args.videoDuration==="number"?{duration:args.videoDuration}:{}),...(typeof args.videoFrames==="number"?{frames:args.videoFrames}:{}),...(typeof args.videoFps==="number"?{fps:args.videoFps}:{}),...(typeof args.videoCount==="number"?{count:args.videoCount}:{})},videoCaps);
      let approved=false;if(!videoCaps.local){approved=await host.requestToolApproval({name:"api_budget",args:{model:targetModel,duration:videoSettings.duration,resolution:videoSettings.resolution,estimatedOutputUSD:videoApiEstimate(videoSettings,videoCaps),providerMayContinue:videoCaps.remoteCancel===false},reason:t("Cloud video generation may incur charges")+(videoCaps.remoteCancel===false?" "+t("Stopping this cloud video may not cancel the provider job or charges"):"")},subagentRequestId,rawName);if(!approved)throw Error(t("Video generation canceled"))}
      if(!videoCaps.local)host.setChats(current=>current.map(c=>c.id!==subagentChatId?c:{...c,tokenUsage:markVideoAttempt(c.tokenUsage??[],targetModel,subagentRequestId)}));
      liveVideoGeneration=createVideoState(targetModel,rawTask,videoSettings);syncChildChat("running");
      try{await generateVideoBatch(subagentRequestId,subagentChatId,liveVideoGeneration,videoCaps,references[0]?.dataUrl??null,approved,next=>{liveVideoGeneration=next;for(const slot of next.slots)if(slot.record&&!collectedVideo.some(v=>v.id===slot.record!.id))collectedVideo.push(slot.record);syncChildChat("running")},isCanceled,host.flushHistory);}catch(error){if(liveVideoGeneration)liveVideoGeneration=finishVideoState(liveVideoGeneration);throw error;}
      if(isCanceled())throw Error(t("Video generation canceled"));liveVideoGeneration=undefined;answer=t("Video generation completed");if(flushTimer){clearTimeout(flushTimer);flushTimer=undefined;}syncChildChat("completed",undefined,Date.now());
      return {subagentId:subagentChatId,chatId:subagentChatId,name:rawName,model:targetModel,modelDisplayName:targetDisplayName,effort,contextLimit,status:"completed",completed:true,filesCreated:[],filesModified:[],toolErrors:[],answer,messagesToParent:[],artifacts:[],generatedVideo:[...collectedVideo],note:"Video generated and stored in scoped child chat; the parent receives metadata and playback, not video understanding."};
    }
    if(audioCaps.generator){
      if(forwardedAttachments.length||forwardedProjectPaths.length)throw new Error(t("Audio generation subagents accept text prompts only."));
       const audioSettings=inheritedAudioSettings(targetModel,audioCaps,{duration:typeof args.audioDuration==="number"?args.audioDuration:undefined,count:typeof args.audioCount==="number"?args.audioCount:undefined,outputFormat:typeof args.outputFormat==="string"?args.outputFormat.toLowerCase():undefined});
      if(targetModel.startsWith("api:")){const allowed=await host.requestToolApproval({name:"api_budget",args:{model:targetModel,duration:audioSettings.duration??audioCaps.defaultDuration??null},reason:t("Cloud audio generation may incur provider charges. Continue?")},subagentRequestId,rawName);if(!allowed)throw new Error(t("Cloud audio generation was not approved."));}
      if(isCanceled())throw new Error(t("Генерация остановлена"));
      liveAudioGeneration={...createAudioGeneration(targetModel,rawTask,audioSettings,audioCaps),subagent:{id:subagentChatId,chatId:subagentChatId,name:rawName}};
      syncChildChat("running");
      try{await generateAudioBatch(subagentRequestId,subagentChatId,liveAudioGeneration,audioCaps,next=>{liveAudioGeneration=next;for(const slot of next.slots)if(slot.audio&&!collectedAudio.some(a=>a.id===slot.audio!.id))collectedAudio.push(slot.audio);syncChildChat("running");},isCanceled,async (usage,discard)=>{
          host.setChats(current=>current.map(c=>c.id!==subagentChatId?c:{...c,tokenUsage:discard?(c.tokenUsage??[]).filter(row=>row.id!==usage.id):mergeTokenUsage(c.tokenUsage??[],usage)}));
          if(usage.status==="incomplete")await host.flushHistory?.();
       });}catch(error){if(liveAudioGeneration)liveAudioGeneration={...liveAudioGeneration,active:false};throw error;}
      if(isCanceled())throw new Error(t("Генерация остановлена"));liveAudioGeneration=undefined;answer=t("Аудио готово");if(flushTimer){clearTimeout(flushTimer);flushTimer=undefined;}syncChildChat("completed",undefined,Date.now());
      return {subagentId:subagentChatId,chatId:subagentChatId,name:rawName,model:targetModel,modelDisplayName:targetDisplayName,effort,contextLimit,status:"completed",completed:true,filesCreated:[],filesModified:[],toolErrors:[],answer,messagesToParent:[],artifacts:[],generatedAudio:[...collectedAudio],note:"Audio generation completed; the native audio artifact is linked to the parent reply."};
    }
    const imageCaps = await loadImageModelCapabilities(targetModel, host.settings.apiProvider);
    if (imageCaps.isImageGenerator) {
      if(forwardedAttachments.some(a=>a.type.startsWith("video/")))throw Error(t("The selected model has no verified native video input support"));
      const requestedSettings = normalizeImageSettings(
        {
          aspectRatio: typeof args.aspectRatio === "string" ? args.aspectRatio : undefined,
          resolution: typeof args.resolution === "string" ? args.resolution : undefined,
          size: typeof args.size === "string" ? args.size : undefined,
          quality: typeof args.quality === "string" ? args.quality : undefined,
          outputFormat: typeof args.outputFormat === "string" ? args.outputFormat : undefined,
          count: typeof args.imageCount === "number" ? args.imageCount : undefined,
        },
        imageCaps,
      );
      const count = requestedSettings.count ?? 1;
      const subagentSource = { id: subagentChatId, chatId: subagentChatId, name: rawName };
      liveImageGeneration = {
        active: true,
        model: targetModel,
        prompt: rawTask,
        aspectRatio: requestedSettings.aspectRatio,
        size: requestedSettings.size,
        count,
        startedAt: now,
        slots: Array.from({ length: count }, (_, i) => ({
          index: i,
          status: "generating",
          percent: null,
        })),
        subagent: subagentSource,
      };
      const syncParentImageProgress = (state: ImageGenerationState | undefined) => {
        host.setChats((current) =>
          current.map((chat) =>
            chat.id !== host.parentChatId
              ? chat
              : {
                  ...chat,
                  messages: chat.messages.map((m) =>
                    m.id === host.parentMessageId ? { ...m, imageGeneration: state } : m,
                  ),
                },
          ),
        );
      };
      syncChildChat("running");
      syncParentImageProgress(liveImageGeneration);
      const referenceImages = imageCaps.supportsImageInput
        ? forwardedAttachments
            .filter((att) => att.type.startsWith("image/") && att.dataUrl)
            .map((att) => att.dataUrl)
        : undefined;
      try {
        if (targetModel.startsWith("api:") && (host.settings.apiBudgetLimitUSD ?? 0) > 0) {
          const {spent,unknownImageCost} = imageBudgetState(host.getChats(),host.parentChatId);
          if (spent >= host.settings.apiBudgetLimitUSD! || unknownImageCost) {
            const allowed = await host.requestToolApproval({ name: "api_budget", args: { model: targetModel, spentUSD: spent, limitUSD: host.settings.apiBudgetLimitUSD }, reason: t(unknownImageCost ? "Стоимость предыдущей генерации неизвестна. Продолжить с включённым лимитом расходов API?" : "Достигнут лимит расходов API. Продолжить генерацию изображения?") }, subagentRequestId, rawName);
            if (!allowed) throw new Error(t("Работа приостановлена по лимиту расходов API."));
          }
        }
        if (isCanceled()) throw new Error(t("Генерация остановлена"));
        const history = imageCaps.supportsContext ? [...await prepareImageHistory(existingChat?.messages ?? []), { role: "user", content: rawTask, ...(referenceImages?.length ? { images: referenceImages } : {}) }] : undefined;
        const imgResult = await generateImages({
          requestId: subagentRequestId,
          chatId: subagentChatId,
          model: targetModel,
          prompt: rawTask,
          capabilities: imageCaps,
          settings: requestedSettings,
          referenceImages,
          history,
          onProgress: (slotEvent) => {
            if (isCanceled() || !liveImageGeneration) return;
            if (slotEvent.image && !collectedImages.some(img => img.id === slotEvent.image!.id)) {
              collectedImages.push({ ...slotEvent.image, subagent: subagentSource });
            }
            liveImageGeneration = updateImageProgress(liveImageGeneration, slotEvent);
            syncChildChat("running");
            syncParentImageProgress(liveImageGeneration);
          },
        });
        if (isCanceled()) throw new Error(t("Генерация остановлена"));
        const taggedImages: GeneratedImageRecord[] = imgResult.images.map((img) => ({
          ...img,
          subagent: subagentSource,
        }));
        for (const img of taggedImages) {
          if (!collectedImages.some((existing) => existing.id === img.id)) {
            collectedImages.push(img);
          }
        }
        answer =
          imgResult.text.trim() ||
          t("Создано изображений: {{count}}", { count: taggedImages.length });
        liveImageGeneration = undefined;
        syncParentImageProgress(undefined);
        const finishedAt = Date.now();
        syncChildChat("completed", undefined, finishedAt);
        return {
          subagentId: subagentChatId,
          chatId: subagentChatId,
          name: rawName,
          model: targetModel,
          modelDisplayName: targetDisplayName,
          effort,
          contextLimit,
          status: "completed",
          completed: true,
          filesCreated: [],
          filesModified: [],
          toolErrors: [],
          answer,
          messagesToParent: [],
          artifacts: collectedArtifacts,
          generatedImages: taggedImages,
          note: "Image generation subagent finished. The generated images are already attached and shown at the top of your reply automatically.",
        };
      } catch (imgErr) {
        liveImageGeneration = undefined;
        syncParentImageProgress(undefined);
        throw imgErr;
      }
    }

    const prepared = await invoke<{ tools: unknown[] }>("prepare_agent_tools", {
      requestId: subagentRequestId,
      roots,
      mode: host.accessMode === "confirm" ? "confirm" : "auto",
      planning: false,
      restrictedScope: !host.project,
      materialChatId: subagentChatId,
      allowExistingMaterials: false,
      allowAttachments: false,
      testEnvironmentOwner:{chatId:subagentChatId,projectId:projectId,apiModel:targetModel.startsWith("api:")||host.parentModel.startsWith("api:")},
    });
    toolsPrepared = true;

    // Load project context, user memory, and initial project file listing so the subagent has full project awareness.
    let memorySection = "";
    const userMemoryEnabled = host.settings.userMemoryEnabled !== false;
    const projectMemoryEnabled = host.settings.projectMemoryEnabled !== false;
    const memoryTarget = resolveProjectMemoryTarget(host.project, roots[0]);
    if (userMemoryEnabled || (projectMemoryEnabled && memoryTarget.projectKey)) {
      try {
        const memState = await getPersistentMemory(memoryTarget.projectKey, memoryTarget.projectName);
        memorySection = buildPersistentMemoryPrompt({
          userMemoryEnabled,
          projectMemoryEnabled,
          hasProject: Boolean(memoryTarget.projectKey),
          projectName: memoryTarget.projectName,
          state: memState,
        });
      } catch {
        memorySection = "";
      }
    }
    let rootListingSection = "";
    if (roots[0]) {
      try {
        const entries = await invoke<ProjectEntry[]>("read_project_directory", {
          root: roots[0],
          relativePath: null,
        });
        if (entries.length > 0) {
          const listing = entries
            .slice(0, 60)
            .map((e) => (e.isDirectory ? `${e.relativePath}/` : e.relativePath))
            .join(", ");
          rootListingSection = `Top-level entries in ${roots[0]}: ${listing}`;
        } else {
          rootListingSection = `Project root directory ${roots[0]} is currently empty.`;
        }
      } catch {
        rootListingSection = "";
      }
    }

    let repoMapSection = "";
    let projectRulesSection = "";
    if (roots.length > 0) {
      try {
        const mapBudget = contextLimit <= 16000 ? 2200 : contextLimit > 64000 ? 7500 : 4200;
        const rulesBudget = contextLimit <= 16000 ? 1800 : contextLimit <= 32000 ? 3000 : contextLimit <= 64000 ? 5000 : 8000;
        const [mapped, rules] = await Promise.all([
          invoke<{ mapText: string }>("project_repo_map", {
            roots,
            query: rawTask,
            maxChars: mapBudget,
          }).catch(() => ({ mapText: "" })),
          invoke<string>("project_rules", {
            roots,
            query: rawTask,
            maxChars: rulesBudget,
          }).catch(() => ""),
        ]);
        if (mapped?.mapText?.trim()) {
          repoMapSection = `<repo_map>\n${mapped.mapText.trim()}\n</repo_map>`;
        }
        if (rules?.trim()) {
          projectRulesSection = `<project_rules>\n${rules.trim()}\n</project_rules>`;
        }
      } catch {
        repoMapSection = "";
        projectRulesSection = "";
      }
    }

    const priorHistory: InferenceMessage[] = existingChat
      ? existingChat.messages
          .filter((m) => !m.unloaded && m.text?.trim())
          .map((m) => ({ role: m.role, content: m.text }))
      : [];

    const systemPrompt = [
      host.project ? `You are an isolated CosmoCode subagent named "${rawName}" working inside project "${host.project.name}".` : `You are an isolated CosmoCode subagent named "${rawName}" working for the current chat. You have no project folder or access to other chats.`,
      roots.length > 0
        ? `Project root folder(s): ${roots.join(" ; ")}. ALWAYS pass absolute paths inside "${roots[0]}" (or exact paths accepted by the file tools) when reading, creating, or editing project files.`
        : "No project folder is configured on disk.",
      rootListingSection,
      repoMapSection,
      projectRulesSection,
      memorySection,
      "Focus strictly on the assigned task. Use only tools available in this context, within their stated permissions.",
      "Always verify that files you create or edit actually succeeded before reporting completion. If a tool returns an error, inspect the error and fix the path/arguments.",
      "You cannot spawn nested subagents. Use message_parent to report progress, key findings, blockers, or your completed result to the parent coordinator.",
      "You may either provide a concise final report in your last response or deliver your result via message_parent and finish immediately.",
    ]
      .filter(Boolean)
      .join("\n\n");

    const attachmentContextParts: string[] = [];
    const media = forwardedAttachments.filter(a => /^(?:image|video|audio)\//.test(a.type));
    const nativeMedia = media.length ? toInferenceMessages([{role: 'user', text: rawTask, attachments: media}])[0] : undefined;
    for (const att of forwardedAttachments) {
      if (att.type.startsWith("image/") && att.dataUrl) {
        attachmentContextParts.push(`[Attached image from parent chat: ${att.name}]`);
      } else if (att.extractedText) {
        attachmentContextParts.push(
          `[Attached file from parent chat: ${att.name}]\n${att.extractedText.slice(0, 24000)}`,
        );
      } else {
        attachmentContextParts.push(`[Attached file from parent chat: ${att.name}]`);
      }
    }
    if (forwardedProjectPaths.length > 0) {
      attachmentContextParts.push(
        `[Referenced project files to inspect: ${forwardedProjectPaths.join(", ")}]`,
      );
    }
    const taskPrompt = attachmentContextParts.length
      ? `${rawTask}\n\n${attachmentContextParts.join("\n\n")}`
      : rawTask;

    const messages: InferenceMessage[] = [
      { role: "system", content: systemPrompt },
      ...priorHistory,
      {
        role: "user",
        content: taskPrompt,
        ...(nativeMedia?.images?.length ? {images:nativeMedia.images} : {}),
        ...(nativeMedia?.videos?.length ? {videos:nativeMedia.videos} : {}),
        ...(nativeMedia?.audios?.length ? {audios:nativeMedia.audios} : {}),
      },
    ];

    // Measure isolated context composition so the subagent's Tokens dialog shows full context breakdown.
    try {
      const [sysCount, memCount, msgCount] = await Promise.all([
        countLocalText(targetModel, systemPrompt + "\n" + JSON.stringify(prepared.tools ?? [])),
        memorySection ? countLocalText(targetModel, memorySection) : Promise.resolve({ tokens: 0 }),
        countLocalText(
          targetModel,
          [...priorHistory.map((m) => m.content), taskPrompt].join("\n"),
        ),
      ]);
      const memTokens = Math.min(sysCount.tokens, memCount.tokens);
      contextBreakdown = {
        requestId: subagentRequestId,
        system: Math.max(0, sysCount.tokens - memTokens),
        memory: memTokens,
        messages: msgCount.tokens,
      };
      liveContext = Math.max(liveContext, sysCount.tokens + msgCount.tokens);
      syncChildChat("running");
    } catch {
      /* fallback estimate if tokenizer is unavailable */
      const sysEst = Math.ceil((systemPrompt.length + JSON.stringify(prepared.tools ?? []).length) / 4);
      const memEst = Math.ceil(memorySection.length / 4);
      const msgEst = Math.ceil(taskPrompt.length / 4);
      contextBreakdown = {
        requestId: subagentRequestId,
        system: Math.max(0, sysEst - memEst),
        memory: memEst,
        messages: msgEst,
      };
      liveContext = Math.max(liveContext, sysEst + msgEst);
      syncChildChat("running");
    }

    const finalUpdate = await executeLoop({
      requestId: subagentRequestId,
      model: targetModel,
      messages,
      contextLimit,
      outputLimit: outputBudget(contextLimit, targetModel),
      effort,
      thinkingPreference,
      roots,
      query: rawTask,
      forwardedAttachments,
      tools: prepared.tools ?? [],
      canceled: isCanceled,
      approve: (req) =>
        host.requestToolApproval(req, subagentRequestId, t("Субагент «{{name}}»", { name: rawName })),
      onActivity: (event) => {
        if(event.agentBrowser)host.setChats(current=>current.map(chat=>chat.id===subagentChatId?{...chat,agentBrowserUsed:true,agentBrowserId:event.agentBrowser!.id}:chat.id===host.parentChatId?{...chat,agentBrowserUsed:true}:chat));
        if(event.testEnvironment)host.setChats(current=>current.map(chat=>chat.id===subagentChatId?{...chat,testEnvironmentUsed:true,testEnvironmentId:event.testEnvironment!.id,testEnvironmentRevision:event.testEnvironment!.revision,testEnvironmentProjectId:projectId}:chat.id===host.parentChatId?{...chat,testEnvironmentUsed:true}:chat));
        if (event.kind !== "reasoning") {
          stepCount = assistantActivity.filter((e) => e.kind !== "reasoning").length + 1;
        }
        if (event.artifact && !collectedArtifacts.some((a) => a.id === event.artifact!.id)) {
          collectedArtifacts.push(event.artifact);
        }
        if (event.sources?.length) {
          for (const src of event.sources) {
            if (src.url && !collectedSources.some((s) => s.url === src.url)) {
              collectedSources.push(src);
            }
          }
        }
        if (event.status === "completed" && event.actionState === "verified") {
          const isWriteTool =
            event.kind === "edit" ||
            [
              "write_file",
              "edit_file",
              "apply_patch",
              "create_directory",
              "delete_path",
              "create_document",
              "create_spreadsheet",
            ].includes(event.toolName ?? "");
          if (isWriteTool) {
            host.onProjectFilesChanged?.();
            const targetPath = event.filePath || event.artifact?.name;
            if (targetPath) {
              if (event.toolName === "write_file" || event.toolName === "create_document" || event.toolName === "create_spreadsheet") {
                filesCreated.add(targetPath);
              } else {
                filesModified.add(targetPath);
              }
            }
          }
        } else if (event.status === "failed" && event.toolName) {
          const errLine = `${event.toolName}: ${(event.evidence?.reason ?? event.title).slice(0, 140)}`;
          if (!toolErrors.includes(errLine) && toolErrors.length < 10) {
            toolErrors.push(errLine);
          }
        }
        mergeAgentActivity(assistantActivity, event);
        scheduleSync("running");
      },
      onUpdate: (chunk) => {
        if (isCanceled()) return;
        const ts = Date.now();
        if (chunk.contextTokens) {
          liveContext = Math.max(liveContext, chunk.contextTokens);
        }
        if (chunk.resetContent) {
          answer = "";
          if (reasoningEvent) {
            reasoningEvent.status = "completed";
            reasoningEvent.finishedAt = ts;
            reasoningEvent = undefined;
          }
        }
        if (chunk.thinking) {
          thinking += chunk.thinking;
          if (!reasoningEvent) {
            reasoningEvent = {
              id: crypto.randomUUID(),
              kind: "reasoning",
              title: t("Рассуждение"),
              detail: "",
              startedAt: ts,
              status: "running",
            };
            assistantActivity.push(reasoningEvent);
          }
          reasoningEvent.detail = (reasoningEvent.detail ?? "") + chunk.thinking;
        }
        if (chunk.content) {
          answer += chunk.content;
        }
        if (chunk.done && reasoningEvent) {
          reasoningEvent.status = "completed";
          reasoningEvent.finishedAt = ts;
        }
        scheduleSync("running");
      },
      onMessageParent: (message, status) => {
        messagesToParent.push({
          id: crypto.randomUUID(),
          text: message,
          status: status ?? "info",
          sentAt: Date.now(),
        });
        syncChildChat("running");
      },
    });

    if (finalUpdate.content) answer = finalUpdate.content;
    if (!answer.trim() && messagesToParent.length > 0) {
      answer = messagesToParent[messagesToParent.length - 1]!.text;
    }
    if (finalUpdate.promptTokens || finalUpdate.outputTokens) {
      liveContext = Math.max(liveContext, finalUpdate.promptTokens + finalUpdate.outputTokens);
    }
    if (finalUpdate.thinking) thinking = finalUpdate.thinking;
    void thinking;
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    const finishedAt = Date.now();
    syncChildChat("completed", undefined, finishedAt);
    const createdList = [...filesCreated];
    const modifiedList = [...filesModified].filter((p) => !filesCreated.has(p));
    return {
      subagentId: subagentChatId,
      chatId: subagentChatId,
      name: rawName,
      model: targetModel,
      modelDisplayName: targetDisplayName,
      effort,
      contextLimit,
      status: "completed",
      completed: true,
      filesCreated: createdList,
      filesModified: modifiedList,
      toolErrors,
      answer: answer.trim().slice(0, 1000),
      messagesToParent: messagesToParent.slice(-5).map((m) => ({
        ...m,
        text: m.text.slice(0, 400),
      })),
      artifacts: collectedArtifacts,
      ...(collectedImages.length > 0 ? { generatedImages: collectedImages } : {}),
      note:
        createdList.length || modifiedList.length
          ? "Subagent has finished execution. Report the verified results and created/modified files to the user; do not say it is still running."
          : "Subagent has finished execution. Report the actual outcome above to the user; do not claim it is still running or that files were written if none are listed.",
    };
  } catch (err) {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    const stopped = isCanceled();
    const errorText = err instanceof Error ? err.message : String(err);
    const finalStatus: SubagentStatus = stopped ? "stopped" : "failed";
    const finishedAt = Date.now();
    if (reasoningEvent && reasoningEvent.status === "running") {
      reasoningEvent.status = "interrupted";
      reasoningEvent.finishedAt = finishedAt;
    }
    syncChildChat(finalStatus, stopped ? undefined : errorText, finishedAt);
    if (stopped && parentCanceled()) {
      throw err;
    }
    return {
      subagentId: subagentChatId,
      chatId: subagentChatId,
      name: rawName,
      model: targetModel,
      modelDisplayName: targetDisplayName,
      effort,
      contextLimit,
      status: finalStatus,
      completed: false,
      filesCreated: [...filesCreated],
      filesModified: [...filesModified].filter((p) => !filesCreated.has(p)),
      toolErrors: [...toolErrors, errorText.slice(0, 200)],
      answer: answer.trim().slice(0, 1000),
      messagesToParent: messagesToParent.slice(-5).map((m) => ({
        ...m,
        text: m.text.slice(0, 400),
      })),
      artifacts: collectedArtifacts,
      ...(collectedImages.length ? { generatedImages: [...collectedImages] } : {}),
      error: t(errorText),
      note: `Subagent did not complete (status=${finalStatus}). Report the actual error/status to the user.`,
    };
  } finally {
    unregisterActiveQueue(subagentChatId);
    queue.unregister(subagentChatId);
    host.resolveToolApproval(false, subagentRequestId);
    if (toolsPrepared) {
      void invoke("finish_agent_tools", { requestId: subagentRequestId }).catch(() => {});
    }
    if (modelRegistered) {
      void invoke("finish_model_task", { requestId: subagentRequestId }).catch(() => {});
    }
    releaseSlot?.();
  }
}
