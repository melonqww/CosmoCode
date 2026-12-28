import type { SubagentModelOption } from "./types";

export function buildSubagentCoordinatorInstruction(options: SubagentModelOption[], parentModel: string): string {
  const localFitting = options
    .filter((o) => o.kind === "local" && o.fitsNow)
    .map((o) => `${o.id}${o.sizeGB ? ` (${o.sizeGB}GB)` : ""}${o.id === parentModel ? " [current]" : ""}`)
    .slice(0, 12);
  const apiModels = options
    .filter((o) => o.kind === "api")
    .map((o) => `${o.id} (${o.providerLabel ?? "API"}${o.isImageGenerator ? ", image generation" : ""})`)
    .slice(0, 16);
  const imageModels = options
    .filter((o) => o.isImageGenerator && o.fitsNow)
    .map((o) => `${o.id} (${o.kind === "api" ? o.providerLabel ?? "API" : "local"})`)
    .slice(0, 10);

  const videoModels=options.filter(o=>o.isVideoGenerator&&o.fitsNow).map(o=>`${o.id} (${o.kind})`);
  const audioModels=options.filter(o=>o.audioKind&&o.fitsNow).map(o=>`${o.id} (${o.audioKind}, ${o.kind})`);
  return [
    "\nSubagent delegation in the current chat:",
    "- Use spawn_subagent to delegate independent coding, research, analysis, image-generation, audio-generation, video-generation, or document-creation tasks into isolated subagent chats so the main context stays clean.",
    "- Subagents use only tools permitted in their scope; project paths are available only in project chats and report back via message_parent and their final answer. Subagents cannot spawn nested subagents.",
    "- Image generation via subagent: you can delegate image creation to any available image-generation model by passing its model ID, a clear prompt in task, and optional aspectRatio, resolution, size, quality, outputFormat, or imageCount (1-4). Generated images are saved in the subagent chat, returned to you, and shown automatically at the top of your reply.",
    "- Audio generation via subagent: choose an explicit supported music or sound model listed below; use an original prompt in task, optional audioDuration, audioCount (local only), and outputFormat (only supported settings). Audio is generated and stored in the isolated child chat and linked to the parent reply. Never choose a speech or chat model for music/SFX.",
    "- Video generation: choose a listed video model and provide an original text prompt; optionally forward exactly one permitted image reference. Optional videoFrames, videoFps, videoDuration, videoCount, resolution and aspectRatio respect model capabilities. Video output is stored in the child, linked to the parent, and is not analyzed as input.",
    videoModels.length?`- Available video models: ${videoModels.join(", ")}`:"",
    audioModels.length?`- Available audio-generation models: ${audioModels.join(", ")}`:"",
    "- Each subagent runs in its own isolated context window and memory. Only a compact summary, modified file list, generated images/audio/video metadata, and message_parent notes are returned to you.",
    "- You may choose any available model, contextLimit (strictly one of: 16000, 32000, 64000, 96000, 128000, 192000, 256000), and files (project paths or filenames of attachments from earlier messages in this chat) for each subagent.",
    "- Thinking controls: for toggle-only thinking models (e.g. Qwen3.5 4B/9B), pass thinking: true or false (do not pass effort). For models with discrete effort levels (e.g. Qwen 4 35B or level-capable API models), pass effort ('minimal'|'low'|'medium'|'high'|'xhigh').",
    "- spawn_subagent waits until the subagent finishes and returns its final status and file changes. Never claim a finished subagent is still running.",
    "- API subagents can run in parallel; local subagents run sequentially in a memory-safe queue. Delegating to a different local model temporarily unloads the parent model while the subagent runs and reloads it afterward. If delegation fails due to insufficient memory, complete the task directly without delegating.",
    localFitting.length ? `- Fitting local models: ${localFitting.join(", ")}` : "",
    apiModels.length ? `- Enabled API models: ${apiModels.join(", ")}` : "",
    imageModels.length ? `- Available image-generation models: ${imageModels.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

