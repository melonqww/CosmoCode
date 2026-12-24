import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {outcome,validateToolInput} from '../tool-contracts.mjs';
const dir=path.resolve('Architecture/validation/test-environment-agent');await mkdir(dir,{recursive:true});
const mock=(await readFile('tools/mock-ipc.mjs','utf8')).replace(' const mock=globalThis.agentMock;', " const mock=globalThis.agentMock;if(name==='skills_list')return {installed:[],custom:[],damaged:[]};if(name==='mcp_index')return [];");
await build({stdin:{contents:"export {runWithTools} from './src/lib/agentTools';export {ToolLoopGuard} from './src/lib/toolLoopGuard';export * from './src/lib/toolRecovery';export * from './src/lib/taskTools';export * from './src/lib/testEnvironment';",resolveDir:process.cwd()},outfile:path.join(dir,'agent.mjs'),bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'fixture',setup(b){b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'fixture'}));b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},({path})=>({loader:'js',contents:path==='labels'?'export const t=x=>x;export const locale=()=>"en";':mock}));}}]});
const api=await import(pathToFileURL(path.join(dir,'agent.mjs')).href);
const E='env-fixture-1',SHA='a'.repeat(64);
const def=(name,properties,required)=>({type:'function',function:{name,description:'Fixture test environment tool',parameters:{type:'object',properties,required,additionalProperties:false}}});
const str={type:'string'},eid={type:'string'},tools=[
 def('test_env_create',{capacityMiB:{type:'integer',minimum:1,maximum:1024}},['capacityMiB']),
 def('test_env_list',{environmentId:eid},[]),
 def('test_env_write',{environmentId:eid,path:str,content:str,expectedSha256:str},['environmentId','path','content']),
 def('test_env_read',{environmentId:eid,path:str,offsetBytes:{type:'integer',minimum:0}},['environmentId','path']),
 def('test_env_copy',{environmentId:eid,path:str,sourcePath:str},['environmentId','path','sourcePath']),
 def('test_env_delete_file',{environmentId:eid,path:str,expectedSha256:str},['environmentId','path','expectedSha256']),
 def('test_env_run',{environmentId:eid,path:str,expectedSha256:str,arguments:{type:'array',items:str}},['environmentId','path','expectedSha256']),
 def('test_env_fetch',{environmentId:eid,url:str,path:str},['environmentId','url','path']),
 def('test_env_programs',{},[]),
 def('test_env_run_program',{environmentId:eid,program:{type:'string',enum:['node','node_test','python']},path:str,expectedSha256:str,arguments:{type:'array',items:str}},['environmentId','program','path','expectedSha256']),
 def('agent_browser_open',{url:str},['url']),def('agent_browser_current',{browserId:str,query:str},['browserId']),def('agent_browser_logs',{browserId:str},['browserId']),def('agent_browser_reset',{browserId:str},['browserId']),
];
const catalog={tools,status:[]};
assert(!api.initialTaskTools(catalog,'hello').length);
assert(api.initialTaskTools(catalog,'Создай тестовую среду').some(t=>t.function.name==='test_env_create'));
assert(api.initialTaskTools(catalog,'Create a test environment and run a Node script').some(t=>t.function.name==='test_env_run_program'));assert(api.initialTaskTools(catalog,'Открой браузер и прочитай ссылки').some(t=>t.function.name==='agent_browser_current'));
assert(api.discoveryTool(catalog).function.parameters.properties.groups.items.enum.includes('test_environment'));
assert(validateToolInput('test_env_create',{capacityMiB:1025},tools[0].function.parameters));
assert.equal(validateToolInput('test_env_create',{capacityMiB:4},tools[0].function.parameters),null);
console.log('PASS lazy discovery, Russian request routing, bounded small-model capacity schema');
const guard=new api.ToolLoopGuard();const writeArgs={environmentId:E,path:'src/a.js',content:'hello'};
guard.markUncertain('test_env_write',writeArgs);assert(guard.check('test_env_write',{...writeArgs,content:'different'}));
guard.complete('test_env_read',{environmentId:E,path:'src/a.js'},{verification:{status:'verified'},content:'hello'});
assert.equal(guard.check('test_env_write',{...writeArgs,content:'different'}),null);
guard.markUncertain('test_env_create',{capacityMiB:4});assert(guard.check('test_env_create',{capacityMiB:5}));
guard.complete('test_env_list',{},{exists:false,verification:{status:'verified'}});assert.equal(guard.check('test_env_create',{capacityMiB:5}),null);
assert.equal(api.toolRecovery('test_env_write',{error:{message:'QUOTA_EXCEEDED'},executed:false,verification:{status:'failed'}}).kind,'limit');
assert.equal(outcome('test_env_write',{content:'unverified'}).status,'unverified');
assert.equal(api.toolRecovery('test_env_run',{executed:true,exitCode:1,stopReason:'time limit'}).kind,'timeout');
assert.equal(api.toolRecovery('test_env_run',{executed:true,exitCode:1,stopReason:'output limit'}).kind,'limit');
assert.equal(api.toolRecovery('test_env_run',{executed:true,exitCode:1,stopReason:'canceled'}).kind,'cancelled');
assert.equal(api.toolRecovery('test_env_run',{executed:true,exitCode:1}).kind,'command_failed');
console.log('PASS workspace mutation journal blocks unknown outcomes until exact scoped state is inspected and quota errors are known non-execution');
globalThis.window={dispatchEvent(){}};
globalThis.CustomEvent=class{constructor(type){this.type=type;}};
const call=(name,args)=>({function:{name,arguments:args}});
const events=[];
globalThis.agentMock={log:[],executed:0,responses:[
 {toolCalls:[call('test_env_create',{capacityMiB:4})]},
 {toolCalls:[call('test_env_write',writeArgs)]},
 {toolCalls:[call('request_tools',{groups:['test_environment']})]},
 {toolCalls:[call('test_env_read',{environmentId:E,path:'src/a.js'})]},
 {toolCalls:[call('test_env_run',{environmentId:E,path:'src/a.js',expectedSha256:SHA,arguments:['7']})]},
 {toolCalls:[call('test_env_fetch',{environmentId:E,url:'https://example.com/',path:'public.txt'})]},
 {content:'Created and verified test file.'}
],result:({name,args})=>{
 if(name==='test_env_create')return {exists:true,environmentId:E,capacityBytes:4*1048576,usedBytes:0,revision:'r0',verification:{status:'verified'},checkpointEffect:{changedPaths:1,fingerprint:E}};
 if(name==='test_env_write')return {environmentId:E,path:args.path,sha256:SHA,revision:'r1',sizeBytes:5,verification:{status:'verified'},checkpointEffect:{changedPaths:1,fingerprint:SHA}};
 if(name==='test_env_read')return {environmentId:E,path:args.path,sha256:SHA,revision:'r1',content:'hello',verification:{status:'verified'}};
 if(name==='test_env_run')return {environmentId:E,revision:'r1',exitCode:0,stdout:'49',verification:{status:'verified'}};
 if(name==='test_env_fetch')return {environmentId:E,path:args.path,url:args.url,fetched:true,sha256:SHA,revision:'r2',verification:{status:'verified'}};
 throw Error(name);
 }};
