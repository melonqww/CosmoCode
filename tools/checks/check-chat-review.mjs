import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
import {readFile} from 'node:fs/promises';
import ts from 'typescript';
await mkdir('tests/.chat-review-runtime',{recursive:true});
await build({stdin:{contents:"export * from './src/lib/chatModel';export * from './src/lib/chatSendRunner';export * from './src/lib/agentTools';export * from './src/lib/messageRail';export * from './src/lib/projectEmojis';export * from './src/lib/visualTool';",resolveDir:process.cwd()},outfile:'tests/.chat-review-runtime/check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated-native',setup(b){
 b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'i18n',namespace:'fixture'}));
 b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'native',namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},a=>({loader:'js',contents:a.path==='i18n'?'export const t=s=>s;export const locale=()=>"en";':'export class Channel {onmessage=()=>{}};export const invoke=(...args)=>globalThis.reviewIPC(...args);'}));
}}]});
const {chatModel,runChatSend,runWithTools,buildMessageRailItems,normalizeRecentEmojis,findProjectEmojis,createVisual}=await import('../../tests/.chat-review-runtime/check.mjs');
const user={id:'u',role:'user',text:'Привет'};
const assistant={id:'a',role:'assistant',model:'api:google:gemini-test',text:'',error:'old API error',run:{status:'interrupted',startedAt:1,demo:false}};
assert.equal(chatModel({messages:[user,assistant]},'other-default'),'api:google:gemini-test');
assert.equal(chatModel({messages:[user,assistant],localModel:'qwen3.5:4b'},'other-default'),'qwen3.5:4b');
assert.equal(chatModel(null,'new-default'),'new-default');
console.log('PASS explicit chat model, legacy generation model and new-chat default stay separate');
const begin=[],notices=[];let health=0;
globalThis.reviewIPC=async(name,args)=>{
 if(name==='local_runtime_status')return {connected:++health>1};
 if(name==='begin_model_task'){begin.push(args.model);throw Error('fixture-stop-before-generation');}
 if(name==='finish_agent_tools')return;
 throw Error('Unexpected IPC '+name);
};
const chat={id:'chat',title:'Test',projectId:null,localModel:'qwen3.5:4b',messages:[user,assistant]};
const noop=()=>{};
const ctx={speechBusy:false,isAppExiting:()=>false,selectedChat:chat,selectedChatId:chat.id,selectedProject:null,pendingChat:null,settings:{localModel:'api:google:wrong-default',model:'wrong-default'},draft:'',setDraft:noop,pendingLinks:[],setPendingLinks:noop,files:[],setFiles:noop,composerMode:'resume',isCurrentChatRunning:false,fileLimit:4,linkLimit:4,draftsReady:true,historyReady:true,resourceScheduler:{ready:true},modelSetup:{connected:false,models:[],refresh:async()=>{}},sending:{current:new Set()},activeInference:{current:new Map()},contextLimit:32000,contextUsed:0,hardwareAssessment:{warn:false},hardwareWarningsEnabled:false,shownSearchNotices:{current:new Set()},setMessageEdit:noop,setRevisionSelection:noop,setDiffTarget:noop,setProjectTab:noop,planningEnabled:false,accessMode:'auto',setChats:noop,setSelectedChatId:noop,selectedChatRef:{current:chat.id},visibleChatRef:{current:chat.id},questionSessions:{current:new Map()},resolveToolApproval:noop,setNotice:notice=>notices.push(notice)};
await runChatSend(ctx,undefined,true,undefined,{original:user,message:assistant,previous:[],questions:[]});
assert.deepEqual(begin,['qwen3.5:4b']);assert.equal(health,2);assert.equal(ctx.activeInference.current.size,0);assert.equal(ctx.sending.current.size,0);
console.log('PASS resume chooses the current local model after an API error and waits for restarted Ollama readiness');

