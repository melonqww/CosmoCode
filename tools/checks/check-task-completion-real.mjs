// Real local mini + production tool loop; isolated Node file/skill storage,
// not the native IPC bridge and never the user's profile. First promise is injected.
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {build} from 'esbuild';
import path from 'node:path';
const dir='tests/.task-runtime/completion-real';await mkdir(dir,{recursive:true});
await build({stdin:{contents:"export {runWithTools} from './src/lib/agentTools';export {collectTaskIntent,activeTaskPrompt} from './src/lib/activeTask';export {UserQuestionSession} from './src/lib/userQuestions';",resolveDir:process.cwd()},outfile:dir+'/check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-ipc',setup(b){b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:'export class Channel {onmessage=()=>{}};export const invoke=(...args)=>globalThis.completionIPC(...args)',loader:'js'}));b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'labels'}));b.onLoad({filter:/.*/,namespace:'labels'},()=>({contents:'export const t=s=>s',loader:'js'}));}}]});
const {runWithTools,collectTaskIntent,activeTaskPrompt,UserQuestionSession}=await import('../../'+dir+'/check.mjs');
globalThis.window={dispatchEvent(){}};
const clarificationCheck=process.argv.includes('--clarifications');
const model='qwen3.5:4b',report={model,scope:clarificationCheck?'CPU mini, clear versus underspecified task; real questions; isolated Node skill storage, native IPC not tested':'CPU mini; injected premature draft; production main loop; isolated Node filesystem, native IPC not tested',scenarios:[]};
let scenario;
globalThis.completionIPC=async(name,args)=>{
 if(name==='skills_list')return {installed:[],custom:[],damaged:[]};if(name==='mcp_index')return [];
 if(name==='count_local_tokens')return {tokens:Math.ceil(JSON.stringify(args.text??args.messages??'').length/3),estimated:true};
 if(name==='skills_create_policy')return {requiresApproval:false};
 if(name==='agent_tool_policy')return {requiresApproval:false,paths:['result.md'],outsidePaths:[],unconfinedCommand:false};
 if(name==='execute_agent_tool'||name==='skills_create'){
  let file,content;
  if(name==='execute_agent_tool'){assert.equal(args.name,'write_file');assert.equal(args.args.path,'result.md');file=path.join(scenario.root,'result.md');content=args.args.content;}
  else{if(!clarificationCheck)assert.equal(args.input.id,'extract-emails');else assert(/^[a-z][a-z0-9-]{0,47}$/.test(args.input.id));scenario.skillId=args.input.id;file=path.join(scenario.root,'SKILL.md');content=args.input.instructions;}
  await writeFile(file,content);assert.equal(await readFile(file,'utf8'),content);scenario.saves++;
  return {id:name==='skills_create'?scenario.skillId:undefined,path:file,created:true,verification:{status:'verified'}};
 }
 if(name!=='local_chat')throw Error('Unexpected test IPC: '+name);
 assert.equal(args.request.purpose,'chat');assert(scenario.calls.length<(clarificationCheck?8:5),'Model call limit exceeded');
 let output;
 const started=Date.now();
 const injected=!scenario.calls.length&&!clarificationCheck;
 if(injected)output={content:scenario.draft,toolCalls:[],done:true};
 else{
  const response=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model,messages:args.request.messages,tools:args.request.tools,stream:false,think:false,options:{num_ctx:8192,num_predict:1024,num_gpu:0,temperature:0},keep_alive:'2m'}),signal:AbortSignal.timeout(120000)});
  if(!response.ok)throw Error('Ollama '+response.status);const result=await response.json();
  output={content:result.message.content??'',toolCalls:result.message.tool_calls??[],done:result.done,promptTokens:result.prompt_eval_count??0,outputTokens:result.eval_count??0,doneReason:result.done_reason};
 }
 output={thinking:'',promptTokens:10,outputTokens:5,doneReason:'stop',stage:'answer',resetContent:false,contextTokens:15,...output};
 scenario.calls.push({injected,milliseconds:Date.now()-started,content:output.content,tools:output.toolCalls});
 console.log(scenario.name,scenario.calls.length,JSON.stringify(output.toolCalls.length?output.toolCalls:output.content.slice(0,180)));
 args.onEvent.onmessage(output);return output;
};
try{
 for(const kind of clarificationCheck?(process.argv.includes('--ambiguous-only')?['ambiguous']:['clear','ambiguous']):['file','skill']){
  const goal=kind==='clear'?'Создай скилл: извлекай email-адреса из текста пользователя и возвращай уникальный список. Не отправляй письма.':kind==='ambiguous'?'Создай скилл для работы с адресами.':kind==='file'?'Создай файл result.md с единственной строкой Hello. Папка проекта уже известна.':'Создай личный скилл extract-emails: извлекай email из текста пользователя и возвращай уникальный список, без отправки писем. Имя Extract emails, команда extract-emails согласованы. Сразу сохрани через create_skill.';
  const state=collectTaskIntent(undefined,[{id:'user',position:0,text:goal}]);
  scenario={name:kind,root:path.resolve(dir,kind+'-'+Date.now()),draft:kind==='file'?'Теперь сохраню файл.':'Сейчас создам ваш скилл.',calls:[],saves:0,questions:[]};report.scenarios.push(scenario);await mkdir(scenario.root,{recursive:true});
  let questions;if(clarificationCheck)questions=new UserQuestionSession('completion-'+kind,[],records=>{const pending=records.find(q=>q.status==='pending');if(pending&&!scenario.questions.some(q=>q.id===pending.id)){scenario.questions.push(pending);queueMicrotask(()=>questions.answer(pending.id,'Извлекать email из текста пользователя, возвращать уникальный список. Письма не отправлять. Название и команду выбери самостоятельно.'));}},()=>{});
  const result=await runWithTools({questions,taskIntent:()=>state,taskContext:()=>activeTaskPrompt(state),requestId:'completion-'+kind,model,profile:'qwen3.5:4b',query:goal,messages:[{role:'user',content:goal}],limit:8192,budget:1024,effort:'Минимальное',catalog:{tools:kind==='file'?[{type:'function',function:{name:'write_file',description:'Save UTF-8 text in the project. In this task use path result.md.',parameters:{type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content'],additionalProperties:false}}}]:[],status:[]},canceled:()=>false,approve:async()=>true,onUpdate(){},onActivity(){}});
  assert.equal(scenario.saves,1,'Expected exactly one saved artifact');
  const content=await readFile(path.join(scenario.root,kind==='file'?'result.md':'SKILL.md'),'utf8');
  if(kind==='file')assert.equal(content.trim(),'Hello');else{assert(/email/iu.test(content));assert(content.length>=20);}
  assert(!result.content.includes('Выполнение задачи не подтверждено'));
  if(kind==='clear')assert.equal(scenario.questions.length,0,'Clear request should not need an optional-name question');
  if(kind==='ambiguous')assert.equal(scenario.questions.length,1,'Ambiguous request should ask once about the actual operation');
  scenario.passed=true;scenario.final=result.content;
 }
}finally{await writeFile(dir+(clarificationCheck?(process.argv.includes('--ambiguous-only')?'/ambiguous-results.json':'/clarification-results.json'):'/real-results.json'),JSON.stringify(report,null,2));}
console.log(`${report.scenarios.length} real mini ${clarificationCheck?'clarification':'continuation'} scenarios passed`);
