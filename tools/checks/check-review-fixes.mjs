import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const directory=path.resolve('Architecture/validation/review-fixes');await mkdir(directory,{recursive:true});
const mock=await readFile('tools/mock-ipc.mjs','utf8');
await build({stdin:{contents:"export {skillCatalog} from './src/lib/skills';export * from './src/lib/inference/apiProvider';export {listSubagentModels} from './src/lib/subagents/models';export * from './src/lib/compactionSettings';export {runWithTools} from './src/lib/agentTools';",resolveDir:process.cwd()},outfile:path.join(directory,'check.mjs'),bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'isolated',setup(b){b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'fixture'}));b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},({path:p})=>({loader:'js',contents:p==='ipc'?mock.replace(' const mock=globalThis.agentMock;',' if(globalThis.reviewIPC)return globalThis.reviewIPC(name,args); const mock=globalThis.agentMock;'):'export const t=x=>x;'}));}}]});
const api=await import(pathToFileURL(path.join(directory,'check.mjs')).href);
const config={enabled:true,preset:'custom',baseUrl:'http://fixture.invalid/v1',hasCredential: false,model:'disabled',models:['disabled'],providers:{custom:{baseUrl:'http://fixture.invalid/v1',hasCredential: false,model:'disabled',models:['disabled','enabled'],disabledModels:['disabled'],modelOverrides:{enabled:{contextWindow:4096}}}}};
api.setActiveApiProvider(config);
assert.equal(api.resolveApiTarget('qwen3.5:4b'),null);assert.equal(api.resolveApiTarget(''),null);assert.equal(api.resolveApiTarget('api:custom:enabled').modelId,'enabled');
const options=api.listSubagentModels({parentModel:'fixture',localModels:[],apiConfig:config,hardware:null,reserveRAMGB:4});
assert.deepEqual(options.map(o=>o.id),['api:custom:enabled']);assert.equal(options[0].maxContext,4096);
assert(!api.buildCompactionModelOptions([],config).some(o=>o.value==='api:custom:disabled'));
const settings={useSharedModel:true,sharedModel:'api:custom:enabled',localModel:'',apiModel:''};
assert.equal(api.resolveCompactionTarget({chatModel:'fixture',chatLimit:16000,apiConfig:config,settings}).limit,4096);
assert.equal(api.resolveCompactionTarget({chatModel:'fixture',chatLimit:16000,apiConfig:config,settings:{...settings,sharedModel:'api:custom:disabled'}}).model,'fixture');
const allDisabled={...config,providers:{custom:{...config.providers.custom,models:['disabled']}}};
assert.deepEqual(api.listSubagentModels({parentModel:'fixture',localModels:[],apiConfig:allDisabled,hardware:null,reserveRAMGB:4}),[]);
console.log('PASS API resolver rejects local IDs; shared model selection honors disabled fallback and context overrides');
const definition={type:'function',function:{name:'read_text_file',parameters:{type:'object',properties:{path:{type:'string'}},required:['path']}}};
const questions={takeAnswers:()=>[],needsAnswer:()=>true,pending:()=>false};
const host={parentModel:'fixture',localModels:[],hardware:null,settings:{reserveRAMGB:4,modelContexts:{}}};
for(const [name,args] of [['obsidian_write_note',{relativePath:'sample.md',content:'unsafe'}],['memory_update',{scope:'user',action:'add',content:'unsafe'}],['create_automation',{name:'unsafe',prompt:'unsafe',scheduleKind:'once',runAt:'2030-01-01T00:00:00Z'}],['spawn_subagent',{name:'unsafe',task:'unsafe'}]]){
  globalThis.agentMock={responses:[{toolCalls:Array.from({length:name==='spawn_subagent'?2:1},()=>({function:{name,arguments:args}}))},{content:'Waiting for clarification.'}],log:[],executed:0};
  const messages=[{role:'user',content:'Remember, schedule and update the vault.'}];
  await api.runWithTools({requestId:'review-fixture',model:'fixture',profile:'qwen3.5:9b',messages,query:messages[0].content,limit:32000,budget:1024,effort:'Минимальное',catalog:{tools:[definition],status:[]},canceled:()=>false,onUpdate(){},onActivity(){},approve:async()=>{throw Error('No approval may be requested before clarification');},questions,obsidianVaultPath:'D:/fixture',obsidianPrimary:true,persistentMemory:{userEnabled:true,projectEnabled:false},automationMode:true,subagentHost:host});
  assert(messages.some(m=>m.role==='tool'&&m.content.includes('clarification')),name+' must hit the clarification gate');
  assert.equal(globalThis.agentMock.executed,0);
  assert(!globalThis.agentMock.log.some(c=>['obsidian_write_note','persistent_memory_update','prepare_agent_tools'].includes(c.name)),name+' must not dispatch');
}
globalThis.agentMock={responses:[{toolCalls:[{function:{name:'read_text_file',arguments:{path:'sample.txt'}}}]},{content:'Read complete.'}],log:[],executed:0};
await api.runWithTools({requestId:'review-read',model:'fixture',profile:'qwen3.5:9b',messages:[{role:'user',content:'Read sample.txt'}],limit:32000,budget:1024,effort:'Минимальное',catalog:{tools:[definition],status:[]},canceled:()=>false,onUpdate(){},onActivity(){},approve:async()=>false,questions});
assert.equal(globalThis.agentMock.executed,1);
console.log('PASS pending clarification blocks vault/memory/automation/subagent mutations while permitting independent reads');


