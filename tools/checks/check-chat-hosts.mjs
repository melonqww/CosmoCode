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
const nativeCalls=[];globalThis.hostIPC=async(name,args)=>{nativeCalls.push({name,args});if(name==='test_environment_status')return {exists:false};if(name==='obsidian_scoped_materials')return {items:[]};if(name==='obsidian_storage_revision')return 'fixture-storage-revision';if(name==='obsidian_agent_recall')return {vaultName:'Fixture',totalNotes:2,notes:[{relativePath:'allowed/source.md',excerpt:'Fixture knowledge fragment',startLine:4,endLine:7,relatedPaths:['allowed/related.md']}]};if(name==='count_local_tokens')return {tokens:100,estimated:true};if(name==='prepare_agent_tools')return {tools:[],status:[]};if(name==='read_project_directory')return [];if(name==='persistent_memory_get')return {entries:[]};if(name==='model_thinking_support')return {mode:'configurable',values:[true,false]};if(name==='skills_list')return {installed:[],custom:[],damaged:[]};if(name==='mcp_index')return [];return {};};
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
assert.equal(captured.managedIntegrations,false);assert(JSON.stringify(captured.messages).includes('allowed/related.md'));assert(captured.messages.some(m=>typeof m.content==='string'&&m.content.includes('"startLine":4')));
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
assert.equal(attempts,2);assert(compactInput.interrupted.reasoning.includes('Actual read marker'));assert(JSON.stringify(compactInput.referenceMessages).includes('allowed/related.md'));assert(JSON.stringify(captured.messages).includes('allowed/source.md'));
assertResidency(captured.requestId);
for(const old of before)assert.deepEqual(hostView.stored.messages.find(x=>x.id===old.id),old);
assert.equal(hostView.stored.messages.at(-1).run.status,'completed');
console.log('PASS actual vault context-limit recovery passes tool provenance to compaction and preserves original saved messages');
const beforeRevision=structuredClone(hostView.stored.messages),originalRevisionIPC=globalThis.hostIPC;
globalThis.hostIPC=async(name,args)=>name==='obsidian_storage_revision'?'updated-storage-visibility':originalRevisionIPC(name,args);
globalThis.hostLoop=async args=>{assert(args.obsidianStorageScope.allowUploads);const prompt=JSON.stringify(args.messages);assert(!prompt.includes('Actual read marker'));assert(!prompt.includes('fixture prior task'));return done;};
await draft('Find another file in Storage');await act(async()=>hostView.handleSend());
for(const old of beforeRevision)assert.deepEqual(hostView.stored.messages.find(item=>item.id===old.id),old);
globalThis.hostIPC=originalRevisionIPC;
console.log('PASS actual mini-chat send drops stale Storage context after native visibility revision changes');
const previousMini=structuredClone(hostView.stored.messages);
await act(async()=>root.render(React.createElement(ObsidianMiniChat,{...props,agentExclusions:['D:/selected-vault/note.md']})));
globalThis.hostLoop=async args=>{
 assert.equal(args.restrictedScope,true);assert.deepEqual(args.obsidianExclusions,['D:/selected-vault/note.md']);
 const modelInput=JSON.stringify(args.messages);assert(!modelInput.includes('Actual read marker'));assert(!modelInput.includes('The user currently has this note open: note.md'));
 return done;
};
await draft('Find permitted notes');await act(async()=>hostView.handleSend());
for(const old of previousMini)assert.deepEqual(hostView.stored.messages.find(item=>item.id===old.id),old);
console.log('PASS actual mini-chat host drops revoked prior context and excluded note metadata while preserving visible messages');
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
 assert.equal(prepared.mode,'auto');assert.equal(prepared.testEnvironmentOwner.chatId,chats.at(-1).id);assert.equal(prepared.testEnvironmentOwner.projectId,'p');assert.equal(result.status,failure==='cancel'?'stopped':failure?'failed':'completed',JSON.stringify(result));assert.equal(result.completed,!failure);
}
console.log('PASS actual subagent execution preserves project roots, denied confirmations, failure and cancellation status');

