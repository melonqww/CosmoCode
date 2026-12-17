import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {documentTools} from '../documents.mjs';
import {validateToolInput} from '../tool-contracts.mjs';
import {presentationSlideCount} from '../document-content.mjs';
const dir='tests/.performance-runtime';await mkdir(dir,{recursive:true});
const mock=(await readFile('tools/mock-ipc.mjs','utf8')).replace('const mock=globalThis.agentMock;',`const mock=globalThis.agentMock;
if(name==='skills_list')return {installed:[],damaged:[],custom:[]};if(name==='skills_create_policy')return {requiresApproval:false};if(name==='skills_create'){mock.executed++;return {id:args.input.id,created:true,verification:{status:'verified'}};}
`);
await build({stdin:{contents:"export * from './src/lib/activeTask';export * from './src/lib/taskMemory';export * from './src/lib/contextBuilder';export * from './src/lib/userQuestions';export {runWithTools} from './src/lib/agentTools';",resolveDir:process.cwd()},outfile:dir+'/regression-check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'fixture',setup(b){b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const t=s=>s',loader:'js'}));b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:mock,loader:'js'}));}}]});
const api=await import('../../'+dir+'/regression-check.mjs'),checks=[];globalThis.window={dispatchEvent(){}};
const check=async(name,fn)=>{await fn();checks.push(name);console.log('PASS '+name)};
const goal='Создай памятку. Никогда не отправляй данные в сеть.\n'+'Исходные данные. '.repeat(8000)+'\nПоследнее условие: сохранить TAIL-821.';
const memory=api.collectTaskMemory(undefined,[{id:'original',position:0,text:goal}]);
await check('Retained long request occurs once; persisted original and terminal constraint stay exact',()=>{
 const before=JSON.stringify(memory),current=[{role:'user',content:goal}];const context=api.buildConversationContext({systemPrompt:'base',summary:'',previous:[],historyStart:0,current,taskMemory:memory});
 assert.equal(JSON.stringify(context).split('TAIL-821').length-1,1);assert(context[0].content.includes('reference'));assert.equal(JSON.stringify(memory),before);
 const fresh=api.activeTaskPrompt(memory.intent,[],current);assert(!fresh.includes('TAIL-821'));assert.equal(api.taskToolQuery(memory.intent,goal),goal);
});
await check('When original history is compacted away, full goal and exact constraints are restored once',()=>{
 const context=api.buildConversationContext({systemPrompt:'base',summary:'brief',previous:[],historyStart:0,current:[{role:'user',content:'продолжи'}],taskMemory:memory});
 assert.equal(context[0].content.split('TAIL-821').length-1,1);assert(context[0].content.includes('Никогда не отправляй данные в сеть.'));assert(memory.intent.task.goal.endsWith('TAIL-821.'));
});
const catalog=documentTools({pptx:true,docx:true,pdf:true}),schema=catalog[0].function.parameters;
await check('All deterministic slide/design errors are rejected before mutation, with useful repair fields',()=>{
 for(const args of [{format:'pptx',slides:[{title:'Access',layout:'cards',body:'bullets'}]},{format:'pptx',slides:[{title:'Chart',layout:'chart',chart:{type:'pie',labels:['a'],values:[-1]}}]},{format:'pptx',content:'x',design:{accent:'wrong'}}])assert(validateToolInput('create_document',args,schema));
 assert.match(validateToolInput('create_document',{format:'pptx',slides:[{title:'Cards',layout:'cards'}]},schema),/columns/);
 assert.match(validateToolInput('create_document',{format:'pptx',slides:[{title:'Table',layout:'table',columns:Array.from({length:4},()=>({title:'x',body:'y'}))}]},schema),/rows/);
});
await check('Both declared chart shapes validate; JSON strings and conflicting shapes remain invalid',()=>{
 assert.equal(validateToolInput('create_document',{format:'pptx',slides:[{layout:'chart',title:'Costs',type:'bar',labels:['A'],values:[12]}]},schema),null);
 assert.equal(validateToolInput('create_document',{format:'pptx',slides:[{layout:'chart',title:'Costs',chart:{type:'bar',labels:['A'],values:[12]}}]},schema),null);
 assert.match(validateToolInput('create_document',{format:'pptx',slides:'[]'},schema),/expected array/);
 assert(validateToolInput('create_document',{format:'pptx',slides:[{layout:'chart',title:'Costs',type:'bar',labels:['A'],values:[12],chart:{type:'bar',labels:['A'],values:[13]}}]},schema));
});
const call=(name,args)=>({function:{name,arguments:args}});
const options=query=>({query,model:'fixture',profile:'qwen3.5:4b',requestId:'regression',messages:[{role:'user',content:query}],limit:32000,budget:2048,effort:'Минимальное',catalog:{tools:catalog,status:[]},canceled:()=>false,approve:async()=>true,onUpdate(){},onActivity(){}});
await check('Invalid cards then corrected columns executes exactly once without an uncertain-write block',async()=>{
 globalThis.agentMock={log:[],executed:0,result:{artifact:{id:'fixture',format:'pptx'},verification:{status:'verified'}},responses:[{toolCalls:[call('create_document',{format:'pptx',slides:[{title:'Cards',layout:'cards'}]})]},{toolCalls:[call('create_document',{format:'pptx',slides:[{title:'Cards',layout:'cards',columns:[{title:'One',body:'a'},{title:'Two',body:'b'}]}]})]},{content:'Готово.'}]};
 const result=await api.runWithTools(options('Создай презентацию PPTX'));assert.equal(globalThis.agentMock.executed,1);assert.equal(result.content,'Готово.');const trace=globalThis.agentMock.log.filter(r=>r.name==='local_chat');assert(trace[1].args.request.messages.some(m=>m.role==='tool'&&m.content.includes('invalid_arguments')));assert(!trace[2].args.request.messages.some(m=>m.role==='tool'&&m.content.includes('"kind":"uncertain"')));
});
await check('Exact slide count rejects partial presentations before any artifact is created',async()=>{
 globalThis.agentMock={log:[],executed:0,result:{artifact:{id:'fixture',format:'pptx'},verification:{status:'verified'}},responses:[{toolCalls:[call('create_document',{format:'pptx',slides:[{title:'Partial',layout:'text'}]})]},{toolCalls:[call('create_document',{format:'pptx',slides:Array.from({length:3},(_,i)=>({title:'Slide '+i,layout:'text'}))})]},{content:'Готово.'}]};
 await api.runWithTools(options('Создай презентацию PPTX ровно из трёх слайдов.'));assert.equal(globalThis.agentMock.executed,1);
 const calls=globalThis.agentMock.log.filter(r=>r.name==='local_chat');assert(calls[1].args.request.messages.some(m=>m.content.includes('exactly 3 slides')));
});
await check('Exact Russian counts include the common wording rovno na and preflight counts continuation slides',async()=>{
 const query='Создай PPTX ровно на 3 слайда всего.'; const intent=api.collectTaskIntent(undefined,[{id:'u',position:0,text:query}]);
 globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('create_document',{format:'pptx',slides:[{title:'One',layout:'text',body:'Only one slide.'}]})]},{content:'Нужно подготовить три слайда.'}]};
 await api.runWithTools({...options(query),taskIntent:()=>intent}); assert.equal(globalThis.agentMock.executed,0);
 const message=globalThis.agentMock.log.filter(row=>row.name==='local_chat').at(-1).args.request.messages.map(message=>message.content).join(' ');assert(message.includes('requested exactly 3'));
});
await check('An explicit prohibition of charts allows a Markdown presentation with a native table',async()=>{
 const query='Создай PPTX ровно на 3 слайда. Не добавляй диаграмм.';
 const content='# Intro\nNotes.\n\n# Table\n\n| Code | Value |\n|---|---|\n| A | 12 |\n\n# Actions\nCheck.';
 globalThis.agentMock={log:[],executed:0,result:{artifact:{id:'fixture',format:'pptx'},verification:{status:'verified'}},responses:[{toolCalls:[call('create_document',{format:'pptx',content})]},{content:'Готово.'}]};await api.runWithTools(options(query));assert.equal(globalThis.agentMock.executed,1);
});
await check('Markdown uses the same slide planner before writing and during rendering',()=>{
 assert.equal(presentationSlideCount({content:'# One\nBody.\n\n# Two\nSecond.'}),2);
 assert.equal(presentationSlideCount({content:'# Empty heading\n\n# Actual\nBody.'}),2);
 assert(presentationSlideCount({content:'# Long\n'+'x'.repeat(2200)})>1); // Layout, not a fixed character threshold, determines continuation pages.
 assert(validateToolInput('create_document',{format:'pptx',content:'<script>wrong</script>'},schema));
});
await check('A preflight failure followed by a promise can use the bounded safe continuation',async()=>{
 const query='Создай презентацию PPTX',intent=api.collectTaskIntent(undefined,[{id:'u',position:0,text:query}]);
 globalThis.agentMock={log:[],executed:0,result:{artifact:{id:'fixture',format:'pptx'},verification:{status:'verified'}},responses:[{toolCalls:[call('create_document',{format:'pptx',slides:[{title:'Cards',layout:'cards'}]})]},{content:'Теперь создам презентацию.'},{toolCalls:[call('create_document',{format:'pptx',slides:[{title:'Done',layout:'text'}]})]},{content:'Готово.'}]};
 const result=await api.runWithTools({...options(query),taskIntent:()=>intent});assert.equal(globalThis.agentMock.executed,1);assert.equal(result.content,'Готово.');assert(globalThis.agentMock.log.some(r=>r.name==='local_chat'&&r.args.request.messages[0].content.includes('FINAL RESULT CHECK')));
});
await check('A textual blocking question becomes a real text-only card and the same task continues',async()=>{
 const query='Создай скилл для работы с адресами.',intent=api.collectTaskIntent(undefined,[{id:'u',position:0,text:query}]);let session;let seen=[];
 session=new api.UserQuestionSession('regression',[],records=>{seen=records;const pending=records.find(q=>q.status==='pending');if(pending)queueMicrotask(()=>session.answer(pending.id,'Извлекать email и возвращать список.'));},()=>{});
 globalThis.agentMock={log:[],executed:0,responses:[{content:'Чтобы создать скилл, нужно уточнить: какую операцию выполнять с адресами?'},{toolCalls:[call('create_skill',{id:'extract-emails',name:'Extract emails',description:'Extract unique emails',instructions:'Find emails in supplied text and return a unique ordered list.'})]},{content:'Скилл сохранён.'}]};
 const result=await api.runWithTools({...options(query),taskIntent:()=>intent,questions:session,catalog:{tools:[],status:[]}});assert.equal(globalThis.agentMock.executed,1);assert.equal(seen.length,1);assert.equal(seen[0].status,'answered');assert.deepEqual(seen[0].options,[]);assert.equal(result.content,'Скилл сохранён.');assert(globalThis.agentMock.log.filter(r=>r.name==='local_chat')[1].args.request.messages.some(m=>m.content.includes('clarification_answers')));
});
await check('Text bridge never invents questions from examples, answers or optional follow-ups; tool schema stays strict',()=>{
 for(const text of ['Готово. Хотите ещё один скилл?','```\nУточните какой формат?\n```','> Уточните какой формат?','Почему небо синее? Потому что свет рассеивается.'])assert.equal(api.clarificationFromText(text),'');
 const session=new api.UserQuestionSession('strict',[],()=>{},()=>{});assert.throws(()=>session.ask('Формат?',[]));
 assert(api.clarificationFromText('Please clarify: which output format do you need?'));
});
await check('Thinking-only document turn retains tools and guidance for one bounded retry',async()=>{
 globalThis.agentMock={log:[],executed:0,result:{artifact:{id:'fixture',format:'pptx'},verification:{status:'verified'}},responses:[{thinking:'Need to create the presentation.'},{toolCalls:[call('create_document',{format:'pptx',slides:[{title:'Complete',layout:'text',body:'Required content'}]})]},{content:'Готово.'}]};
 const result=await api.runWithTools({...options('Создай PPTX'),documentRequested:true});
 const requests=globalThis.agentMock.log.filter(r=>r.name==='local_chat');
 assert.equal(globalThis.agentMock.executed,1);assert.equal(result.content,'Готово.');
 assert(requests[1].args.request.tools.some(t=>t.function.name==='create_document'));
 assert(requests[1].args.request.messages.some(m=>m.role==='system'&&m.content.includes('Documents:')));
 assert(requests[1].args.request.messages.some(m=>m.role==='user'&&m.content.includes('original request is still pending')));
});
await check('Repeated empty turns stop without inventing successful work',async()=>{
 globalThis.agentMock={log:[],executed:0,responses:[{thinking:'First thought.'},{thinking:'Second thought.'}]};
 const result=await api.runWithTools({...options('Создай PPTX'),documentRequested:true});
 assert.equal(globalThis.agentMock.executed,0);assert.equal(globalThis.agentMock.log.filter(r=>r.name==='local_chat').length,2);
 assert(result.content.includes('Выполнение задачи не подтверждено'));assert(!result.content.includes('Работа завершена'));
});
await check('Empty summary after a verified document does not re-enable writes or duplicate artifacts',async()=>{
 globalThis.agentMock={log:[],executed:0,result:{artifact:{id:'fixture',format:'pptx'},verification:{status:'verified'}},responses:[{toolCalls:[call('create_document',{format:'pptx',slides:[{title:'Complete',layout:'text'}]})]},{thinking:'Created.'},{thinking:'No visible summary.'}]};
 const result=await api.runWithTools({...options('Создай PPTX'),documentRequested:true});
 const requests=globalThis.agentMock.log.filter(r=>r.name==='local_chat');
 assert.equal(globalThis.agentMock.executed,1);assert.equal(requests[2].args.request.tools.length,0);
 assert(result.content.includes('Документ создан и проверен'));
});
await check('Empty answer after refusal cannot revive denied document creation',async()=>{
 let approvals=0;
 globalThis.agentMock={log:[],executed:0,policy:{requiresApproval:true,reason:'fixture',paths:[],outsidePaths:[]},responses:[{toolCalls:[call('create_document',{format:'pptx',slides:[{title:'Refused',layout:'text'}]})]},{thinking:'Refusal.'},{content:'Нет разрешения, файл не создан.'}]};
 const result=await api.runWithTools({...options('Создай PPTX'),documentRequested:true,approve:async()=>{approvals++;return false;}});
 const requests=globalThis.agentMock.log.filter(r=>r.name==='local_chat');
 assert.equal(approvals,1);assert.equal(globalThis.agentMock.executed,0);assert.equal(requests[2].args.request.tools.length,0);
 assert(result.content.includes('файл не создан'));
});
await check('Length-truncated thinking after read-only inspection retains tools with minimal effort',async()=>{
 const fsCatalog={tools:['read_text_file','edit_file'].map(name=>({type:'function',function:{name,parameters:{type:'object',properties:{path:{type:'string'},edits:{type:'array',items:{type:'object'}}},required:['path']}}})),status:[]};
 globalThis.agentMock={log:[],executed:0,result:{content:'const x = 1;',verification:{status:'verified'}},responses:[{toolCalls:[call('read_text_file',{path:'a.ts'})]},{thinking:'Long analysis cut off.',doneReason:'length'},{toolCalls:[call('edit_file',{path:'a.ts',edits:[{oldText:'1',newText:'2'}]})]},{content:'Updated a.ts.'}]};
 const result=await api.runWithTools({...options('Прочитай a.ts и замени 1 на 2'),effort:'Среднее',catalog:fsCatalog});
 const requests=globalThis.agentMock.log.filter(r=>r.name==='local_chat');
 assert.equal(globalThis.agentMock.executed,2);
 assert(requests[2].args.request.tools.some(t=>t.function.name==='edit_file'));
 assert.equal(requests[2].args.request.effort,'min');
 assert(result.content.includes('Updated a.ts'));
});
await writeFile(dir+'/regression-fixes.json',JSON.stringify({ok:true,checks},null,2));console.log(checks.length+' targeted regression checks passed');
