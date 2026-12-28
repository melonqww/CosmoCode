import {invoke} from "@tauri-apps/api/core";
import {t} from "../i18n";
import type {InferenceMessage} from "./inference/types";
export type VideoInput={name:string;dataUrl:string;duration?:number};
export const MAX_VIDEO_INPUT_BYTES=12*1024*1024;
export function isVideoAttachment(name:string,type=""){return type.startsWith("video/")||(!type.startsWith("audio/")&&/\.(mp4|webm)$/i.test(name));}
export function videoPayload(dataUrl:string){if(!/^data:video\/(mp4|webm);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)||dataUrl.length>MAX_VIDEO_INPUT_BYTES*4/3+100)throw Error(t("Invalid or oversized video attachment"));return dataUrl;}
export async function validateVideoAttachment(dataUrl:string){return invoke<{mimeType:string;duration:number}>("validate_video_input",{dataUrl:videoPayload(dataUrl)});}
export function currentVideoMessages(messages:InferenceMessage[],purpose:string){const last=messages.reduce((idx,m,i)=>m.role==="user"&&!m.tool_calls?.length?i:idx,-1);return messages.map((m,i)=>{if(!m.videos?.length)return m;if(i===last&&purpose==="chat")return m;return {...m,videos:undefined,content:m.content+"\nPreviously attached video (not transmitted on this request): "+m.videos.map(v=>v.name).join(", ")};});}
export async function checkCurrentVideo(messages:InferenceMessage[]){const rows=messages.flatMap(m=>m.videos??[]);if(rows.length>1)throw Error(t("Attach one video at a time"));for(const video of rows){const info=await validateVideoAttachment(video.dataUrl);video.duration=info.duration;}return rows;}