const noop=()=>{};
for(const projectMode of [false,true])for(const outcome of ["done","error","cancel","context","stalled_context","restricted","memory_off","hybrid","test_env_deleted","cold_inventory","missing_inventory","inventory_navigation","inventory_error"]){
 let mainChats=[{id:'main-chat',title:'Main fixture',projectId:projectMode?'project':null,localModel:'fixture-model',messages:[{id:'old-user',role:'user',text:'Earlier request'},{id:'old-assistant',role:'assistant',text:'Earlier answer',toolTrace:[{role:'tool',tool_name:'read_text_file',content:'Saved original trace'}]}]}];
 const selected=mainChats[0];if(outcome==="test_env_deleted"){selected.testEnvironmentUsed=true;selected.testEnvironmentId="env-fixture-old";selected.testEnvironmentRevision="stale-revision";selected.testEnvironmentProjectId=projectMode?"project":null;selected.contextSummary="SECRET_TEST_ENV_SUMMARY";}if(outcome==="restricted"||outcome==="memory_off"){selected.agentAccess={obsidian:projectMode,attachments:false,materials:false};selected.contextSummary="SECRET_SUMMARY";selected.restoredFiles=["D:/selected-project/private/secret.txt"];}const originalMessages=structuredClone(selected.messages);let modelRequests=0,mainCompact;const notices=[];
 globalThis.hostCompact=async args=>{mainCompact=args;return {id:'fixture-version',summary:JSON.stringify({goal:'Earlier goal',requirements:[],decisions:[],facts:[],artifacts:[],pending_tasks:[],open_questions:[],uncertainties:[]}),historyStart:outcome==='context'?1:0,sourceMessageIds:[],retainedTokens:outcome==='context'?80:100,summaryTokens:20,createdAt:Date.now(),model:'fixture-model'};};
 const mainIPC=globalThis.hostIPC;
 globalThis.hostIPC=async(name,args)=>{if(name==='local_models'&&['cold_inventory','missing_inventory','inventory_navigation','inventory_error'].includes(outcome)){nativeCalls.push({name,args});if(outcome==='inventory_error')throw Error('fixture inventory not ready');if(outcome==='inventory_navigation')ctx.selectedChatRef.current='another-chat';return {models:outcome==='missing_inventory'?[]:[{name:'fixture-model'}]};}if(name==='local_audio_models'||name==='local_video_models')return [];if(name==='load_history_pdf_sources'||name==='load_task_memory_sources')return [];if(name==='search_context_fragments')return {fragments:[],pendingMessages:0};if(name==='project_rules')return '';if(name==='project_repo_map')return {mapText:''};if(name==='persistent_memory_get')return {entries:[]};return mainIPC(name,args);};
 globalThis.hostLoop=async args=>{modelRequests++;if(modelRequests>6)throw Error('Unbounded context retry');assert.deepEqual(prepared.roots,projectMode?['D:/selected-project']:[]);assert.equal(prepared.testEnvironmentOwner.chatId,'main-chat');assert.equal(prepared.testEnvironmentOwner.projectId,projectMode?'project':null);if(outcome==='test_env_deleted'){assert(!args.restrictedScope);assert(args.managedIntegrations);const prompt=JSON.stringify(args.messages);for(const old of ['Saved original trace','SECRET_TEST_ENV_SUMMARY','Earlier request'])assert(!prompt.includes(old));}if(outcome==='restricted'||outcome==='memory_off'){
   assert.equal(args.restrictedScope,true);assert.equal(args.managedIntegrations,false);assert.equal(args.subagentHost,undefined);assert.equal(args.obsidianVaultPath,null);
   assert.equal(args.pdfAttachments.length,0);const input=JSON.stringify(args.messages);
   for(const secret of ['SECRET_SUMMARY','Saved original trace','Earlier request','private/secret.txt'])assert(!input.includes(secret),secret);
 }else{if(outcome==='test_env_deleted')assert.equal(args.subagentHost,undefined,'Do not delegate when old context is withheld');else assert.deepEqual(args.subagentHost?.project?.folderPaths??[],projectMode?['D:/selected-project']:[]);assert.equal(args.obsidianVaultPath,outcome==='hybrid'?'D:/vault':undefined);if(outcome==='hybrid'){assert(JSON.stringify(args.messages).includes('allowed/source.md'));assert(JSON.stringify(args.messages).includes('allowed/related.md'));}}if(outcome==='error')throw Error('fixture unavailable');if(outcome==='cancel'){ctx.activeInference.current.get(selected.id).cancel=true;throw Error('fixture stopped');}if(outcome==='stalled_context')return {...done,content:'partial',doneReason:'context_limit'};if(outcome==='context'&&modelRequests===2)assert(args.messages.some(entry=>entry.content==='Main recovery marker'));if(outcome==='context'&&modelRequests===1){args.messages.push({role:'tool',tool_name:'read_text_file',content:'Main recovery marker'});args.onHistory?.();return {...done,content:'partial',doneReason:'context_limit'};}return done;};
 const ctx={speechBusy:false,isAppExiting:()=>false,selectedChat:selected,selectedChatId:selected.id,selectedProject:projectMode?{id:'project',name:'Selected project',folderPaths:['D:/selected-project']}:null,pendingChat:null,settings:{localModel:'fixture-model',model:'fixture-model',effort:'Среднее'},draft:'Explain this task',setDraft:noop,pendingLinks:[],setPendingLinks:noop,files:[],setFiles:noop,composerMode:'send',isCurrentChatRunning:false,fileLimit:4,linkLimit:4,draftsReady:true,historyReady:true,resourceScheduler:{ready:true},modelSetup:{connected:true,models:[{name:'fixture-model'}],refresh:async()=>{}},sending:{current:new Set()},activeInference:{current:new Map()},contextLimit:32000,contextUsed:0,hardwareAssessment:{warn:false,recommendedContext:32000},hardwareWarningsEnabled:false,hardwareWarningsHidden:{},hardwareAcknowledged:{current:new Set()},advisor:{hardware:null},shownSearchNotices:{current:new Set()},setMessageEdit:noop,setRevisionSelection:noop,setDiffTarget:noop,setProjectTab:noop,planningEnabled:false,accessMode:'auto',setChats:update=>{mainChats=typeof update==='function'?update(mainChats):update;},setSelectedChatId:noop,selectedChatRef:{current:selected.id},visibleChatRef:{current:selected.id},notificationChats:{current:mainChats},questionSessions:{current:new Map()},usageListener:{current:Promise.resolve()},loadHistoryRange:async(chat,start,end)=>chat.messages.slice(start,end),flushHistory:async()=>{},requestToolApproval:async()=>false,resolveToolApproval:noop,announceChatFinished:noop,setNotice:x=>notices.push(x)};
 if(['cold_inventory','missing_inventory','inventory_navigation','inventory_error'].includes(outcome))ctx.modelSetup.models=[];
 if(outcome==='hybrid')ctx.settings.obsidianVaultPath='D:/vault';
 if(outcome==='restricted'||outcome==='memory_off'){
   ctx.settings.obsidianVaultPath='D:/vault';
   if(outcome==='memory_off'){ctx.settings.obsidianMemoryEnabled=false;selected.agentAccess={};}
   if(projectMode&&outcome==='restricted'){ctx.selectedProject.agentAccess={obsidian:false};ctx.selectedProject.agentExcludedPaths=['D:/selected-project/private'];}
 }
 const callsBefore=nativeCalls.length;
 await runChatSend(ctx,undefined,true);
 if(['cold_inventory','missing_inventory','inventory_navigation','inventory_error'].includes(outcome)){
   assert(nativeCalls.slice(callsBefore).some(item=>item.name==='local_models'),'Stale startup inventory must be refreshed');
   if(outcome!=='cold_inventory'){
     assert.equal(modelRequests,0);
     assert.deepEqual(mainChats[0].messages,originalMessages);
     if(outcome==='missing_inventory')assert(notices.includes('Выберите установленную модель или скачайте её в настройках.'));
     if(outcome==='inventory_error')assert(notices.includes('Не удалось получить список локальных моделей. Повторите попытку.'));
     assert.equal(ctx.sending.current.size,0);
     globalThis.hostIPC=mainIPC;continue;
   }
 }
 if(outcome==='restricted' ||outcome==='memory_off'){
   const recent=nativeCalls.slice(callsBefore);
   assert(!recent.some(item=>['obsidian_agent_recall','load_task_memory_sources','load_history_pdf_sources','project_repo_map','project_rules','search_context_fragments'].includes(item.name)));
   const scope=recent.find(item=>item.name==='prepare_agent_tools')?.args;assert.equal(scope.restrictedScope,true);assert.equal(scope.allowExistingMaterials,outcome==='memory_off');assert.equal(scope.allowAttachments,outcome==='memory_off');if(outcome==='memory_off')assert.equal(scope.vaultFileBoundary,'D:/vault');
 }
 assert.equal(modelRequests,outcome==='context'?2:1,JSON.stringify({outcome,mainChats,notices}));
 assert.equal(mainChats[0].messages.at(-1).run.status,['error','cancel','stalled_context'].includes(outcome)?'interrupted':'completed',JSON.stringify({outcome,mainChats}));
 for(const old of originalMessages)assert.deepEqual(mainChats[0].messages.find(m=>m.id===old.id),old);
 if(outcome==='context'){assert(!JSON.stringify(mainCompact).includes('Main recovery marker'));assert(mainChats[0].messages.at(-1).toolTrace.some(entry=>entry.content==='Main recovery marker'));}if(outcome==='test_env_deleted'){const recent=nativeCalls.slice(callsBefore);assert(recent.some(item=>item.name==='test_environment_status'));assert(!recent.some(item=>['load_task_memory_sources','load_history_pdf_sources','search_context_fragments'].includes(item.name)));}
 assert.equal(ctx.activeInference.current.size,0);assert.equal(ctx.sending.current.size,0);
 globalThis.hostIPC=mainIPC;
}
console.log('PASS startup model inventory refresh accepts installed models, rejects genuinely missing ones, and cancels stale navigation');
console.log('PASS actual main/project callbacks preserve roots and saved traces across completion, failure, cancel and context recovery');
console.log('PASS actual main/project scoped sends reject prior summary, trace and source retrieval and do not provide subagent or unconfined host');
console.log('PASS main/project/subagent host pins test environment owner and withholds deleted workspace history without turning off ordinary project tools');
console.log('PASS mini, normal and project hosts retain exact allowed graph/source lines, global memory disable suppresses prior context and leaves other categories independent');
await writeFile(path.join(directory,'coverage.json'),JSON.stringify({fixtureOnly:true,loopIsStubbed:true,compactionIsStubbed:true,renderReplaced:true,covered:['actual vault callback hidden/error/cancel/context-limit','actual subagent roots/approval/failure/cancellation','actual main/project completion, roots, errors, cancellation and context-limit recovery'],notCovered:['native model generation','rendered UI']},null,2));