let parentStep=0,childStep=0,chats=[{id:'parent',projectId:'project',messages:[]}];
const done={content:'',thinking:'',done:true,promptTokens:10,outputTokens:10,contextTokens:100,doneReason:'stop',stage:'answer',resetContent:false};
globalThis.reviewIPC=async(name,args)=>{
  if(name==='count_local_tokens')return {tokens:100,estimated:true};
  if(name==='skills_list')return {installed:[],custom:[],damaged:[]};
  if(name==='mcp_index')return [];
  if(name==='model_thinking_support')return {mode:'none',values:[]};
  if(name==='prepare_agent_tools')return {tools:[]};
  if(['begin_model_task','finish_model_task','finish_agent_tools'].includes(name))return;
  if(name==='local_chat'){
    const parent=args.request.requestId==='visual-parent';
    const call=parent ? (parentStep++===0 ? {name:'spawn_subagent',arguments:{name:'Visual child',task:'Create a table visualization.'}} : null)
      : (childStep++===0 ? {name:'create_visual',arguments:{type:'table',title:'Visual marker',columns:['Name'],rows:[['A']]}} : null);
    const response={...done,...(call?{toolCalls:[{function:call}]}:{content:parent?'Parent finished.':'Child finished.'})};
    args.onEvent.onmessage(response);return response;
  }
  throw Error('Unexpected nested IPC '+name);
};
try{
 const subagentHost={parentChatId:'parent',parentChatTitle:'Parent',parentMessageId:'message',parentRequestId:'visual-parent',parentModel:'fixture',parentContextLimit:32000,parentEffort:'Среднее',project:{id:'project',name:'Fixture'},accessMode:'auto',settings:{reserveRAMGB:4,userMemoryEnabled:false,projectMemoryEnabled:false,modelContexts:{}},localModels:[{name:'fixture',size:1000000000}],hardware:null,getChats:()=>chats,setChats:update=>{chats=typeof update==='function'?update(chats):update;},requestToolApproval:async()=>true,resolveToolApproval(){}};
 await api.runWithTools({requestId:'visual-parent',model:'fixture',profile:'qwen3.5:9b',messages:[{role:'user',content:'Delegate a table visualization to a subagent.'}],limit:32000,budget:1024,effort:'Минимальное',catalog:{tools:[],status:[]},canceled:()=>false,onUpdate(){},onActivity(){},approve:async()=>true,subagentHost});
 const child=chats.find(c=>c.parentChatId==='parent');assert(child,'actual child chat was created');
 assert(child.messages.some(m=>m.role==='assistant'&&m.text.includes('Visual marker')&&m.text.includes('cosmocode')),'actual nested child retains its visual block');
 console.log('PASS actual parent-to-subagent execution persists create_visual blocks in the child response');
}finally{delete globalThis.reviewIPC;}

