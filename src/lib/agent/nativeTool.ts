import { documentImageReferences } from "../documentImageReferences";
import { invoke } from "@tauri-apps/api/core";
import { marked } from "marked";
import { sanitizeNoteHtml } from "../personalNotes";
import { t } from "../../i18n";
import { outcome } from "../../../tools/tool-contracts.mjs";
import type { ToolSource, DocumentArtifact } from "../chatLifecycle";
import type { ToolPolicy, ToolExecutionContext } from "./contracts";

// Native policy is queried for every attempt; approval is bound to its reviewed paths.
export async function executeNativeTool(context: ToolExecutionContext & { pendingParentWrites: Map<string, string> }): Promise<string> {
  const { options, name, event, guard, onAttempt, onFailure, pendingParentWrites } = context;
  let args = context.args;
  try {
    if (["create_document","edit_document"].includes(name) && options.materialScope) args=documentImageReferences(args,options.materialScope.images);
  } catch(error) { onFailure("invalid_arguments",false); throw error; }
  if(name==="place_saved_image"&&options.materialScope){
    const scope=options.materialScope;
    if(!scope.images.some(image=>image.id===args.imageId))throw Error("Image is not part of this chat. Select a saved chat image ID.");
    if(args.targetKind==="document"&&!scope.documentIds.includes(String(args.targetId)))throw Error("Target document is not part of this chat. Create or select a chat document first.");
    if(args.targetKind==="note"&&!scope.allowNotes)throw Error("The user has not requested a note target. Use a chat document or ask about the destination.");
  }
  let output: string;
  const writePathKey = (value: string) => {
    const normalized = value.replace(/\\/g, "/");
    return /^[a-z]:\//i.test(normalized) ? normalized.toLowerCase() : normalized;
  };
  const policy = await invoke<ToolPolicy>("agent_tool_policy", {
    requestId: options.requestId,
    name,
    args,
  });
  if (options.canceled()) throw Error("Генерация остановлена");
  const deniedPath = guard.check(name, args, policy.paths);
  if (deniedPath) {
    const kind = /отказал/iu.test(deniedPath)
      ? "refused"
      : /неизвестен/iu.test(deniedPath)
        ? "uncertain"
        : "repeat_blocked";
    onFailure(kind, guard.blocked());
    throw Error(deniedPath);
  }
  guard.begin(name, args);
  onAttempt();
  const repeated = options.repeatedAction?.(name, args) === true,
    requiresApproval = policy.requiresApproval || repeated;
  let approved = false;
  if (requiresApproval)
    approved = await options.approve({
      name,
      args,
      reason: repeated
        ? t("Это действие уже успешно выполнялось до редактирования запроса. Разрешить повтор?")
        : policy.reason,
      paths: policy.paths,
      outsidePaths: policy.outsidePaths,
    });
  if (options.canceled()) throw Error("Генерация остановлена");
  if (requiresApproval && !approved) {
    guard.deny(name, args, policy.paths);
    event.actionState = "denied";
    event.status = "failed";
    output = JSON.stringify({
      error: "User refused. Do not repeat the action or bypass the refusal with another tool.",
      executed: false,
      actionState: "denied",
    });
  } else {
    if (approved) {
      event.actionState = "approved";
      options.onActivity({ ...event });
    }
    event.actionState = "executing";
    options.onActivity({ ...event });
    if(name.startsWith("agent_browser_")&&typeof window!=="undefined")window.dispatchEvent(new CustomEvent("cosmocode-agent-browser-changed"));
    const noteDraft =
      name === "create_personal_note"
        ? {
            id: crypto.randomUUID(),
            html: sanitizeNoteHtml(marked.parse(String(args.content), { async: false })),
            fileIds: (Array.isArray(args.attachments) ? args.attachments : []).map(() =>
              crypto.randomUUID(),
            ),
            chatFiles: Object.fromEntries(
              (Array.isArray(args.attachments) ? args.attachments : [])
                .filter((item) => typeof item.chatFileIndex === "number")
                .map((item) => {
                  const file = options.noteFiles?.[item.chatFileIndex - 1];
                  if (!file) throw Error(t("Файл сообщения недоступен"));
                  return [String(item.chatFileIndex), { name: file.name, dataUrl: file.dataUrl }];
                }),
            ),
            ...options.noteSource,
          }
        : undefined;
    const result = await invoke<Record<string, unknown>>("execute_agent_tool", {
      noteDraft,
      requestId: options.requestId,
      name,
      args,
      approved,
      approvedPaths: approved ? policy.paths : [],
    });
    if(name==="list_image_materials"&&options.materialScope){
      const scope=options.materialScope;
      result.images=(Array.isArray(result.images)?result.images:[]).filter((image:{id?:string})=>scope.images.some(known=>known.id===image.id)).map((image:{id:string})=>({...image,reference:"cosmocode-image:"+encodeURIComponent(image.id)}));
      result.targets=(Array.isArray(result.targets)?result.targets:[]).filter((target:{id?:string;kind?:string})=>target.kind==="document"&&scope.documentIds.includes(target.id??"")||target.kind==="note"&&scope.allowNotes);
      result.scope="Current chat images and document artifacts only";
    }
    if (
      (name === "create_personal_note" || (name==="place_saved_image"&&args.targetKind==="note")) &&
      (result.verification as { status?: string } | undefined)?.status === "verified" &&
      typeof window !== "undefined"
    )
      window.dispatchEvent(new CustomEvent("cosmocode-notes-changed"));
    if(name.startsWith("test_env_")&&typeof result.environmentId==="string"&&result.error==null){event.testEnvironment={id:result.environmentId,revision:typeof result.revision==="string"?result.revision:undefined};}
    if(name.startsWith("test_env_")&&typeof window!=="undefined")window.dispatchEvent(new CustomEvent("cosmocode-test-environment-changed"));
    if(name.startsWith("agent_browser_")&&typeof result.browserId==="string"&&result.error==null){event.agentBrowser={id:result.browserId};}
    if(name.startsWith("agent_browser_")&&typeof window!=="undefined")window.dispatchEvent(new CustomEvent("cosmocode-agent-browser-changed"));
    guard.complete(name, args, result);
    delete result.checkpointEffect;
    const assessment = outcome(name, result);
    if (name === "write_file") {
      const target = policy.paths[0] ?? args.path;
      if (typeof target === "string") {
        const key = writePathKey(target);
        const error = result.error as { code?: string } | undefined;
        const verification = result.verification as { kind?: string; changed?: boolean } | undefined;
        if (result.executed === false && error?.code === "ENOENT" &&
            verification?.kind === "preflight" && verification.changed === false)
          pendingParentWrites.set(key, target);
        else if (assessment.status === "verified") pendingParentWrites.delete(key);
      }
    }
    event.evidence = assessment;
    event.actionState = assessment.status;
    if (assessment.status !== "verified") event.status = "failed";
    if (
      assessment.status === "verified" &&
      ["write_file", "edit_file", "create_directory", "apply_patch", "delete_path"].includes(name) &&
      typeof args.path === "string"
    )
      event.filePath = args.path;
    const found =
      assessment.status === "verified"
        ? Array.isArray(result.results)
          ? result.results
          : typeof result.url === "string"
            ? [result]
            : []
        : [];
    event.sources = found.flatMap((item: Record<string, unknown>): ToolSource[] => {
      if (typeof item.url !== "string") return [];
      try {
        if (!["http:", "https:"].includes(new URL(item.url).protocol)) return [];
      } catch {
        return [];
      }
      return [
        {
          title: typeof item.title === "string" ? item.title : item.url,
          url: item.url,
          image: typeof item.image === "string" ? item.image : undefined,
          license: typeof item.license === "string" ? item.license : undefined,
          licenseUrl: typeof item.license_url === "string" ? item.license_url : undefined,
          author: typeof item.author === "string" ? item.author : undefined,
          attribution: typeof item.attribution === "string" ? item.attribution : undefined,
        },
      ];
    });
    if (name === "run_command" || name === "test_env_run" || name === "test_env_run_program") {
      event.output =
        String(result.stdout ?? "") + (result.stderr ? "\n" + String(result.stderr) : "");
      event.exitCode = typeof result.exitCode === "number" ? result.exitCode : undefined;
    }
    if (name === "process_session") {
      event.output = Array.isArray(result.events)
        ? result.events.map((item: { stream?: string; text?: string }) => (item.stream === "stderr" ? "[stderr] " : "") + (item.text ?? "")).join("")
        : String(result.note ?? result.status ?? "");
      event.exitCode = typeof result.exitCode === "number" ? result.exitCode : undefined;
    }
    const artifact = result.artifact as DocumentArtifact | undefined;
    if (
      assessment.status === "verified" &&
      artifact &&
      typeof artifact.id === "string" &&
      /^[0-9a-f-]{36}$/i.test(artifact.id) &&
      ["pdf", "docx", "pptx", "xlsx", "csv", "tsv"].includes(artifact.format) &&
      typeof artifact.name === "string" &&
      typeof artifact.size === "number"
    )
      {event.artifact = {...artifact,model:options.model};if(options.materialScope&&!options.materialScope.documentIds.includes(artifact.id))options.materialScope.documentIds.push(artifact.id); }
    output = JSON.stringify({ ...result, actionOutcome: assessment }, null, 2);
  }
  return output;
}