// Actual main-chat stop/continue entry point with a local image IPC fixture.
{
 const model='fixture-image-resume', now=Date.now(), original={id:'image-user',role:'user',text:'Two variants'};
 const selected={id:'main-image-chat',title:'Image fixture',projectId:null,localModel:model,messages:[original,{id:'image-assistant',role:'assistant',model,text:'',run:{status:'interrupted',interruptedReason:'user',startedAt:now,demo:false},imageGeneration:{active:false,model,prompt:original.text,count:2,startedAt:now,settings:{count:2,aspectRatio:'3:2'},slots:[0,1].map(index=>({index,status:'queued',percent:null}))}}]};
 let mainChats=[selected], projectMode=false, notices=[], requests=[], mode='cancel';const snapshots=[];const prevIPC=globalThis.hostIPC;
 const ctx={speechBusy:false,isAppExiting:()=>false,selectedChat:selected,selectedChatId:selected.id,selectedProject:projectMode?{id:'project',name:'Selected project',folderPaths:['D:/selected-project']}:null,pendingChat:null,settings:{localModel:'fixture-image-resume',model:'fixture-image-resume',effort:'Среднее'},draft:'Explain this task',setDraft:noop,pendingLinks:[],setPendingLinks:noop,files:[],setFiles:noop,composerMode:'send',isCurrentChatRunning:false,fileLimit:4,linkLimit:4,draftsReady:true,historyReady:true,resourceScheduler:{ready:true},modelSetup:{connected:true,models:[{name:'fixture-image-resume'}],refresh:async()=>{}},sending:{current:new Set()},activeInference:{current:new Map()},contextLimit:32000,contextUsed:0,hardwareAssessment:{warn:false,recommendedContext:32000},hardwareWarningsEnabled:false,hardwareWarningsHidden:{},hardwareAcknowledged:{current:new Set()},advisor:{hardware:null},shownSearchNotices:{current:new Set()},setMessageEdit:noop,setRevisionSelection:noop,setDiffTarget:noop,setProjectTab:noop,planningEnabled:false,accessMode:'auto',setChats:update=>{mainChats=typeof update==='function'?update(mainChats):update;},setSelectedChatId:noop,selectedChatRef:{current:selected.id},visibleChatRef:{current:selected.id},notificationChats:{current:mainChats},questionSessions:{current:new Map()},usageListener:{current:Promise.resolve()},loadHistoryRange:async(chat,start,end)=>chat.messages.slice(start,end),flushHistory:async()=>{},requestToolApproval:async()=>false,resolveToolApproval:noop,announceChatFinished:noop,setNotice:x=>notices.push(x)};
 ctx.setChats=update=>{mainChats=typeof update==='function'?update(mainChats):update;snapshots.push(structuredClone(mainChats[0].messages.at(-1)));};
 globalThis.hostIPC=async(name,args)=>{if(name==='local_image_capabilities')return {isImageGenerator:true,isPureImageModel:true,apiProtocol:'local-sd',maxCount:4,aspectRatios:['3:2']};if(name==='local_runtime_status')throw Error('Image resume must not require llama-server health');if(name==='generate_images'){
   requests.push(args.request);const id=mode==='cancel'?'first':'second';const rec={id,path:'main-image-chat/'+id+'.png',mimeType:'image/png',format:'PNG',model,prompt:original.text,createdAt:now};args.onEvent.onmessage({index:0,status:'generating',percent:35});args.onEvent.onmessage({index:0,status:'completed',percent:100,image:rec});if(mode==='cancel'){ctx.activeInference.current.get(selected.id).cancel=true;throw Error('IMAGE_CANCELLED');}return {images:[rec],text:''};}return prevIPC(name,args);};
 const resume=async()=>{ctx.selectedChat=mainChats[0];ctx.notificationChats.current=mainChats;const m=ctx.selectedChat.messages.at(-1);await runChatSend(ctx,undefined,true,undefined,{original,message:m,previous:[],questions:[]});};
 await resume();let stopped=mainChats[0].messages.at(-1);assert.equal(stopped.run.status,'interrupted',JSON.stringify(stopped));assert.equal(stopped.imageGeneration.active,false);assert.deepEqual(stopped.generatedImages.map(x=>x.id),['first']);assert.equal(stopped.imageGeneration.slots[0].percent,100);assert.equal(requests[0].count,2);assert.equal(requests[0].aspectRatio,'3:2');
 mode='resume';await resume();const finished=mainChats[0].messages.at(-1);assert.equal(requests[1].count,1,'Only unfinished slot restarts');assert.equal(requests[1].variantOffset,1);assert.equal(requests[1].aspectRatio,'3:2');assert.deepEqual(finished.generatedImages.map(x=>x.id),['first','second']);assert.equal(finished.run.status,'completed');assert.equal(mainChats[0].messages.length,2);assert(snapshots.some(m=>m.imageGeneration?.slots[1]?.percent===35&&m.generatedImages?.[0]?.id==='first'));globalThis.hostIPC=prevIPC;
 console.log('PASS actual image stop/continue preserves saved output, parameters, message ID, progressive slots and skips llama-server health');
}


