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
await check('Markdown uses the same slide planner before writing and during rendering',()=>{
 assert.equal(presentationSlideCount({content:'# One\nBody.\n\n# Two\nSecond.'}),2);
 assert.equal(presentationSlideCount({content:'# Empty heading\n\n# Actual\nBody.'}),2);
 assert.equal(presentationSlideCount({content:'# Long\n'+'x'.repeat(2200)}),3);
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
await writeFile(dir+'/regression-fixes.json',JSON.stringify({ok:true,checks},null,2));console.log(checks.length+' targeted regression checks passed');