const query='Create a test environment and write a test file.';
const result=await api.runWithTools({requestId:'fixture-test-env',model:'qwen3.5:2b',profile:'qwen3.5:2b',query,messages:[{role:'user',content:query}],catalog,limit:16000,budget:2000,effort:'medium',managedIntegrations:false,canceled:()=>false,approve:async()=>true,onUpdate(){},onActivity:e=>events.push({...e})});
assert.equal(globalThis.agentMock.executed,5);
assert.deepEqual(globalThis.agentMock.log.filter(x=>x.name==='execute_agent_tool').map(x=>x.args.name),['test_env_create','test_env_write','test_env_read','test_env_run','test_env_fetch']);
assert(events.some(e=>e.testEnvironment?.id===E&&e.testEnvironment?.revision==='r1'));
assert(result.content.includes('verified'));
console.log('PASS actual production agent loop uses dedicated create/write/read/run/fetch and emits native generation/revision in activity; controlled model and IPC fixture only');


const chat={testEnvironmentUsed:true,testEnvironmentId:E,testEnvironmentRevision:'r1',testEnvironmentProjectId:'project'};
const current={exists:true,environmentId:E,revision:'r1'};
assert.equal(api.shouldWithholdTestEnvironmentHistory(chat,'qwen3.5:4b','project',current),false);
assert.equal(api.shouldWithholdTestEnvironmentHistory(chat,'api:fixture:model','project',current),true);
assert.equal(api.shouldWithholdTestEnvironmentHistory(chat,'qwen3.5:4b','other',current),true);
assert.equal(api.shouldWithholdTestEnvironmentHistory(chat,'qwen3.5:4b','project',{...current,revision:'r2'}),true);
assert.equal(api.shouldWithholdTestEnvironmentHistory(chat,'qwen3.5:4b','project',{exists:false}),true);
assert.equal(api.shouldWithholdTestEnvironmentHistory({},'api:fixture:model',null,null),false);
console.log('PASS API-model switch and stale workspace revisions require fresh authorized context without changing unrelated chats');

