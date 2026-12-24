import type { Chat, Project, Settings } from "../types/workspace";
export type AgentDataAccess = { obsidian?: boolean; attachments?: boolean; materials?: boolean };
export const agentAccessKeys = ["obsidian", "attachments", "materials"] as const;
export const agentAccessLabels = { obsidian:"Obsidian knowledge", attachments:"Chat attachments", materials:"Existing generated materials" } as const;
export const normalizedScopePath=(path:string)=>path.replace(/\\/g,"/").replace(/\/+$/,"").toLowerCase();
export const pathWithinScope=(parent:string,path:string)=>{const p=normalizedScopePath(parent),v=normalizedScopePath(path);return !!p&&(p===v||v.startsWith(p+"/"));};
export const isScopeExcluded=(path:string,exclusions:string[])=>exclusions.some(parent=>pathWithinScope(parent,path));
export function effectiveAgentAccess(project?:Project|null,chat?:Chat|null,settings?:Settings){
  const access=Object.fromEntries(agentAccessKeys.map(key=>[key,project?.agentAccess?.[key]!==false&&chat?.agentAccess?.[key]!==false])) as Required<AgentDataAccess>;
  const excludedPaths=[...new Set([...(project?.agentExcludedPaths??[]),...(settings?.agentExcludedVaultPaths??[])])];
  const restricted=excludedPaths.length>0||agentAccessKeys.some(key=>!access[key]);
  return {access,excludedPaths,restricted};
}
export const restrictionSignature=(scope:ReturnType<typeof effectiveAgentAccess>)=>scope.restricted?JSON.stringify([scope.access,scope.excludedPaths.map(normalizedScopePath).sort()]):"";

export type ScopedMaterialChat={id:string;title:string;allowAttachments?:boolean;allowMaterials?:boolean;autoEligible?:boolean};
export type StorageMaterialScope={chats:{id:string;allowAttachments:boolean;allowMaterials:boolean}[];selectedChatId?:string;allowUploads:boolean;exclusions:string[]};
export function storageMaterialScope(chats:ScopedMaterialChat[],selected:string,exclusions:string[]):StorageMaterialScope{
  const allowed=exclusions.length?[]:chats.filter(chat=>selected?chat.id===selected:chat.autoEligible===true).map(chat=>({id:chat.id,allowAttachments:chat.allowAttachments!==false,allowMaterials:chat.allowMaterials!==false})).filter(chat=>chat.allowAttachments||chat.allowMaterials);
  return {chats:allowed,selectedChatId:selected||undefined,allowUploads:!selected&&!exclusions.length,exclusions};
}
export function storageScopeSignature(scope:StorageMaterialScope){
 return JSON.stringify([scope.selectedChatId??"",scope.allowUploads,scope.chats.map(chat=>[chat.id,chat.allowAttachments,chat.allowMaterials]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))),scope.exclusions.map(normalizedScopePath).sort()]);
}
