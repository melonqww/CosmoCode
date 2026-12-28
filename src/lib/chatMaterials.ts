import type {VideoRecord} from "./video";
import type { Message, Attachment } from "../types/workspace";
import type { DocumentArtifact } from "./chatLifecycle";
import type { GeneratedImageRecord } from "./imageGeneration";
import type {AudioRecord} from "./audio";

export type ChatMaterial = {key:string;name:string;date:number;origin:"user"|"model";model:string;kind:"image"|"document"|"video"|"audio"|"other";image?:GeneratedImageRecord;audio?:AudioRecord;video?:VideoRecord;document?:DocumentArtifact;attachment?:Attachment};
export function collectChatMaterials(messages:Message[],stored:GeneratedImageRecord[]=[],chatId="",storedAudio:AudioRecord[]=[],storedVideo:VideoRecord[]=[]):ChatMaterial[] {
  const entries=new Map<string,ChatMaterial>();
  for(const [messageIndex,message] of messages.entries()){
    if(message.supersededBy)continue;
    const date=message.sentAt??0;
    for(const video of [...(message.generatedVideo??[]),...(message.activity??[]).flatMap(e=>e.subagent?.generatedVideo??[])])entries.set("video:"+video.path,{key:"video:"+video.path,name:video.prompt||video.path,date:video.createdAt||date,origin:"model",model:video.model,kind:"video",video});
    for(const audio of [...(message.generatedAudio??[]),...(message.activity??[]).flatMap(e=>e.subagent?.generatedAudio??[])])entries.set("audio:"+audio.path,{key:"audio:"+audio.path,name:audio.prompt||audio.path,date:audio.createdAt||date,origin:"model",model:audio.model,kind:"audio",audio});
    for(const image of [...(message.generatedImages??[]),...(message.activity??[]).flatMap(e=>e.subagent?.generatedImages??[])])entries.set(image.path,{key:image.path,name:image.prompt||image.path.split("/").pop()||"",date:image.createdAt||date,origin:image.editedByUser||image.userProvided?"user":"model",model:image.model||"",kind:"image",image});
    for(const event of message.activity??[]){
      for(const document of [...(event.artifact?[event.artifact]:[]),...(event.subagent?.artifacts??[])])entries.set("doc:"+document.id,{key:"doc:"+document.id,name:document.name,date:document.createdAt||date,origin:"model",model:document.model||(event.subagent?.artifacts?.some(a=>a.id===document.id)?event.subagent.model:message.model)||"",kind:"document",document});
    }
    for(const [index,attachment] of (message.attachments??[]).entries()){
      const key=`attachment:${message.id??messageIndex}:${index}`;
      const image=attachment.type.startsWith("image/")?{id:key,path:attachment.dataUrl,mimeType:attachment.type,format:attachment.type.slice(6).toUpperCase(),model:"",prompt:attachment.name,createdAt:date}:undefined;
      const kind=image?"image":attachment.type.startsWith("video/")?"video":attachment.type.startsWith("audio/")?"audio":/\.(pdf|docx?|pptx?|xlsx?|csv|tsv|md|txt)$/i.test(attachment.name)?"document":"other";
      entries.set(key,{key,name:attachment.name,date,origin:"user",model:"",kind,attachment,image});
    }
  }
  const folder=chatId.replace(/[^a-zA-Z0-9_-]/g,"").slice(0,64)||"chat";
  for(const video of Array.isArray(storedVideo)?storedVideo:[]){if(video.path.split("/")[0]!==chatId)continue;const key="video:"+video.path;entries.set(key,{key,name:video.prompt||video.path,date:video.createdAt,origin:"model",model:video.model,kind:"video",video});}
  for(const audio of Array.isArray(storedAudio)?storedAudio:[]){if(!chatId||audio.path.split('/')[0]!==chatId)continue;const key="audio:"+audio.path;entries.set(key,{key,name:audio.prompt||audio.path,date:audio.createdAt,origin:"model",model:audio.model,kind:"audio",audio});}
  for(const image of stored){
    // A shared global library must not leak another chat's files into this panel.
    if(!chatId||image.path.split("/")[0]!==folder||entries.has(image.path))continue;
    if(image.userProvided&&messages.some(message=>message.attachments?.some(attachment=>attachment.name===image.prompt)))continue;
    entries.set(image.path,{key:image.path,name:image.prompt||image.path.split("/").pop()||"",date:image.createdAt,origin:(image.editedByUser||image.userProvided)?"user":"model",model:image.model||"",kind:"image",image});
  }
  return [...entries.values()];
}
export type MaterialFilters={order:"newest"|"oldest";kind:string;model:string;origin:string};
export function filterChatMaterials(materials:ChatMaterial[],filters:MaterialFilters):ChatMaterial[]{
 return materials.filter(item=>(filters.kind==="all"||item.kind===filters.kind)&&(filters.origin==="all"||item.origin===filters.origin)&&(filters.model==="all"||(filters.model==="unknown"?!item.model:item.model===filters.model))).sort((a,b)=>(filters.order==="newest"?b.date-a.date:a.date-b.date)||a.key.localeCompare(b.key));
}
