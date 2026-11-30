import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {build} from 'esbuild';
const dir='tests/.task-runtime/completion';await mkdir(dir,{recursive:true});
const mock=await readFile('tools/mock-ipc.mjs','utf8');
const ipc=mock.replace(' const mock=globalThis.agentMock;',` const mock=globalThis.agentMock;
 if(name==='skills_list')return {installed:[],custom:[],damaged:[]};
 if(name==='mcp_index')return [];
 if(name==='skills_create_policy')return {requiresApproval:false};
 if(name==='skills_create'){mock.log.push({name,args});mock.executed++;return {id:args.input.id,created:true,verification:{status:'verified'}};}`);
await build({stdin:{contents:"export {runWithTools} from './src/lib/agentTools';export * from './src/lib/taskCompletion';export {ToolLoopGuard} from './src/lib/toolLoopGuard';export {collectTaskIntent} from './src/lib/activeTask';export {applyExecutionPlan} from './src/lib/executionPlans';export {UserQuestionSession} from './src/lib/userQuestions';",resolveDir:process.cwd()},outfile:dir+'/check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'fixture',setup(b){b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'labels'}));b.onLoad({filter:/.*/,namespace:'labels'},()=>({contents:'export const t=s=>s',loader:'js'}));b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:ipc,loader:'js'}));}}]});
const {runWithTools,ToolLoopGuard,collectTaskIntent,taskCompletionConcern,applyExecutionPlan,UserQuestionSession}=await import('../../'+dir+'/check.mjs');
globalThis.window={dispatchEvent(){}};
const call=(name,args={})=>({function:{name,arguments:args}});
const intent=goal=>collectTaskIntent(undefined,[{id:'user',position:0,text:goal}]);
const checks=[];async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
const fileGoal='Создай файл result.md в проекте с текстом Hello';
const fileCall=()=>call('write_file',{path:'result.md',content:'Hello'});
const skillCall=()=>call('create_skill',{id:'extract-emails',name:'Extract emails',description:'Find email addresses',instructions:'# Extract emails\nReturn unique email addresses found in the user text.'});
async function run(responses,extra={},mockExtra={}){
 globalThis.agentMock={responses:[...responses],log:[],executed:0,result:{verification:{status:'verified'}},...mockExtra};
 const events=[],updates=[],guard=extra.guard??new ToolLoopGuard();
 const options={taskIntent:()=>intent(fileGoal),requestId:'run',model:'fixture',profile:'qwen3.5:4b',query:fileGoal,messages:[{role:'user',content:fileGoal}],catalog:{tools:[{type:'function',function:{name:'write_file',parameters:{type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content']}}}],status:[]},limit:32000,budget:2048,effort:'Минимальное',guard,canceled:()=>false,approve:async()=>true,onUpdate:u=>updates.push({...u}),onActivity:e=>events.push({...e}),...extra};
 const result=await runWithTools(options);
 return {result,events,updates,guard,mock:globalThis.agentMock,calls:globalThis.agentMock.log.filter(x=>x.name==='local_chat')};
}
await check('RU/EN promises and false skill completion are detected; real save is evidence',()=>{
 for(const text of ['Теперь создам ваш скилл.','Сейчас сохраню файл.','I will create the skill now.','Готовлю инструкции.'])assert(taskCompletionConcern(intent(fileGoal),text,new Set()));
 const skill=intent('Создай скилл извлечения email');
 assert(taskCompletionConcern(skill,'Скилл создан!',new Set(['update_plan','read_skill'])));
 assert.equal(taskCompletionConcern(skill,'Скилл создан!',new Set(['create_skill'])),'');
 assert.equal(taskCompletionConcern(intent('Создай скилл для создания файлов'),'Скилл сохранён.',new Set(['create_skill'])),'');
 assert.equal(taskCompletionConcern(intent('Create file SKILL.md'),'File saved.',new Set(['write_file'])),'');
});
await check('Promise continues into a verified file write, without auxiliary inference',async()=>{
 const r=await run([{content:'Теперь сохраню файл.'},{toolCalls:[fileCall()]},{content:'Файл result.md сохранён.'}]);
 assert.equal(r.mock.executed,1);assert.equal(r.calls.length,3);assert.equal(r.result.content,'Файл result.md сохранён.');assert(r.updates.some(u=>u.resetContent));
 assert(r.calls[1].args.request.messages[0].content.includes('FINAL RESULT CHECK'));assert(r.calls.every(c=>c.args.request.purpose==='chat'));
});
await check('Skill text without create_skill continues into a real tool call',async()=>{
 const goal='Создай скилл для извлечения email';
 const r=await run([{content:'Скилл готов: находите email и возвращайте список.'},{toolCalls:[skillCall()]},{content:'Скилл сохранён в My Skills.'}],{query:goal,taskIntent:()=>intent(goal)});
 assert.equal(r.mock.log.filter(c=>c.name==='skills_create').length,1);assert.equal(r.calls.length,3);assert(!r.result.content.includes('не подтверждено'));
});
await check('A completed task costs no extra model call and never repeats the write',async()=>{
 const r=await run([{toolCalls:[fileCall()]},{content:'Файл сохранён.'}]);assert.equal(r.calls.length,2);assert.equal(r.mock.executed,1);assert(!r.guard.taskContinuationUsed());
});
await check('Ignored reminder stops after one continuation with an explicit unconfirmed result',async()=>{
 const r=await run([{content:'Сейчас создам файл.'},{content:'Теперь сохраню файл.'}]);assert.equal(r.calls.length,2);assert.equal(r.mock.executed,0);assert(r.result.content.includes('Выполнение задачи не подтверждено'));
});
await check('Honest blocker does not automatically retry',async()=>{
 const r=await run([{content:'Не могу сохранить файл: папка назначения недоступна.'}]);assert.equal(r.calls.length,1);assert(!r.guard.taskContinuationUsed());
});
await check('Refused action and uncertain mutation cannot trigger automatic continuation',async()=>{
 for(const uncertain of [false,true]){
  const r=await run([{toolCalls:[fileCall()]},{content:'Теперь сохраню файл.'}],{approve:async()=>false},uncertain?{result:{verification:{status:'unverified'}}}:{policy:{requiresApproval:true,paths:['result.md'],outsidePaths:[]}});
  assert.equal(r.calls.length,2);assert.equal(r.mock.executed,uncertain?1:0);assert(!r.guard.taskContinuationUsed());assert(r.result.content.includes('не подтверждено'));
 }
});
await check('Discussion, cancellation, planning mode and truncated output do not continue',async()=>{
 for(const extra of [{taskIntent:()=>({...intent(fileGoal),turn:{sourceId:'u',text:'Почему?',mode:'discussion'}})},{taskIntent:()=>({...intent(fileGoal),turn:{sourceId:'u',text:'Cancel',mode:'cancelled'}})},{planning:true}]){
  const r=await run([{content:'Теперь создам файл.'}],extra);assert.equal(r.calls.length,1);assert.equal(r.mock.executed,0);
 }
 const r=await run([{content:'Теперь создам',doneReason:'length'}]);assert.equal(r.calls.length,1);
});
await check('Plain text result, code examples and honest no-tool answers do not continue',async()=>{
 const goal='Напиши короткое поздравление';const r=await run([{content:'С днём рождения!'}],{query:goal,taskIntent:()=>intent(goal)});assert.equal(r.calls.length,1);
 assert.equal(taskCompletionConcern(intent(goal),'Пример:\n```text\nТеперь создам файл.\n```',new Set()),'');
 assert.equal(taskCompletionConcern(intent('Напиши функцию суммы'),'```js\nconst sum=(a,b)=>a+b;\n```',new Set()),'');
});
await check('Continuation and six-action limit survive context-compaction reentry',async()=>{
 const guard=new ToolLoopGuard();
 await run([{content:'Теперь создам файл.'},{content:'',doneReason:'context_limit'}],{guard});assert(guard.taskContinuationUsed());
 const r=await run([{content:'Теперь создам файл.'}],{guard});assert.equal(r.calls.length,1);assert(r.result.content.includes('не подтверждено'));
 const calls=Array.from({length:7},(_,i)=>({toolCalls:[call('write_file',{path:`file-${i}.md`,content:'Hello'})]}));
 const bounded=await run([{content:'Сейчас сохраню файл.'},...calls,{content:'Не удалось завершить: предел действий.'}]);assert.equal(bounded.mock.executed,6);assert.equal(bounded.calls.length,9);
});
await check('Original work budget is never reset by the continuation',async()=>{
 const guard=new ToolLoopGuard();for(let i=0;i<24;i++)assert(guard.consume(24));
 const r=await run([{content:'Сейчас сохраню файл.'},{toolCalls:[fileCall()]},{content:'Не удалось завершить: предел действий.'}],{guard});assert.equal(r.mock.executed,0);
});
await check('Existing verified task results prevent duplicate saves after resuming',async()=>{
 const state=intent(fileGoal);state.task.results=[{id:'saved',requestId:'previous',tool:'write_file',resource:'result.md'}];
 const r=await run([{content:'Файл уже сохранён.'}],{taskIntent:()=>state});assert.equal(r.calls.length,1);assert.equal(r.mock.executed,0);
});
await check('Actual work continues before the final metadata-only plan review',async()=>{
 let plans=[{id:'plan',requestId:'old',title:'Файл',createdAt:1,updatedAt:1,steps:[{id:'save',text:'Сохранить файл',status:'pending'}]}];const state=intent(fileGoal);state.task.planIds=['plan'];
 const r=await run([{content:'Теперь сохраню файл.'},{toolCalls:[fileCall()]},{content:'Файл сохранён.'},{toolCalls:[call('update_plan',{operation:'update',planId:'plan',steps:[{id:'save',status:'completed'}]})]},{content:'Файл сохранён, план обновлён.'}],{taskIntent:()=>state,trackPlanProgress:true,executionPlanIds:()=>['plan'],executionPlans:()=>plans,onPlan:args=>{const result=applyExecutionPlan(plans,args,'run');plans=result.plans;return {planId:result.plan.id,created:false};}});
 assert.equal(r.mock.executed,1);assert.equal(plans[0].steps[0].status,'completed');assert.deepEqual(r.calls[3].args.request.tools.map(t=>t.function.name),['update_plan']);
});
await check('Cancellation after the draft stops before any automatic action',async()=>{
 let cancelled=false;
 await assert.rejects(()=>run([{content:'Сейчас сохраню файл.'},{toolCalls:[fileCall()]}],{canceled:()=>cancelled,onUpdate:u=>{if(u.resetContent)cancelled=true;}}),/остановлена/);
 assert.equal(globalThis.agentMock.executed,0);assert.equal(globalThis.agentMock.log.filter(x=>x.name==='local_chat').length,1);
});
await check('A recovery clarification waits for an answer before writing',async()=>{
 let session;session=new UserQuestionSession('run',[],()=>{},waiting=>{if(waiting)queueMicrotask(()=>session.answer(session.pending().id,'Hello'));});
 const r=await run([{content:'Сейчас сохраню файл.'},{toolCalls:[call('ask_user',{question:'Какой текст?',options:['Hello']}),call('wait_for_user')]},{toolCalls:[fileCall()]},{content:'Файл сохранён.'}],{questions:session});
 assert.equal(r.mock.executed,1);assert.equal(session.pending(),undefined);assert(r.calls[2].args.request.messages.some(m=>m.role==='tool'&&m.tool_name==='wait_for_user'&&m.content.includes('Hello')));
});
console.log(`${checks.length} completion checks passed`);
