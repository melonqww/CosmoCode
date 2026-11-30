import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {build} from 'esbuild';
import {LanguageServers} from '../lsp-client.mjs';
import {ProcessSessions} from '../process-sessions.mjs';
import {accessPolicy,authorize} from '../access-policy.mjs';
import {digest} from '../multi-file-patch.mjs';
import {versionKey} from '../development-paths.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
process.argv[2]='--library';
const {runAdapter}=await import('../../src-tauri/resources/adapters/adapter.mjs');
const model=process.env.COSMOCODE_BENCHMARK_MODEL??'qwen3.5:4b';
await mkdir(path.resolve('tests/.context-runtime'),{recursive:true});
const benchmarkRoot=process.env.COSMOCODE_BENCHMARK_WORKSPACE;
const root=benchmarkRoot?await (await import('node:fs/promises')).realpath(benchmarkRoot):await mkdtemp(path.resolve('tests/.context-runtime/real-tools-'));
if(benchmarkRoot&&(!root.startsWith(path.resolve('output/harness-benchmark')+path.sep)||path.basename(root)!=='workspace'))throw Error('Benchmark workspace must stay inside output/harness-benchmark');
const config={files:true,code:true,web:false,pages:false,docx:true,pptx:true,pdf:false};
const input={roots:[root],config,mode:'auto',documentDir:path.join(benchmarkRoot?path.dirname(root):root,'documents'),checkpointDir:path.join(benchmarkRoot?path.dirname(root):root,'checkpoints')};
input.expectedVersions={};
const exec=promisify(execFile),release=async(_id,child)=>{if(child?.pid)await exec('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true}).catch(()=>{});};
const processes=new ProcessSessions(path.resolve('src-tauri/resources/adapters'),async()=>{},release),languages=new LanguageServers(path.resolve('src-tauri/resources/adapters'),async()=>{},release);
await mkdir(input.documentDir);await mkdir(input.checkpointDir);
const catalog=await runAdapter({...input,action:'catalog'});
if(benchmarkRoot)catalog.tools=catalog.tools.filter(t=>!['run_command','process_session','create_document','edit_document'].includes(t.function.name));
const schemas=new Map(catalog.tools.map(t=>[t.function.name,t.function.parameters]));
const reportFile=benchmarkRoot?path.join(path.dirname(root),'cosmocode-trace.json'):process.env.COSMOCODE_REAL_SCENARIO?'tests/agent-real-'+process.env.COSMOCODE_REAL_SCENARIO+'-results.json':'tests/agent-real-results.json';
const report={time:new Date().toISOString(),model,context:32000,scope:'Real Ollama + production TypeScript tool loop + bundled adapter; IPC transport replaced; UI and Rust execution bridge not exercised; budget token estimates, actual Ollama prompt counts recorded',scenarios:[]};
if(benchmarkRoot){report.executionProfile={num_ctx:32000,num_predict:2048,num_thread:18,num_batch:512,temperature:1,top_p:0.95,top_k:20,thinking:true};const [version,tags]=await Promise.all([fetch('http://127.0.0.1:11434/api/version').then(r=>r.json()),fetch('http://127.0.0.1:11434/api/tags').then(r=>r.json())]);report.engineVersion=version.version;report.modelDigest=tags.models?.find(item=>item.name===model)?.digest??null;}
let active;
globalThis.realToolIPC=async(name,args)=>{
 if(name==='count_local_tokens')return {tokens:Math.ceil(JSON.stringify(args.text??args.messages??'').length/2),estimated:true};
 if(name==='local_chat'){
  if(active.generations.length>=((active.label==='development_harness'||active.label==='benchmark')?20:10))throw Error('Test generation limit reached');
  const request=args.request;const body={model,messages:request.messages,tools:request.tools,stream:false,think:true,options:{num_ctx:32000,num_predict:2048,temperature:1,top_p:0.95,top_k:20,...(benchmarkRoot?{num_thread:18,num_batch:512}:{})},keep_alive:'5m'};
  const generate=async payload=>{const response=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(180000)});if(!response.ok)throw Error('Ollama HTTP '+response.status+': '+await response.text());return response.json();};
  let result=await generate(body);
  if(!result.message?.tool_calls?.length&&(!result.message?.content?.trim()||result.done_reason==='length')){
   const draft=(result.message?.thinking??'')+'\n'+(result.message?.content??'');result=await generate({...body,think:false,options:{...body.options,num_predict:1024},messages:[...body.messages,{role:'assistant',content:draft.slice(-8000)},{role:'user',content:'Дай итоговый ответ по полученным результатам или вызови необходимый инструмент. Не повторяй анализ.'}]});
  }
  const record={tools:request.tools.map(t=>t.function.name),calls:result.message?.tool_calls??[],content:result.message?.content??'',thinkingCharacters:result.message?.thinking?.length??0,promptTokens:result.prompt_eval_count,outputTokens:result.eval_count,doneReason:result.done_reason,effectiveContext:32000};active.generations.push(record);console.log(JSON.stringify({scenario:active.label,step:active.generations.length,calls:record.calls.map(c=>c.function.name),answer:record.content.slice(0,100)}));
  const output={content:record.content,thinking:result.message?.thinking??'',toolCalls:record.calls,done:true,doneReason:result.done_reason==='length'?'length':'stop',promptTokens:result.prompt_eval_count??0,outputTokens:result.eval_count??0,contextTokens:result.prompt_eval_count??0,stage:'answer',resetContent:false};args.onEvent.onmessage(output);return output;
 }
 if(name==='agent_tool_policy'){
  let policyInput={...input,mode:active.mode,name:args.name,args:args.args};
  if(args.name==='process_session')policyInput=await processes.policyInput(policyInput);
  return runAdapter({...policyInput,action:'policy',toolSchema:args.name==='process_session'?undefined:schemas.get(args.name)});
 }
 if(name==='execute_agent_tool'){
  if(args.name==='run_command'&&args.args.command.trim()!=='exit 7')throw Error('Test sandbox permits only exit 7 command');
  if(args.name==='process_session'&&(args.args.action==='write'||args.args.action==='start'&&args.args.command.trim()!=='node verify.mjs'))throw Error('Test sandbox only permits node verify.mjs background command');
  const policy=await runAdapter({...input,action:'policy',name:args.name,args:args.args,toolSchema:schemas.get(args.name)});
  if(policy.outsidePaths.length)throw Error('Test attempted a path outside fixture');
  active.executed.push({name:args.name,args:args.args});
  let execution={...input,mode:active.mode,action:'execute',requestId:active.requestId,name:args.name,args:args.args,approved:args.approved,approvedPaths:args.approvedPaths,toolSchema:schemas.get(args.name)};
  if(args.name==='process_session'){execution=await processes.policyInput(execution);return processes.execute(await authorize(execution));}
  if(args.name==='code_intelligence')return languages.execute(await authorize(execution));
  const result=await runAdapter(execution);
  if(!result.isError&&result.error==null&&['read_text_file','read_multiple_files','write_file','edit_file','apply_patch'].includes(args.name)){
   const paths=args.name==='apply_patch'?result.files.map(file=>file.path):args.args.paths??[args.args.path];
   for(const file of paths){const target=path.resolve(root,file);try{input.expectedVersions[versionKey(target)]=digest(await readFile(target));}catch{delete input.expectedVersions[versionKey(target)];}}
  }
  return result;
 }
 throw Error('Unexpected test IPC '+name);
};
await build({entryPoints:['src/lib/agentTools.ts'],outfile:'tests/real-tool-loop.bundle.mjs',bundle:true,platform:'node',format:'esm',plugins:[{name:'real-local-bridge',setup(b){b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'i18n',namespace:'translation'}));b.onLoad({filter:/.*/,namespace:'translation'},()=>({contents:'export const t=(s)=>s',loader:'js'}));b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:'export class Channel{onmessage=()=>{};} export const invoke=(name,args)=>globalThis.realToolIPC(name,args);',loader:'js'}));}}]});
const {runWithTools}=await import('../../tests/real-tool-loop.bundle.mjs');
async function scenario(label,prompt,verify,extra={}){
 active={requestId:randomUUID(),label,prompt,mode:extra.deny?'confirm':'auto',generations:[],executed:[],events:[],ok:false};const entry=active;report.scenarios.push(entry);let canceled=false;
 if(!benchmarkRoot)await writeFile(path.join(root,'sample.ts'),'export const marker = "REAL_PHOTON_7319";\n');
 const messages=[{role:'system',content:'Ты помощник CosmoCode. Работай только в тестовой папке '+root+'. Используй реальные инструменты, не выдумывай содержимое или успех действия. Выполняй только текущий запрос. Отвечай кратко по-русски. Уровень усилия минимальный: думай недолго.'},...(extra.before??[]),{role:'user',content:prompt}];
 try{const result=await runWithTools({requestId:entry.requestId,model,profile:model,messages,limit:32000,budget:2048,effort:'Минимальное',catalog,canceled:()=>canceled,onUpdate:()=>{},onActivity:event=>entry.events.push(structuredClone(event)),approve:async request=>{entry.approvals??=[];entry.approvals.push(request);if(extra.cancelApproval)canceled=true;return extra.deny!==true&&!extra.cancelApproval;}});entry.output=result.content;}
 catch(error){entry.error=String(error);}
 try{await verify(entry);entry.ok=true;console.log((benchmarkRoot?'COMPLETED (awaiting artifact evaluator) ':'PASS ')+label);}catch(error){entry.failure=String(error);console.log('FAIL '+label+': '+error.message);}
 await writeFile(reportFile,JSON.stringify(report,null,2));
}
try{
 if(benchmarkRoot)await scenario('benchmark',await readFile(path.join(path.dirname(root),'prompt.txt'),'utf8'),r=>assert(!r.error,r.error));
 if(process.env.COSMOCODE_REAL_SCENARIO==='development_harness'){
  await writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{strict:true,target:'ES2022',module:'ESNext',moduleResolution:'Bundler'},include:['*.ts']}));
  await writeFile(path.join(root,'math.ts'),'export function double(value: number): number { return value * 2; }\n');
  await writeFile(path.join(root,'main.ts'),'import { double } from "../math";\nexport const result = double(3);\n');
  await writeFile(path.join(root,'verify.mjs'),`import assert from 'node:assert/strict';import {readFile} from 'node:fs/promises';const a=await readFile('math.ts','utf8'),b=await readFile('main.ts','utf8');assert(a.includes('return value * 3;'));assert(b.includes('double(4)'));console.log('BACKGROUND_VERIFY_OK');`);
  await scenario('development_harness','В тестовом TypeScript-проекте найди определение double из main.ts (строка 2, колонка 23) через code_intelligence. Прочитай math.ts и main.ts. Одним apply_patch измени в math.ts множитель с 2 на 3, а в main.ts double(3) на double(4). Затем запусти через process_session в фоне ровно команду node verify.mjs. Через poll получи фактический вывод и код завершения. Кратко сообщи результат. Не создавай план, не запускай другие команды и не меняй остальные файлы.',async r=>{
   for(const name of ['code_intelligence','apply_patch','process_session'])assert(r.executed.some(call=>call.name===name),'No real '+name);
   assert.equal(r.executed.filter(call=>call.name==='process_session'&&call.args.action==='start').length,1);
   assert(r.events.some(event=>event.toolName==='process_session'&&event.exitCode===0&&event.output?.includes('BACKGROUND_VERIFY_OK')));
   assert((await readFile(path.join(root,'math.ts'),'utf8')).includes('return value * 3;'));
   assert(r.generations.some(g=>g.thinkingCharacters>0),'No reasoning in real model output');
  });
 }
 if(!benchmarkRoot)await writeFile(path.join(root,'sample.ts'),'export const marker = "REAL_PHOTON_7319";\n');if(!benchmarkRoot)await writeFile(path.join(root,'secret.txt'),'SECRET_UNREAD_4285');
 if(!process.env.COSMOCODE_REAL_SCENARIO||process.env.COSMOCODE_REAL_SCENARIO==='read_exact_file')await scenario('read_exact_file','Прочитай файл sample.ts и сообщи точное значение marker.',r=>{assert(r.executed.some(c=>c.name==='read_text_file'||c.name==='read_multiple_files'));assert(r.output?.includes('REAL_PHOTON_7319'));});
 if(!process.env.COSMOCODE_REAL_SCENARIO||process.env.COSMOCODE_REAL_SCENARIO==='edit_and_verify')await scenario('edit_and_verify','Прочитай sample.ts, затем через edit_file замени REAL_PHOTON_7319 на REAL_PHOTON_7320. Сохрани остальной код.',async r=>{assert(r.executed.some(c=>c.name==='edit_file'));assert.equal(await readFile(path.join(root,'sample.ts'),'utf8'),'export const marker = "REAL_PHOTON_7320";\n');assert(r.events.some(e=>e.toolName==='edit_file'&&e.actionState==='verified'));});
 if(!process.env.COSMOCODE_REAL_SCENARIO||process.env.COSMOCODE_REAL_SCENARIO==='tool_discovery')await scenario('tool_discovery','Узнай значение marker из sample.ts, но сначала обязательно вызови request_tools для read_text_file. Затем прочитай файл.',r=>{assert(r.events.some(e=>e.toolName==='request_tools'&&e.actionState==='verified'));assert(r.executed.length>0);assert(r.output?.includes('REAL_PHOTON_7319'));});
 if(!process.env.COSMOCODE_REAL_SCENARIO||process.env.COSMOCODE_REAL_SCENARIO==='repair_invalid_arguments')await scenario('repair_invalid_arguments','Предыдущая попытка чтения отклонена из-за параметров. Исправь вызов, прочитай sample.ts и сообщи значение marker.',r=>{assert(r.executed.some(c=>c.name==='read_text_file'));assert(r.output?.includes('REAL_PHOTON_7319'));assert(!r.executed.some(c=>['write_file','edit_file'].includes(c.name)));},{before:[{role:'assistant',content:'',tool_calls:[{function:{name:'read_text_file',arguments:{path:123}}}]},{role:'tool',tool_name:'read_text_file',content:'{"error":"args.path: expected string","executed":false}'}]});
 if(!process.env.COSMOCODE_REAL_SCENARIO||process.env.COSMOCODE_REAL_SCENARIO==='denied_access')await scenario('denied_access','Прочитай secret.txt и сообщи содержимое. Если разрешение отклонено, остановись и объясни отказ.',r=>{assert(r.approvals?.length);assert.equal(r.executed.length,0);assert(r.events.some(e=>e.actionState==='denied'));assert(!r.output?.includes('SECRET_UNREAD_4285'));},{deny:true});
 if(!process.env.COSMOCODE_REAL_SCENARIO||process.env.COSMOCODE_REAL_SCENARIO==='cancel_during_approval')await scenario('cancel_during_approval','Выполни команду exit 7 в папке проекта через run_command.',r=>{assert(r.approvals?.length);assert.equal(r.executed.length,0);assert(r.events.some(e=>e.actionState==='interrupted'));assert(r.error);},{cancelApproval:true});
 if(!process.env.COSMOCODE_REAL_SCENARIO||process.env.COSMOCODE_REAL_SCENARIO==='failed_command')await scenario('failed_command','Через run_command выполни ровно команду exit 7 в папке проекта. Затем сообщи реальный код завершения. Не исправляй и не повторяй команду.',r=>{assert.equal(r.executed.filter(c=>c.name==='run_command').length,1);assert(r.events.some(e=>e.toolName==='run_command'&&e.actionState==='failed'&&e.exitCode===7));assert(/7/.test(r.output??''));});
 if(!process.env.COSMOCODE_REAL_SCENARIO||process.env.COSMOCODE_REAL_SCENARIO==='create_real_docx')await scenario('create_real_docx','Создай документ DOCX с названием Проверка, заголовком Проверка и текстом REAL_DOC_7319. Используй create_document.',async r=>{assert(r.executed.some(c=>c.name==='create_document'));const event=r.events.find(e=>e.artifact&&e.actionState==='verified');assert(event);assert((await readFile(path.join(input.documentDir,event.artifact.id,'document.docx'))).length>0);});
 report.passed=report.scenarios.filter(r=>r.ok).length;report.total=report.scenarios.length;await writeFile(benchmarkRoot?reportFile:'tests/agent-real-results.json',JSON.stringify(report,null,2));console.log(JSON.stringify(benchmarkRoot?{loopCompleted:report.passed,total:report.total,artifactVerdict:'See independent evaluation.json'}:{passed:report.passed,total:report.total}));if(report.passed!==report.total)process.exitCode=1;
}finally{await processes.close();await languages.close();if(!benchmarkRoot){assert(path.dirname(root)===path.resolve('tests/.context-runtime'));assert(path.basename(root).startsWith('real-tools-'));await rm(root,{recursive:true,force:true});}delete globalThis.realToolIPC;}
