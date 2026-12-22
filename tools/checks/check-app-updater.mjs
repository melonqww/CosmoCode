import assert from 'node:assert/strict';
import vm from 'node:vm';
import path from 'node:path';
import {build} from 'esbuild';
import {renderToStaticMarkup} from 'react-dom/server';
import React from 'react';
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {parseHTML} from 'linkedom';

let handler;
const bundle = await build({stdin:{contents:"export * from './src/lib/appUpdater'; export {AppUpdatePill} from './src/components/AppUpdatePill';",resolveDir:process.cwd()},bundle:true,write:false,platform:'node',format:'cjs',packages:'external',plugins:[{name:'isolated-updater',setup(b){
  b.onResolve({filter:/^@tauri-apps\//},()=>({path:'native',namespace:'fixture'}));
  b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'fixture'}));
  b.onResolve({filter:/^react-i18next$/},()=>({path:'translation',namespace:'fixture'}));
  b.onResolve({filter:/\.css$/},()=>({path:'style',namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},({path:p})=>({contents:p==='native'?'export const invoke=(...args)=>globalThis.invokeUpdater(...args);export const listen=async()=>()=>{};':p==='labels'?'export const t=x=>x;':p==='translation'?'export const useTranslation=()=>({});':'',loader:'js'}));
}}]});
const {createRequire}=await import('node:module');
const module={exports:{}};
vm.runInNewContext(bundle.outputFiles[0].text,{module,exports:module.exports,require:createRequire(path.resolve('package.json')),window:{__TAURI_INTERNALS__:{},setTimeout:()=>0,setInterval:()=>0},globalThis:{invokeUpdater:(...args)=>handler(...args)},console,React,setTimeout,clearTimeout});
const api=module.exports;
const view=()=>renderToStaticMarkup(React.createElement(api.AppUpdatePill));
const available={available:true,currentVersion:'0.3.0',latestVersion:'0.4.1-beta',assetUrl:'https://github.com/melonqww/CosmoCode/releases/download/v0.4.1-beta/CosmoCode_0.4.1_x64-setup.exe',assetSize:100,expectedSha256:'a'.repeat(64)};
handler=async()=>{throw Error('GitHub HTTP 403 rate limit; diagnostic detail');};
await api.checkAppUpdate();
assert.equal(api.getAppUpdateState().status,'error');
assert(view().includes('Ошибка обновления'));assert(view().includes('GitHub временно ограничил'));
assert(!view().includes('diagnostic detail'));
console.log('PASS failed GitHub checks show a plain-language error in the update button instead of disappearing');

let resolve, calls=0;
handler=()=>{calls++;return new Promise(r=>{resolve=r;});};
const checks=[api.checkAppUpdate(),api.checkAppUpdate()];
assert.equal(calls,1);resolve(available);await Promise.all(checks);
assert.equal(api.getAppUpdateState().status,'available');assert.equal(api.getAppUpdateState().error,'');
console.log('PASS retry discovers beta update and overlapping checks issue only one native request');

handler=async()=>{throw Error('connection reset');};await api.startAppUpdateDownload();
assert.equal(api.getAppUpdateState().errorStage,'download');assert(view().includes('Не удалось скачать обновление'));
handler=async()=>({status:'ready',path:'isolated/setup.exe'});await api.startAppUpdateDownload();
assert.equal(api.getAppUpdateState().status,'ready');assert.equal(api.getAppUpdateState().downloadedPath,'isolated/setup.exe');
handler=async()=>{throw Error('process unavailable');};await api.installAppUpdate();
assert.equal(api.getAppUpdateState().errorStage,'install');assert(view().includes('Не удалось запустить установку'));
console.log('PASS download/install failures explain the failed step; successful download works even without a progress event');

handler=async()=>({available:false,currentVersion:'0.4.1',latestVersion:'0.4.1'});await api.checkAppUpdate();
assert.equal(api.getAppUpdateState().status,'idle');assert.equal(view(),'');
console.log('PASS successful up-to-date check clears stale errors and hides the update button');

// Mount the real component and click the real error button; no installer is run.
const {window}=parseHTML('<html><body><div id="updater"></div></body></html>');
Object.assign(globalThis,{window,document:window.document,HTMLElement:window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
handler=async()=>{throw Error('offline');};await api.checkAppUpdate();
const root=createRoot(document.getElementById('updater'));
await act(async()=>root.render(React.createElement(api.AppUpdatePill)));
let button=document.querySelector('button');assert.equal(button.textContent,'Ошибка обновления');assert(button.getAttribute('data-tooltip').includes('Проверьте интернет'));
handler=async()=>available;
await act(async()=>button.dispatchEvent(new window.Event('click',{bubbles:true})));
assert.equal(api.getAppUpdateState().status,'available');
button=document.querySelector('button');assert(button.className.includes('available'));
handler=async()=>{throw Error('connection reset');};
await act(async()=>button.dispatchEvent(new window.Event('click',{bubbles:true})));
button=document.querySelector('button');assert.equal(button.textContent,'Ошибка обновления');assert(button.getAttribute('data-tooltip').includes('Не удалось скачать'));
handler=async()=>({status:'ready',path:'isolated/setup.exe'});
await act(async()=>button.dispatchEvent(new window.Event('click',{bubbles:true})));
button=document.querySelector('button');assert.equal(button.textContent,'Установить');
handler=async()=>{throw Error('installer unavailable');};
await act(async()=>button.dispatchEvent(new window.Event('click',{bubbles:true})));
button=document.querySelector('button');assert.equal(button.textContent,'Ошибка обновления');assert(button.getAttribute('data-tooltip').includes('Не удалось запустить установку'));
handler=async()=>({});
await act(async()=>button.dispatchEvent(new window.Event('click',{bubbles:true})));
assert.equal(api.getAppUpdateState().status,'installing');
await act(async()=>root.unmount());
console.log('PASS real titlebar component clicks retry check/download/install and show the matching plain-language tooltip');
