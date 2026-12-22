import {existsSync} from 'node:fs';
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
const catalog=JSON.parse(await readFile('tools/skill-catalog.json','utf8'));
assert(catalog.length>0,'Reviewed skill catalogue must not be empty');
assert.equal(new Set(catalog.map(skill=>skill.id)).size,catalog.length);
if(!existsSync('tests/.skills-fixtures')) {
 for(const skill of catalog){assert.match(skill.revision,/^[0-9a-f]{40}$/);assert(skill.files.some(f=>f.path==='SKILL.md'));assert(skill.files.every(f=>!f.path.split('/').includes('..')));}
 if(process.env.CI||process.argv.includes('--fixtures-required'))throw Error('Pinned skill fixtures are required: run node tools/prepare-skill-fixtures.mjs before this integration check.');
 console.log('PASS pinned skill catalogue metadata');console.log('SKIP skills integration: pinned external fixtures are absent. Run prepare-skill-fixtures and retry explicitly.');process.exit(0);
}
const english=JSON.parse(await readFile('src/i18n/en.json','utf8'));
for(const skill of catalog){
  assert.match(skill.id,/^[a-z][a-z0-9-]{0,47}$/);
  assert.ok(['MIT','Apache-2.0'].includes(skill.license));
  for(const label of [skill.name,skill.description,skill.details,...skill.capabilities])assert.ok(english[label],`Missing English translation: ${label}`);
  assert.match(skill.revision,/^[0-9a-f]{40}$/);
  assert.ok(skill.files.some(file=>file.path==='SKILL.md'));
  assert.ok(skill.files.some(file=>/^LICENSE/.test(file.path)));
  for(const file of skill.files){
    assert.ok(!file.path.split('/').includes('..'));
    const bytes=await readFile('tests/.skills-fixtures/'+skill.id+'/'+file.path);
    assert.equal(bytes.length,file.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'),file.sha256);
  }
}
console.log('PASS all reviewed GitHub packages include instructions, references and licenses with matching SHA-256');
await mkdir('tests/.skills-runtime',{recursive:true});
const originalMock=await readFile('tools/mock-ipc.mjs','utf8');
const mock=originalMock.replace('const mock=globalThis.agentMock;',`const mock=globalThis.agentMock;
if(name==='skills_list'&&globalThis.skillFixtureListError)throw Error('fixture catalogue failure');
if(name==='skills_list')return {installed:globalThis.skillFixtureInstalled??[],damaged:[],custom:globalThis.skillFixtureCustom??[]};
if(globalThis.mcpFixture){
 if(name==='mcp_index')return [globalThis.mcpFixture.entry];
 if(name==='mcp_catalog')return {tools:[{name:globalThis.mcpFixture.entry.name,inputSchema:{type:'object',properties:{path:{type:'string'}},required:['path']}}]};
 if(name==='mcp_agent_policy')return {requiresApproval:false};
 if(name==='mcp_agent_call'){if(globalThis.mcpFixture.start)args.onEvent.onmessage({phase:'starting'});if(globalThis.mcpFixture.fail)throw Error('Connection refused');if(globalThis.mcpFixture.start)args.onEvent.onmessage({phase:'connected'});mock.log.push({name,args});return {content:[{type:'text',text:'MCP_RESULT_BODY'}]};}
}
if(name==='skills_create_policy')return {requiresApproval:true};
if(name==='skills_create'){mock.log.push({name,args});return {id:args.input.id,created:true,verification:{status:'verified'}};}
if(name==='skills_read'){mock.log.push({name,args});const key=args.id+'/'+args.path;if(!globalThis.skillFixtureFiles[key])throw Error('Unknown skill resource');return {id:args.id,path:args.path,content:globalThis.skillFixtureFiles[key],resources:['SKILL.md','references/PROPERTIES.md']};}
`);
await build({entryPoints:['src/lib/agentTools.ts'],outfile:'tests/.skills-runtime/agent.mjs',bundle:true,platform:'node',format:'esm',plugins:[{name:'skills-fixture',setup(b){
  b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'i18n',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const t=s=>s',loader:'js'}));
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:mock,loader:'js'}));
}}]});
await build({stdin:{contents:"export {collectionRequest,findSkills} from './src/lib/skills'; export {selectedSkillReporter,mergeAgentActivity} from './src/lib/selectedSkillActivity'; export * from './src/lib/skillCommands'; export * from './src/lib/skillPreferences'; export {toInferenceMessages} from './src/lib/localInference'; export {prepareSourceMessages} from './src/lib/contextSources'; export {mcpFunctionName} from './src/lib/mcpAgent'; export {mcpStatus,mcpConfigKey} from './src/lib/mcpStatus'; export {integrationActivity,integrationActivityTitle} from './src/lib/integrationActivity';",resolveDir:process.cwd()},outfile:'tests/.skills-runtime/commands.mjs',bundle:true,platform:'node',format:'esm',plugins:[{name:'command-fixture',setup(b){
  b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'i18n',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const t=s=>s',loader:'js'}));
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:mock,loader:'js'}));
}}]});
const {selectedSkillReporter,mergeAgentActivity,mcpFunctionName,mcpStatus,mcpConfigKey,integrationActivity,integrationActivityTitle,commandValidation,saveSkillCommand,resetSkillCommand,skillCommand,skillCommandOverrides,duplicateSkillCommand,skillCommandQuery,matchingSkillCommands,insertSkillCommand,requestedSkillIds,loadRequestedSkillInstructions,toInferenceMessages,prepareSourceMessages}=await import('../../tests/.skills-runtime/commands.mjs');
globalThis.skillFixtureListError=true;assert.deepEqual(await loadRequestedSkillInstructions('Напиши функцию и реши её'),[]);await assert.rejects(()=>loadRequestedSkillInstructions('/create-skill'),/fixture catalogue failure/);globalThis.skillFixtureListError=false;console.log('PASS ordinary messages do not depend on catalogue availability; explicit skills still validate');
assert.deepEqual(skillCommandQuery('/',1),{start:0,end:1,query:''});
assert.deepEqual(skillCommandQuery('/copy',5),{start:0,end:5,query:'copy'});
assert.equal(skillCommandQuery('https://example.com/',20),null);
assert.equal(skillCommandQuery('Read /usr/local',15),null);
assert.equal(skillCommandQuery('```\n/copy',9),null);
assert.equal(skillCommandQuery('/copywriting',4),null);
assert.deepEqual(matchingSkillCommands(catalog,'copy').map(skill=>skill.id),['copy-editing','copywriting']);
assert.deepEqual(matchingSkillCommands(catalog.filter(skill=>skill.id==='json-canvas'),'copy'),[]);
assert.deepEqual(insertSkillCommand('/copy hello',{start:0,end:5},'copywriting'),{text:'/copywriting hello',cursor:13});
assert.deepEqual(requestedSkillIds('/copywriting /seo-audit /copywriting Make a page'),['copywriting','seo-audit']);
const trailingQuery='Помоги с текстом /copy';assert.deepEqual(skillCommandQuery(trailingQuery,trailingQuery.length),{start:trailingQuery.indexOf('/'),end:trailingQuery.length,query:'copy'});
assert.deepEqual(requestedSkillIds('Улучши текст /copywriting'),['copywriting']);
assert.deepEqual(requestedSkillIds('Текст /copywriting, затем /seo-audit.'),['copywriting','seo-audit']);
assert.deepEqual(requestedSkillIds('Keep this path /copywriting/file.md and https://example.com/copywriting'),[]);
assert.deepEqual(requestedSkillIds('`/copywriting`\n```text\n/seo-audit\n```\nUse /copy-editing'),['copy-editing']);
assert.deepEqual(requestedSkillIds('~~~text\n/copywriting\n~~~\n    /seo-audit\nUse /copy-editing'),['copy-editing']);
console.log('PASS English slash completion, search, insertion, multiple commands and literal paths/code');
const settingsStore=new Map();
globalThis.localStorage={getItem:key=>settingsStore.get(key)??null,setItem:(key,value)=>settingsStore.set(key,value)};
for(const invalid of ['', '/', '//edit', '/edit', 'edit/again', 'текст', 'Edit', 'two words', '1edit', 'a'.repeat(49), 'edit_name'])assert.ok(commandValidation('copy-editing',invalid));
for(const valid of ['edit','edit-2','a','a'.repeat(48)])assert.equal(commandValidation('copy-editing',valid),null);
assert.ok(commandValidation('copy-editing','copywriting'));
saveSkillCommand('copy-editing','edit');
assert.equal(skillCommand(catalog.find(item=>item.id==='copy-editing')),'edit');
assert.deepEqual(requestedSkillIds('/edit Improve this'),['copy-editing']);
assert.deepEqual(requestedSkillIds('/copy-editing Improve this'),[]);
assert.deepEqual(matchingSkillCommands(catalog,'edit').map(item=>item.id),['copy-editing']);
assert.throws(()=>saveSkillCommand('copywriting','edit'));
assert.equal(duplicateSkillCommand('/edit /edit Improve this'),'edit');
await assert.rejects(()=>loadRequestedSkillInstructions('/edit /edit Improve this'),/нельзя добавить дважды/);
assert.equal(duplicateSkillCommand('/edit /seo-audit Improve this'),null);
assert.equal(duplicateSkillCommand('Explain the text /edit /edit'),'edit');
assert.equal(skillCommandOverrides()['copy-editing'],'edit');
resetSkillCommand('copy-editing');
assert.deepEqual(requestedSkillIds('/copy-editing Improve this'),['copy-editing']);
assert.equal(duplicateSkillCommand('/copy-editing /copy-editing'),'copy-editing');
console.log('PASS command settings persist, validate format and collisions, rename lookup and prevent duplicate skill submission');