let calls=0;const updates=[],events=[];
globalThis.reviewIPC=async(name,args)=>{
 if(name==='skills_list')return {installed:[],custom:[],damaged:[]};
 if(name==='mcp_index')return [];
 if(name==='count_local_tokens')return {tokens:100,estimated:true};
 if(name==='local_chat'){
   const response={content:++calls===1?'':'Готово',thinking:'',done:true,promptTokens:10,outputTokens:5,doneReason:'stop',stage:'answer',resetContent:false,contextTokens:15,toolCalls:calls===1?[{function:{name:'create_visual',arguments:{type:'table',columns:['Item','Count'],rows:[['A',2]]}}}]:[]};
   args.onEvent.onmessage(response);return response;
 }
 throw Error('Unexpected IPC '+name);
};
const result=await runWithTools({requestId:'visual',model:'qwen3.5:4b',profile:'qwen3.5:4b',visualRequested:true,query:'Сравни яблоки и груши',messages:[{role:'user',content:'Сравни яблоки и груши'}],limit:32000,budget:2048,effort:'Среднее',catalog:{tools:[],status:[]},canceled:()=>false,approve:async()=>true,onUpdate:event=>updates.push(event),onActivity:event=>events.push({...event})});
assert.equal(calls,2);assert(result.content.includes('```cosmocode'));assert(result.content.includes('"rows":[["A",2]]'));
assert(events.some(event=>event.toolName==='create_visual'&&event.actionState==='verified'));
assert(updates.some(event=>event.content.includes('```cosmocode')));
console.log('PASS real agent loop invokes the visual tool, validates its content and renders a table without requiring the model to repeat JSON');
for(const count of [14,15,19,24,25,35,103]){
 const turns=Array.from({length:count},(_,index)=>({id:String(index),messageIndex:index,text:'Message '+index}));
 const items=buildMessageRailItems(turns);
 assert(items.filter(item=>item.kind==='oval').every(item=>item.turns.length===10));
 assert.deepEqual(items.flatMap(item=>item.kind==='oval'?item.turns:[item.turn]),turns);
}
console.log('PASS rail keeps every turn in order and groups exactly ten messages per oval');

