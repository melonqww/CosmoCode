// Actual settings, project editor and Obsidian workspace React components with an isolated native fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
const out=path.resolve('Architecture/validation/agent-access-browser');fs.mkdirSync(out,{recursive:true});
const entry=String.raw`
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {AgentAccessDialog} from './src/components/modals/AgentAccessSettings';
import {HeaderUtilityIcons} from './src/components/ui/HeaderUtilityIcons';
import {ImageSpeedValue} from './src/components/models/ImageSpeedValue';
import {HfModelCard} from './src/components/models/HfModelCard';
import './src/components/models/ModelCatalog.css';
import {TestEnvironmentBadge} from './src/components/app/TestEnvironmentBadge';
import {AgentBrowserBadge} from './src/components/app/AgentBrowserBadge';
import {ProjectEditorModal} from './src/components/modals/WorkspaceModals';
import {ObsidianWorkspace} from './src/components/ObsidianWorkspace';
import {t,setLanguage} from './src/i18n';import {initializeWorkspace} from './src/lib/workspaceStorage';import './src/index.css';import './src/App.css';
const checks=[];const check=(ok,label)=>{if(!ok)throw Error(label);checks.push(label);};
const pause=(n=30)=>new Promise(r=>setTimeout(r,n));async function wait(fn){for(let i=0;i<150;i++){const value=fn();if(value)return value;await pause();}throw Error('Timed out: '+document.body.innerText.slice(0,1200));}
async function capture(name){globalThis.fixtureCaptureDone=false;globalThis.fixtureCapture=name;await wait(()=>globalThis.fixtureCaptureDone);}
const errors=[];window.addEventListener('error',event=>errors.push(event.error?.stack||String(event.error||event.message)));window.addEventListener('unhandledrejection',event=>errors.push(event.reason?.stack||String(event.reason)));
const container=document.getElementById('fixture'),root=createRoot(container);const noop=()=>{};
function Project(){const[editor,setEditor]=useState({id:'project',name:'Example project',emoji:'🚀',folders:['D:/fixture-project'],agentExcludedPaths:['D:/fixture-project/private']});globalThis.fixtureEditor=editor;return <ProjectEditorModal editor={editor} projects={[]} onChange={setEditor} onEmojiChange={noop} onAddFolder={noop} onAddExclusion={directory=>setEditor(prev=>({...prev,agentExcludedPaths:[...(prev.agentExcludedPaths??[]),directory?'D:/fixture-project/folder':'D:/fixture-project/secret.txt']}))} onDeleteProject={noop} onClose={noop} onSave={noop}/>;}
function Chat(){const[value,setValue]=useState({obsidian:true});globalThis.chatAccess=value;const[open,setOpen]=useState(true);return open?<AgentAccessDialog value={value} parent={{obsidian:false}} onChange={setValue} onClose={()=>setOpen(false)}/>:<button id="access-reopen" onClick={()=>setOpen(true)}>Open</button>;}
function Vault(){const[exclusions,setExclusions]=useState(['D:/fixture-vault/private.md']);globalThis.vaultExclusions=exclusions;return <div style={{display:'flex',height:'100vh',width:'100vw'}}><ObsidianWorkspace vaultPath="D:/fixture-vault" onVaultChange={noop} localModels={[]} materialChats={exclusions.length?[]:[{id:'ordinary',title:'Ordinary chat',allowAttachments:true,allowMaterials:true,autoEligible:true},{id:'project',title:'Project chat',allowAttachments:false,allowMaterials:true}]} agentExclusions={exclusions} onAgentExclusionsChange={setExclusions}/></div>;}
async function run(){
 const params=new URLSearchParams(location.search);document.documentElement.dataset.theme=params.get('theme')||'dark';await initializeWorkspace();await setLanguage(params.get('lang')||'en');
 root.render(<Project/>);await wait(()=>document.querySelectorAll('[role="switch"]').length===3);
 const switches=()=>[...document.querySelectorAll('[role="switch"]')];
 check(switches().every(b=>b.getAttribute('aria-checked')==='true'),'project defaults enabled');
 switches()[1].click();await wait(()=>globalThis.fixtureEditor.agentAccess?.attachments===false);
 check(switches()[0].getAttribute('aria-checked')==='true'&&switches()[2].getAttribute('aria-checked')==='true','independent project toggles');
 const excludeFiles=[...document.querySelectorAll('button')].find(b=>b.textContent===t('Exclude files'));excludeFiles.click();
 await wait(()=>globalThis.fixtureEditor.agentExcludedPaths.length===2);
 check(!!document.querySelector('.agent-access-exclusions'),'actual project exclusions section');
 const modal=document.querySelector('.project-edit-modal').getBoundingClientRect();check(modal.height<=innerHeight&&modal.width<=innerWidth,'project dialog fits viewport');
 await capture('project');
 document.querySelector('button[aria-label="'+t('Remove exclusion')+'"]').click();await wait(()=>globalThis.fixtureEditor.agentExcludedPaths.length===1);
 root.render(<Chat/>);await wait(()=>document.querySelector('.agent-access-dialog'));
 check(switches()[0].disabled&&switches()[0].getAttribute('aria-checked')==='false','project denial cannot be overridden in chat');
 switches()[2].click();await wait(()=>globalThis.chatAccess.materials===false);check(switches()[1].getAttribute('aria-checked')==='true','chat categories independent');
 const done=document.querySelector('.agent-access-dialog .create-button');check(done&&getComputedStyle(done).backgroundColor===getComputedStyle(document.querySelector('.agent-access-dialog')).color,'styled primary Done');check(document.activeElement===done,'focus placed in access dialog');
 await capture('chat');
 done.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await wait(()=>document.querySelector('#access-reopen'));check(!document.querySelector('.agent-access-dialog'),'Escape dismisses dialog');
 root.render(<div className="main-header"><div className="header-sidebar-controls"><button className="collapse-button main-collapse-button">Sidebar</button><HeaderUtilityIcons scope="fixture" githubAvailable tokensAvailable linksAvailable plans={[{id:"plan",title:"Completed",requestId:"r",createdAt:1,updatedAt:2,completedAt:2,completionReason:"completed",steps:[{id:"step",text:"Check",status:"completed"}]}]} onGithub={noop} onTokens={noop} onLinks={noop} agentAccessAvailable onAgentAccess={noop}/></div></div>);await wait(()=>document.querySelectorAll('.header-utility-icons button').length===5);
 const controls=[...document.querySelectorAll('.header-utility-icons button')];check(controls[4].getAttribute('aria-label')===t('Agent data access'),'shield last in existing vertical group');check(controls.every((button,i)=>i===0||button.getBoundingClientRect().top>=controls[i-1].getBoundingClientRect().bottom),'all utility icons non-overlapping');
 check(controls[0].getBoundingClientRect().top>=document.querySelector('.main-collapse-button').getBoundingClientRect().bottom,'utility group below sidebar icon');await capture('header');
 root.render(<div><ImageSpeedValue sample={{model:'test',digest:'x',width:512,height:512,steps:4,count:2,generationMs:12300,updatedAt:1}}/><ImageSpeedValue sample={null}/></div>);await wait(()=>document.querySelectorAll('.catalog-tag-speed').length===2);check(document.body.innerText.includes('512×512')&&document.body.innerText.includes(t('Image time not measured')),'timing shows measured profile and no invented estimate');
 const entry={id:'leejet/Z-Image-Turbo-GGUF',name:'Z-Image Turbo',family:'Z-Image',billions:6,task:'text-to-image',downloads:0,gated:false,imageCompanionBytes:2832585508,format:'GGUF',variants:[{quant:'Q4_K',files:['z_image_turbo-Q4_K.gguf'],bytes:3864250304,complete:true}]};const setup={models:[],downloads:[],busyModels:[],connected:false,start:tag=>{globalThis.imageCatalogDownload=tag;},refresh:noop};
 root.render(<HfModelCard entry={entry} setup={setup} quants={[]} diskLimit="all" speedData={null} onDelete={noop}/>);await wait(()=>document.querySelector('.catalog-primary'));check(document.querySelector('.catalog-model-card').innerText.includes(t('Image time not measured'))&&document.querySelector('.catalog-model-card').innerText.includes(t('Генерация картинок'))&&document.querySelector('.catalog-model-card').innerText.includes(t('Model file size')),'image catalog card uses latency, image tag and format-neutral size');check(document.querySelector('.catalog-model-card').innerText.includes(t('Additional files: {{size}} GiB',{size:(entry.imageCompanionBytes/1024**3).toLocaleString(params.get('lang')||'en',{maximumFractionDigits:1})}))||document.querySelector('[data-tooltip="'+t('Required compatible VAE and text encoder; download after primary model')+'"]'),'pinned companion size is visible');document.querySelector('.catalog-primary').click();check(globalThis.imageCatalogDownload==='hf.co/leejet/Z-Image-Turbo-GGUF:Q4_K','exact primary tag sent for selected quant even without text runtime');await capture('image-catalog');
 root.render(<Vault/>);const note=await wait(()=>[...document.querySelectorAll('.obsidian-tree-row')].find(row=>row.innerText.includes('private')));
 check(note.querySelector('.obsidian-agent-denied')!==null,'excluded note marker visible in manual tree');
 note.click();await wait(()=>[...document.querySelectorAll('textarea')].some(el=>el.value.includes('Fixture manual note')));
 check(true,'excluded note remains manually readable');
 const chatToggle=document.querySelector('.obsidian-chat-toggle');chatToggle.focus();chatToggle.click();
 await wait(()=>chatToggle.getAttribute('aria-pressed')==='false');
 check(!document.querySelector('#obsidian-mini-chat')||document.querySelector('#obsidian-mini-chat').hidden||getComputedStyle(document.querySelector('#obsidian-mini-chat')).visibility==='hidden','manual mode hides chat');
 check([...document.querySelectorAll('textarea')].some(el=>el.value.includes('Fixture manual note')&&el.getBoundingClientRect().width>0),'manual editor remains active with chat hidden');
 chatToggle.click();await wait(()=>chatToggle.getAttribute('aria-pressed')==='true');check(true,'chat can be reopened');
 await capture('vault');
 document.querySelector('.obsidian-agent-exclusions summary').click();document.querySelector('.obsidian-agent-exclusions button').click();await wait(()=>globalThis.vaultExclusions.length===0);
 check(!document.querySelector('.obsidian-agent-denied'),'remove exclusion updates manual tree');
 check(!document.querySelector('.obsidian-material-source'),'vault source dropdown removed; automatic Storage scope');

 note.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:70,clientY:130}));const exclude=await wait(()=>[...document.querySelectorAll('.obsidian-context-menu button')].find(b=>b.textContent===t('Exclude from agent')));exclude.click();await wait(()=>globalThis.vaultExclusions.length===1);
 check(!!document.querySelector('.obsidian-agent-denied'),'context menu restores exclusion');check(!document.querySelector('.obsidian-material-source'),'revocation has no visible source selector');
 // Same actual header badge, only native storage backend is the isolated fixture.
 globalThis.testEnvState={exists:false};globalThis.testEnvCalls=[];
 root.render(<div style={{position:'absolute',right:20,top:20}}><TestEnvironmentBadge chatId="fixture-chat" projectId="fixture-project"/></div>);
 await wait(()=>globalThis.testEnvCalls.some(x=>x.name==='test_environment_status'));
 check(!document.querySelector('.test-environment-trigger'),'no badge before any environment is created');
 check(!globalThis.testEnvCalls.some(x=>x.name==='test_environment_create'),'initial status does not create');
 globalThis.testEnvState={exists:true,environmentId:'env-native-1',capacityBytes:104857600,usedBytes:10485760};
 window.dispatchEvent(new Event('cosmocode-test-environment-changed'));
 const badge=await wait(()=>document.querySelector('.test-environment-trigger'));badge.click();
 const panel=await wait(()=>document.querySelector('.test-environment-panel'));
 check(panel.innerText.includes(t('Test environment'))&&panel.innerText.includes('10')&&panel.innerText.includes('100'),'native quota displayed in selected locale');
 check(panel.getBoundingClientRect().width<=innerWidth&&panel.innerText.includes(t('Available installed programs run in an isolated Windows process. Public HTTPS text requires approval. No shell, child processes or direct network.')),'isolation and network limitations visible and panel fits');
 await capture('test-environment');
 const open=[...panel.querySelectorAll('button')].find(b=>b.textContent===t('Open folder'));open.click();await wait(()=>globalThis.testEnvCalls.some(x=>x.name==='test_environment_open'));check(true,'manual folder open requests native scoped action');
 const del=await wait(()=>[...panel.querySelectorAll('button')].find(b=>b.textContent===t('Delete Test environment')&&!b.disabled));del.click();await wait(()=>panel.querySelector('.test-environment-confirm'));
 check(!globalThis.testEnvCalls.some(x=>x.name==='test_environment_delete'),'delete confirmation precedes mutation');
 const cancel=[...panel.querySelectorAll('button')].find(b=>b.textContent===t('Cancel'));cancel.click();await wait(()=>!panel.querySelector('.test-environment-confirm'));
 check(!!document.querySelector('.test-environment-trigger'),'cancel preserves test environment');
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await wait(()=>!document.querySelector('.test-environment-panel'));
 check(true,'keyboard closes workspace popover');
 badge.click();await wait(()=>document.querySelector('.test-environment-panel'));
 const del2=[...document.querySelectorAll('.test-environment-panel button')].find(b=>b.textContent===t('Delete Test environment'));del2.click();
 const yes=await wait(()=>document.querySelector('.test-environment-confirm .test-environment-danger'));yes.click();await wait(()=>!document.querySelector('.test-environment-trigger'));
 check(globalThis.testEnvCalls.find(x=>x.name==='test_environment_delete').args.environmentId==='env-native-1','delete uses exact native generation ID');
 globalThis.testEnvState={exists:true,environmentId:'env-native-2',capacityBytes:1048576,usedBytes:0};window.dispatchEvent(new Event('cosmocode-test-environment-changed'));await wait(()=>document.querySelector('.test-environment-trigger'));
 globalThis.testEnvState={exists:false};window.dispatchEvent(new Event('focus'));await wait(()=>!document.querySelector('.test-environment-trigger'));
 check(true,'external deletion hides stale badge');
 check(!globalThis.testEnvCalls.some(x=>x.name==='test_environment_create'),'UI never silently creates workspace');
 globalThis.agentBrowserState={exists:false};globalThis.agentBrowserCalls=[];
 root.render(<div style={{position:'absolute',right:20,top:20}}><AgentBrowserBadge chatId="fixture-chat" projectId="fixture-project"/></div>);
 await wait(()=>globalThis.agentBrowserCalls.some(x=>x.name==='agent_browser_status'));check(!document.querySelector('.agent-browser-trigger'),'no agent browser badge before session');
 globalThis.agentBrowserState={exists:true,browserId:'browser-native-1',url:'https://example.com/',loading:true};window.dispatchEvent(new Event('cosmocode-agent-browser-changed'));
 const browserBadge=await wait(()=>document.querySelector('.agent-browser-trigger'));browserBadge.click();const browserPanel=await wait(()=>document.querySelector('.agent-browser-panel'));
 check(browserPanel.innerText.includes(t('Loading page'))&&browserPanel.innerText.includes('https://example.com/'),'loading browser shows exact URL');check([...browserPanel.querySelectorAll('button')].some(b=>b.textContent===t('Stop navigation')),'user stop navigation available');
 globalThis.agentBrowserState={exists:true,browserId:'browser-native-1',url:'https://example.com/',title:'Example Domain',loading:false,browserKind:'edge'};window.dispatchEvent(new Event('cosmocode-agent-browser-changed'));await wait(()=>browserPanel.innerText.includes('Example Domain'));check(browserPanel.innerText.includes(t('Browser engine'))&&browserPanel.innerText.includes('Microsoft Edge'),'localized verified browser engine');globalThis.agentBrowserState={...globalThis.agentBrowserState,browserKind:'brave'};window.dispatchEvent(new Event('cosmocode-agent-browser-changed'));await wait(()=>browserPanel.innerText.includes('Brave'));check(browserPanel.innerText.includes(t('Browser engine'))&&browserPanel.innerText.includes('Brave'),'localized conditional Brave engine');
 check(browserPanel.innerText.includes(t('Read-only page snapshot in an isolated browser profile. Website scripts, user sessions and direct network access are disabled.'))&&browserPanel.getBoundingClientRect().width<=innerWidth,'browser mode limits and current page visible in locale');
 await capture('agent-browser');document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await wait(()=>!document.querySelector('.agent-browser-panel'));check(true,'browser popover closes with Escape');
 browserBadge.click();const closeButton=await wait(()=>[...document.querySelectorAll('.agent-browser-panel button')].find(b=>b.textContent===t('Close browser session')));closeButton.click();await wait(()=>!document.querySelector('.agent-browser-trigger'));check(globalThis.agentBrowserCalls.find(x=>x.name==='agent_browser_close').args.browserId==='browser-native-1','browser close uses exact current session ID');
 check(errors.length===0,'no browser runtime errors');
 return {ok:true,checks,errors};
}
run().then(report=>document.getElementById('result').textContent=btoa(unescape(encodeURIComponent(JSON.stringify(report)))),error=>document.getElementById('result').textContent=btoa(unescape(encodeURIComponent(JSON.stringify({ok:false,error:String(error),stack:error.stack,checks,errors})))));
`;
const native=`export class Channel{onmessage=()=>{}};export async function invoke(name,args){if(name.startsWith('agent_browser_')){globalThis.agentBrowserCalls.push({name,args});if(name==='agent_browser_status')return globalThis.agentBrowserState;if(name==='agent_browser_close'){globalThis.agentBrowserState={exists:false};return {reset:true};}}if(name.startsWith('test_environment_')){globalThis.testEnvCalls.push({name,args});if(name==='test_environment_status')return globalThis.testEnvState;if(name==='test_environment_delete'){globalThis.testEnvState={exists:false};return {exists:false};}return {};}if(name==='obsidian_storage_revision')return 'fixture-storage-revision';if(name==='obsidian_list_vault')return {vaultName:'Fixture vault',entries:[{name:'private.md',relativePath:'private.md',isDirectory:false,modified:1},{name:'visible.md',relativePath:'visible.md',isDirectory:false,modified:2}]};if(name==='obsidian_read_note')return 'Fixture manual note';if(name==='obsidian_search_vault')return [];if(name==='local_models')return {models:[]};if(name==='computer_hardware')return {cpuName:'Fixture CPU',cores:8,ramGB:16,availableRAMGB:12,capturedAt:Date.now(),gpus:[]};if(name==='computer_resources')return {ramGB:16,availableRAMGB:12,capturedAt:Date.now()};if(name==='load_workspace_values')return {};if(name==='read_preference')return null;return {};}`;
await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'iife',platform:'browser',outfile:path.join(out,'preview.js'),loader:{'.svg':'dataurl','.png':'dataurl','.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl'},plugins:[{name:'isolated-native-boundary',setup(b){
 b.onResolve({filter:/^@tauri-apps\//},args=>({path:args.path,namespace:'native-fixture'}));
 b.onLoad({filter:/.*/,namespace:'native-fixture'},({path:p})=>({loader:'js',contents:p.endsWith('/core')?native:p.endsWith('/event')?'export const listen=async()=>()=>{};':p.includes('notification')?'export const isPermissionGranted=async()=>true;export const requestPermission=async()=>"granted";':p.includes('dialog')?'export const open=async()=>null;export const save=async()=>null;':p.includes('opener')?'export const openUrl=async()=>{};':`const window=new Proxy({},{get:(_,key)=>async()=>key==='isMaximized'?false:()=>{}});export const getCurrentWindow=()=>window;export const getCurrentWebviewWindow=()=>window;`}));
}}]});
fs.writeFileSync(path.join(out,'index.html'),`<meta charset="utf-8"><link rel="stylesheet" href="preview.css"><style>#result{display:none}</style><div id="fixture"></div><pre id="result"></pre><script>window.__TAURI_INTERNALS__={};window.confirm=()=>true;</script><script src="preview.js"></script>`);
const chrome=process.env.CHROME_PATH||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';assert(fs.existsSync(chrome),'Real Chrome required; set CHROME_PATH');

