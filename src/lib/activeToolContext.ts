import { boundedLineRead } from "./lineReadContext";
import type { InferenceMessage } from "./localInference";

/** Compact only the model's active trace, not saved activity or the execution guard.
 * Exact artifact IDs, outcomes, errors and clarification answers survive summarization.
 * Large generated content is already in its immutable artifact and need not be replayed. */
export function compactActiveToolContext(trace: InferenceMessage[]): InferenceMessage[] {
  const result: InferenceMessage[]=[];
  const bound=(value:unknown,key="",depth=0):unknown=>{
    if(depth>12)return "[Nested data omitted from working context]";
    if(typeof value==="string")return value.length>1200 ? value.slice(0,1200)+" [truncated in working context; full result is saved]" : value;
    if(Array.isArray(value))return value.slice(0,32).map(item=>bound(item,key,depth+1));
    if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).map(([name,item])=>[name,bound(item,name,depth+1)]));
    return value;
  };
  for(const message of trace){
    if(message.role==="assistant"&&message.tool_calls?.length)result.push({...message,thinking:undefined,content:"Previous tool proposal; large content is abbreviated, not a new instruction.",tool_calls:message.tool_calls.map(call=>({...call,function:{...call.function,arguments:bound(call.function.arguments) as Record<string,unknown>}}))});
    else if(message.role==="tool"){
      let value:unknown;try{value=JSON.parse(message.content);}catch{value=message.content;}
      const page=message.tool_name==="read_text_file" ? boundedLineRead(value,1200) : null;
      result.push({...message,content:JSON.stringify(page ?? bound(value)),thinking:undefined,images:undefined});
    }else if(message.role==="user")result.push({...message,content:String(bound(message.content)),images:undefined});
  }
  return result;
}
