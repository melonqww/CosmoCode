import {summarizeCost,type TokenUsage} from "../tokenUsage";
type ImageBudgetChat={id:string;parentChatId?:string;tokenUsage?:TokenUsage[]};
/** Shared image budget accounting for the main chat and subagents. */
export const unknownMediaCost=(r:TokenUsage)=>["image_generation","video_generation","audio_generation"].includes(r.purpose)&&(r.source==="api"||r.model.startsWith("api:"))&&summarizeCost([r]).value===null;
export function imageBudgetState(chats:ImageBudgetChat[],parentId:string){
 const usage=chats.filter(c=>c.id===parentId||c.parentChatId===parentId).flatMap(c=>c.tokenUsage??[]);
 return {spent:summarizeCost(usage).value??0,unknownImageCost:usage.some(unknownMediaCost)};
}
