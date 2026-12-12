import {conversionTools} from '../conversion-contract.mjs';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,readFile} from 'node:fs/promises';
import {spreadsheetTools} from '../xlsx-schema.mjs';
const root='Architecture/validation/xlsx-agent-regression';await mkdir(root,{recursive:true});
const mock=(await readFile('tools/mock-ipc.mjs','utf8')).replace('const mock=globalThis.agentMock;',`const mock=globalThis.agentMock; if(name==='skills_list')return {installed:[],custom:[],damaged:[]}; if(name==='mcp_servers')return [];`);
await build({stdin:{contents:"export {runWithTools} from './src/lib/agentTools';export {fileToAttachment} from './src/lib/workspaceHelpers';export {toInferenceMessages} from './src/lib/localInference';export {compactDefinitions,toolProfile} from './src/lib/taskTools';",resolveDir:process.cwd()},outfile:root+'/agent.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'fixture',setup(b){b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const t=s=>s',loader:'js'}));b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:mock,loader:'js'}));}}]});
const api=await import('../../'+root+'/agent.mjs'),checks=[];const check=async(name,fn)=>{await fn();checks.push(name);console.log('PASS '+name);};
globalThis.window={dispatchEvent(){}};
const source={version:1,id:'xlsx-fixture',name:'source.xlsx',sha256:'fixture',calculation:{complete:true},warnings:[],sheets:[{name:'Data',rows:10000,columns:2,hidden:false,formulaCount:0,cells:Array.from({length:10000},(_,i)=>({cell:'B'+(i+1),row:i+1,col:2,type:'number',value:i+1}))}]};
const call=(name,args)=>({function:{name,arguments:args}});
const options={requestId:'xlsx-agent',model:'fixture',profile:'qwen3.5:4b',query:'Read the attached workbook.',messages:[{role:'user',content:'Read the attached workbook.'}],limit:32000,budget:2048,effort:'Минимальное',catalog:{tools:spreadsheetTools({xlsx:true}),status:[]},canceled:()=>false,approve:async()=>true,onUpdate(){},onActivity(){},pdfAttachments:[{name:'source.xlsx',xlsxSource:source}],hasSources:true};
await check('Attached XLSX stays outside the prompt; bounded cell reads execute locally and retain addresses',async()=>{
 globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('read_xlsx',{sheet:'Data',range:'B9999:B10000'})]},{content:'Data!B10000 = 10000'}]};
 const result=await api.runWithTools({...options,messages:structuredClone(options.messages)});assert.equal(result.content,'Data!B10000 = 10000');assert.equal(globalThis.agentMock.executed,0);
 const requests=globalThis.agentMock.log.filter(r=>r.name==='local_chat');assert(requests[0].args.request.tools.some(t=>t.function.name==='read_xlsx'));
 assert(!JSON.stringify(requests[0].args.request.messages).includes('B10000'));assert(JSON.stringify(requests[1].args.request.messages).includes('B10000'));
 assert(!globalThis.agentMock.log.some(r=>r.name==='local_model_info'));
});
await check('Whole-range aggregates avoid transferring thousands of cells into model context',async()=>{
 globalThis.agentMock={log:[],executed:0,responses:[{toolCalls:[call('read_xlsx',{sheet:'Data',range:'B1:B10000',aggregate:'sum'})]},{content:'50005000'}]};
 await api.runWithTools({...options,messages:structuredClone(options.messages)});
 const request=globalThis.agentMock.log.filter(r=>r.name==='local_chat')[1].args.request;
 const reply=request.messages.find(m=>m.role==='tool');assert(reply.content.includes('50005000'));assert(reply.content.length<1000);assert(!reply.content.includes('B9999'));
});
await check('Workbook creation emits a verified XLSX artifact card and survives an empty initial response',async()=>{
 globalThis.agentMock={log:[],executed:0,result:{artifact:{id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',name:'book.xlsx',format:'xlsx',size:100,createdAt:1},verification:{status:'verified'}},responses:[{thinking:'Need to create.'},{toolCalls:[call('create_spreadsheet',{sheets:[{name:'Data',rows:[['Value'],[7],[{formula:'SUM(A2:A2)'}]]}]})]},{content:'Created.'}]};
 const events=[];await api.runWithTools({...options,pdfAttachments:[],hasSources:false,documentRequested:true,messages:[{role:'user',content:'Create XLSX.'}],query:'Create XLSX.',onActivity:e=>events.push(e)});
 assert.equal(globalThis.agentMock.executed,1);assert(events.some(e=>e.artifact?.format==='xlsx'));
});
await check('Inference attachment conversion uses XLSX overview text rather than raw workbook binary',()=>{
 const content=api.toInferenceMessages([{id:'u',role:'user',text:'Read workbook',attachments:[{name:'source.xlsx',type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',size:12,dataUrl:'data:application/octet-stream;base64,QUJD',extractedText:'{"document":"xlsx-fixture","sheets":[{"name":"Data"}]}',xlsxSource:source}]}]);
 assert(JSON.stringify(content).includes('xlsx-fixture'));assert(!JSON.stringify(content).includes('QUJD'));assert(!JSON.stringify(content).includes('B9999'));
});
await check('Compact XLSX editing and undo expose one clear operation while retaining full execution validation',()=>{
 const tools=spreadsheetTools({xlsx:true}),normal=api.compactDefinitions(tools,api.toolProfile('qwen3.5:4b'),'Change Sales!B2 to 50').find(t=>t.function.name==='edit_spreadsheet'),undo=api.compactDefinitions(tools,api.toolProfile('qwen3.5:4b'),'Отмени последнюю правку').find(t=>t.function.name==='edit_spreadsheet');assert(!normal.function.parameters.properties.undo);assert(normal.function.parameters.required.includes('edits'));assert(!undo.function.parameters.properties.edits);assert(undo.function.parameters.required.includes('undo'));
});
await check('An edited workbook emits a verified artifact card without requiring duplicate creation',async()=>{
 globalThis.agentMock={log:[],executed:0,result:{artifact:{id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',name:'edited.xlsx',format:'xlsx',size:100,createdAt:1},verification:{status:'verified'}},responses:[{toolCalls:[call('edit_spreadsheet',{documentId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',expectedSha256:'a'.repeat(64),edits:[{sheet:'Data',cell:'B2',value:7}]})]},{content:'Edited.'}]};const events=[];await api.runWithTools({...options,pdfAttachments:[],hasSources:false,messages:[{role:'user',content:'Edit XLSX cell.'}],query:'Edit XLSX cell.',onActivity:e=>events.push(e)});assert.equal(globalThis.agentMock.executed,1);assert(events.some(e=>e.artifact?.format==='xlsx'));
});
await check('Converted CSV and PDF emit verified artifact cards without duplicate creation',async()=>{
 for(const format of ['csv','pdf']){globalThis.agentMock={log:[],executed:0,result:{artifact:{id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',name:'converted.'+format,format,size:100,createdAt:1},verification:{status:'verified'}},responses:[{toolCalls:[call('convert_document',{documentId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',format})]},{content:'Converted.'}]};const events=[];await api.runWithTools({...options,pdfAttachments:[],hasSources:false,documentRequested:true,catalog:{tools:conversionTools({pdf:true,xlsx:true}),status:[]},messages:[{role:'user',content:'Convert existing workbook to '+format}],query:'Convert existing workbook to '+format,onActivity:e=>events.push(e)});assert.equal(globalThis.agentMock.executed,1);assert(events.some(e=>e.artifact?.format===format));}
});
console.log(JSON.stringify({passed:checks.length}));