const {runWithTools}=await import('../../tests/.skills-runtime/agent.mjs');
for(const candidate of catalog){
  globalThis.skillFixtureFiles={[candidate.id+'/SKILL.md']:await readFile('tests/.skills-fixtures/'+candidate.id+'/SKILL.md','utf8')};
  globalThis.agentMock={log:[],executed:0,responses:[]};
  const instructions=await loadRequestedSkillInstructions('/'+candidate.id+' Use this skill');
  assert.equal(instructions[0].content,globalThis.skillFixtureFiles[candidate.id+'/SKILL.md']);
  assert.ok(toInferenceMessages([{role:'user',text:'Use this skill',skillInstructions:instructions}])[0].content.includes(instructions[0].content));
}
console.log('PASS all reviewed commands load their complete original instructions into the model request');
const skill=catalog.find(skill=>skill.id==='obsidian-markdown');
globalThis.skillFixtureFiles=Object.fromEntries(await Promise.all(skill.files.map(async file=>[skill.id+'/'+file.path,await readFile('tests/.skills-fixtures/'+skill.id+'/'+file.path,'utf8')])));
globalThis.agentMock={log:[],executed:0,responses:[]};
const explicit=await loadRequestedSkillInstructions('/obsidian-markdown Write a note');
assert.equal(explicit[0].content,globalThis.skillFixtureFiles['obsidian-markdown/SKILL.md']);
const saved=JSON.parse(JSON.stringify({role:'user',text:'/obsidian-markdown Write a note',skillInstructions:explicit}));
assert.ok(toInferenceMessages([saved])[0].content.includes(explicit[0].content));
assert.ok(prepareSourceMessages([],0,saved,'note',320).current[0].content.includes(explicit[0].content));
await assert.rejects(()=>loadRequestedSkillInstructions('/copywriting Write a page'),/Unknown skill resource/);
console.log('PASS slash invocation supplies complete original SKILL.md, survives serialization/source budgeting, and fails closed when unavailable');
const call=(name,args)=>({function:{name,arguments:args}});
const options={requestId:'skill-test',profile:'qwen3.5:4b',model:'fixture',messages:[{role:'user',content:'Оформи заметку Obsidian с тегами'}],limit:32000,budget:2048,effort:'Минимальное',catalog:{tools:[],status:[]},canceled:()=>false,onUpdate:()=>{},onActivity:()=>{},approve:async()=>{throw Error('Reading skills must not ask for file action approval');}};
globalThis.skillFixtureInstalled=[{id:skill.id,revision:skill.revision,installedAt:1}];
globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('find_skills',{query:'Obsidian заметка'})]},{toolCalls:[call('read_skill',{id:skill.id})]},{toolCalls:[call('read_skill',{id:skill.id,path:'references/PROPERTIES.md'})]},{content:'Готова структура заметки'}]};
const skillEvents=[];
await runWithTools({...options,messages:structuredClone(options.messages),onActivity:event=>skillEvents.push(structuredClone(event))});
const readEvents=skillEvents.filter(event=>event.toolName==='read_skill');assert.ok(readEvents.some(event=>event.status==='running'));assert.ok(readEvents.some(event=>event.status==='completed'));assert.deepEqual([...new Set(readEvents.map(event=>event.integration.resource))],['SKILL.md','references/PROPERTIES.md']);assert.ok(readEvents.every(event=>event.integration.id===skill.id&&event.integration.name&&event.detail===undefined));
assert.equal(globalThis.agentMock.executed,0);
assert.equal(globalThis.agentMock.log.filter(item=>item.name==='skills_read').length,2);
const prompts=globalThis.agentMock.log.filter(item=>item.name==='local_chat');
assert.ok(prompts[0].args.request.tools.some(tool=>tool.function.name==='find_skills'));
assert.ok(prompts[0].args.request.messages.some(message=>message.role==='system'&&message.content.includes('the user does not need to type a slash command')));
assert.ok(!JSON.stringify(prompts[0].args.request.messages).includes('Obsidian Flavored Markdown Skill'));
assert.ok(prompts[2].args.request.messages.some(message=>message.role==='tool'&&message.content.includes('Obsidian Flavored Markdown Skill')));
assert.ok(prompts[3].args.request.messages.some(message=>message.role==='tool'&&message.content.includes('PROPERTIES.md')));
console.log('PASS installed skill discovery, lazy instruction loading and reference loading execute no project actions');
const beforePreparation=skillEvents.length;const appendedSkill=await loadRequestedSkillInstructions('Test /obsidian-markdown',event=>skillEvents.push(event));assert.equal(appendedSkill[0].content,globalThis.skillFixtureFiles['obsidian-markdown/SKILL.md']);assert.equal(skillEvents.length,beforePreparation);
console.log('PASS actual skill tool activity includes resource metadata; prompt preparation emits no model actions');
const delivered=[],reported=new Set();const reporter=selectedSkillReporter([{id:skill.id,name:skill.name,content:appendedSkill[0].content}],reported,event=>delivered.push(event));
const sent=[{role:'user',content:'Test\n<selected_skill>\n'+appendedSkill[0].content+'\n</selected_skill>'}];
const emptyChunk={content:'',thinking:'',done:false,outputTokens:0,resetContent:false};reporter(emptyChunk,sent);assert.equal(delivered.length,0);
reporter({...emptyChunk,thinking:'Analyzing'},[{role:'user',content:'No skill in this request'}]);assert.equal(delivered.length,0);
reporter({...emptyChunk,thinking:'Analyzing'},sent);reporter({...emptyChunk,content:'Answer'},sent);assert.equal(delivered.length,1);assert.equal(delivered[0].integration.operation,'context');assert.equal(delivered[0].detail,undefined);
mergeAgentActivity(delivered,{id:'actual-read',kind:'tool',toolName:'read_skill',title:'read',status:'running',integration:{kind:'skill',operation:'read',id:skill.id,name:skill.name,resource:'SKILL.md'}});assert.equal(delivered.length,1);assert.equal(delivered[0].id,'actual-read');
mergeAgentActivity(delivered,{...delivered[0],status:'completed'});assert.equal(delivered.length,1);
console.log('PASS selected skill delivery is shown after real inference output, once; a tool read replaces delivery metadata');

