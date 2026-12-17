import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {renderToStaticMarkup} from 'react-dom/server';
import {createElement} from 'react';
await mkdir('tests/.plan-progress-runtime',{recursive:true});
const mock=await readFile('tools/mock-ipc.mjs','utf8');
await build({stdin:{contents:"export * from './src/lib/planProgress';export * from './src/lib/executionPlans';export {runWithTools} from './src/lib/agentTools';export {ToolLoopGuard} from './src/lib/toolLoopGuard';export {UserQuestionSession} from './src/lib/userQuestions';export {AgentActivity} from './src/components/chat/AgentActivity';",resolveDir:process.cwd()},outfile:'tests/.plan-progress-runtime/check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',loader:{'.css':'empty','.png':'dataurl'},plugins:[{name:'fixture',setup(b){b.onResolve({filter:/\.css$/},()=>({path:'css',namespace:'css'}));b.onLoad({filter:/.*/,namespace:'css'},()=>({contents:'',loader:'js'}));b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'labels'}));b.onLoad({filter:/.*/,namespace:'labels'},()=>({contents:'export const t=s=>s;export const locale=()=>"ru"',loader:'js'}));b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:mock,loader:'js'}));}}]});
const {createPlanProgress,applyExecutionPlan,runWithTools,ToolLoopGuard,UserQuestionSession,AgentActivity}=await import('../../tests/.plan-progress-runtime/check.mjs');
const call=(name,args={})=>({function:{name,arguments:args}});
const plan=()=>({id:'plan',requestId:'old',title:'Подготовка файла',createdAt:1,updatedAt:1,steps:[{id:'read',text:'Прочитать исходник',completionCriteria:'Проверено фактическое содержимое a.md',status:'pending'},{id:'write',text:'Сохранить результат',completionCriteria:'В b.md записан правильный результат',status:'pending'}]});
const checks=[];async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
function fixture(responses,extra={}){
 let plans=[plan()];const events=[],updates=[];
 globalThis.agentMock={responses,log:[],executed:0};
 const options={trackPlanProgress:true,executionPlanIds:()=>['plan'],query:'Продолжи работу',taskQuery:'Прочитай файл a.md и сохрани результат в b.md',requestId:'run',model:'fixture',profile:'qwen3.5:4b',messages:[{role:'user',content:'Продолжи работу'}],limit:32000,budget:2048,effort:'Минимальное',catalog:{tools:['read_text_file','write_file'].map(name=>({type:'function',function:{name,parameters:{type:'object',properties:{path:{type:'string'}},required:['path']}}})),status:[]},canceled:()=>false,onUpdate(){},onActivity:e=>events.push({...e}),approve:async()=>true,executionPlans:()=>plans,onPlan:args=>{const result=applyExecutionPlan(plans,args,'run','Продолжи работу');plans=result.plans;updates.push(args);return {planId:result.plan.id,created:result.created,executed:true};},...extra};
 return {options,events,updates,plans:()=>plans};
}
await check('Criteria and step IDs survive partial updates, serialization, reopen and recompletion',()=>{
 let plans=[plan()];const update=args=>{plans=applyExecutionPlan(plans,args,'run').plans;};
 update({operation:'update',planId:'plan',steps:[{id:'read',status:'completed',detail:'Содержимое прочитано'}]});
 plans=JSON.parse(JSON.stringify(plans));assert.equal(plans[0].steps[0].completionCriteria,plan().steps[0].completionCriteria);
 update({operation:'update',planId:'plan',steps:[{id:'write',status:'completed'}]});assert.ok(plans[0].completedAt);
 update({operation:'update',planId:'plan',steps:[{id:'write',status:'in_progress',detail:'В сохранённом файле обнаружена ошибка'}]});assert.equal(plans[0].completedAt,undefined);assert.equal(plans[0].steps[1].id,'write');assert.equal(plans[0].completions.length,1);
 update({operation:'update',planId:'plan',steps:[{id:'write',status:'completed',detail:'Ошибка исправлена и результат проверен'}]});assert.equal(plans[0].completions.length,2);
 assert.throws(()=>update({operation:'update',planId:'plan',steps:[{id:'write',status:'completed',completionCriteria:''}]}));
 assert.throws(()=>update({operation:'close',planId:'plan'}));
});
await check('Facts and context assembly never invoke a model or change statuses automatically',()=>{
 const plans=[plan()],before=JSON.stringify(plans);let reminders=0;
 const progress=createPlanProgress({requestId:'run',query:'Продолжи',messages:[{role:'user',content:'Требования уточнены'},{role:'tool',tool_name:'write_file',content:JSON.stringify({verification:{status:'verified'},path:'b.md'})}],plans:()=>plans,planIds:()=>['plan'],claimReminder:()=>++reminders===1});
 assert.ok(progress.instruction().includes('Проверено фактическое содержимое'));assert.ok(progress.instruction().includes('write_file'));
 assert.ok(progress.finalReminder());assert.equal(progress.finalReminder(),'');assert.equal(JSON.stringify(plans),before);
});
await check('Main model updates progress in the ordinary tool loop without any auxiliary inference',async()=>{
 const f=fixture([{toolCalls:[call('read_text_file',{path:'a.md'})]},{toolCalls:[call('update_plan',{operation:'update',planId:'plan',steps:[{id:'read',status:'completed',detail:'Прочитал a.md'},{id:'write',status:'paused',detail:'Нужен выбор формата'}]})]},{content:'Прочитал. Сохранение ждёт выбора формата.'}]);
 await runWithTools(f.options);assert.equal(f.plans()[0].steps[0].status,'completed');assert.equal(f.plans()[0].steps[1].status,'paused');assert.equal(globalThis.agentMock.executed,1);
 const calls=globalThis.agentMock.log.filter(c=>c.name==='local_chat');assert.equal(calls.length,3);assert.ok(calls.every(c=>c.args.request.purpose==='chat'));assert.ok(!f.events.some(e=>e.title==='Сверка плана'));
});
await check('One final reminder offers only update_plan; model may leave work unfinished',async()=>{
 const f=fixture([{toolCalls:[call('read_text_file',{path:'a.md'})]},{content:'Готово.'},{toolCalls:[call('update_plan',{operation:'update',planId:'plan',steps:[{id:'read',status:'completed'},{id:'write',status:'failed',detail:'В исходнике недостаточно данных'}]})]},{content:'Прочитал исходник; результат сохранить нельзя из-за нехватки данных.'}]);
 const result=await runWithTools(f.options);assert.ok(result.content.includes('нельзя'));assert.equal(f.plans()[0].completedAt,undefined);assert.equal(f.plans()[0].steps[1].status,'failed');
 const calls=globalThis.agentMock.log.filter(c=>c.name==='local_chat');assert.deepEqual(calls[2].args.request.tools.map(t=>t.function.name),['update_plan']);assert.equal(globalThis.agentMock.executed,1);assert.equal(calls.length,4);
});
await check('Ignoring the single reminder never invents completion, retries work or loops',async()=>{
 const f=fixture([{content:'Сделаю позже'},{content:'Нужны исходные данные'}]);await runWithTools(f.options);
 assert.equal(f.updates.length,0);assert.equal(f.plans()[0].steps[0].status,'pending');assert.equal(globalThis.agentMock.log.filter(c=>c.name==='local_chat').length,2);assert.equal(globalThis.agentMock.executed,0);
});
await check('Final review blocks project writes and duplicate plan creation even when model proposes them',async()=>{
 const f=fixture([{content:'Готово'},{toolCalls:[call('write_file',{path:'b.md'}),call('update_plan',{operation:'create',title:'Дубликат',steps:[{text:'Другой',status:'pending'}]})]},{content:'Работа остаётся незавершённой.'}]);
 await runWithTools(f.options);assert.equal(globalThis.agentMock.executed,0);assert.equal(f.updates.length,0);assert.equal(f.plans().length,1);
});
await check('Model can reopen a previously completed step despite successful tool persistence',async()=>{
 const f=fixture([{toolCalls:[call('update_plan',{operation:'update',planId:'plan',steps:[{id:'read',status:'completed'},{id:'write',status:'failed',detail:'Файл сохранён, но содержит неверные адреса'}]})]},{content:'Файл есть, но результат неверен.'}]);
 f.options.messages.push({role:'tool',tool_name:'write_file',content:JSON.stringify({path:'b.md',verification:{status:'verified'}})});
 await runWithTools(f.options);assert.equal(f.plans()[0].steps[1].status,'failed');assert.equal(f.plans()[0].completedAt,undefined);
});
await check('Clarification answers reach the main model and it updates information-gathering steps',async()=>{
 const f=fixture([{toolCalls:[call('ask_user',{question:'Формат?',options:['JSON']}),call('wait_for_user')]},{toolCalls:[call('update_plan',{operation:'update',planId:'plan',steps:[{id:'read',status:'completed',detail:'Требования уточнены'},{id:'write',status:'paused',detail:'Следующий этап'}]})]},{content:'Формат уточнён.'}]);
 const session=new UserQuestionSession('run',[],()=>{},waiting=>{if(waiting)queueMicrotask(()=>session.answer(session.pending().id,'JSON'));});f.options.questions=session;
 await runWithTools(f.options);assert.equal(f.plans()[0].steps[0].status,'completed');assert.ok(globalThis.agentMock.log.filter(c=>c.name==='local_chat')[1].args.request.messages.some(m=>m.content.includes('JSON')));
});
await check('Discussion, unrelated plans, planning mode and cancellation do not run final reviews',async()=>{
 for(const extra of [{trackPlanProgress:false},{planning:true},{executionPlanIds:()=>[],query:'Найди документ о звёздах'}]){
  const f=fixture([{content:'Ответ на вопрос'}],extra);await runWithTools(f.options);assert.equal(globalThis.agentMock.log.filter(c=>c.name==='local_chat').length,1);assert.equal(f.updates.length,0);
 }
 const f=fixture([{content:'Нет'}],{canceled:()=>true});await assert.rejects(()=>runWithTools(f.options));assert.equal(globalThis.agentMock.log.filter(c=>c.name==='local_chat').length,0);
});
await check('Plan metadata updates do not consume the work budget and reminder survives context reentry',async()=>{
 const responses=Array.from({length:25},(_,i)=>({toolCalls:[call('update_plan',{operation:'update',planId:'plan',steps:[{id:'read',status:i%2?'pending':'paused',detail:'Уточнение '+i}]})]}));
 responses.push({toolCalls:[call('read_text_file',{path:'a.md'})]},{toolCalls:[call('update_plan',{operation:'update',planId:'plan',steps:[{id:'read',status:'completed'},{id:'write',status:'paused'}]})]},{content:'Прочитал'});
 const f=fixture(responses);await runWithTools(f.options);assert.equal(globalThis.agentMock.executed,1);assert.equal(f.updates.length,26);
 const guard=new ToolLoopGuard();assert.equal(guard.claimPlanReminder(),true);
 const resumed=fixture([{content:'Работа не завершена'}],{guard});await runWithTools(resumed.options);const calls=globalThis.agentMock.log.filter(c=>c.name==='local_chat');assert.equal(calls.length,1);assert.deepEqual(calls[0].args.request.tools.map(t=>t.function.name),['update_plan']);
});
await check('Clarifications stay inside expanded activity',()=>{
 const question={id:'q',requestId:'r',question:'Where?',options:['Here'],status:'answered',answer:'Here',createdAt:1};
 const expanded=renderToStaticMarkup(createElement(AgentActivity,{events:[],run:{status:'running',startedAt:1,demo:false},questions:[question]}));assert.ok(expanded.indexOf('activity-events')<expanded.indexOf('user-question-history'));
 const collapsed=renderToStaticMarkup(createElement(AgentActivity,{events:[],run:{status:'completed',startedAt:1,finishedAt:2,demo:false},questions:[question]}));assert.equal(collapsed.includes('user-question-history'),false);
});
await check('Changed facts are highlighted once and reviewed evidence survives context reentry',()=>{
 const plans=[plan()],messages=[{role:'user',content:'Продолжи'}],reviewed=new Map();let reminders=0;
 const make=()=>createPlanProgress({requestId:'run',query:'Продолжи',messages,plans:()=>plans,planIds:()=>['plan'],reviewed,claimReminder:()=>++reminders===1});
 const progress=make();progress.updated('plan');
 const snapshot=()=>JSON.parse(make().instruction().split('\n').at(-1));
 assert.deepEqual(snapshot().newFactsSinceReview[0].factIds,[]);
 messages.push({role:'tool',tool_name:'write_file',content:JSON.stringify({path:'b.md',verification:{status:'verified'}})});
 const data=snapshot();assert.equal(data.newFactsSinceReview[0].factIds.length,1);assert(data.recentFacts.find(f=>f.id===data.newFactsSinceReview[0].factIds[0]).summary.includes('b.md'));
 progress.updated('plan');messages.shift(); // compaction discarded an old user message, no new evidence
 assert.deepEqual(snapshot().newFactsSinceReview[0].factIds,[]);assert.equal(make().finalReminder(),'');assert.equal(reminders,0);
 assert.equal(plans[0].steps[1].status,'pending');
});
await check('New steps have fallback criteria; a no-op review preserves timestamps and completion history',()=>{
 const initial=applyExecutionPlan([],{title:'Создать файл',steps:[{text:'Файл записан',status:'pending'}]},'run');
 assert.equal(initial.plan.steps[0].completionCriteria,'Файл записан');
 const unchanged=applyExecutionPlan(initial.plans,{operation:'update',planId:initial.plan.id,steps:[{id:initial.plan.steps[0].id,status:'pending'}]},'next');
 assert.equal(unchanged.changed,false);assert.equal(unchanged.plan,initial.plan);assert.equal(unchanged.plan.updatedAt,initial.plan.updatedAt);
 const legacy={...initial.plan,steps:initial.plan.steps.map(s=>({...s,status:'completed'})),completedAt:undefined,completionReason:undefined,completions:undefined};
 const closed=applyExecutionPlan([legacy],{operation:'update',planId:legacy.id,steps:[{id:legacy.steps[0].id,status:'completed'}]},'run');
 assert(closed.plan.completedAt);assert(closed.plans[0].completedAt);assert.equal(closed.plan.completions.length,1);
});
await check('Stage write and main-model plan update share a normal batch without a final review call',async()=>{
 const f=fixture([{toolCalls:[call('write_file',{path:'b.md'}),call('update_plan',{operation:'update',planId:'plan',steps:[{id:'read',status:'completed'},{id:'write',status:'completed'}]})]},{content:'Сохранено и проверено.'}]);
 globalThis.agentMock.result={verification:{status:'verified'},path:'b.md'};
 await runWithTools(f.options);assert.equal(f.updates.length,1);assert.equal(globalThis.agentMock.executed,1);assert.equal(globalThis.agentMock.log.filter(c=>c.name==='local_chat').length,2);assert(f.plans()[0].completedAt);
});
await writeFile('tests/.plan-progress-runtime/results.json',JSON.stringify({passed:checks},null,2));
