import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
import {build} from 'esbuild';
import {parseHTML} from 'linkedom';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
const directory=path.resolve('Architecture/validation/chat-hosts');await mkdir(directory,{recursive:true});
const original=await readFile('src/components/obsidian/ObsidianMiniChat.tsx','utf8');
const parsed=ts.createSourceFile('mini.tsx',original,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const component=parsed.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='ObsidianMiniChat');
const render=component?.body?.statements.find(ts.isReturnStatement);assert(render,'Production component render boundary must exist');
const source=original.slice(0,render.getStart(parsed))+'globalThis.hostView={setDraft,handleSend,handleStop,stored,running};return null;'+original.slice(render.end);
const plugin={name:'host-fixtures',setup(b){
 b.onResolve({filter:/^@tauri-apps\//},()=>({path:'native',namespace:'fixture'}));
 b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'fixture'}));
 for(const module of ['agentTools','contextMemory','voiceInput','fileDrop','hardwareAdvisor','useApiModelContext','useModelSpeeds','notifications'])b.onResolve({filter:new RegExp('(^|/)'+module+'$')},()=>({path:module,namespace:'fixture'}));
 b.onResolve({filter:/\.(css|svg)$/},()=>({path:'asset',namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},({path:p})=>({loader:'js',contents:({
 native:'export class Channel{onmessage=()=>{}};export const invoke=(...args)=>globalThis.hostIPC(...args);export const listen=async()=>()=>{};export const open=async()=>null;export const openUrl=async()=>{};',
 labels:'export const t=x=>x;export const locale=()=>"en";',
 agentTools:'export const obsidianTools=[];export const runWithTools=args=>globalThis.hostLoop(args);',
 contextMemory:'export const compactMemory=args=>globalThis.hostCompact(args);',
 voiceInput:'export const useVoiceInput=()=>({});',fileDrop:'export const useFileDrop=()=>({});',
 hardwareAdvisor:'export const useHardwareAdvisor=()=>({hardware:null,model:null});export const assessHardware=()=>({modelContextLimit:32000,warn:false});export const hardwareKey=()=>"fixture";',
 useApiModelContext:'export const useApiModelContext=()=>({dynamicApiContext:32000});',
 useModelSpeeds:'export const useModelSpeeds=()=>({});',notifications:'export const enableChatNotifications=async()=>false;export const notifyChatFinished=async()=>{};',asset:'export default "";'
 })[p]}));
}};
await build({stdin:{contents:source,loader:'tsx',resolveDir:path.resolve('src/components/obsidian')},outfile:path.join(directory,'mini.mjs'),bundle:true,platform:'node',format:'esm',packages:'external',plugins:[plugin]});
await build({stdin:{contents:"export {runChatSend} from './src/lib/chatSendRunner';export {runSubagentTask,SubagentExecutionQueue} from './src/lib/subagentRuntime';",resolveDir:process.cwd()},outfile:path.join(directory,'hosts.mjs'),bundle:true,platform:'node',format:'esm',packages:'external',plugins:[plugin]});
const {window}=parseHTML('<html><body><div id="root"></div></body></html>');
const ownedIntervals=new Set();const nativeSetInterval=globalThis.setInterval;const trackedSetInterval=(...args)=>{const timer=nativeSetInterval(...args);ownedIntervals.add(timer);return timer;};
const storage=new Map();const localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
Object.assign(globalThis,{window,document:window.document,HTMLElement:window.HTMLElement,Element:window.Element,Node:window.Node,localStorage,IS_REACT_ACT_ENVIRONMENT:true});
Object.assign(window,{localStorage,setTimeout,clearTimeout,setInterval:trackedSetInterval,clearInterval});
globalThis.requestAnimationFrame=()=>0;globalThis.cancelAnimationFrame=()=>{};
const nativeCalls=[];globalThis.hostIPC=async(name,args)=>{nativeCalls.push({name,args});if(name==='count_local_tokens')return {tokens:100,estimated:true};if(name==='prepare_agent_tools')return {tools:[],status:[]};if(name==='read_project_directory')return [];if(name==='persistent_memory_get')return {entries:[]};if(name==='model_thinking_support')return {mode:'configurable',values:[true,false]};if(name==='skills_list')return {installed:[],custom:[],damaged:[]};if(name==='mcp_index')return [];return {};};
const {ObsidianMiniChat}=await import(pathToFileURL(path.join(directory,'mini.mjs')).href);
const {runChatSend,runSubagentTask,SubagentExecutionQueue}=await import(pathToFileURL(path.join(directory,'hosts.mjs')).href);
const done={content:'fixture reply',thinking:'',done:true,promptTokens:10,outputTokens:2,doneReason:'stop',stage:'answer',resetContent:false,contextTokens:12};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {resolve,reject,promise};};
function assertResidency(requestId){
 const begins=nativeCalls.filter(x=>x.name==='begin_model_task'&&x.args.requestId===requestId);
 const ends=nativeCalls.filter(x=>x.name==='finish_model_task'&&x.args.requestId===requestId);
 assert.equal(begins.length,1);assert.equal(ends.length,1);
}
const tick=()=>new Promise(r=>setTimeout(r,0));
const props={vaultPath:'D:/selected-vault',vaultName:'Selected',activeNotePath:'note.md',localModels:[{name:'fixture-model',size:1}],defaultModel:'fixture-model',defaultContext:32000};
const root=createRoot(document.getElementById('root'));
await act(async()=>root.render(React.createElement(ObsidianMiniChat,props)));
async function draft(text){await act(async()=>hostView.setDraft(text));}
let gate=deferred(),ready=deferred(),captured;
globalThis.hostLoop=args=>{captured=args;ready.resolve();return gate.promise;};
await draft('Read this vault only');let running;
await act(async()=>{running=hostView.handleSend();await ready.promise;});
assert.equal(captured.obsidianVaultPath,props.vaultPath);assert.equal(captured.obsidianPrimary,true);
assert.equal(captured.managedIntegrations,false);
assert(!captured.roots?.includes('D:/other-vault'));
await act(async()=>root.render(React.createElement(ObsidianMiniChat,{...props,hidden:true})));
assert.equal(captured.canceled(),false);assert(!nativeCalls.some(x=>x.name==='cancel_local_chat'));
await act(async()=>{gate.resolve(done);await running;});
assertResidency(captured.requestId);
assert.equal(hostView.stored.messages.at(-1).run.status,'completed');
console.log('PASS actual vault send callback retains selected scope and finishes while its panel is hidden');
for(const cancel of [false,true]){
 gate=deferred();ready=deferred();globalThis.hostLoop=args=>{captured=args;ready.resolve();return gate.promise;};
 await draft(cancel?'Cancel fixture':'Fail fixture');
 await act(async()=>{running=hostView.handleSend();await ready.promise;});
 await act(async()=>{if(cancel)hostView.handleStop();gate.reject(new Error(cancel?'fixture stopped':'fixture unavailable'));await running;});
 assertResidency(captured.requestId);
 assert.equal(hostView.stored.messages.at(-1).run.status,'interrupted');assert(hostView.stored.messages.at(-1).error);
}
console.log('PASS actual vault errors and explicit cancellation remain interrupted in saved history');
let attempts=0,compactInput;const before=structuredClone(hostView.stored.messages);
const trace={role:'tool',tool_name:'read_text_file',content:'Actual read marker'};
globalThis.hostLoop=async args=>{captured=args;assert.equal(args.obsidianVaultPath,props.vaultPath);if(++attempts===1){args.messages.push(trace);return {...done,doneReason:'context_limit',content:'partial'};}return done;};
globalThis.hostCompact=async args=>{compactInput=args;return {summary:'{"goal":"fixture prior task"}',historyStart:0};};
await draft('Continue after context limit');await act(async()=>hostView.handleSend());
assert.equal(attempts,2);assert(compactInput.interrupted.reasoning.includes('Actual read marker'));
assertResidency(captured.requestId);
for(const old of before)assert.deepEqual(hostView.stored.messages.find(x=>x.id===old.id),old);
assert.equal(hostView.stored.messages.at(-1).run.status,'completed');
console.log('PASS actual vault context-limit recovery passes tool provenance to compaction and preserves original saved messages');
const residencyBeforeApi=nativeCalls.filter(x=>['begin_model_task','finish_model_task'].includes(x.name)).length;
await act(async()=>root.render(React.createElement(ObsidianMiniChat,{...props,vaultPath:'D:/api-vault',defaultModel:'api:openai:fixture',localModels:[],apiProvider:{enabled:true,preset:'openai',baseUrl:'https://example.invalid/v1',hasCredential: true,model:'fixture',models:['fixture'],providers:{}}})));
globalThis.hostLoop=async args=>{assert(args.model.startsWith('api:'));assert.equal(args.managedIntegrations,false);return done;};
await draft('API host fixture');await act(async()=>hostView.handleSend());
assert.equal(nativeCalls.filter(x=>['begin_model_task','finish_model_task'].includes(x.name)).length,residencyBeforeApi);
await act(async()=>root.unmount());

