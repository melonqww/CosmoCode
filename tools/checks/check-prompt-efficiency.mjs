import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {documentTools,executeDocument} from '../documents.mjs';
import {validateToolInput} from '../tool-contracts.mjs';
import {verifyToolResult} from '../verify-tool-result.mjs';
const directory='tests/.prompt-runtime';await mkdir(directory,{recursive:true});
const mock=await readFile('tools/mock-ipc.mjs','utf8');
await build({stdin:{contents:"export * from './src/lib/scenarioInstructions';export * from './src/lib/taskTools';export {runWithTools} from './src/lib/agentTools';",resolveDir:process.cwd()},outfile:directory+'/check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'fixture',setup(b){b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const t=s=>s',loader:'js'}));b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:mock,loader:'js'}));}}]});
const api=await import('../../'+directory+'/check.mjs'),checks=[];async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
const tools=documentTools({pdf:true,docx:true,pptx:true}),definition=name=>tools.find(tool=>tool.function.name===name).function.parameters;
const slides=[{layout:'title',title:'Локальный помощник',body:'Быстрые повседневные задачи'},{layout:'text',title:'Возможности',body:'Документы, презентации и ответы.'}];
await check('Compact base retains trust/permission boundaries without unrelated domain instructions',()=>{
 assert(api.assistantInstruction.length<1200);for(const word of ['untrusted','refusal','unknown','confirmed'])assert(api.assistantInstruction.includes(word));
 assert.equal(api.scenarioInstructions([]),'');assert(!api.assistantInstruction.includes('PPTX'));assert(!api.assistantInstruction.includes('list_note_folders'));
 const web=api.scenarioInstructions(['web_search']);assert(web.includes('PDM'));assert(!web.includes('Documents:'));assert(!web.includes('Personal notes'));
 const files=api.scenarioInstructions(['write_file']);assert(files.includes('Markdown'));assert(!files.includes('design'));assert(!files.includes('chatFileIndex'));
 const notes=api.scenarioInstructions(['create_personal_note'],[{name:'attached.txt'}]);assert(notes.includes('chatFileIndex'));assert(notes.includes('attached.txt'));
 const skill=api.scenarioInstructions(['create_skill']);assert(skill.includes('ask_user'));assert(skill.includes('extract-emails'));assert(!skill.includes('Documents:'));
});
await check('Invalid skill IDs include the required format without coercion or execution',()=>{
 const schema={type:'object',properties:{id:{type:'string',pattern:'^[a-z][a-z0-9-]{0,47}$'}},required:['id'],additionalProperties:false};
 for(const id of ['skill_extract_emails_001','1','/extract-emails'])assert.match(validateToolInput('create_skill',{id},schema),/must match \^\[a-z\]/);
 assert.equal(validateToolInput('create_skill',{id:'extract-emails'},schema),null);
});
await check('Document titles/learning plans do not force execution plans or inline visual schemas',()=>{
 for(const text of ['Создай презентацию о планетах','Создай учебный план в PDF']){assert(!api.executionPlanRequested(text));assert(!api.wantsInlineVisuals(text));}
 assert(api.executionPlanRequested('Сначала составь план работы над презентацией'));assert(api.executionPlanRequested('Create an execution plan before the presentation'));
 assert(api.wantsInlineVisuals('Сделай таблицу в чате'));assert(!api.wantsInlineVisuals('Привет'));
});
await check('PPTX slides alone validate, while empty payloads/PDF without content remain invalid',()=>{
 assert.equal(validateToolInput('create_document',{format:'pptx',slides},definition('create_document')),null);
 assert.equal(validateToolInput('edit_document',{documentId:'00000000-0000-4000-8000-000000000001',slides},definition('edit_document')),null);
 assert(validateToolInput('create_document',{format:'pptx'},definition('create_document')));
 assert(validateToolInput('create_document',{format:'pdf',slides},definition('create_document')));
 assert(validateToolInput('create_document',{format:'pptx',slides:[]},definition('create_document')));
});
const call=(name,args)=>({function:{name,arguments:args}});
await check('Markdown title-only slides remain slides instead of vanishing',async()=>{
 const {blocks,planMarkdownSlides,presentationSlideCount}=await import('../document-content.mjs');
 const content='# Проверка\n\n# Следующие шаги\n\nПрочитать документацию';
 const planned=planMarkdownSlides('Example',blocks(content));assert.equal(planned.length,2);assert.equal(planned[0].title,'Проверка');assert.equal(planned[0].body,'');assert.equal(planned[1].body,'Прочитать документацию');
 assert.equal(presentationSlideCount({content}),2);assert.equal(presentationSlideCount({content:'Один слайд без заголовка'}),1);
});
const run=async(query,responses,extra={})=>{
 globalThis.agentMock={log:[],executed:0,responses,result:{artifact:{id:'fixture',format:'pptx'},verification:{status:'verified'}}};
 await api.runWithTools({query,messages:[{role:'system',content:api.assistantInstruction},{role:'user',content:query}],model:'fixture',profile:'qwen3.5:4b',requestId:'prompt',limit:32000,budget:2048,effort:'Минимальное',catalog:{tools,status:[]},canceled:()=>false,onUpdate(){},onActivity(){},onPlan:()=>({planId:'plan'}),approve:async()=>true,...extra});
 return globalThis.agentMock;
};
await check('Document capability group creates once without keyword gating or duplicate content',async()=>{
 const result=await run('Создай презентацию о планетах',[{toolCalls:[call('request_tools',{groups:['documents']})]},{toolCalls:[call('create_document',{format:'pptx',slides})]},{content:'Презентация создана.'}]);
 const calls=result.log.filter(item=>item.name==='local_chat');assert.equal(calls.length,3);assert.equal(result.executed,1);
 assert(!calls[0].args.request.tools.some(tool=>tool.function.name==='create_document'));assert(!calls[0].args.request.tools.some(tool=>tool.function.name==='update_plan'));assert(!calls[0].args.request.tools.some(tool=>tool.function.name==='read_document'));
 assert(calls[1].args.request.tools.some(tool=>tool.function.name==='create_document'));assert(calls[1].args.request.messages[0].content.includes('omit duplicate content'));assert(!result.log.some(item=>item.name==='execute_agent_tool'&&item.args.name==='update_plan'));
 assert(!result.log.find(item=>item.name==='execute_agent_tool').args.args.content);
});
await check('Greetings omit document/plan rules; document mode exposes creation directly and discovery loads on demand',async()=>{
 const plain=await run('Привет',[{content:'Привет!'}]);const initial=plain.log.find(item=>item.name==='local_chat');assert(!initial.args.request.messages[0].content.includes('Documents:'));assert(!initial.args.request.messages[0].content.includes('Execution progress:'));
 const discovered=await run('Оформи памятку для скачивания',[{toolCalls:[call('request_tools',{groups:['documents']})]},{content:'Недостаточно данных для документа.'}]);const calls=discovered.log.filter(item=>item.name==='local_chat');assert(!calls[0].args.request.tools.some(tool=>tool.function.name==='create_document'));assert(calls[1].args.request.tools.some(tool=>tool.function.name==='create_document'));assert(calls[1].args.request.messages[0].content.includes('Documents:'));
 const direct=await run('Оформи памятку для скачивания',[{content:'Готово.'}],{documentRequested:true});const directFirst=direct.log.find(item=>item.name==='local_chat');assert(directFirst.args.request.tools.some(tool=>tool.function.name==='create_document'));
});
await check('Explicit execution plans remain available and complete Markdown documents still validate',async()=>{
 const planned=await run('Сначала составь план работы над презентацией',[{content:'План'}]);assert(planned.log.find(item=>item.name==='local_chat').args.request.tools.some(tool=>tool.function.name==='update_plan'));
 assert.equal(validateToolInput('create_document',{format:'docx',content:'# Документ\nГотовое содержимое.'},definition('create_document')),null);
});
await check('Real PPTX generation/edit renders slides once and retains the original artifact',async()=>{
 const root=path.resolve(directory,'documents');await mkdir(root,{recursive:true});const input={action:'execute',config:{pptx:true,docx:true,pdf:true},documentDir:root,roots:[],name:'create_document',args:{format:'pptx',title:'Слайды без дублирования',slides}};
 const created=await executeDocument(input);assert.equal((await verifyToolResult(input,created)).verification.status,'verified');const first=JSON.parse(await readFile(path.join(root,created.artifact.id,'manifest.json'),'utf8'));assert(first.content.includes('Локальный помощник'));assert.deepEqual(first.slides,slides);
 const editedInput={...input,name:'edit_document',args:{documentId:created.artifact.id,slides:[{layout:'text',title:'Обновлено',body:'Новая версия'}]}};const edited=await executeDocument(editedInput);assert.notEqual(edited.artifact.id,created.artifact.id);assert.equal(edited.artifact.sourceId,created.artifact.id);assert.equal((await verifyToolResult(editedInput,edited)).verification.status,'verified');assert.deepEqual(JSON.parse(await readFile(path.join(root,created.artifact.id,'manifest.json'),'utf8')),first);
 await assert.rejects(()=>executeDocument({...input,args:{format:'pdf',slides}}),/Markdown/);
 const word=await executeDocument({...input,args:{format:'docx',content:'# Документ\nПроверка прежнего формата.'}});assert.equal((await verifyToolResult(input,word)).verification.status,'verified');
 const flatInput={...input,args:{format:'pptx',slides:[{layout:'chart',title:'Costs',type:'bar',labels:['A','B'],values:[12,18]}]}};
 const snapshot=JSON.stringify(flatInput.args);const flat=await executeDocument(flatInput);assert.equal((await verifyToolResult(flatInput,flat)).verification.status,'verified');
 const manifest=JSON.parse(await readFile(path.join(root,flat.artifact.id,'manifest.json'),'utf8'));assert.deepEqual(manifest.slides[0].chart.values,[12,18]);assert.equal(manifest.slides[0].type,undefined);assert.equal(JSON.stringify(flatInput.args),snapshot);
 const tableInput={...input,args:{format:'pptx',slides:[...slides,{layout:'table',title:'Расходы',rows:[['Расход','KZT'],['Жильё','90000'],['Питание','70000'],['Транспорт','20000']]}]}};
 const table=await executeDocument(tableInput);assert.equal((await verifyToolResult(tableInput,table)).verification.status,'verified');
 const {default:JSZip}=await import('jszip');const zip=await JSZip.loadAsync(await readFile(path.join(root,table.artifact.id,'document.pptx')));assert.equal(zip.file(/^ppt\/slides\/slide\d+\.xml$/).length,3);assert((await zip.file('ppt/slides/slide3.xml').async('string')).includes('90000'));
});
await check('Bundled adapter accepts slides-only schema and returns a verified real PPTX',async()=>{
 process.argv[2]='--library';const {runAdapter}=await import('../../src-tauri/resources/adapters/adapter.mjs');
 const artifact=await runAdapter({action:'execute',name:'create_document',config:{pptx:true},roots:[],projectRoots:[],mode:'auto',documentDir:path.resolve(directory,'documents'),toolSchema:definition('create_document'),args:{format:'pptx',slides,title:'Через собранный адаптер'}});
 assert.equal(artifact.verification.status,'verified');assert.equal(artifact.artifact.format,'pptx');assert(artifact.artifact.size>0);
});
await writeFile(directory+'/results.json',JSON.stringify({ok:true,checks,baseInstructionCharacters:api.assistantInstruction.length,limitations:['Controlled model responses, real DOCX/PPTX renderer; no measured Mini latency or UI test.']},null,2));await check('Small-model PPTX schema removes duplicate forms without weakening execution validation',()=>{
 const catalog=documentTools({pdf:true,docx:true,pptx:true});
 const original=JSON.stringify(catalog);
 const compact=api.compactDefinitions(catalog,api.toolProfile('qwen3.5:4b'),'Создай презентацию PPTX');
 const full=catalog.find(t=>t.function.name==='create_document'), reduced=compact.find(t=>t.function.name==='create_document');
 assert(JSON.stringify(reduced.function.parameters).length<JSON.stringify(full.function.parameters).length*.8);
 assert.deepEqual(reduced.function.parameters.properties.format.enum,['pptx']);
 assert(!reduced.function.parameters.properties.word);
 assert(reduced.function.parameters.properties.content);
 assert(!reduced.function.parameters.properties.slides.items.properties.labels);
 assert(reduced.function.parameters.properties.slides.items.properties.chart);
 assert(reduced.function.parameters.properties.slides.items.properties.image);
 assert(reduced.function.parameters.properties.slides.items.properties.notes);
 const args={format:'pptx',slides:[{layout:'chart',title:'Chart',chart:{type:'bar',labels:['A'],values:[12]}}]};
 assert.equal(validateToolInput('create_document',args,reduced.function.parameters),null);
 assert.equal(validateToolInput('create_document',args,full.function.parameters),null);
 assert(validateToolInput('create_document',{...args,slides:[{layout:'chart',title:'Chart',chart:{type:'bar',labels:['A'],values:['12']}}]},full.function.parameters));
 assert.equal(JSON.stringify(catalog),original);
 assert.deepEqual(api.compactDefinitions(catalog,api.toolProfile('api:custom'),'PPTX')[0].function.parameters,catalog[0].function.parameters);
 assert.deepEqual(api.compactDefinitions(catalog,api.toolProfile('qwen3.5:4b'),'DOCX and PPTX')[0].function.parameters,catalog[0].function.parameters);
 const disabled=documentTools({pdf:true});
 assert.deepEqual(api.compactDefinitions(disabled,api.toolProfile('qwen3.5:4b'),'PPTX')[0].function.parameters,disabled[0].function.parameters);
});
console.log(`${checks.length} prompt/document checks passed`);