const b='browser-fixture-1';assert(api.discoveryTool(catalog).function.parameters.properties.groups.items.enum.includes('browser'));assert(api.initialTaskTools(catalog,'Open agent browser for a website').some(t=>t.function.name==='agent_browser_open'));
const deny=new api.ToolLoopGuard();deny.deny('agent_browser_open',{url:'https://example.com/'},['https://example.com/']);assert(deny.check('read_web_page',{url:'https://EXAMPLE.com/?x=1'},[]));assert(deny.check('test_env_fetch',{environmentId:E,url:'https://example.com/',path:'page.txt'},[]));deny.deny('test_env_run_program',{environmentId:E,program:'python',path:'src/program.py'},['src/program.py (SHA-256: old)']);assert(deny.check('test_env_run_program',{environmentId:E,program:'python',path:'src/program.py',expectedSha256:SHA},[]));
const activity=[],approvals=[];globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('request_tools',{groups:['test_environment','browser']})]},{toolCalls:[call('test_env_programs',{})]},{toolCalls:[call('test_env_run_program',{environmentId:E,program:'python',path:'src/program.py',expectedSha256:SHA,arguments:['7']})]},{toolCalls:[call('agent_browser_open',{url:'https://example.com/'})]},{toolCalls:[call('agent_browser_current',{browserId:b,query:'example'})]},{toolCalls:[call('agent_browser_logs',{browserId:b})]},{toolCalls:[call('agent_browser_reset',{browserId:b})]},{content:'Program result 49 and browser page verified.'}],policy:({name,args})=>({requiresApproval:name==='test_env_run_program'||name==='agent_browser_open',reason:'fixture',paths:[args.url??args.path??''],outsidePaths:[],unconfinedCommand:false}),result:({name})=>{if(name==='test_env_programs')return {programs:['node','node_test','python'],verification:{status:'verified'}};if(name==='test_env_run_program')return {environmentId:E,revision:'r3',program:'python',stdout:'49',exitCode:0,verification:{status:'verified'}};if(name==='agent_browser_open'||name==='agent_browser_current')return {browserId:b,url:'https://example.com/',title:'Example Domain',text:'Example Domain',verification:{status:'verified'}};if(name==='agent_browser_logs')return {browserId:b,logs:[],verification:{status:'verified'}};if(name==='agent_browser_reset')return {browserId:b,reset:true,verification:{status:'verified'}};throw Error(name);}};
const extended=await api.runWithTools({requestId:'fixture-program-browser',model:'qwen3.5:2b',profile:'qwen3.5:2b',query:'Run the program and open agent browser',messages:[{role:'user',content:'Run the program and open agent browser'}],catalog,limit:16000,budget:2000,effort:'medium',managedIntegrations:false,canceled:()=>false,approve:async r=>{approvals.push(r.name);return true},onUpdate(){},onActivity:e=>activity.push({...e})});
assert.deepEqual(globalThis.agentMock.log.filter(x=>x.name==='execute_agent_tool').map(x=>x.args.name),['test_env_programs','test_env_run_program','agent_browser_open','agent_browser_current','agent_browser_logs','agent_browser_reset']);assert.deepEqual(approvals,['test_env_run_program','agent_browser_open']);assert(activity.some(e=>e.agentBrowser?.id===b));assert(extended.content.includes('verified'));console.log('PASS actual production agent loop discovers typed programs and browser, submits per-action approval and records exact native browser generation; same URL refusal cannot bypass via legacy page/fetch tools (controlled IPC/model)');

const browserChat={agentBrowserUsed:true,agentBrowserId:b};assert.equal(api.shouldWithholdAgentBrowserHistory(browserChat,'qwen3.5:2b',{exists:true,browserId:b}),false);assert.equal(api.shouldWithholdAgentBrowserHistory(browserChat,'api:fixture:model',{exists:true,browserId:b}),true);assert.equal(api.shouldWithholdAgentBrowserHistory(browserChat,'qwen3.5:2b',{exists:false}),true);assert.equal(api.shouldWithholdAgentBrowserHistory(browserChat,'qwen3.5:2b',{exists:true,browserId:'browser-other'}),true);assert.equal(api.shouldWithholdAgentBrowserHistory({},'api:fixture:model',null),false);console.log('PASS browser reset/replacement and API model switch withhold old browser traces without hiding user-visible history');
