import type {StorageMaterialScope} from "../agentAccess";
import { invoke } from "@tauri-apps/api/core";
import { obsidianToolNames, obsidianWrites } from "./catalog";

export type ObsidianToolScope = { vaultPath: string; attachments?: { name: string; dataUrl: string }[]; readOnly?: boolean; materialChatId?: string;storageScope?:StorageMaterialScope; exclusions?:string[]; allowAttachments?:boolean;materialAttachments?:boolean;materialGenerated?:boolean };

// The root comes from the selected vault, never from model arguments.
// Native vault handlers independently validate canonical paths.
export async function executeObsidianTool(name: string, args: Record<string, unknown>, scope: ObsidianToolScope) {
  if (!scope.vaultPath) throw Error("Obsidian Vault unavailable");
  if (!obsidianToolNames.has(name)) throw Error("Unknown Obsidian tool");
  if (scope.readOnly && obsidianWrites.has(name)) throw Error("Obsidian write is unavailable in read-only execution");
  const exclusions=scope.exclusions??[];
  const scopedInvoke=<T>(action:string,args:Record<string,unknown>)=>invoke<T>("obsidian_agent_vault",{root:scope.vaultPath,exclusions,action,args});
  let title = name;
  let result: Record<string, unknown> | undefined;
  let mutatedPath: string | null = null;
  if (name === "obsidian_list_app_materials") {
    if(!scope.storageScope)throw Error("Storage is unavailable in this scope.");
    result=await invoke<Record<string,unknown>>("obsidian_search_storage",{scope:scope.storageScope,query:String(args.query??""),kind:String(args.kind??"all")});
    title="Search Storage";
  } else if (name === "obsidian_attach_app_material") {
    if(!scope.storageScope)throw Error("Storage is unavailable in this scope.");
    result=await invoke<Record<string,unknown>>("obsidian_attach_storage_material",{root:scope.vaultPath,scope:scope.storageScope,materialId:String(args.materialId??""),notePath:String(args.notePath??""),caption:String(args.caption??""),exclusions});
    mutatedPath=String(result.notePath);title="Attach Storage material";
  } else if (name === "obsidian_list_notes") {
    const listing = await scopedInvoke<{
      vaultName: string;
      entries: Array<{ name: string; relativePath: string; isDirectory: boolean }>;
    }>("list", {});
    result = {
      vaultName: listing.vaultName,
      totalEntries: listing.entries.length,
      folders: listing.entries.filter((e) => e.isDirectory).map((e) => e.relativePath),
      entries: listing.entries
        .slice(0, 250)
        .map((e) => ({ path: e.relativePath, isDirectory: e.isDirectory })),
    };
    title = "Список заметок Obsidian";
  } else if (name === "obsidian_search_notes") {
    const hits = await scopedInvoke<Array<{ relativePath: string; excerpt: string; startLine:number;endLine:number;relatedPaths:string[] }>>(
      "search",
      { query: String(args.query ?? "") },
    );
    result = { hits: hits.slice(0, 10).map(({relativePath,excerpt,startLine,endLine,relatedPaths})=>({relativePath,excerpt,startLine,endLine,relatedPaths})) };
    title = "Поиск в Obsidian";
  } else if (name === "obsidian_read_note") {
    const content = await scopedInvoke<string>("read", {
      relativePath: String(args.relativePath ?? ""),
      startLine: args.startLine,endLine:args.endLine,
    });
    result = {
      relativePath: String(args.relativePath ?? ""),
      ...(args.startLine ? {startLine:args.startLine,endLine:args.endLine??args.startLine}:{}),
      content: content.slice(0, 32000),
      truncated: content.length > 32000,
    };
    title = "Чтение заметки Obsidian";
  } else if (name === "obsidian_write_note") {
    const savedPath = await scopedInvoke<string>("write", {
      relativePath: String(args.relativePath ?? ""),
      content: String(args.content ?? ""),
    });
    mutatedPath = savedPath;
    result = { saved: true, relativePath: savedPath };
    title = "Запись заметки Obsidian";
  } else if (name === "obsidian_append_note") {
    const rel = String(args.relativePath ?? "");
    const addition = String(args.addition ?? "");
    const savedPath = await scopedInvoke<string>("append", { relativePath: rel, addition });
    mutatedPath = savedPath;
    result = { appended: true, relativePath: savedPath };
    title = "Дополнение заметки Obsidian";
  } else if (name === "obsidian_create_folder") {
    const created = await scopedInvoke<string>("mkdir", {
      relativePath: String(args.relativePath ?? ""),
    });
    mutatedPath = created;
    result = { created: true, relativePath: created };
    title = "Создание папки Obsidian";
  } else {
    const notePath = String(args.notePath ?? "");
    const wanted = String(args.attachmentName ?? "").trim().toLowerCase();
    const caption = String(args.caption ?? "").trim();
    const available = scope.attachments ?? [];
    const matches=wanted?available.filter(item=>item.name.trim().toLowerCase()===wanted):available;
    const chosen=matches.length===1?matches[0]:undefined;
    if(!chosen?.dataUrl)throw Error(wanted?"That exact attachment name was not found or is ambiguous; do not substitute another image.":"Choose one exact attached image name before attaching it.");
    if(scope.allowAttachments===false)throw Error("Attachments are disabled in this scope.");
    result=await invoke<Record<string,unknown>>("obsidian_attach_inline_agent",{root:scope.vaultPath,exclusions,notePath,filename:chosen.name||"image.png",dataBase64:chosen.dataUrl,caption});
    mutatedPath=String(result.notePath);
    title = "Прикрепление фото к заметке";
  }
  if (!result) throw Error("Unknown Obsidian tool");
  if (mutatedPath && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("cosmocode-obsidian-changed", { detail: { root: scope.vaultPath, path: mutatedPath } }));
  }
  result.verification = { status: "verified" };
  return { result, mutatedPath, title };
}
