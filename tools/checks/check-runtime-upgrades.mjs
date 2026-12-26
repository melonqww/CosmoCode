import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
const directory='tests/.runtime-upgrades';await mkdir(directory,{recursive:true});
const mock=await readFile('tools/mock-ipc.mjs','utf8');
await build({stdin:{contents:"export * from './src/lib/composerAction';export * from './src/lib/taskTools';export * from './src/lib/toolLoopGuard';export * from './src/lib/runCheckpoint';export * from './src/lib/userQuestions';export {runWithTools} from './src/lib/agentTools';",resolveDir:process.cwd()},outfile:directory+'/check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'fixture',setup(b){
 b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const t=s=>s',loader:'js'}));
 b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:mock,loader:'js'}));
}}]});
const api=await import('../../'+directory+'/check.mjs');const checks=[];
async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
const names=['read_text_file','read_multiple_files','list_directory','search_files','get_file_info','code_search','edit_file','write_file','create_directory','read_document','create_document','edit_document','list_note_folders','create_personal_note','web_search','news_search','image_search','read_web_page','run_command','delete_path'];
const tool=name=>({type:'function',function:{name,description:'fixture',parameters:{type:'object',properties:{path:{type:'string'},content:{type:'string'},query:{type:'string'}},additionalProperties:false}}});
const catalog={tools:names.map(tool),status:[]},selected=query=>api.selectTaskTools(catalog,query).map(t=>t.function.name);
await check('Composer resumes only an empty interrupted task; every typed message is new',()=>{
 const base={running:false,text:'',files:0,links:0,last:{role:'assistant',run:{status:'interrupted'}}};
 assert.equal(api.composerAction(base),'resume');assert.equal(api.composerAction({...base,text:'   '}),'resume');
 for(const text of ['Новый запрос','продолжи','continue','resume'])assert.equal(api.composerAction({...base,text}),'send');
 assert.equal(api.composerAction({...base,files:1}),'send');assert.equal(api.composerAction({...base,links:1}),'send');
 assert.equal(api.composerAction({...base,running:true}),'stop');assert.equal(api.composerAction({...base,running:true,allowFollowUp:true,text:'new direction'}),'send');assert.equal(api.composerAction({...base,running:true,allowFollowUp:true,text:''}),'stop');assert.equal(api.composerAction({...base,last:{role:'assistant',run:{status:'completed'}}}),'send');
 assert.equal(api.composerAction({...base,last:undefined}),'send');assert.equal(api.composerAction({...base,last:{...base.last,supersededBy:'edited'}}),'send');
});
await check('Core capabilities do not depend on wording or language; advanced tools stay discoverable',()=>{
 const base=selected('Найди определение функции в проекте');
 for(const query of ['Исправь код в проекте','Пусть тут появится assets','Prepara un directorio vacío','Прочитай README.md'])assert.deepEqual(selected(query),base);
 for(const name of ['code_search','read_text_file','write_file','create_directory','web_search'])assert(base.includes(name));
 assert(!base.includes('create_document'));assert(!base.includes('read_document'));assert(api.discoveryTool(catalog).function.parameters.properties.groups.items.enum.includes('documents'));
 for(const name of ['read_multiple_files','news_search','image_search','delete_path'])assert(!base.includes(name));
});
await check('Every enabled media/document/web capability is advertised by discovery',()=>{
 for(const name of ['create_document','edit_document','news_search','image_search','read_web_page','run_command'])assert(api.discoveryTool(catalog).function.parameters.properties.names.items.enum.includes(name));
 const discovery=api.discoveryTool(catalog);assert(discovery.function.parameters.properties.names.items.enum.includes('read_multiple_files'));assert(!discovery.function.description.includes('read_multiple_files'));
});
await check('JSON checkpoint preserves budgets, refusal paths, plan state and uncertain effects',()=>{
 const guard=new api.ToolLoopGuard();guard.consume(24);guard.deny('write_file',{path:'D:/private/x'});guard.markUncertain('write_file',{path:'sample.ts'});guard.markUncertain('run_command',{path:'.',command:'work'});guard.uncertainMcp.add('mcp_server_call');guard.claimTaskContinuation('gap');guard.consumeCompletionAction();guard.planReviews.set('plan','fact');
 const restored=new api.ToolLoopGuard();restored.restore(JSON.parse(JSON.stringify(guard.snapshot())));
 assert.match(restored.check('read_text_file',{path:'D:/private/x'}),/отказал/);assert.match(restored.check('edit_file',{path:'sample.ts'}),/неизвестен/);assert.match(restored.check('run_command',{path:'elsewhere',command:'different'}),/неизвестен|отказал/);assert(restored.snapshot().uncertainCommand);assert(restored.uncertainMcp.has('mcp_server_call'));assert(!restored.claimTaskContinuation());assert.equal(restored.planReviews.get('plan'),'fact');assert.equal(restored.snapshot().actionCount,1);
 restored.complete('read_text_file',{path:'sample.ts'},{text:'current'});assert.equal(restored.check('edit_file',{path:'sample.ts'}),null);
});
await check('Interrupted calls restore uncertainty and legacy traces retain refusals',()=>{
 const guard=new api.ToolLoopGuard();const cp={version:1,guard:guard.snapshot(),enabledTools:[],savedAt:0,inFlight:{name:'write_file',args:{path:'x.md'}}};api.restoreRunCheckpoint(guard,cp,[]);assert.match(guard.check('write_file',{path:'x.md'}),/неизвестен/);
 const trace=[{role:'assistant',content:'',tool_calls:[{function:{name:'write_file',arguments:{path:'private.md'}}}]},{role:'tool',tool_name:'write_file',content:JSON.stringify({executed:false,actionState:'denied'})}];
 const legacy=new api.ToolLoopGuard();api.restoreRunCheckpoint(legacy,undefined,trace);assert.match(legacy.check('read_text_file',{path:'private.md'}),/отказал/);
 const pending=api.pendingCheckpointResults(trace.slice(0,1));assert.equal(pending.length,1);const resumed=api.resumeQuestionTrace([...trace.slice(0,1),...pending],[]);assert.equal(JSON.parse(resumed.at(-1).content).executionState,'unknown');
});
const call=(name,args)=>({function:{name,arguments:args}});
await check('An interrupted Obsidian append is not replayed after checkpoint or legacy recovery',()=>{
 const args={relativePath:'Status.md',addition:'READY'};
 const guard=new api.ToolLoopGuard();
 api.restoreRunCheckpoint(guard,{version:1,guard:new api.ToolLoopGuard().snapshot(),enabledTools:['obsidian_append_note'],inFlight:{name:'obsidian_append_note',args},savedAt:1},[]);
 assert(guard.check('obsidian_append_note',{...args,addition:'READY again'}));
 guard.complete('obsidian_read_note',{relativePath:'Status.md'},{content:'BEGIN\nREADY'});assert.equal(guard.check('obsidian_append_note',args),null);
 const legacy=new api.ToolLoopGuard();api.restoreRunCheckpoint(legacy,undefined,[{role:'assistant',content:'',tool_calls:[call('obsidian_append_note',args)]},{role:'tool',tool_name:'obsidian_append_note',content:JSON.stringify({error:'lost response',recovery:{kind:'uncertain'}})}]);assert(legacy.check('obsidian_append_note',args));
});
const base={requestId:'r',model:'fixture',profile:'qwen3.5:4b',limit:32000,budget:2048,effort:'Минимальное',catalog,canceled:()=>false,onUpdate(){},onActivity(){},approve:async()=>true};
await check('Production loop expands the initial tool set through request_tools',async()=>{
 globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('request_tools',{names:['get_file_info']})]},{toolCalls:[call('get_file_info',{path:'x.md'})]},{content:'Checked.'}],result:{exists:true}};
 await api.runWithTools({...base,messages:[{role:'user',content:'Read a file'}]});
 const prompts=globalThis.agentMock.log.filter(item=>item.name==='local_chat');assert(!prompts[0].args.request.tools.some(tool=>tool.function.name==='get_file_info'));assert(prompts[1].args.request.tools.some(tool=>tool.function.name==='get_file_info'));assert.equal(globalThis.agentMock.executed,1);
});
await check('No tool executes before durable checkpoint acknowledgement',async()=>{
 globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('write_file',{path:'x.md',content:'saved'})]},{content:'blocked'}]};let writes=0;
 await assert.rejects(()=>api.runWithTools({...base,messages:[{role:'user',content:'Create file x.md'}],onCheckpoint:async()=>{writes++;throw Error('disk unavailable');}}),/disk unavailable/);assert.equal(globalThis.agentMock.executed,0);assert(writes>0);
});
await check('Crash after a write restores pending effects; retry blocks until actual read',async()=>{
 let durable,trace=[],writeCount=0;
 globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('write_file',{path:'x.md',content:'saved'})]}],result:()=>{writeCount++;return {verification:{status:'verified'}};}};
 const messages=[{role:'user',content:'Create file x.md'}];
 await assert.rejects(()=>api.runWithTools({...base,messages,onHistory:()=>{trace=structuredClone(messages);},onCheckpoint:async checkpoint=>{
  if(checkpoint.inFlight){durable={checkpoint:structuredClone(checkpoint),trace:structuredClone(trace)};await writeFile(directory+'/crash.json',JSON.stringify(durable));}else throw Error('simulated process loss after effect');
 }}),/simulated process loss/);
 assert.equal(writeCount,1);durable=JSON.parse(await readFile(directory+'/crash.json','utf8'));assert(durable.trace.some(message=>message.role==='tool'&&JSON.parse(message.content).pending));
 const guard=new api.ToolLoopGuard();api.restoreRunCheckpoint(guard,durable.checkpoint,durable.trace);
 globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('write_file',{path:'x.md',content:'saved'})]},{toolCalls:[call('read_text_file',{path:'x.md'})]},{content:'File already exists with the requested content.'}],result:({name})=>{assert.equal(name,'read_text_file');return {text:'saved'};}};
 await api.runWithTools({...base,guard,restoredTools:durable.checkpoint.enabledTools,messages:api.resumeQuestionTrace(durable.trace,[])});
 assert.equal(globalThis.agentMock.executed,1);assert.equal(guard.check('write_file',{path:'x.md',content:'different'}),null);assert.equal(writeCount,1);
});
await check('Successful checkpoints clear the in-flight marker and retain tool protocol pairs',async()=>{
 globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('read_text_file',{path:'x.md'})]},{content:'Done'}],result:{text:'content'}};const saved=[],messages=[{role:'user',content:'Read file'}];let trace=[];
 await api.runWithTools({...base,messages,onHistory:()=>{trace=structuredClone(messages);},onCheckpoint:async checkpoint=>{assert.equal(api.pendingCheckpointResults(trace).length,0);saved.push(structuredClone(checkpoint));}});
 assert(saved[0].inFlight);assert(!saved.at(-1).inFlight);assert.equal(messages.filter(message=>message.role==='tool').length,1);
});
await writeFile(directory+'/results.json',JSON.stringify({ok:true,checks,limitations:['Model responses are controlled fixtures; no full native UI restart.']},null,2));console.log(`${checks.length} runtime upgrade checks passed`);
