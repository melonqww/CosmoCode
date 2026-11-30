import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {build} from 'esbuild';
const rust=await readFile('src-tauri/src/storage.rs','utf8');
const branch=rust.slice(rust.indexOf('"cosmocode.transfer-history.v1" =>'),rust.indexOf('"cosmocode.catalog-seen-updates.v1" =>'));
const allowed=[...branch.match(/item\["status"\][\s\S]*?Some\(([^)]*)\)/)[1].matchAll(/"([^"]+)"/g)].map(match=>match[1]);
const result=await build({stdin:{contents:"export * from './src/lib/transferActivity';export * from './src/lib/workspaceStorage';",resolveDir:process.cwd()},write:false,bundle:true,platform:'node',format:'esm',plugins:[{name:'native-contract-from-source',setup(b){b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'audit'}));b.onLoad({filter:/.*/,namespace:'audit'},()=>({loader:'js',contents:'export const invoke=(name,args)=>globalThis.auditInvoke(name,args);'}));}}]});
const saved=[];globalThis.window={__TAURI_INTERNALS__:{}};globalThis.localStorage={getItem:()=>null};
globalThis.auditInvoke=async(name,args)=>{if(name==='workspace_bootstrap')return {};if(name==='workspace_save'){if(args.key==='cosmocode.transfer-history.v1'&&(!args.value.every(row=>allowed.includes(row.status))||args.value.filter(row=>!['running','paused'].includes(row.status)).length>200))throw Error('Invalid stored preference: '+args.key);saved.push(args);return;}throw Error('Unexpected '+name);};
const api=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
await api.initializeWorkspace();const id=api.beginTransfer('model','test:model','Test','download');await api.flushPreferences();api.finishTransfer(id,'paused');await new Promise(resolve=>setTimeout(resolve,0));let failure='';try{await api.flushPreferences();}catch(error){failure=String(error);}
const report={scope:'real frontend persistence, native status contract extracted from current Rust source',allowedStatuses:allowed,pausedAccepted:allowed.includes('paused'),workspaceError:api.workspaceError(),flushFailure:failure};
assert.equal(report.pausedAccepted,true);assert.equal(report.workspaceError,'');assert.equal(report.flushFailure,'');console.log('PASS real frontend pause persistence matches the native allowed-status contract and does not block flush');