// The executor owns project isolation and confirmations independently of the vault host.
let chats=[{id:'parent',title:'Parent',projectId:'p',messages:[]}];let prepared;
const previousIPC=globalThis.hostIPC;globalThis.hostIPC=async(name,args)=>{if(name==='prepare_agent_tools')prepared=args;return previousIPC(name,args);};
const host={parentChatId:'parent',parentChatTitle:'Parent',parentMessageId:'turn',parentRequestId:'run',parentModel:'fixture-model',parentContextLimit:32000,parentEffort:'Среднее',project:{id:'p',name:'Selected',folderPaths:['D:/selected-project']},accessMode:'full',settings:{reserveRAMGB:4},localModels:[{name:'fixture-model',size:1}],hardware:null,getChats:()=>chats,setChats:update=>{chats=typeof update==='function'?update(chats):update;},requestToolApproval:async()=>false,resolveToolApproval(){}};
for(const failure of [false,true,"cancel"]){
 const childQueue=new SubagentExecutionQueue();
 const result=await runSubagentTask({host,args:{name:'Host fixture',task:'Read selected project only',model:'fixture-model'},parentCanceled:()=>false,onParentEventUpdate(){},queue:childQueue,executeLoop:async input=>{assert.deepEqual(input.roots,['D:/selected-project']);assert.equal(await input.approve({name:'run_command',args:{},reason:'fixture'}),false);if(failure==='cancel'){childQueue.stop(chats.at(-1).id);assert.equal(input.canceled(),true);throw Error('fixture stopped');}if(failure)throw Error('fixture unavailable');return done;}});
 assert.equal(prepared.mode,'auto');assert.equal(result.status,failure==='cancel'?'stopped':failure?'failed':'completed',JSON.stringify(result));assert.equal(result.completed,!failure);
}
console.log('PASS actual subagent execution preserves project roots, denied confirmations, failure and cancellation status');