globalThis.skillFixtureInstalled=[];globalThis.agentMock={log:[],executed:0,responses:[{content:'Обычный ответ'}]};
await runWithTools({...options,messages:structuredClone(options.messages)});
assert.ok(!globalThis.agentMock.log.find(item=>item.name==='local_chat').args.request.tools.some(tool=>['find_skills','read_skill'].includes(tool.function.name)));
console.log('PASS removed skills are absent from agent tools');
await writeFile('tests/.skills-runtime/check-results.json',JSON.stringify({ok:true,checks:['reviewed pinned packages and SHA-256','English slash search and insertion','full original SKILL.md in slash requests','serialization and source budgeting preserve skill text','missing slash skill blocks preparation','discovery and lazy loading','reference loading','no execution from skill reading','removed skills unavailable'],mode:'Offline file integrity and mocked IPC; no native executable or model'},null,2));

// Creation is a managed mutation: approval, refusal and planning mode are exercised.
globalThis.window=new EventTarget();
const builtin=JSON.parse(await readFile('tools/builtin-skills.json','utf8'))[0];
const builtinText=await readFile('tools/builtin-skills/create-skill/SKILL.md','utf8');
assert.equal(createHash('sha256').update(builtinText).digest('hex'),builtin.files[0].sha256);
globalThis.skillFixtureFiles={'create-skill/SKILL.md':builtinText};
assert.deepEqual(requestedSkillIds('create skill for meeting notes'),['create-skill']);
assert.equal((await loadRequestedSkillInstructions('/create-skill'))[0].content,builtinText);
const newSkill={id:'my-summary',name:'Моя сводка',description:'Сводка встреч',instructions:'Summarize the supplied meeting notes with decisions and action items.'};
globalThis.skillFixtureInstalled=[];globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('create_skill',newSkill)]},{content:'Created'}]};
let approvals=0;await runWithTools({...options,messages:[{role:'user',content:'create skill for meeting notes'}],approve:async()=>{approvals++;return true;}});
assert.equal(approvals,1);assert.equal(globalThis.agentMock.log.filter(row=>row.name==='skills_create').length,1);
globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('create_skill',newSkill)]},{content:'Declined'}]};
await runWithTools({...options,messages:[{role:'user',content:'create skill for meeting notes'}],approve:async()=>false});
assert.ok(!globalThis.agentMock.log.some(row=>row.name==='skills_create'));
globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('create_skill',newSkill)]},{content:'Plan only'}]};
await runWithTools({...options,planning:true,messages:[{role:'user',content:'create skill for meeting notes'}]});
assert.ok(!globalThis.agentMock.log.some(row=>row.name==='skills_create'));
globalThis.skillFixtureCustom=[{...builtin,...newSkill,origin:'user',revision:'personal-revision'}];globalThis.skillFixtureInstalled=[{id:newSkill.id,revision:'personal-revision',installedAt:1}];
globalThis.skillFixtureFiles={[newSkill.id+'/SKILL.md']:newSkill.instructions};
assert.equal((await loadRequestedSkillInstructions('/my-summary Write summary'))[0].content,newSkill.instructions);
saveSkillCommand(newSkill.id,'meeting');assert.deepEqual(requestedSkillIds('/meeting Write summary'),[newSkill.id]);assert.equal(duplicateSkillCommand('/meeting /meeting'),'meeting');
console.log('PASS builtin author, managed creation approval/refusal, planning restriction and custom slash aliases');

