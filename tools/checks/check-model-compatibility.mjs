import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {parseHTML} from 'linkedom';

const dir=await mkdtemp(path.resolve('output/model-compatibility-'));
try {
  const bundle=path.join(dir,'history.mjs');
  await build({entryPoints:['src/components/models/ModelCompatibilityHistory.tsx'],outfile:bundle,bundle:true,jsx:'automatic',platform:'node',format:'esm',packages:'external',plugins:[{name:'fixture',setup(b){
    b.onResolve({filter:/^react(?:\/.*)?$/},a=>({path:a.path,external:true}));
    b.onResolve({filter:/^@tauri-apps\//},()=>({path:'native',namespace:'fixture'}));
    b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'fixture'}));
    b.onResolve({filter:/AnimatedDisclosure$/},()=>({path:'disclosure',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},a=>({loader:'js',contents:a.path==='native'?'export const invoke=(...args)=>globalThis.compatInvoke(...args);export const listen=(...args)=>globalThis.compatListen(...args);':a.path==='labels'?'export const t=x=>x;':'import React from "react";export function AnimatedDisclosure({title,children}){return React.createElement("section",null,title,children)};'}));
  }}]});
  const {window}=parseHTML('<html><body><div id="root"></div></body></html>');
  globalThis.window=window;globalThis.document=window.document;globalThis.IS_REACT_ACT_ENVIRONMENT=true;
  let event,finishOld;const pending=new Promise(resolve=>finishOld=resolve);
  const sample={identity:'weights:runtime',current:true,operation:'text',status:'observed',detail:'completed_response',checkedAt:1700000000,context:8192,samples:1};
  globalThis.compatListen=async(_,fn)=>{event=fn;return()=>{};};
  globalThis.compatInvoke=async(_,args)=>args.model==='old'?pending:[sample,{...sample,identity:'older:runtime',current:false,operation:'tools',status:'blocked'}];
  const {ModelCompatibilityHistory}=await import(pathToFileURL(bundle).href);
  const root=createRoot(document.getElementById('root'));
  await act(async()=>root.render(React.createElement(ModelCompatibilityHistory,{model:'old'})));
  await act(async()=>root.render(React.createElement(ModelCompatibilityHistory,{model:'new'})));
  await act(async()=>finishOld([{...sample,status:'failed'}]));
  assert(document.body.textContent.includes('Наблюдалось в запросе'));
  assert(document.body.textContent.includes('Предыдущие веса или движок'));
  assert(!document.body.textContent.includes('Ошибка разбора ответа'));
  globalThis.compatInvoke=async()=>[];await act(async()=>event());
  assert(document.body.textContent.includes('Для этой модели ещё нет записей.'));
  globalThis.compatInvoke=async()=>{throw Error('unavailable');};await act(async()=>event());
  assert(document.body.textContent.includes('Не удалось прочитать историю совместимости.'));
  await act(async()=>root.unmount());
  console.log('PASS current/history observations, model switching, stale response isolation, empty history and read errors');
} finally {await rm(dir,{recursive:true,force:true});}