// Exercise the actual App deletion handler, including cancellation ordering.
const app=ts.createSourceFile('App.tsx',await readFile('src/App.tsx','utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const lifecycle=ts.createSourceFile('useChatLifecycle.ts',await readFile('src/lib/useChatLifecycle.ts','utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
let deletion;
function find(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='confirmDeletion')deletion=node.getText(lifecycle);ts.forEachChild(node,find);}find(lifecycle);
assert(deletion);
const state={projects:[{id:'p',name:'Project'}],chats:[{id:'a',projectId:'p'},{id:'b',projectId:'p',archived:true},{id:'other',projectId:null}],pending:{projectId:'p'},selected:'a'};
const set=key=>value=>{state[key]=typeof value==='function'?value(state[key]):value;};
let stopped=false,completed=false;const removedEnvironments=[],stoppedChildren=[];
const task={chatId:'a',done:new Promise(resolve=>setTimeout(()=>{completed=true;resolve();},20))};
const bindings={deleteTarget:{kind:'project',id:'p'},deletionInProgress:{current:false},isAppExiting:()=>false,setDeleteBusy:noop,setDeleteError:noop,activeInference:{current:new Map([['a',task]])},stopSubagentById:id=>{assert.equal(state.projects.length,1);stoppedChildren.push(id);},stopGeneration:async()=>{assert.equal(state.projects.length,1);stopped=true;},removeChatTestEnvironment:async chat=>{assert(completed);removedEnvironments.push(chat.id);},setChats:value=>{assert(completed);set('chats')(value);},selectedChatRef:{current:'a'},setSelectedChatId:set('selected'),setPendingChat:set('pending'),setDraft:noop,setPendingLinks:noop,setFiles:noop,projects:state.projects,chats:state.chats,setProjects:set('projects'),setProjectModes:noop,setProjectEditor:noop,setDeleteTarget:noop};
const compiled=ts.transpileModule(deletion,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
await Function(...Object.keys(bindings),compiled+';return confirmDeletion;')(...Object.values(bindings))();
assert(stopped);assert.deepEqual(stoppedChildren.sort(),["a","b"]);assert.deepEqual(removedEnvironments.sort(),["a","b"]);assert.deepEqual(state.chats,[{id:'other',projectId:null}]);assert.deepEqual(state.projects,[]);assert.equal(state.selected,null);assert.equal(state.pending,null);
console.log('PASS deleting a project stops and awaits its task, deletes archived and active project chats, preserves unrelated chats and clears selection');

let emojiHandler;
function findEmoji(node){if(ts.isFunctionDeclaration(node)&&node.name?.text==='changeProjectEmoji')emojiHandler=node.getText(app);ts.forEachChild(node,findEmoji);}findEmoji(app);
assert(emojiHandler);
let storedProjects=[{id:'p',name:'Saved name',emoji:'✨',folderPaths:['saved-folder']},{id:'other',name:'Other',emoji:'❤️'}];
let projectDraft={id:'p',name:'Unsaved name',emoji:'✨',folders:['unsaved-folder']};
const saveEmoji=Function('projectEditor','setProjectEditor','setProjects',ts.transpileModule(emojiHandler,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+';return changeProjectEmoji;')(
  projectDraft,
  update=>{projectDraft=typeof update==='function'?update(projectDraft):update;},
  update=>{storedProjects=typeof update==='function'?update(storedProjects):update;},
);
saveEmoji('🚀');
assert.equal(storedProjects[0].emoji,'🚀');
assert.equal(projectDraft.emoji,'🚀');
assert.equal(storedProjects[0].name,'Saved name');
assert.deepEqual(storedProjects[0].folderPaths,['saved-folder']);
assert.equal(projectDraft.name,'Unsaved name');
assert.equal(storedProjects[1].emoji,'❤️');
projectDraft=null;
assert.equal(storedProjects[0].emoji,'🚀');
console.log('PASS project emoji saves immediately without saving draft name/folders or changing other projects; closing the editor retains the choice');

assert.deepEqual(normalizeRecentEmojis(['🚀','🚀','text','👍🏽','❤️']),['🚀','❤️']);
assert(findProjectEmojis('ракета','popular').some(item=>item.emoji==='🚀'));
assert.equal(createVisual({type:'chart',style:'pie',labels:['A','B'],series:[{name:'Values',values:[3,5]}]}).type,'chart');
console.log('PASS curated emoji choices and pie-chart visualization are supported');

let targetHandler,announce;
function findNotifications(node){
 if(ts.isVariableDeclaration(node)&&node.name.getText(app)==='openTarget')targetHandler=node.getText(app);
 if(ts.isFunctionDeclaration(node)&&node.name?.text==='announceChatFinished')announce=node.getText(app);
 ts.forEachChild(node,findNotifications);
}findNotifications(app);
assert(targetHandler&&announce);
const family=[{id:'parent',title:'Parent'},{id:'fork',title:'Fork',forkRootId:'parent'}];
const chosen=[];
const route=ts.transpileModule('const '+targetHandler,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const openTarget=Function('disposed','notificationChats','notificationSelectChat',route+';return openTarget;')(false,{current:family},{current:chat=>chosen.push(chat.id)});
openTarget('chat:fork');openTarget('chat:parent');assert.deepEqual(chosen,['fork','parent']);
const sent=[];
const notifyBindings={t:value=>value,isAppExiting:()=>false,isChatVisible:async()=>false,acknowledgeVisibleChat:(chats,id)=>chats.map(chat=>chat.id===id?{...chat,hasUnreadCompletion:false}:chat),setChats:noop,notificationSettings:{current:{notifications:true,completionSound:{enabled:false}}},notificationChats:{current:family},notifyChatFinished:(...args)=>{sent.push(args);return Promise.resolve();},setNotice:noop};
const announceCode=ts.transpileModule(announce,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
await Function(...Object.keys(notifyBindings),announceCode+';return announceChatFinished;')(...Object.values(notifyBindings))('fork','Done',false,true,'Fork');
assert.equal(sent[0][3],'chat:fork');
console.log('PASS fork notifications target the fork, and a hidden tray window does not suppress them');

notifyBindings.isChatVisible=async id=>id==='fork';const visibleSent=sent.length;await Function(...Object.keys(notifyBindings),announceCode+';return announceChatFinished;')(...Object.values(notifyBindings))('fork','Done',false,true,'Fork');assert.equal(sent.length,visibleSent);
console.log('PASS actual completion handler suppresses toast and clears unread state for the foreground chat');
