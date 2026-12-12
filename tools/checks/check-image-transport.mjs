import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';import {createCanvas} from '@napi-rs/canvas';
const directory=path.resolve('Architecture/validation/image-transport');await mkdir(directory,{recursive:true});
await build({stdin:{contents:"export * from './src/lib/imagePayload';export {streamLocalChat,stopLocalChat,setActiveApiProvider,toInferenceMessages,getModelImageSupport} from './src/lib/localInference';export {attachmentPdfTool,readAttachedPdf} from './src/lib/pdfAttachments';export {runWithTools} from './src/lib/agentTools';",resolveDir:process.cwd()},outfile:path.join(directory,'transport.mjs'),bundle:true,format:'esm',platform:'node',packages:'external',plugins:[{name:'fixture',setup(b){b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'core',namespace:'fixture'}));b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},args=>({loader:'js',contents:args.path==='core'?'export class Channel{onmessage=()=>{}};export const invoke=(name,args)=>globalThis.imageFixture.invoke(name,args);':'export const t=s=>s;'}));}}]});
const api=await import(pathToFileURL(path.join(directory,'transport.mjs')).href);
const canvas=createCanvas(3,2);canvas.getContext('2d').fillRect(0,0,3,2);
const fixtures=['png','jpeg','webp'].map(format=>({mime:'image/'+format,base64:canvas.toBuffer('image/'+format).toString('base64')}));
const done={content:'fixture reply',thinking:'',done:true,promptTokens:1,outputTokens:1,doneReason:'stop',stage:'answer',resetContent:false,contextTokens:2};
const calls=[],warnings=[],checks=[];let state='supported',failMetadata=false;
globalThis.window={dispatchEvent(){}};
globalThis.fetch=()=>{throw Error('External network calls are forbidden in this offline test.');};
globalThis.imageFixture={invoke:async(name,args)=>{calls.push({name,args});
if(name==='model_image_support'){if(failMetadata)throw Error('metadata unavailable');return {state,reason:'fixture_metadata'};}
if(name==='api_stream_chat'||name==='local_chat'){args.onEvent.onmessage(done);return done;}
if(name==='skills_list')return {installed:[],custom:[],damaged:[]};
if(name==='count_local_tokens')return {tokens:Math.ceil(JSON.stringify(args.text??args.messages??'').length/4),estimated:true};
throw Error('Unexpected operation '+name);}};
const check=async(name,fn)=>{await fn();checks.push(name);console.log('PASS '+name);};
const reset=()=>{calls.length=0;warnings.length=0;state='supported';failMetadata=false;};
const send=(model,messages)=>api.streamLocalChat('fixture-request',model,messages,16000,2048,update=>{if(update.warning)warnings.push(update.warning);});
api.setActiveApiProvider({enabled:true,preset:'custom',baseUrl:'http://fixture.invalid/v1',apiKey:'fixture-token',model:'fixture-model'});
await check('PNG/JPEG/WebP and old raw-base64 histories retain actual MIME; mislabeled headers are corrected',async()=>{
for(const f of fixtures){for(const input of [f.base64,'data:'+f.mime+';base64,'+f.base64,'data:image/png;base64,'+f.base64]){const parsed=api.imagePayload(input);assert.equal(parsed.mime,f.mime);assert.equal(parsed.base64,f.base64);assert.equal(parsed.dataUrl,'data:'+f.mime+';base64,'+f.base64);}}
for(const invalid of ['not an image','data:image/png;base64,AAAA','https://fixture.invalid/image.png','R0lGODlh'])assert.throws(()=>api.imagePayload(invalid));});
await check('API request contains typed data URLs; Ollama receives raw base64; caller/history are unchanged',async()=>{
for(const f of fixtures){reset();const messages=[{role:'user',content:'Inspect',images:['data:'+f.mime+';base64,'+f.base64]}];const before=JSON.stringify(messages);await send('api:fixture-model',messages);const body=calls.find(c=>c.name==='api_stream_chat').args;assert.equal(body.messages[0].content[1].image_url.url,'data:'+f.mime+';base64,'+f.base64);assert.equal(body.baseUrl,'http://fixture.invalid/v1');assert.equal(body.model,'fixture-model');assert.equal(JSON.stringify(messages),before);
reset();await send('qwen-fixture',messages);assert.equal(calls.find(c=>c.name==='local_chat').args.request.messages[0].images[0],f.base64);assert.equal(JSON.stringify(messages),before);}});
const jpeg=fixtures[1];
await check('Ordinary JPEG attachments and historical PDF JPEG traces reach API as JPEG, after tool replies',async()=>{
reset();const messages=api.toInferenceMessages([{role:'user',text:'Inspect photo',attachments:[{name:'photo.jpg',type:'image/jpeg',dataUrl:'data:image/jpeg;base64,'+jpeg.base64}]},{role:'assistant',text:'',toolTrace:[{role:'assistant',content:'',tool_calls:[{id:'pdf-call',function:{name:'read_pdf',arguments:{page:1,view:true}}}]},{role:'tool',tool_name:'read_pdf',content:'Page image follows.'},{role:'user',content:'PDF page image 1.',images:[jpeg.base64]}]}]);await send('api:fixture-model',messages);const body=calls.find(c=>c.name==='api_stream_chat').args.messages;const images=body.flatMap(m=>Array.isArray(m.content)?m.content.filter(p=>p.type==='image_url'):[]);assert.equal(images.length,2);assert(images.every(p=>p.image_url.url.startsWith('data:image/jpeg;')));assert.equal(body.find(m=>m.role==='tool').tool_call_id,'pdf-call');});
await check('Known text-only models are blocked before any API/Ollama generation; text-only requests still work',async()=>{
for(const model of ['api:fixture-model','local-fixture']){reset();state='unsupported';await assert.rejects(()=>send(model,[{role:'user',content:'Inspect',images:[jpeg.base64]}]),/не поддерживает изображения/);assert(!calls.some(c=>c.name==='api_stream_chat'||c.name==='local_chat'));await send(model,[{role:'user',content:'Text only'}]);assert(calls.some(c=>c.name==='api_stream_chat'||c.name==='local_chat'));}});
await check('Unknown image support remains unknown; explicit attachments show a UI warning without adding model instructions',async()=>{
reset();state='unknown';await send('api:fixture-model',[{role:'user',content:'Inspect',images:[jpeg.base64]}]);assert.equal(warnings.length,1);assert.equal(calls.find(c=>c.name==='api_stream_chat').args.messages.length,1);failMetadata=true;assert.equal((await api.getModelImageSupport('api:fixture-model')).state,'unknown');});
await check('Cancellation during capability lookup prevents a later generation request',async()=>{
reset();const original=globalThis.imageFixture.invoke;let resolve;const pending=new Promise(r=>resolve=r);globalThis.imageFixture.invoke=async(name,args)=>{if(name==='model_image_support'){await pending;return {state:'supported',reason:'fixture'};}if(name==='api_stop_chat'||name==='cancel_local_chat')return;return original(name,args);};
const request=send('api:fixture-model',[{role:'user',content:'Inspect',images:[jpeg.base64]}]);await api.stopLocalChat('fixture-request');resolve();await assert.rejects(()=>request,/остановлена/);assert(!calls.some(c=>c.name==='api_stream_chat'));globalThis.imageFixture.invoke=original;
});
await check('Capability lookup and image generation use the same provider snapshot when settings change mid-request',async()=>{
reset();const original=globalThis.imageFixture.invoke;let resolve;const pending=new Promise(r=>resolve=r);globalThis.imageFixture.invoke=async(name,args)=>{if(name==='model_image_support'){assert.equal(args.baseUrl,'http://fixture.invalid/v1');await pending;return {state:'supported',reason:'fixture'};}return original(name,args);};
const request=send('api:fixture-model',[{role:'user',content:'Inspect',images:[jpeg.base64]}]);api.setActiveApiProvider({enabled:true,preset:'custom',baseUrl:'http://other-fixture.invalid/v1',apiKey:'different-fixture-token',model:'fixture-model'});resolve();await request;assert.equal(calls.find(c=>c.name==='api_stream_chat').args.baseUrl,'http://fixture.invalid/v1');globalThis.imageFixture.invoke=original;api.setActiveApiProvider({enabled:true,preset:'custom',baseUrl:'http://fixture.invalid/v1',apiKey:'fixture-token',model:'fixture-model'});
});
const source={version:1,id:'pdf-fixture',name:'fixture.pdf',totalPages:1,indexedPages:1,totalChars:4,partial:false,warnings:[],pages:[{page:1,text:'text',images:1,ocr:true,readable:true}]};const items=[{name:'fixture.pdf',dataUrl:'fixture',pdfSource:source}];
await check('PDF view is absent for unsupported/unknown models and cannot bypass execution validation; OCR/text remain readable',async()=>{
for(const allowed of [false,true]){const tool=api.attachmentPdfTool(items,allowed);assert.equal(!!tool.function.parameters.properties.view,allowed);assert(!/[А-Яа-яЁё]/.test(tool.function.description));}
reset();await assert.rejects(()=>api.readAttachedPdf(items,{page:1,view:true},true,false),/confirmed image-input/);assert.equal(calls.length,0);assert.equal((await api.readAttachedPdf(items,{page:1},true,false)).result.text,'text');
const original=globalThis.imageFixture.invoke;globalThis.imageFixture.invoke=async(name,args)=>name==='extract_document_attachment'?{pdfSource:{...source,pages:[{...source.pages[0],image:jpeg.base64}]}}:original(name,args);
const viewed=await api.readAttachedPdf(items,{page:1,view:true},true,true);assert.equal(viewed.image,'data:image/jpeg;base64,'+jpeg.base64);globalThis.imageFixture.invoke=original;});
await check('Actual agent catalog hides view unless supported; PDF source guidance stays in English',async()=>{
for(const support of ['supported','unsupported','unknown']){reset();state=support;let offered;globalThis.imageFixture.invoke=async(name,args)=>{calls.push({name,args});if(name==='model_image_support')return {state,reason:'fixture'};if(name==='skills_list')return {installed:[],custom:[],damaged:[]};if(name==='count_local_tokens')return {tokens:100,estimated:true};if(name==='local_chat'){offered=args.request;args.onEvent.onmessage(done);return done;}throw Error(name);};
await api.runWithTools({requestId:'catalog-fixture',model:'local-fixture',profile:'qwen3.5:2b',messages:[{role:'user',content:'Read attached PDF.'}],pdfAttachments:items,query:'Read attached PDF.',hasSources:true,catalog:{tools:[],status:[]},limit:16000,budget:2048,effort:'medium',canceled:()=>false,onUpdate(){},onActivity(){},approve:async()=>false});
const tool=offered.tools.find(t=>t.function.name==='read_pdf');assert.equal(!!tool.function.parameters.properties.view,support==='supported');const instructions=offered.messages.filter(m=>m.role==='system').map(m=>m.content).join('\n');assert(instructions.includes('Image-input support: '+support));assert(!/[А-Яа-яЁё]/.test(instructions));}});
await writeFile(path.join(directory,'results.json'),JSON.stringify({passed:checks.length,checks,realProviderCalls:0},null,2));
