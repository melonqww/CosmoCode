import assert from 'node:assert/strict';
import {readFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {parseHTML} from 'linkedom';
const directory=path.resolve('tests/.credential-runtime');await mkdir(directory,{recursive:true});
const original=(await readFile('src/components/settings/ApiProviderSettings.tsx','utf8')).replace(/\r\n/g,'\n');
const marker='  return (\n    <section className="tuning-model-card api-provider-card"';
assert(original.includes(marker));
const source=original.replace(marker,'  globalThis.credentialView={setKeyDrafts,keyDrafts,saveCredential,testAndLoadModels};\n'+marker);
const plugin={name:'credential-ui-fixture',setup(b){
 b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'native',namespace:'fixture'}));
 b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'fixture'}));
 b.onResolve({filter:/(^|\/)workspaceStorage$/},()=>({path:'storage',namespace:'fixture'}));
 b.onResolve({filter:/modelModalities$/},()=>({path:'modalities',namespace:'fixture'}));
 b.onResolve({filter:/ApiModelPrice$|ModelCapabilityIcons$/},()=>({path:'component',namespace:'fixture'}));
 b.onLoad({filter:/.*/,namespace:'fixture'},({path:p})=>({loader:'js',contents:{
 native:'export const invoke=(name,args)=>globalThis.credentialIPC(name,args);',
 labels:'export const t=x=>x;',
 storage:'export const flushPreferences=async()=>{};export const readPreference=()=>globalThis.credentialSettings;export const writePreference=async(k,v)=>{globalThis.credentialWrites.push(v);globalThis.credentialSettings=v;};',
 modalities:'export const useProviderRegistryModalities=()=>({});export const resolveApiModelModalities=()=>({input:["text"],output:["text"]});',
 component:'export const ApiModelPrice=()=>null;export const ModelCapabilityIcons=()=>null;'
 }[p]}));
}};
await build({stdin:{contents:source,loader:'tsx',resolveDir:path.resolve('src/components/settings')},outfile:path.join(directory,'settings.mjs'),bundle:true,jsx:'automatic',platform:'node',format:'esm',packages:'external',plugins:[plugin]});
const {window}=parseHTML('<html><body><div id="root"></div></body></html>');
Object.assign(globalThis,{window,document:window.document,HTMLElement:window.HTMLElement,Node:window.Node,IS_REACT_ACT_ENVIRONMENT:true});
const initial={enabled:true,preset:'custom',baseUrl:'http://fixture.invalid/v1',hasCredential:true,model:'fixture',providers:{custom:{baseUrl:'http://fixture.invalid/v1',hasCredential:true,model:'fixture'}}};
globalThis.credentialSettings={theme:'light',apiProvider:initial};globalThis.credentialWrites=[];
const calls=[],states=[];let fail=false;
globalThis.credentialIPC=async(name,args)=>{calls.push({name,args});if(name==='api_set_credential'){if(fail)throw Error('synthetic storage failure');return {hasCredential:!!args.key,credentialRevision:'fixture-revision'};}if(name==='api_test_connection')return {ok:true,models:['fixture'],message:'ok'};throw Error('Unexpected native call '+name);};
const {ApiProviderSettings}=await import(pathToFileURL(path.join(directory,'settings.mjs')).href);
function Host(){const [value,setValue]=React.useState(initial);return React.createElement(ApiProviderSettings,{value,onChange:next=>{states.push(next);setValue(next);}});}
const root=createRoot(document.getElementById('root'));await act(async()=>root.render(React.createElement(Host)));
const input=()=>document.querySelector('input[type="password"]');
assert.equal(input().value,'');assert(input().placeholder.includes('Ключ сохранён'));
await act(async()=>globalThis.credentialView.testAndLoadModels());
assert.deepEqual(calls.find(c=>c.name==='api_test_connection').args,{baseUrl:'http://fixture.invalid/v1',providerId:'custom'});
await act(async()=>globalThis.credentialView.setKeyDrafts({custom:'synthetic-new-input'}));assert.equal(input().value,'synthetic-new-input');
await act(async()=>globalThis.credentialView.saveCredential('synthetic-new-input'));
assert.equal(input().value,'');assert(calls.some(c=>c.name==='api_set_credential'&&c.args.key==='synthetic-new-input'));
for(const value of [...states,...globalThis.credentialWrites])assert(!JSON.stringify(value).includes('synthetic-new-input'));
assert.equal(globalThis.credentialSettings.theme,'light');
await act(async()=>globalThis.credentialView.setKeyDrafts({custom:'synthetic-retry'}));fail=true;
await act(async()=>{await assert.rejects(()=>globalThis.credentialView.saveCredential('synthetic-retry'),/storage failure/);});assert.equal(input().value,'synthetic-retry');fail=false;
await act(async()=>globalThis.credentialView.saveCredential(''));assert.equal(states.at(-1).hasCredential,false);
assert(calls.filter(c=>c.name!=='api_set_credential').every(c=>!JSON.stringify(c.args).includes('synthetic-')&&!('apiKey' in c.args)));
await act(async()=>root.unmount());
console.log('PASS actual provider settings: saved keys remain write-only; new input uses only credential IPC, never preferences; endpoint/provider routing, retry, deletion and light theme are preserved');
// Production transport signatures cannot regress to plaintext-key IPC.
for(const file of ['src/lib/inference/apiProvider.ts','src/lib/inference/apiTransport.ts','src/lib/useApiModelContext.ts','src/lib/useThinkingSupport.ts','src/lib/localInference.ts','src/lib/voiceInput.ts','src/lib/imageGeneration/transport.ts']) {
 const text=await readFile(file,'utf8');assert(!/apiKey|api_key/.test(text),file+' reintroduced a plaintext credential path');
}
console.log('PASS chat/image/speech/thinking/context/vision transports contain no plaintext-key fields');
