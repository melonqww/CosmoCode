export class Channel { onmessage=()=>{}; }
export async function invoke(name,args){
 const mock=globalThis.agentMock;
 if(mock){mock.log.push({name,args});if(name==='count_local_tokens')return {tokens:Math.ceil(JSON.stringify(args.text??args.messages??'').length/3),estimated:true};
 if(name==='local_chat'||name==='api_stream_chat'){const response={content:'',thinking:'',done:true,promptTokens:10,outputTokens:5,doneReason:'stop',stage:'answer',resetContent:false,contextTokens:15,...(mock.responses.shift()??{})};args.onEvent.onmessage(response);if(mock.failAfterEvent)throw Error(mock.failAfterEvent);return response;}
 if(name==='agent_tool_policy')return typeof mock.policy==='function'?mock.policy(args):mock.policy??{requiresApproval:false,reason:'test',paths:[args.args.path??''],outsidePaths:[],unconfinedCommand:false};
 if(name==='execute_agent_tool'){mock.executed++;return typeof mock.result==='function'?mock.result(args):structuredClone(mock.result??{content:[{type:'text',text:'fixture'}]});}
 throw Error('Unexpected IPC: '+name);}
 if(name==='count_local_tokens')return {tokens:Math.ceil(JSON.stringify(args.text??args.messages??'').length/3),estimated:true};
 if(name==='local_chat'){const toolReply=args.request.messages.find(m=>m.role==='tool');const response={content:toolReply?'Значение: fixture':'',thinking:'',done:true,promptTokens:10,outputTokens:5,doneReason:'stop',stage:'answer',resetContent:false,contextTokens:15,toolCalls:toolReply?[]:[{function:{name:'read_text_file',arguments:{path:'sample.ts'}}}]};args.onEvent.onmessage(response);return response;}
 if(name==='agent_tool_policy')return {requiresApproval:true,reason:'test',paths:['sample.ts'],outsidePaths:[],unconfinedCommand:false};
 if(name==='execute_agent_tool'){globalThis.toolExecuted=(globalThis.toolExecuted||0)+1;return globalThis.toolResult??{content:[{type:'text',text:'fixture'}]};}throw Error(name);
}