const mcpEntry={serverId:'fixture-server',serverName:'Fixture MCP',serverDescription:'Local fixture',name:'read_text_file',description:'Read fixture file'};
for(const scenario of [{start:true,fail:false},{start:false,fail:false},{start:true,fail:true}]){
 globalThis.mcpFixture={entry:mcpEntry,...scenario};const name=mcpFunctionName(mcpEntry);const events=[];
 globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('find_mcp_tools',{query:'fixture'})]},{toolCalls:[call('request_tools',{names:[name]})]},{toolCalls:[call(name,{path:'fixture.txt'})]},{content:'Done'}]};
 await runWithTools({...options,messages:[{role:'user',content:'Read the fixture file in the connected application'}],onActivity:event=>events.push(structuredClone(event))});
 const autonomousPrompt=globalThis.agentMock.log.find(row=>row.name==='local_chat').args.request;
 assert.ok(autonomousPrompt.tools.some(tool=>tool.function.name==='find_mcp_tools'));
 assert.ok(autonomousPrompt.messages.some(message=>message.role==='system'&&message.content.includes('the user does not need to mention MCP')));
 const startup=events.filter(event=>event.integration?.operation==='start');
 assert.deepEqual(startup.map(event=>event.status),scenario.start?['running',scenario.fail?'failed':'completed']:[]);
 assert.ok(events.filter(event=>event.integration).every(event=>event.detail===undefined));
 assert.ok(events.some(event=>event.integration?.operation==='call'&&event.integration.name==='Fixture MCP'&&event.integration.tool==='read_text_file'&&event.status===(scenario.fail?'failed':'completed')));
}
delete globalThis.mcpFixture;
const connection={config:{id:'fixture',command:'C:/node.exe',args:['server.js'],cwd:null,enabled:true,allowedTools:['read'],name:'Fixture',description:''},catalog:{tools:[],transport:'stdio',checkedAt:'2026-01-01'}};
assert.equal(mcpStatus(connection),'Настроен');assert.equal(mcpStatus({...connection,catalog:null}),'Требует настройки');assert.equal(mcpStatus({...connection,config:{...connection.config,enabled:false}}),'Выключен');assert.equal(mcpStatus(connection,{key:mcpConfigKey(connection.config),status:'failed'}),'Ошибка подключения');assert.equal(mcpStatus(connection,{key:'old-configuration',status:'failed'}),'Настроен');
assert.equal(mcpStatus({...connection,needsInstall:true}),'Требует переустановки');
const legacy={kind:'tool',toolName:'read_skill',title:'read_skill',status:'completed',detail:'{"id":"fixture","path":"SKILL.md"}\n\n{"content":"SECRET_SKILL_BODY"}'};
assert.deepEqual(integrationActivity(legacy),{kind:'skill',operation:'read',id:'fixture',name:'fixture',resource:'SKILL.md'});assert.equal(integrationActivityTitle(legacy,false),'Скилл прочитан');
assert.equal(integrationActivityTitle({...legacy,status:'running'},false),'Чтение скилла прервано');
console.log('PASS MCP startup, reuse and failure activity; truthful configured status; old skill histories expose only metadata');

