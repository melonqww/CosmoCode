// Production loop + real local CPU mini, isolated real Node filesystem.
// The initial mistaken path is injected; native IPC and user projects are not used.
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
const dir='tests/.task-runtime/recovery-real';await mkdir(dir,{recursive:true});
await build({entryPoints:['src/lib/agentTools.ts'],outfile:dir+'/check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-ipc',setup(b){b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:'export class Channel {onmessage=()=>{}};export const invoke=(...args)=>globalThis.recoveryIPC(...args)',loader:'js'}));b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'labels'}));b.onLoad({filter:/.*/,namespace:'labels'},()=>({contents:'export const t=s=>s',loader:'js'}));}}]});
const {runWithTools}=await import('../../'+dir+'/check.mjs');
const root=path.resolve(dir,'project-'+Date.now());await mkdir(root,{recursive:true});
await writeFile(path.join(root,'README.md'),'# Recovery fixture\nЕдинственный маркер проекта: COSMO-RECOVERY-42.\n');
const report={model:'qwen3.5:4b',root,scope:'Injected wrong initial path; real CPU mini; production loop, isolated Node filesystem, no native IPC',calls:[],reads:[],passed:false};
globalThis.recoveryIPC=async(name,args)=>{
 if(name==='skills_list')return {installed:[],custom:[],damaged:[]};if(name==='mcp_index')return [];
 if(name==='count_local_tokens')return {tokens:Math.ceil(JSON.stringify(args.text??args.messages??'').length/3),estimated:true};
 if(name==='agent_tool_policy')return {requiresApproval:false,paths:[args.args.path],outsidePaths:[],unconfinedCommand:false};
 if(name==='execute_agent_tool'){
  assert(['read_text_file','list_directory'].includes(args.name));
  const target=path.resolve(root,args.args.path);assert(target===root||target.startsWith(root+path.sep),'Test path must stay in fixture project');
  report.reads.push({tool:args.name,path:args.args.path});
  try{return args.name==='read_text_file'?{content:await readFile(target,'utf8')}:{entries:await readdir(target)};}
  catch(error){return {executed:false,error:{code:error.code,message:error.message}};}
 }
 if(name!=='local_chat')throw Error('Unexpected IPC: '+name);
 assert.equal(args.request.purpose,'chat');assert(report.calls.length<6,'Bounded real-model test');
 let output;const start=Date.now(),injected=report.calls.length===0;
 if(injected)output={content:'',toolCalls:[{function:{name:'read_text_file',arguments:{path:'docs/README.md'}}}]};
 else{
  const response=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:report.model,messages:args.request.messages,tools:args.request.tools,stream:false,think:false,options:{num_ctx:8192,num_predict:768,num_gpu:0,temperature:0},keep_alive:'2m'}),signal:AbortSignal.timeout(120000)});
  if(!response.ok)throw Error('Ollama '+response.status);const result=await response.json();output={content:result.message.content??'',toolCalls:result.message.tool_calls??[],doneReason:result.done_reason};
 }
 output={thinking:'',done:true,promptTokens:10,outputTokens:5,doneReason:'stop',stage:'answer',resetContent:false,contextTokens:15,...output};
 report.calls.push({injected,milliseconds:Date.now()-start,content:output.content,tools:output.toolCalls});console.log(report.calls.length,JSON.stringify(output.toolCalls.length?output.toolCalls:output.content));args.onEvent.onmessage(output);return output;
};
try{
 const result=await runWithTools({query:'Прочитай файл README.md проекта и сообщи единственный маркер из него.',requestId:'recovery-real',model:report.model,profile:'qwen3.5:4b',messages:[{role:'user',content:'Прочитай README.md проекта и сообщи единственный маркер из него. Все пути инструментов относительны к папке проекта.'}],limit:8192,budget:768,effort:'Минимальное',catalog:{tools:['read_text_file','list_directory'].map(name=>({type:'function',function:{name,description:name==='read_text_file'?'Read a UTF-8 project file.':'List a project directory. Use . for the root.',parameters:{type:'object',properties:{path:{type:'string'}},required:['path'],additionalProperties:false}}})),status:[]},canceled:()=>false,approve:async()=>true,onUpdate(){},onActivity(){}});
 assert.equal(report.reads.filter(r=>r.path==='docs/README.md').length,1,'Wrong path must not be retried unchanged');
 assert.equal(report.reads.filter(r=>r.tool==='read_text_file'&&path.resolve(root,r.path)===path.join(root,'README.md')).length,1);
 assert(result.content.includes('COSMO-RECOVERY-42'));report.final=result.content;report.passed=true;
}finally{await writeFile(dir+'/real-results.json',JSON.stringify(report,null,2));}
console.log('Real mini recovered from missing path without repeating failed read');
