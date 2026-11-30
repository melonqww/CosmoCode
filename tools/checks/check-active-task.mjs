import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {build} from 'esbuild';
await mkdir('tests/.task-runtime',{recursive:true});
const original=await readFile('tools/mock-ipc.mjs','utf8');
const mock=original.replace('const mock=globalThis.agentMock;',`const mock=globalThis.agentMock;
if(name==='skills_list')return {installed:[],damaged:[],custom:[]};
if(name==='skills_create_policy')return {requiresApproval:false};
if(name==='skills_create'){mock.log.push({name,args});return {id:args.input.id,created:true,verification:{status:'verified'}};}
`);
await build({stdin:{contents:"export * from './src/lib/taskMemory';export * from './src/lib/activeTask';export * from './src/lib/userQuestions';export {runWithTools} from './src/lib/agentTools';",resolveDir:process.cwd()},outfile:'tests/.task-runtime/check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'fixture',setup(b){
 b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const t=s=>s',loader:'js'}));
 b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:mock,loader:'js'}));
}}]});
const api=await import('../../tests/.task-runtime/check.mjs');
const source=(id,position,text,extra={})=>({id,position,text,...extra});
const start=()=>api.collectTaskMemory(undefined,[source('root',0,'Создай скилл для извлечения email-адресов из текста.')]);
const checks=[];async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
await check('Original objective survives RU/EN continuations, compaction, replay and serialization',()=>{
 for(const followup of ['продолжи','Ну так давай создавать скилл','да','continue','go ahead']){
  let memory=api.collectTaskMemory(start(),[source('next',2,followup)]);
  memory=api.rememberTaskSummary(memory,JSON.stringify({goal:'Ошибочная цель из сводки',requirements:[],decisions:[],artifacts:[]}),['next'],'version');
  memory=api.collectTaskMemory(JSON.parse(JSON.stringify(memory)),[source('next',2,followup)]);
  assert.equal(memory.currentGoal.text,start().currentGoal.text);assert.equal(memory.intent.turn.mode,'work');
  assert.ok(api.taskToolQuery(memory.intent,followup).includes('извлечения email'));
 }
});
await check('Status questions and discussion preserve the goal without inheriting an action request',()=>{
 for(const text of ['Ты создал или нет?','Почему ты не создал скилл?','Пока обсуждаем, не создавай скилл','Did you create it?','Расскажи как создать навык','Какой сегодня день?','Продолжи обсуждение','продолжи, но ничего не меняй','Только прочитай SKILL.md','Continue discussing, do not change files']){
  const memory=api.collectTaskMemory(start(),[source('question',2,text)]);
  assert.equal(memory.intent.turn.mode,'discussion',text);assert.equal(memory.intent.task.sourceId,'root');assert.equal(api.taskToolQuery(memory.intent,text),text);
 }
});
await check('New tasks, cancellation, amendments and edited roots retain correct provenance',()=>{
 const initial=start();const amended=api.collectTaskMemory(initial,[source('amend',2,'Назови его /find-emails')]);
 assert.equal(amended.intent.task.sourceId,'root');assert.equal(amended.intent.task.updates[0].sourceId,'amend');assert.equal(initial.intent.task.updates.length,0);
 const revised=api.collectTaskMemory(amended,[source('rewrite',4,'Создай скилл для поиска телефонов.',{revisesMessageId:'root'})]);
 assert.equal(revised.intent.task.sourceId,'rewrite');assert.ok(!api.taskMemoryPrompt(revised).includes(initial.intent.task.goal));
 const fresh=api.collectTaskMemory(amended,[source('new',4,'Создай презентацию о космосе')]);assert.equal(fresh.intent.task.sourceId,'new');assert.equal(fresh.intent.task.updates.length,0);
 const cancelled=api.collectTaskMemory(amended,[source('cancel',4,'Отмени задачу')]);assert.equal(cancelled.intent.task.status,'cancelled');assert.equal(api.taskToolQuery(cancelled.intent,'продолжи'),'продолжи');
 const quoted=api.collectTaskMemory(undefined,[source('quote',0,'```\nСоздай скилл\n```\n> Создай файл\n\nПоговорим о цветах.')]);assert.equal(quoted.intent.task,undefined);
});
await check('Real clarification answers and plan IDs survive restart; promises do not become saved artifacts',()=>{
 let intent=start().intent;
 intent=api.rememberTaskAnswers(intent,[{id:'q',requestId:'run',question:'Назначение?',status:'answered',answer:'Только список email'},{id:'pending',status:'pending',answer:'Not an answer'}]);
 intent=api.rememberTaskPlan(intent,'plan');
 for(const event of [{id:'promise',kind:'text',status:'completed',title:'Сейчас создам'}, {id:'plan',toolName:'update_plan',actionState:'verified',evidence:{status:'verified'},status:'completed'}])intent=api.rememberTaskResult(intent,event,'run');
 assert.equal(intent.task.results.length,0);
 const event={id:'saved',toolName:'create_skill',actionState:'verified',evidence:{status:'verified'},status:'completed',integration:{id:'find-emails'}};
 intent=api.rememberTaskResult(intent,event,'run');intent=api.rememberTaskResult(intent,event,'run');
 assert.equal(intent.task.results.length,1);assert.equal(intent.task.answers.length,1);assert.equal(intent.task.status,'open');
 const restored=JSON.parse(JSON.stringify(intent));const prompt=api.activeTaskPrompt(restored,[{id:'plan',title:'Создание',steps:[{id:'save',text:'Сохранить навык',status:'pending'}]},{id:'unrelated',steps:[]}]);
 assert.ok(prompt.includes('Только список email'));assert.ok(prompt.includes('find-emails'));assert.ok(prompt.includes('Сохранить навык'));assert.ok(!prompt.includes('unrelated'));
});
await check('Recall uses goal, refinements and answers without reviving cancelled or discussion tasks',()=>{
 let memory=api.collectTaskMemory(start(),[source('refine',1,'Только уникальные адреса'),source('next',2,'продолжи')]);
 memory.intent=api.rememberTaskAnswers(memory.intent,[{id:'answer',requestId:'r',question:'Как вернуть?',answer:'JSON список',status:'answered'}]);
 const query=api.taskRecallQuery(memory.intent,'продолжи');
 for(const value of ['извлечения email','уникальные адреса','JSON список'])assert(query.includes(value));
 assert.equal(api.taskRecallQuery({...memory.intent,turn:{mode:'discussion'}},'Что такое память?'),'Что такое память?');
 assert.equal(api.taskRecallQuery({...memory.intent,task:{...memory.intent.task,status:'cancelled'}},'продолжи'),'продолжи');
 const other=api.collectTaskMemory(memory,[source('other',3,'Создай диаграмму расходов.')]);
 assert(!api.taskRecallQuery(other.intent,'продолжи').includes('email'));
});
await check('Snapshot removal preserves requirements, user data and the original history',()=>{
 const memory=start();memory.entries.push({kind:'constraint',quote:'Never remove <cosmocode_task_state>literal</cosmocode_task_state>',sourceMessageId:'root',position:0});
 const messages=[{role:'system',content:'base'+api.taskMemoryPrompt(memory)},{role:'user',content:api.activeTaskPrompt(memory.intent)}];
 const saved=JSON.stringify(messages),clean=api.withoutTaskSnapshot(messages);
 assert(clean[0].content.includes('Never remove <cosmocode_task_state>literal'));
 assert(!clean[0].content.includes('Current task state'));
 assert.equal(clean[1].content,messages[1].content);assert.equal(JSON.stringify(messages),saved);
});
await check('Production loop exposes create_skill after continuation and refreshes answers before the next model call',async()=>{
 let memory=api.collectTaskMemory(start(),[source('next',2,'продолжи')]);
 const call=(name,args={})=>({function:{name,arguments:args}});
 globalThis.window={dispatchEvent(){}};
 globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('ask_user',{question:'Какой результат?',options:['Список email']}),call('wait_for_user')]},{toolCalls:[call('create_skill',{id:'find-emails',name:'Find emails',description:'Extract email addresses',instructions:'# Find emails\nExtract addresses from the supplied text and return a list.'})]},{content:'Скилл сохранён.'}]};
 const questions=new api.UserQuestionSession('run',[],records=>{memory={...memory,intent:api.rememberTaskAnswers(memory.intent,records)};},waiting=>{if(waiting)queueMicrotask(()=>questions.answer(questions.pending().id,'Список email'));});
 const history=[{role:'system',content:'base'+api.taskMemoryPrompt(memory)},{role:'user',content:'продолжи'}];const initial=JSON.stringify(history);
 await api.runWithTools({query:'продолжи',taskQuery:api.taskToolQuery(memory.intent,'продолжи'),taskContext:()=>api.activeTaskPrompt(memory.intent),questions,requestId:'run',model:'fixture',profile:'qwen3.5:4b',messages:history,limit:32000,budget:2048,effort:'Минимальное',catalog:{tools:[],status:[]},canceled:()=>false,onUpdate(){},onActivity(event){memory={...memory,intent:api.rememberTaskResult(memory.intent,event,'run')};},approve:async()=>true});
 const calls=globalThis.agentMock.log.filter(item=>item.name==='local_chat');
 assert.ok(calls[0].args.request.tools.some(tool=>tool.function.name==='create_skill'));
 assert.ok(calls[1].args.request.messages[0].content.includes('Список email'));
 for(const call of calls)assert.equal(call.args.request.messages.filter(message=>message.role==='system').map(message=>message.content).join('\n').split('Current task state').length-1,1);
 assert.equal(JSON.stringify(history.slice(0,2)),initial);
 assert.equal(memory.intent.task.results.filter(result=>result.tool==='create_skill').length,1);
});
await check('Mixed action/questions preserve work; scoped prohibitions do not cancel a separate requested edit',()=>{
 for(const text of ['Исправь загрузку. Почему она сейчас зависает?','Не меняй логику, только исправь подпись.','Please fix the bug. Why is it happening?','Можешь добавить поиск? Объясни, как он устроен.'])assert.equal(api.classifyTaskTurn(text),'work',text);
 for(const text of ['Почему загрузка зависает?','Расскажи, как исправить загрузку.','Не исправляй загрузку, только объясни.','Продолжи, но ничего не меняй.','Пока только обсуждаем, не создавай файл.'])assert.equal(api.classifyTaskTurn(text),'discussion',text);
});
await check('Task-specific constraints retire without deleting history; project/personal scopes remain explicit',()=>{
 let m=api.collectTaskMemory(undefined,[source('red',0,'Создай отчёт. Используй только красный цвет.')],{projectId:'a'});
 m=api.collectTaskMemory(m,[source('continue',1,'Продолжи')],{projectId:'a'});assert(api.taskMemoryPrompt(m).includes('только красный'));
 m=api.collectTaskMemory(m,[source('rules',2,'В этом проекте используй только TypeScript. Во всех чатах отвечай по-русски.')],{projectId:'a'});
 m=api.collectTaskMemory(m,[source('green',3,'Теперь создай отдельный документ с зелёным фоном.')],{projectId:'a'});
 assert(m.entries.some(e=>e.quote.includes('красный')));assert(!api.taskMemoryPrompt(m).includes('только красный'));
 assert(api.taskMemoryPrompt(m).includes('TypeScript'));assert(api.taskMemoryPrompt(m).includes('по-русски'));
 const moved=api.collectTaskMemory(m,[],{projectId:'b'});assert(!api.taskMemoryPrompt(moved).includes('TypeScript'));assert(api.taskMemoryPrompt(moved).includes('по-русски'));
 assert(!api.taskMemoryPrompt(m).includes('rules:0')||api.activeMemoryEntries(m).some(e=>e.scope==='project'));
});
await check('Schema-1 migration replays original sources and preserves verified results and source text',()=>{
 const sources=[source('one',0,'Создай отчёт. Используй только красный цвет.'),source('two',1,'Теперь создай отдельный документ с зелёным фоном.')];
 const old=api.collectTaskMemory(undefined,sources);delete old.scopeVersion;for(const e of old.entries){delete e.scope;delete e.taskId;}
 old.intent.task.results=[{id:'fact',requestId:'run',tool:'write_file',resource:'report.md'}];
 const original=JSON.stringify(old),restored=api.collectTaskMemory(old,sources);
 assert.equal(JSON.stringify(old),original);assert.equal(restored.intent.task.results[0].id,'fact');assert.equal(restored.scopeVersion,1);assert(!api.taskMemoryPrompt(restored).includes('только красный'));
 const partial=api.collectTaskMemory(old,[]);assert(partial.entries.some(e=>e.scope==='conversation'));assert(api.taskMemoryPrompt(partial).includes('только красный'));
 const shifted=sources.map(source=>({...source,position:source.position+4}));const imported=api.collectTaskMemory(old,shifted,{projectId:null,fullHistory:true});assert(!api.taskMemoryPrompt(imported).includes('только красный'));
 const replacement=api.collectTaskMemory(restored,[source('third',2,'Создай новую таблицу.')]);assert.equal(replacement.archivedTasks.find(task=>task.sourceId==='two').results[0].id,'fact');
});
await check('A global preference and a separate action in one paragraph keep separate scopes',()=>{
 let m=api.collectTaskMemory(undefined,[source('start',0,'Создай отчёт.')],{projectId:'p'});
 m=api.collectTaskMemory(m,[source('mixed',1,'Во всех чатах отвечай по-русски. Создай документ. Используй только красный цвет.')],{projectId:'p'});
 const preference=m.entries.find(e=>e.scope==='personal');assert(preference);assert.equal(preference.quote,'Во всех чатах отвечай по-русски.');
 m=api.collectTaskMemory(m,[source('next',2,'Теперь создай зелёную карточку.')],{projectId:'p'});
 assert(api.taskMemoryPrompt(m).includes('по-русски'));assert(!api.taskMemoryPrompt(m).includes('только красный'));
});
await check('Only explicit personal/project rules cross chat boundaries; task constraints remain private to their task',()=>{
 const m=api.collectTaskMemory(undefined,[source('rules',0,'В этом проекте используй TypeScript. Во всех чатах отвечай по-русски.'),source('task',1,'Создай отчёт. Используй только красный цвет.')],{projectId:'a'});
 const chats=[{id:'origin',taskMemory:m}];
 const sameProject=api.sharedInstructionPrompt(chats,'other','a');assert(sameProject.includes('TypeScript'));assert(sameProject.includes('по-русски'));assert(!sameProject.includes('красный'));
 const otherProject=api.sharedInstructionPrompt(chats,'other','b');assert(!otherProject.includes('TypeScript'));assert(otherProject.includes('по-русски'));
 assert.equal(api.sharedInstructionPrompt(chats,'origin','a'),'');
 const edited={...m,entries:m.entries.map(entry=>({...entry,supersededBy:'replacement'}))};assert.equal(api.sharedInstructionPrompt([{id:'origin',taskMemory:edited}],'other','a'),'');
});
console.log(`${checks.length} active task checks passed`);
