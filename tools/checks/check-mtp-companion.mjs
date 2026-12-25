import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';
await mkdir('tests/.task-runtime',{recursive:true});
const dictionaries={en:JSON.parse(await readFile('src/i18n/en.json','utf8')),ru:JSON.parse(await readFile('src/i18n/ru.json','utf8'))};
let lang='en';globalThis.mtpTranslate=(key,args={})=>Object.entries(args).reduce((s,[k,v])=>s.replaceAll('{{'+k+'}}',String(v)),dictionaries[lang][key]??key);
const idle={installingModel:null,componentRole:undefined,errorModel:null,percent:null,error:'',install(){},cancel(){}};globalThis.mtpInstaller=idle;
await build({stdin:{contents:"export {OptionalMtpBanner} from './src/components/models/OptionalMtpBanner';",resolveDir:process.cwd()},outfile:'tests/.task-runtime/mtp-ui.mjs',bundle:true,platform:'node',format:'esm',jsx:'automatic',packages:'external',loader:{'.css':'empty'},plugins:[{name:'fixture',setup(b){b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'i18n',namespace:'stub'}));b.onResolve({filter:/sdEngine$/},()=>({path:'sd',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},args=>({loader:'js',contents:args.path==='i18n'?'export const t=(...args)=>globalThis.mtpTranslate(...args)':'export const formatBytesShort=n=>Math.round(n/1048576)+" MiB";export const useModelComponentInstaller=()=>globalThis.mtpInstaller;'}));}}]});
const {OptionalMtpBanner}=await import('../../tests/.task-runtime/mtp-ui.mjs');
const model={name:'hf.co/unsloth/gemma-4-E2B-it-GGUF:Q4_K_M',mtpStatus:'available',optionalMtpComponent:{role:'mtp_head',filename:'mtp-gemma-4-E2B-it-Q8_0.gguf',sizeBytes:97817664}};
const html=(obj=model,ready=true)=>renderToStaticMarkup(React.createElement(OptionalMtpBanner,{model:obj,runtimeReady:ready,onInstalled(){}}));
for(lang of ['en','ru']){
 const h=html();assert(h.includes(dictionaries[lang]['Download MTP']));assert(h.includes(model.optionalMtpComponent.filename));assert(h.includes('93 MiB'));assert(!h.includes('role="alert"'));
 assert(!html(model,false).includes('<button'));assert(html(model,false).includes(dictionaries[lang]['A compatible llama.cpp runtime is required for this MTP companion.']));
 assert(!html({name:'generic'}).trim());assert(html({...model,mtpStatus:'potential'}).includes(dictionaries[lang]['Potential MTP companion']));assert(!html({...model,mtpStatus:'potential'}).includes('<button'));assert(!html({...model,mtpStatus:'embedded',optionalMtpComponent:undefined}).includes('<button'));assert(!html({...model,mtpStatus:'installed',optionalMtpComponent:undefined}).includes('<button'));
 globalThis.mtpInstaller={...idle,installingModel:model.name,componentRole:'mtp_head',percent:42};const progress=html();assert(progress.includes('42%'));assert(progress.includes(dictionaries[lang]['Cancel MTP download']));
 globalThis.mtpInstaller={...idle,installingModel:model.name,componentRole:undefined};assert(html().includes('disabled'));
 globalThis.mtpInstaller={...idle,errorModel:model.name,componentRole:'mtp_head',error:'fixture error'};assert(html().includes('fixture error'));
 globalThis.mtpInstaller=idle;console.log(`PASS ${lang}: optional MTP card, exact size, state, unsupported runtime, embedded/installed/no-CTA, unrelated download and retryable failure`);
}
const sd=await readFile('src/lib/sdEngine.ts','utf8');const downloads=await readFile('src/components/models/DownloadsCenter.tsx','utf8');assert(sd.includes('componentRole ? { model, componentRole } : { model }'));assert(sd.includes('components:mtp-head:'));assert(downloads.includes('retryModelComponentsTransfer(record.resourceId)'));console.log('PASS scoped MTP install and receipt retry, preserving other component transfers');
