import {summarizeCost,type TokenUsage} from "../tokenUsage";
type ImageBudgetChat={id:string;parentChatId?:string;tokenUsage?:TokenUsage[]};
/** Shared image budget accounting for the main chat and subagents. */
export function imageBudgetState(chats:ImageBudgetChat[],parentId:string){
 const usage=chats.filter(c=>c.id===parentId||c.parentChatId===parentId).flatMap(c=>c.tokenUsage??[]);
 return {spent:summarizeCost(usage).value??0,unknownImageCost:usage.some(r=>r.purpose==="image_generation"&&summarizeCost([r]).value===null)};
}