const noop=()=>{};
for(const projectMode of [false,true])for(const outcome of ["done","error","cancel","context","stalled_context"]){
 let mainChats=[{id:'main-chat',title:'Main fixture',projectId:projectMode?'project':null,localModel:'fixture-model',messages:[{id:'old-user',role:'user',text:'Earlier request'},{id:'old-assistant',role:'assistant',text:'Earlier answer',toolTrace:[{role:'tool',tool_name:'read_text_file',content:'Saved original trace'}]}]}];
 const selected=mainChats[0];const originalMessages=structuredClone(selected.messages);let modelRequests=0,mainCompact;const notices=[];
 globalThis.hostCompact=async args=>{mainCompact=args;return {id:'fixture-version',summary:JSON.stringify({goal:'Earlier goal',requirements:[],decisions:[],facts:[],artifacts:[],pending_tasks:[],open_questions:[],uncertainties:[]}),historyStart:0,sourceMessageIds:[],retainedTokens:100,summaryTokens:20,createdAt:Date.now(),model:'fixture-model'};};
 const mainIPC=globalThis.hostIPC;
 globalThis.hostIPC=async(name,args)=>{if(name==='load_history_pdf_sources'||name==='load_task_memory_sources')return [];if(name==='search_context_fragments')return {fragments:[],pendingMessages:0};if(name==='project_rules')return '';if(name==='project_repo_map')return {mapText:''};if(name==='persistent_memory_get')return {entries:[]};return mainIPC(name,args);};
 globalThis.hostLoop=async args=>{modelRequests++;if(modelRequests>6)throw Error('Unbounded context retry');assert.deepEqual(prepared.roots,projectMode?['D:/selected-project']:[]);assert.deepEqual(args.subagentHost?.project.folderPaths??[],projectMode?['D:/selected-project']:[]);assert.equal(args.obsidianVaultPath,undefined);if(outcome==='error')throw Error('fixture unavailable');if(outcome==='cancel'){ctx.activeInference.current.get(selected.id).cancel=true;throw Error('fixture stopped');}if(outcome==='stalled_context')return {...done,content:'partial',doneReason:'context_limit'};if(outcome==='context'&&modelRequests===1){args.messages.push({role:'tool',tool_name:'read_text_file',content:'Main recovery marker'});args.onHistory?.();return {...done,content:'partial',doneReason:'context_limit'};}return done;};
 const ctx={speechBusy:false,isAppExiting:()=>false,selectedChat:selected,selectedChatId:selected.id,selectedProject:projectMode?{id:'project',name:'Selected project',folderPaths:['D:/selected-project']}:null,pendingChat:null,settings:{localModel:'fixture-model',model:'fixture-model',effort:'Среднее'},draft:'Explain this task',setDraft:noop,pendingLinks:[],setPendingLinks:noop,files:[],setFiles:noop,composerMode:'send',isCurrentChatRunning:false,fileLimit:4,linkLimit:4,draftsReady:true,historyReady:true,resourceScheduler:{ready:true},modelSetup:{connected:true,models:[{name:'fixture-model'}],refresh:async()=>{}},sending:{current:new Set()},activeInference:{current:new Map()},contextLimit:32000,contextUsed:0,hardwareAssessment:{warn:false,recommendedContext:32000},hardwareWarningsEnabled:false,hardwareWarningsHidden:{},hardwareAcknowledged:{current:new Set()},advisor:{hardware:null},shownSearchNotices:{current:new Set()},setMessageEdit:noop,setRevisionSelection:noop,setDiffTarget:noop,setProjectTab:noop,planningEnabled:false,accessMode:'auto',setChats:update=>{mainChats=typeof update==='function'?update(mainChats):update;},setSelectedChatId:noop,selectedChatRef:{current:selected.id},visibleChatRef:{current:selected.id},notificationChats:{current:mainChats},questionSessions:{current:new Map()},usageListener:{current:Promise.resolve()},loadHistoryRange:async(chat,start,end)=>chat.messages.slice(start,end),flushHistory:async()=>{},requestToolApproval:async()=>false,resolveToolApproval:noop,announceChatFinished:noop,setNotice:x=>notices.push(x)};
 await runChatSend(ctx,undefined,true);
 assert.equal(modelRequests,outcome==='stalled_context'?3:outcome==='context'?2:1,JSON.stringify({outcome,mainChats,notices}));
 assert.equal(mainChats[0].messages.at(-1).run.status,['error','cancel','stalled_context'].includes(outcome)?'interrupted':'completed',JSON.stringify({outcome,mainChats}));
 for(const old of originalMessages)assert.deepEqual(mainChats[0].messages.find(m=>m.id===old.id),old);
 if(outcome==='context')assert(mainCompact.interrupted.reasoning.includes('Main recovery marker'));
 assert.equal(ctx.activeInference.current.size,0);assert.equal(ctx.sending.current.size,0);
 globalThis.hostIPC=mainIPC;
}
console.log('PASS actual main/project callbacks preserve roots and saved traces across completion, failure, cancel and context recovery');
await writeFile(path.join(directory,'coverage.json'),JSON.stringify({fixtureOnly:true,loopIsStubbed:true,compactionIsStubbed:true,renderReplaced:true,covered:['actual vault callback hidden/error/cancel/context-limit','actual subagent roots/approval/failure/cancellation','actual main/project completion, roots, errors, cancellation and context-limit recovery'],notCovered:['native model generation','rendered UI']},null,2));

for(const timer of ownedIntervals)clearInterval(timer);
