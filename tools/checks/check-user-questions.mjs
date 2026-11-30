import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {renderToStaticMarkup} from 'react-dom/server';
import {createElement} from 'react';
await mkdir('tests/.questions-runtime',{recursive:true});
const mock=await readFile('tools/mock-ipc.mjs','utf8');
const plugins=[{name:'question-fixtures',setup(b){
 b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const t=s=>s',loader:'js'}));
 b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:mock,loader:'js'}));
}}];
await build({stdin:{contents:"export {runWithTools} from './src/lib/agentTools';export * from './src/lib/userQuestions';export {chatSidebarActivity,aggregateSidebarActivity} from './src/lib/sidebarChatActivity';export {recoverRun,isRunActive} from './src/lib/chatLifecycle';export {UserQuestionPanel} from './src/components/chat/UserQuestionPanel';",resolveDir:process.cwd()},outfile:'tests/.questions-runtime/check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',loader:{'.css':'empty'},plugins});
const {runWithTools,UserQuestionSession,resumeQuestionTrace,reusableTaskAnswers,clarificationKey,clarificationBlockReason,chatSidebarActivity,aggregateSidebarActivity,recoverRun,isRunActive,UserQuestionPanel}=await import('../../tests/.questions-runtime/check.mjs');
const call=(name,args={})=>({function:{name,arguments:args}}),delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const checks=[];
async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
function fixture(responses,waiting=()=>{}){
 const snapshot={records:[],events:[],waiting:[]},mock={responses,log:[],executed:0};globalThis.agentMock=mock;
 const session=new UserQuestionSession('request',[],records=>{snapshot.records=records;},value=>{snapshot.waiting.push(value);waiting(value,session,mock);});
 const options={questions:session,requestId:'request',model:'fixture',profile:'qwen3.5:4b',messages:[{role:'user',content:'Read file, create a skill; ask me when necessary.'}],limit:32000,budget:2048,effort:'Минимальное',catalog:{tools:['read_text_file','write_file'].map(name=>({type:'function',function:{name,parameters:{type:'object',properties:{path:{type:'string'}},required:['path']}}})),status:[]},canceled:()=>false,onUpdate:()=>{},onActivity:event=>snapshot.events.push(structuredClone(event)),approve:async()=>true};
 return {session,options,mock,snapshot};
}
await check('20 sequential questions continue the same task without consuming the work action budget',async()=>{
 const responses=Array.from({length:20},(_,i)=>({toolCalls:[call('ask_user',{question:'Question '+i,options:['A','B']}),call('wait_for_user')]}));responses.push({content:'Done'});
 const f=fixture(responses,(waiting,session)=>{if(waiting)queueMicrotask(()=>session.answer(session.pending().id,'B'));});
 assert.equal((await runWithTools(f.options)).content,'Done');assert.equal(f.snapshot.records.length,20);assert.ok(f.snapshot.records.every(q=>q.status==='answered'&&q.answer==='B'));assert.equal(f.mock.executed,0);
 assert.equal(f.options.messages.filter(m=>m.role==='tool'&&m.tool_name==='wait_for_user').length,20);
});
await check('Independent reads run while question is open; waiting starts no extra inference',async()=>{
 const f=fixture([{toolCalls:[call('ask_user',{question:'Format?',options:['JSON'] }),call('read_text_file',{path:'SKILL.md'})]},{toolCalls:[call('wait_for_user')]},{content:'Done'}]);
 let done=false;const result=runWithTools(f.options).then(r=>{done=true;return r;});
 for(let i=0;i<40&&!f.snapshot.waiting.includes(true);i++)await delay(5);
 assert.ok(f.snapshot.waiting.includes(true));assert.equal(f.mock.executed,1);
 const before=f.mock.log.filter(c=>c.name==='local_chat').length;await delay(25);assert.equal(done,false);assert.equal(f.mock.log.filter(c=>c.name==='local_chat').length,before);
 assert.equal(f.session.answer(f.session.pending().id,'My custom format'),true);assert.equal((await result).content,'Done');
 assert.ok(f.options.messages.some(m=>m.role==='tool'&&m.content.includes('My custom format')));
});
await check('Premature final text cannot complete the task while a question is pending',async()=>{
 const f=fixture([{toolCalls:[call('ask_user',{question:'Which?',options:['One','Two']})]},{content:'I need your answer.'},{content:'Finished after answer'}],(waiting,session)=>{if(waiting)queueMicrotask(()=>session.answer(session.pending().id,'Two'));});
 assert.equal((await runWithTools(f.options)).content,'Finished after answer');assert.ok(f.options.messages.some(m=>m.role==='user'&&m.content.includes('clarification_answers')));
});
await check('Pending questions block mutations; queued actions after waiting must be reconsidered',async()=>{
 const f=fixture([{toolCalls:[call('ask_user',{question:'Where?',options:['Here']}),call('write_file',{path:'a'})]},{toolCalls:[call('wait_for_user'),call('write_file',{path:'a'})]},{content:'Done'}],(waiting,session)=>{if(waiting)queueMicrotask(()=>session.answer(session.pending().id,'Here'));});
 await runWithTools(f.options);assert.equal(f.mock.executed,0);assert.ok(f.options.messages.some(m=>m.content.includes('Re-evaluate')));
});
await check('Cancellation unblocks waiting and preserves pending question only for suspension',async()=>{
 let records=[];const session=new UserQuestionSession('request',[],r=>records=r,()=>{});const id=session.ask('Continue?',['Yes']).questionId;
 const waiting=session.wait(id);session.cancel(true);await assert.rejects(waiting);assert.equal(records[0].status,'pending');
 const restored=new UserQuestionSession('request',JSON.parse(JSON.stringify(records)),r=>records=r,()=>{});const resumed=restored.wait(id);assert.equal(restored.answer(id,'Yes'),true);assert.equal((await resumed).answer,'Yes');
 const stopped=new UserQuestionSession('other',[],r=>records=r,()=>{});stopped.ask('Next?',['A']);const pending=stopped.wait();stopped.cancel();await assert.rejects(pending);assert.equal(records[0].status,'cancelled');
});
await check('Question sessions and answers are isolated across chats; invalid options and stale answers rejected',async()=>{
 const a=new UserQuestionSession('a',[],()=>{},()=>{}),b=new UserQuestionSession('b',[],()=>{},()=>{}),id=a.ask('A?',['A']).questionId;
 assert.equal(b.answer(id,'B'),false);assert.throws(()=>b.ask('B?',[]));assert.throws(()=>b.ask('B?',['1','2','3','4','5','6']));assert.throws(()=>b.ask('B?',['A',' A ']));
 assert.equal(a.answer(id,'A'),true);assert.equal(a.answer(id,'Again'),false);assert.throws(()=>a.ask('Next?',['A']));assert.equal(a.takeAnswers().length,1);a.ask('Next?',['A']);
});
await check('Question UI renders 1 to 5 options plus custom answer, and restores saved draft',async()=>{
 for(let count=1;count<=5;count++){
  const question={id:'q',requestId:'r',question:'Question?',options:Array.from({length:count},(_,i)=>'Choice '+i),status:'pending',createdAt:1,draft:{choice:'custom',text:'Saved draft'}};
  const html=renderToStaticMarkup(createElement(UserQuestionPanel,{question,busy:false,waiting:true,onDraft(){},onReply(){},onStop(){}}));
  assert.equal((html.match(/type="radio"/g)??[]).length,count+1);assert.ok(html.includes('Saved draft'));assert.ok(html.includes('Ждёт ответа'));
 }
});
await check('Waiting status survives history recovery and aggregates in collapsed projects',async()=>{
 const question={status:'pending'},chat={userQuestions:[question],messages:[{run:{status:'waiting',startedAt:1,demo:false}}]};
 assert.equal(isRunActive(chat.messages[0].run),true);assert.equal(chatSidebarActivity(chat),'waiting');assert.equal(recoverRun(chat.messages[0].run).status,'interrupted');
 assert.equal(chatSidebarActivity({...chat,messages:[{unloaded:true}]}),'waiting');assert.equal(aggregateSidebarActivity([chat,{hasUnreadCompletion:true,messages:[]}]),'waiting');
});
await check('Resuming keeps verified tool results, interrupts pending calls and delivers saved answers without replay',async()=>{
 const trace=[{role:'assistant',content:'',tool_calls:[call('read_text_file',{path:'a'}),call('wait_for_user')]},{role:'tool',tool_name:'read_text_file',content:'VERIFIED_READ'},{role:'tool',tool_name:'wait_for_user',content:'{"pending":true}'}];
 const restored=resumeQuestionTrace(trace,[{id:'q',requestId:'r',question:'Format?',options:['JSON'],status:'answered',answer:'JSON',createdAt:1}]);
 assert.equal(restored[1].content,'VERIFIED_READ');assert.equal(JSON.parse(restored[2].content).executionState,'unknown');assert.ok(restored[3].content.includes('JSON'));assert.equal(trace[2].content,'{"pending":true}');
 const f=fixture([{content:'Continued'}]);f.options.messages.push(...restored);assert.equal((await runWithTools(f.options)).content,'Continued');assert.equal(f.mock.executed,0);
});
await check('Answered question is reused without another card, including after session restore',async()=>{
 let records=[],published=0;const first=new UserQuestionSession('r',[],r=>{records=r;published++;},()=>{});
 const q=first.ask('Какой формат?', ['JSON']);first.answer(q.questionId,'CSV');first.takeAnswers();
 const before=published;const reused=first.ask('  КАКОЙ   формат?! ',['JSON','CSV']);
 assert.equal(reused.answer,'CSV');assert.equal(reused.reused,true);assert.equal(published,before);assert.equal(first.pending(),undefined);assert.deepEqual(first.takeAnswers(),[]);
 const restored=new UserQuestionSession('r',structuredClone(records),()=>{throw Error('New card was not expected');},()=>{});
 assert.equal(restored.ask('Какой формат?', ['JSON']).answer,'CSV');assert.equal(restored.needsAnswer(),false);
});
await check('Only an unchanged continuation reuses a previous run answer; paths and negations remain distinct',()=>{
 const answers=[{id:'q',requestId:'old',question:'Формат?',answer:'JSON'}];
 for(const text of ['Продолжи','continue','go ahead.'])assert.equal(reusableTaskAnswers(answers,'new',text).length,1);
 for(const text of ['Продолжи, но теперь CSV','Используй YAML','Новая задача'])assert.equal(reusableTaskAnswers(answers,'new',text).length,0);
 assert.equal(reusableTaskAnswers(answers,'old','Работаем').length,1);
 assert.notEqual(clarificationKey('Удалить a/b?'),clarificationKey('Удалить a-b?'));assert.notEqual(clarificationKey('Удалить файл?'),clarificationKey('Не удалять файл?'));
});
await check('Immediate answer while entering wait cannot get lost',async()=>{
 let session;session=new UserQuestionSession('run',[],()=>{},waiting=>{if(waiting)session.answer(session.pending().id,'A');});
 const q=session.ask('Выбор?', ['A']);const result=await Promise.race([session.wait(q.questionId),delay(1000).then(()=>{throw Error('Lost wake-up');})]);assert.equal(result.answer,'A');
});
await check('Production loop reuses task answers without UI and stops repeated re-asks',async()=>{
 const f=fixture([{toolCalls:[call('ask_user',{question:'Формат?',options:['JSON']})]},{content:'Использую JSON.'}]);
 f.options.query='Продолжи';f.options.taskIntent=()=>({through:2,turn:{sourceId:'next',text:'Продолжи',mode:'work'},task:{sourceId:'root',goal:'Найди данные',expectedResult:'Данные найдены',status:'open',planIds:[],updates:[],results:[],answers:[{id:'old-q',requestId:'old',question:'Формат?',answer:'JSON'}]}});
 await runWithTools(f.options);assert.equal(f.snapshot.records.length,0);assert.equal(f.mock.executed,0);assert.equal(f.mock.log.filter(c=>c.name==='local_chat').length,2);
 const r=fixture(Array.from({length:8},(_,i)=>({toolCalls:[call('ask_user',{question:i%2?'ФОРМАТ?!':'Формат?',options:['JSON']})]})));r.options.query='Продолжи';r.options.taskIntent=f.options.taskIntent;
 await assert.rejects(()=>runWithTools(r.options),/повторные заблокированные/);assert.equal(r.snapshot.records.length,0);assert(r.mock.log.filter(c=>c.name==='local_chat').length<=5);
});
await check('Optional skill name question yields to defaults; explicit user choice and destinations remain allowed',async()=>{
 const state=goal=>({through:0,turn:{sourceId:'u',text:goal,mode:'work'},task:{sourceId:'u',goal,status:'open',expectedResult:'Сохранённый скилл',planIds:[],updates:[],answers:[],results:[]}});
 assert(clarificationBlockReason('Как назвать этот скилл?',state('Создай скилл для извлечения email')));
 assert(clarificationBlockReason('What name should this skill have?',state('Create a skill to extract emails')));
 for(const goal of ['Создай скилл, сначала спроси как назвать','Создай скилл, имя я выберу сам','Create a skill and ask me for the name'])assert.equal(clarificationBlockReason('Как назвать этот скилл?',state(goal)),'');
 for(const question of ['Что должен делать скилл?','В какую папку сохранить файл?','Как назвать файл проекта?','Какую команду должен выполнять скилл?','What command should the skill execute?','Как называется используемый API?','Какое имя у API сервиса?'])assert.equal(clarificationBlockReason(question,state('Создай скилл')),'');
 assert.equal(clarificationBlockReason('What name should it have?',state('Create file SKILL.md')),'');
 const f=fixture([{toolCalls:[call('ask_user',{question:'Как назвать этот скилл?',options:['extract-emails']})]},{content:'Не могу сохранить: инструмент недоступен.'}]);
 f.options.taskIntent=()=>state('Создай скилл извлечения email');await runWithTools(f.options);
 assert.equal(f.snapshot.records.length,0);assert(f.options.messages.some(m=>m.role==='tool'&&m.tool_name==='ask_user'&&JSON.parse(m.content).status==='not_needed'));
 assert(!f.options.messages.some(m=>m.content.includes('clarification_answers')));assert(f.snapshot.events.some(e=>e.title==='Уточнение не требуется'));
});
await writeFile('tests/.questions-runtime/results.json',JSON.stringify({passed:checks},null,2));