const finalReport=JSON.parse(await readFile('tests/.skills-runtime/check-results.json','utf8'));finalReport.checks.push('builtin skill author, personal commands and managed creation approval/refusal/planning');await writeFile('tests/.skills-runtime/check-results.json',JSON.stringify(finalReport,null,2));

const {collectionRequest,findSkills}=await import('../../tests/.skills-runtime/commands.mjs');
const items=['alpha','beta'].map(id=>({
  customId:id,customName:id.toUpperCase(),folder:'packs/'+id,description:'Use '+id,
  files:['SKILL.md','refs/a.md'].map(path=>({path,source:'packs/'+id+'/'+path,bytes:3}))
}));
const group=collectionRequest({repository:'test/repo',scope:'packs',branch:'main',revision:'a'.repeat(40)},items,'test-pack','Test pack',false);
assert.deepEqual(group.files.map(f=>f.path),['sections/alpha/SKILL.md','sections/alpha/refs/a.md','sections/beta/SKILL.md','sections/beta/refs/a.md']);
assert.equal(group.folder,'packs');
globalThis.skillFixtureCustom=[{...builtin,...group,keywords:'alpha beta',origin:'user'}];
globalThis.skillFixtureInstalled=[{id:group.id,revision:group.revision,installedAt:2}];
globalThis.skillFixtureFiles={'test-pack/SKILL.md':'index only','test-pack/sections/alpha/SKILL.md':'alpha only','test-pack/sections/beta/SKILL.md':'beta only'};
assert.equal((await loadRequestedSkillInstructions('/test-pack'))[0].content,'index only');
assert.equal((await loadRequestedSkillInstructions('/test-pack:beta'))[0].content,'beta only');
assert.deepEqual((await loadRequestedSkillInstructions('/test-pack:alpha /test-pack:beta')).map(item=>item.content),['alpha only','beta only']);
assert.equal(duplicateSkillCommand('/test-pack:alpha /test-pack:beta'),null);
assert.equal(duplicateSkillCommand('/test-pack:alpha /test-pack:alpha'),'test-pack:alpha');
assert.equal(findSkills(globalThis.skillFixtureCustom,'beta')[0].id,'test-pack');
assert.deepEqual(requestedSkillIds('`/test-pack:alpha`'),[]);
await assert.rejects(loadRequestedSkillInstructions('/test-pack:unknown'));
globalThis.skillFixtureCustom[0].collection.unified=true;
assert.equal((await loadRequestedSkillInstructions('/test-pack'))[0].content,'index only');
assert.deepEqual(requestedSkillIds('/test-pack:beta'),[]);
console.log('PASS grouped GitHub import, namespaced resources, section commands and combined skill index');
