import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {parseHTML} from 'linkedom';
await mkdir('tests/.extension-runtime',{recursive:true});
await build({stdin:{contents:"export * from './src/lib/extensionTransfers';export * from './src/lib/skills';export * from './src/lib/mcp';export * from './src/lib/workspaceStorage';export * from './src/lib/useTransferRates';",resolveDir:process.cwd()},outfile:'tests/.extension-runtime/check.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'test-native',setup(b){b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export class Channel{onmessage=()=>{}};export const invoke=(...args)=>globalThis.transferIPC(...args)',loader:'js'}));}}]});
globalThis.window=new EventTarget();window.__TAURI_INTERNALS__={};globalThis.localStorage={getItem:()=>null};
const runs=[];let lateCancel=false;
globalThis.transferIPC=async(name,args)=>{
 if(name==='workspace_bootstrap')return {};
 if(name==='workspace_save')return;
 if(name==='skills_install'||name==='mcp_install_package')return new Promise((resolve,reject)=>{runs.push({name,args,resolve,reject});args.onEvent.onmessage({phase:'downloading',downloadedBytes:20,totalBytes:100});});
 if(name==='skills_cancel'||name==='mcp_stop'){
   const id=name==='skills_cancel'?args.id:args.id.slice(8);
   const run=[...runs].reverse().find(run=>run.args.id===id);
   if(run&&!lateCancel)setTimeout(()=>run.reject(Error('Операция отменена')),0);
   return;
 }
 throw Error('Unexpected IPC '+name);
};
const api=await import('../../tests/.extension-runtime/check.mjs');await api.initializeWorkspace();
const records=()=>api.readPreference('cosmocode.transfer-history.v1',[]);
const current=id=>records().find(record=>record.resourceId===id);
const tick=()=>new Promise(resolve=>setTimeout(resolve,10));
const skill=api.localSkills.install('skill-test',()=>{});
assert.equal(current('skill-test').status,'running');
const same=api.localSkills.install('skill-test',()=>{});assert.equal(skill,same);assert.equal(runs.length,1);
await api.pauseExtension(current('skill-test'));
assert.equal(current('skill-test').status,'paused');
// Resume before the old cancellation response arrives: it must restart, not fail.
await api.resumeExtension(current('skill-test'));await tick();assert.equal(runs.length,2);
runs.at(-1).resolve({id:'skill-test',revision:'r',installedAt:1});await skill;
assert.equal(current('skill-test').status,'completed');
console.log('PASS pause/resume survives delayed cancellation and duplicate install calls share one job');
const mcp=api.localMcp.install('server-test',()=>{},true);const rejected=assert.rejects(mcp,error=>error.name==='InstallCancelled');
await api.pauseExtension(current('server-test'));await tick();
await api.cancelExtension(current('server-test'));await rejected;
assert.equal(current('server-test').status,'cancelled');assert.equal(current('server-test').operation,'update');
console.log('PASS paused MCP update cancels without resuming or touching unrelated installs');
lateCancel=true;const published=api.localSkills.install('publish-race',()=>{});await api.pauseExtension(current('publish-race'));
runs.at(-1).resolve({id:'publish-race',revision:'r',installedAt:2});await published;
assert.equal(current('publish-race').status,'completed');
console.log('PASS successful publication wins a simultaneous pause and remains honestly completed');
await api.flushPreferences();
const dom=parseHTML('<html><body><div id="rates"></div></body></html>');
Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,Node:dom.window.Node,IS_REACT_ACT_ENVIRONMENT:true});
let intervals=0,cleared=0;
window.setInterval=()=>++intervals;window.clearInterval=()=>{cleared++;};
function Rate({items}){api.useTransferRates(items);return null;}
const root=createRoot(document.getElementById('rates'));
await act(async()=>root.render(React.createElement(Rate,{items:[]})));assert.equal(intervals,0);
await act(async()=>root.render(React.createElement(Rate,{items:[{id:'rate',phase:'downloading',downloadedBytes:20,totalBytes:100}]})));assert.equal(intervals,1);
await act(async()=>root.render(React.createElement(Rate,{items:[]})));assert.equal(cleared,1);
await act(async()=>root.unmount());
console.log('PASS idle and paused cards do not run speed polling timers');
