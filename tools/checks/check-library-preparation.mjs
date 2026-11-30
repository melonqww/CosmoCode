import assert from 'node:assert/strict';
import {build} from 'esbuild';
let releaseListener;const calls=[],history=[];
globalThis.window={dispatchEvent(){}};
globalThis.libraryFixture={
 listen:()=>new Promise(resolve=>{releaseListener=()=>resolve(()=>{});}),
 invoke:async(name,args)=>{calls.push({name,args});if(name==='library_models'||name==='pending_library_downloads')return [];},
 read:()=>history,
 write:(_key,value)=>{history.splice(0,history.length,...structuredClone(value));return Promise.resolve();},
};
const bundle=await build({entryPoints:['src/lib/modelLibrary.ts'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'isolated-library',setup(b){
 b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'core',namespace:'test'}));
 b.onResolve({filter:/^@tauri-apps\/api\/event$/},()=>({path:'events',namespace:'test'}));
 b.onResolve({filter:/(^|\/)workspaceStorage$/},()=>({path:'storage',namespace:'test'}));
 b.onLoad({filter:/.*/,namespace:'test'},a=>({loader:'js',contents:a.path==='core'?'export const invoke=(...args)=>globalThis.libraryFixture.invoke(...args)':a.path==='events'?'export const listen=(...args)=>globalThis.libraryFixture.listen(...args)':'export const readPreference=(...args)=>globalThis.libraryFixture.read(...args);export const writePreference=(...args)=>globalThis.libraryFixture.write(...args)'}));
}}]});
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const job={id:'paused-fixture',repo:'fixture/model',revision:'a'.repeat(40),task:'text-generation',family:'test',billions:1,downloadedBytes:50,totalBytes:100,startedAt:1,files:[{path:'weights.gguf',bytes:100,sha256:null}]};
const resume=api.resumeLibraryDownload(job);
await api.pauseLibraryDownload(history[0].id);
releaseListener();await resume;
assert(!calls.some(call=>call.name==='resume_model_repository'),'Early pause must prevent native resume after delayed listener registration');
assert.equal(history[0].status,'paused');
const cancel=api.resumeLibraryDownload(job);await api.cancelLibraryDownload(history[0].id);releaseListener();await cancel;
assert.equal(history[0].status,'cancelled');
assert(!calls.some(call=>call.name==='resume_model_repository'));
console.log('PASS early pause/cancel survives asynchronous download preparation without starting native I/O');