// The real main-chat send callback routes natural audit intent before generic
// tool preparation, context retrieval, and linked-page reading. IPC/model fixtures.
for(const allow of [false,true]){
 const selected={id:'audit-chat',title:'Audit fixture',projectId:'project',localModel:'fixture-model',messages:[{id:'old',role:'assistant',text:'PRIVATE_HISTORY_CANARY'}]};
 let mainChats=[selected],flushed=false;const approvals=[],auditCalls=[],notices=[];const prevIPC=globalThis.hostIPC;
 const ctx={speechBusy:false,isAppExiting:()=>false,selectedChat:selected,selectedChatId:selected.id,selectedProject:{id:'project',name:'Selected project',folderPaths:['D:/selected-project']},pendingChat:null,settings:{localModel:'fixture-model',model:'fixture-model',effort:'Среднее'},draft:'Проверь безопасность моего проекта',setDraft:noop,pendingLinks:[],setPendingLinks:noop,files:[],setFiles:noop,composerMode:'send',isCurrentChatRunning:false,fileLimit:4,linkLimit:4,draftsReady:true,historyReady:true,resourceScheduler:{ready:true},modelSetup:{connected:true,models:[{name:'fixture-model'}],refresh:async()=>{}},sending:{current:new Set()},activeInference:{current:new Map()},contextLimit:32000,contextUsed:0,hardwareAssessment:{warn:false,recommendedContext:32000},hardwareWarningsEnabled:false,hardwareWarningsHidden:{},hardwareAcknowledged:{current:new Set()},advisor:{hardware:null},shownSearchNotices:{current:new Set()},setMessageEdit:noop,setRevisionSelection:noop,setDiffTarget:noop,setProjectTab:noop,planningEnabled:false,accessMode:'full',setChats:update=>{mainChats=typeof update==='function'?update(mainChats):update;},setSelectedChatId:noop,selectedChatRef:{current:selected.id},visibleChatRef:{current:selected.id},notificationChats:{current:mainChats},questionSessions:{current:new Map()},usageListener:{current:Promise.resolve()},loadHistoryRange:async()=>{throw Error('Audit must not retrieve earlier messages');},flushHistory:async()=>{flushed=true;},requestToolApproval:async request=>{approvals.push(request);return allow;},resolveToolApproval:noop,announceChatFinished:noop,setNotice:x=>notices.push(x)};
 globalThis.hostLoop=()=>{throw Error('Audit must not enter the generic agent loop')};
 const forbidden=['prepare_agent_tools','load_task_memory_sources','load_history_pdf_sources','search_context_fragments','project_repo_map','project_rules','execute_agent_tool'];
 globalThis.hostIPC=async(name,args)=>{
  assert(!forbidden.includes(name),'Unexpected ordinary tool or context call: '+name);
  if(name==='local_chat'){
   assert(!JSON.stringify(args.request.messages).includes('PRIVATE_HISTORY_CANARY'));
   if(args.request.tools.length){
    assert.equal(args.request.tools.length,1); assert.equal(args.request.tools[0].function.name,'security_audit');
    auditCalls.push({name:'route'});
    return {...done,content:'',toolCalls:[{function:{name:'security_audit',arguments:{targetId:'project-1'}}}]};
   }
   assert(allow);assert(!JSON.stringify(args.request.messages).includes('app.py'));assert(JSON.stringify(args.request.messages).includes('F-01'));
   auditCalls.push({name:'analysis'});
   return {...done,content:'F-01: Review the credential.'};
  }
  if(name==='security_audit_run'){
   assert(allow&&flushed&&approvals.length===1);
   assert.equal(args.request.target.root,'D:/selected-project');assert.equal(args.request.chatId,'audit-chat');assert.equal(args.request.projectId,'project');
   auditCalls.push({name, args});return {filesExamined:1,bytesRead:20,manifests:0,truncated:false,findings:[{id:'F-01',rule:'literal_secret',severity:'medium',confidence:'medium',source:'app.py',line:1}]};
  }
  if(name==='security_audit_evidence'){assert(allow);auditCalls.push({name});return {findings:[{id:'F-01',rule:'literal_secret',severity:'medium',confidence:'medium',line:1}]};}
  if(name==='security_audit_cancel')return;
  return prevIPC(name,args);
 };
 await runChatSend(ctx,undefined,true);
 const response=mainChats[0].messages.at(-1);assert.equal(response.run.status,'completed',JSON.stringify({response,notices}));
 assert.equal(approvals.length,1);
 assert.deepEqual(auditCalls.map(c=>c.name),allow?['route','security_audit_run','security_audit_evidence','analysis']:['route']);
 assert.equal(!!response.auditReport,allow); if(allow){assert.equal(response.auditReport.findings[0].source,'app.py');assert.equal(response.auditReport.analysis,'F-01: Review the credential.');assert(!response.text.includes('app.py')&&!response.text.includes('F-01'));}
 assert.equal(ctx.activeInference.current.size,0); assert.equal(ctx.sending.current.size,0);
 globalThis.hostIPC=prevIPC;
}
console.log('PASS actual main chat audit intent selects only audit tool, confirms target, withholds prior history and never prepares the generic agent; denial leaves no evidence');

for(const timer of ownedIntervals)clearInterval(timer);