const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function connect(url){
 const ws=new WebSocket(url);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});let id=0;const pending=new Map();
 ws.addEventListener('message',e=>{const msg=JSON.parse(String(e.data));if(msg.id&&pending.has(msg.id)){const p=pending.get(msg.id);pending.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(Error(JSON.stringify(msg.error))):p.resolve(msg.result);}});
 ws.addEventListener('close',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Chrome closed'));}pending.clear();});
 return {send(method,params={}){return new Promise((resolve,reject)=>{const n=++id;const timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout: '+method));},10000);pending.set(n,{resolve,reject,timer});ws.send(JSON.stringify({id:n,method,params}));});},close(){ws.close();}};
}
for(const [name,theme,lang,size] of [['dark','dark','en','850,659'],['light','light','ru','850,659'],['small','light','en','520,800']]){
 const url=pathToFileURL(path.join(out,'index.html')).href+`?theme=${theme}&lang=${lang}`,profile=path.join(out,`browser-${name}-${process.pid}`);fs.mkdirSync(profile,{recursive:true});
 const child=spawn(chrome,['--headless','--allow-file-access-from-files','--disable-gpu','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{windowsHide:true,stdio:'ignore'});let browser,tab;
 try {
  const portFile=path.join(profile,'DevToolsActivePort');for(let n=0;n<200&&!fs.existsSync(portFile);n++)await sleep(50);assert(fs.existsSync(portFile),'Chrome debugging endpoint did not start');const [port,browserPath]=fs.readFileSync(portFile,'utf8').trim().split(/\r?\n/);browser=await connect(`ws://127.0.0.1:${port}${browserPath}`);
  const target=await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'})).json();tab=await connect(target.webSocketDebuggerUrl);const [width,height]=size.split(',').map(Number);await tab.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await tab.send('Page.navigate',{url});
  let encoded;for(let n=0;n<300;n++){const value=await tab.send('Runtime.evaluate',{expression:"document.getElementById('result')?.textContent",returnByValue:true});encoded=value.result?.value;if(encoded)break;const capture=(await tab.send('Runtime.evaluate',{expression:'globalThis.fixtureCapture',returnByValue:true})).result?.value;if(capture){await tab.send('Runtime.evaluate',{expression:'globalThis.fixtureCapture=null'});const shot=await tab.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(out,name+'-'+capture+'.png'),Buffer.from(shot.data,'base64'));await tab.send('Runtime.evaluate',{expression:'globalThis.fixtureCaptureDone=true'});}const pointer=(await tab.send('Runtime.evaluate',{expression:'globalThis.fixturePointer',returnByValue:true})).result?.value;if(pointer){await tab.send('Runtime.evaluate',{expression:'globalThis.fixturePointer=null'});await tab.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,x:pointer.x,y:pointer.y});await tab.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:pointer.x,y:pointer.y});await tab.send('Runtime.evaluate',{expression:'globalThis.fixturePointerDone=true'});}await sleep(50);}
  assert(encoded,'No fixture result within 15s');const report=JSON.parse(Buffer.from(encoded,'base64').toString('utf8'));assert(report.ok,JSON.stringify(report,null,2));
  const shot=await tab.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(shot.data,'base64'));fs.writeFileSync(path.join(out,name+'-results.json'),JSON.stringify(report,null,2));console.log(`PASS ${name}: ${report.checks.length} real rendered React access checks; screenshot ${path.join(out,name+'.png')}`);
 }finally{tab?.close();if(browser){await browser.send('Browser.close').catch(()=>{});browser.close();}else child.kill();}
}
