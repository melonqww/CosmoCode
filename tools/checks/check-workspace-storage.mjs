import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {build} from 'esbuild';
await mkdir('tests/.storage-runtime',{recursive:true});
await build({entryPoints:['src/lib/workspaceStorage.ts'],outfile:'tests/.storage-runtime/workspace.mjs',bundle:true,platform:'node',format:'esm',plugins:[{name:'storage-ipc',setup(b){
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const invoke=(name,args)=>globalThis.storageInvoke(name,args);',loader:'js'}));
}}]});
globalThis.window={__TAURI_INTERNALS__:{}};
const key='photon-workspace-projects-v1';const old=new Map([[key,JSON.stringify([{id:'legacy',name:'Original project'}])]]);
globalThis.localStorage={getItem:key=>old.get(key)??null,setItem:()=>{throw Error('Native profile must not rewrite legacy localStorage');}};
let native={[key]:[{id:'native',name:'Native project'}]},calls=[],fail=false;
globalThis.storageInvoke=async(name,args)=>{calls.push({name,args});if(name==='workspace_bootstrap')return structuredClone(native);if(name==='workspace_save'){if(fail)throw Error('Disk write failed');native[args.key]=structuredClone(args.value);return;}throw Error(name);};
const store=await import('../../tests/.storage-runtime/workspace.mjs');
assert.throws(()=>store.readPreference(key,[]),/not ready/);
await store.initializeWorkspace();
assert.equal(calls[0].args.legacy[key][0].id,'legacy');
assert.equal(store.readPreference(key,[])[0].id,'native');
fail=true;await assert.rejects(()=>store.writePreference(key,[{id:'changed',name:'Changed'}]),/Disk write failed/);
assert.match(store.workspaceError(),/Disk write failed/);assert.equal(native[key][0].id,'native');
fail=false;await store.flushPreferences();assert.equal(native[key][0].id,'changed');assert.equal(store.workspaceError(),'');
await Promise.all([store.writePreference(key,[{id:'second',name:'Second'}]),store.writePreference(key,[{id:'latest',name:'Latest'}])]);
await store.flushPreferences();assert.equal(native[key][0].id,'latest');
assert.equal(JSON.parse(old.get(key))[0].id,'legacy');
let releaseFirst,lateWrite;
globalThis.storageInvoke=(name,args)=>{
 if(name==='workspace_save'&&args.key==='race-first')return new Promise(resolve=>{releaseFirst=()=>{native[args.key]=args.value;resolve();};});
 if(name==='workspace_save'){native[args.key]=args.value;return Promise.resolve();}
 throw Error(name);
};
const firstWrite=store.writePreference('race-first','first');
releaseFirst();queueMicrotask(()=>{lateWrite=store.writePreference('race-second','second');});
await firstWrite;await lateWrite;
assert.equal(native['race-second'],'second','A write arriving between drain completion and promise cleanup must be durable');
// A permanent schema failure is not retried forever and does not block another key.
const previousInvoke=globalThis.storageInvoke;
globalThis.storageInvoke=(name,args)=>args?.key==='bad-setting'?Promise.reject('Invalid stored preference: bad-setting'):previousInvoke(name,args);
await assert.rejects(()=>store.writePreference('bad-setting',{invalid:true}),/Invalid stored preference/);
await store.writePreference('unrelated-setting','still writable');
assert.equal(native['unrelated-setting'],'still writable');
await store.flushPreferences();

old.set(key,'malformed JSON');const other=await import('../../tests/.storage-runtime/workspace.mjs?bad');
await assert.rejects(()=>other.initializeWorkspace());assert.throws(()=>other.readPreference(key,[]),/not ready/);
await writeFile('tests/.storage-runtime/frontend-results.json',JSON.stringify({ok:true,checks:['bootstrap required before reads','legacy sent to native without overwriting source','native values win','failed writes stay pending with visible error','retry flush persists changes','latest write wins','malformed legacy blocks mounting and default writes']},null,2));
console.log('PASS workspace bootstrap, legacy preservation, write failure/retry, latest writes and malformed-source protection');