for(const enabled of [false,true]){
 let mcpLookups=0,tools;
 globalThis.reviewIPC=async(name,args)=>{
  if(name==='skills_list')return {installed:[{id:api.skillCatalog[0].id}],custom:[],damaged:[]};
  if(name==='mcp_index'){mcpLookups++;return [{serverId:'fixture',serverName:'Fixture',serverDescription:'Fixture integration',name:'fixture_call',description:'Fixture'}];}
  if(name==='count_local_tokens')return {tokens:100,estimated:true};
  if(name==='local_chat'){const response={content:'Ready.',thinking:'',done:true,promptTokens:10,outputTokens:10,contextTokens:100,doneReason:'stop',stage:'answer',resetContent:false};args.onEvent.onmessage(response);return response;}
  throw Error('Unexpected scoped catalog IPC '+name);
 };
 try{
  await api.runWithTools({requestId:'catalog-review',model:'fixture',profile:'qwen3.5:9b',messages:[{role:'user',content:'Create skill for this vault.'}],query:'Create skill for this vault.',limit:32000,budget:1024,effort:'Минимальное',catalog:{tools:[],status:[]},canceled:()=>false,onUpdate(){},onActivity(){},approve:async()=>{throw Error('No execution expected');},obsidianPrimary:true,obsidianVaultPath:'D:/fixture',managedIntegrations:enabled,onModelRequest:async(messages,schema)=>{tools=schema.map(t=>t.function.name);}});
  assert.equal(tools.includes('create_skill'),enabled);assert.equal(tools.includes('find_mcp_tools'),enabled);assert.equal(mcpLookups,enabled?1:0);
  for(const tool of ['read_skill','find_skills','obsidian_read_note','obsidian_write_note','create_visual'])assert(tools.includes(tool),'scoped host must retain '+tool);
 }finally{delete globalThis.reviewIPC;}
}
console.log('PASS scoped vault catalog excludes unsupported managed integrations while retaining installed skills, vault tools and visuals; default host unchanged');

let storageStep=0,storageSearches=0,storageCopies=0;
const allowedStorageScope={chats:[{id:'ordinary',allowAttachments:true,allowMaterials:true}],allowUploads:true,exclusions:[]};
const storageId='chat:ordinary:image:ordinary/orange.png';
const storageCall=(name,args)=>({function:{name,arguments:args}});
globalThis.reviewIPC=async(name,args)=>{
 if(name==='count_local_tokens')return {tokens:100,estimated:true};
 if(name==='skills_list')return {installed:[],custom:[],damaged:[]};
 if(name==='model_thinking_support')return {mode:'none',values:[]};
 if(name==='obsidian_search_storage'){storageSearches++;assert.deepEqual(args.scope,allowedStorageScope);assert.equal(args.query,'orange');return {items:[{id:storageId,name:'Orange photo'}]};}
 if(name==='obsidian_attach_storage_material'){
   assert.deepEqual(args.scope,allowedStorageScope);assert.equal(args.root,'D:/vault');assert.equal(args.notePath,'note.md');
   if(args.materialId!==storageId)throw Error('Material not found.');
   storageCopies++;return {attached:true,assetPath:'attachments/orange.png',notePath:'note.md'};
 }
 if(name==='local_chat'){
   const names=args.request.tools.map(tool=>tool.function.name);
   const step=storageStep++;
   let call;
   if(step===0){assert(names.includes('obsidian_list_app_materials'));assert(names.includes('obsidian_attach_app_material'));call=storageCall('obsidian_attach_app_material',{materialId:'chat:private:image:private/orange.png',notePath:'note.md'});}
   if(step===1){const result=args.request.messages.find(m=>m.role==='tool'&&m.tool_name==='obsidian_attach_app_material');assert(result);const recovered=JSON.parse(result.content);assert.equal(recovered.recovery.kind,'not_found');assert.equal(recovered.executed,false);call=storageCall('obsidian_list_app_materials',{query:'orange',kind:'image'});}
   if(step===2){assert(args.request.messages.some(m=>m.role==='tool'&&m.tool_name==='obsidian_list_app_materials'&&m.content.includes(storageId)));call=storageCall('obsidian_attach_app_material',{materialId:storageId,notePath:'note.md'});}
   if(step>4)throw Error('Unbounded retry loop');
   const response={...done,...(call?{toolCalls:[call]}:{content:'Orange photo added.'})};args.onEvent.onmessage(response);return response;
 }
 throw Error('Unexpected Storage IPC '+name);
};
try{
 const result=await api.runWithTools({requestId:'storage-loop-fixture',model:'fixture',profile:'qwen3.5:9b',messages:[{role:'user',content:'Find the orange photo in Storage and put it into note.md.'}],query:'Find the orange photo in Storage and put it into note.md.',limit:32000,budget:1024,effort:'medium',catalog:{tools:[],status:[]},canceled:()=>false,onUpdate(){},onActivity(){},approve:async()=>true,obsidianPrimary:true,obsidianVaultPath:'D:/vault',obsidianStorageScope:allowedStorageScope,managedIntegrations:false});
 assert.equal(storageSearches,1);assert.equal(storageCopies,1);assert.match(result.content,/Orange photo added/);
 console.log('PASS production agent loop offers automatic Storage tools without source selection and safely repairs an absent ID using actual search result');
}finally{delete globalThis.reviewIPC;}
