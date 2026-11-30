// Isolated UI fixture: simulated hardware, model downloads and IPC. No user data.
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
const out = path.resolve('output/model-settings-preview');
await mkdir(out, { recursive: true });
// Optional real metadata captured by the Rust live API check; browser IPC stays simulated.
const hfPage=await readFile('output/hf-live/page.json','utf8').then(JSON.parse).catch(()=>({items:[],nextCursor:null,scanned:0,stale:false}));
const hfFiles=await readFile('output/hf-live/files.json','utf8').then(JSON.parse).catch(()=>null);
const hfNext=await readFile('output/hf-live/next.json','utf8').then(JSON.parse).catch(()=>({items:[]}));
hfPage.items.push(...hfNext.items.filter(model=>!hfPage.items.some(first=>first.id===model.id)));
for(const file of ['popular.json','deepseek.json','media.json','languages.json']){
  const data=await readFile('output/hf-live/'+file,'utf8').then(JSON.parse).catch(()=>({items:[]}));
  const rows=Array.isArray(data)?data:data.items;
  hfPage.items.push(...rows.filter(model=>!hfPage.items.some(first=>first.id===model.id)));
}
await build({
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {beginTransfer,updateTransfer,finishTransfer} from './src/lib/transferActivity';import {useModelSetup} from './src/lib/modelSetup';import {useHardwareAdvisor} from './src/lib/hardwareAdvisor';import {ModelSetup} from './src/components/models/ModelSetup';import {SettingsPage} from './src/App';import {SettingsSidebar} from './src/components/SettingsSidebar';import {setLanguage} from './src/i18n';
    import {useVoiceInput} from './src/lib/voiceInput';import {VoiceInput} from './src/components/VoiceInput';import './src/index.css';import './src/App.css';
    void setLanguage('ru');
    function Fixture(){
      const ids=React.useRef(new Map());
      const [initialSpeech,setInitialSpeech]=React.useState(false);const [category,setCategory]=React.useState('appearance');const [settingsOpen,setSettingsOpen]=React.useState(true);const [home,setHome]=React.useState(false);const [draft,setDraft]=React.useState('Сохранённый черновик');
      const [settings,setSettings]=React.useState({theme:'dark',notifications:false,prompt:'',model:'Qwen3.5 4B',localModel:'qwen3.5:4b',effort:'Среднее',effortPosition:50,mode:'confirm',defaultContext:32000,reserveRAMGB:7});
      const [models,setModels]=React.useState([{name:'qwen3.5:4b',size:3300000000,details:{parameter_size:'4B',quantization_level:'Q4_K_M'}},{name:'qwen3.5:9b',size:6600000000,details:{parameter_size:'9B',quantization_level:'Q4_K_M'}},{name:'llama3.2:3b',size:2000000000,details:{parameter_size:'3B',quantization_level:'Q4_K_M'}}]);
      const [downloads,setDownloads]=React.useState([]);const [connected,setConnected]=React.useState(true);const [busyModels,setBusyModels]=React.useState([]);const [last,setLast]=React.useState('');
      React.useEffect(()=>{document.documentElement.dataset.theme=settings.theme},[settings.theme]);
      const setup={models,downloads,connected,installed:true,launching:false,async launch(){setConnected(true);setLast('launch')},busyModels,deleting:null,loading:false,refreshing:false,starting:null,error:'',requestedModel:null,clearRequestedModel(){},async refresh(){setLast('refresh')},async start(model){const id=beginTransfer('model',model,model,'download');ids.current.set(model,id);updateTransfer(id,{phase:'downloading',downloadedBytes:268435456,totalBytes:1073741824});setDownloads([{model,state:'running',stage:'downloading',completed:268435456,total:1073741824}]);setLast('download:'+model);return true},async cancel(model){finishTransfer(ids.current.get(model),'cancelled');setDownloads(jobs=>jobs.map(job=>job.model===model?{...job,state:'cancelled'}:job));setLast('cancel:'+model)},async remove(model){setModels(items=>items.filter(item=>item.name!==model));setLast('delete:'+model);return null}};
      const voice=useVoiceInput(()=>{},()=>{},settingsOpen,'preview',()=>{setInitialSpeech(true);setCategory('tuning');setSettingsOpen(true)});const hardware={cpuName:'Intel Core i7 · preview',cores:16,ramGB:32,availableRAMGB:21.4,capturedAt:0,gpus:[{name:'NVIDIA GeForce RTX 4060 Ti',totalGB:8,freeGB:6.2,dedicated:true,source:'fixture'}]};
      const assessment={status:'unknown',label:'Оценка недоступна',reason:'',recommendedContext:32000,device:'CPU',warn:false};
      const advisor={hardware,model:null,loading:false,error:'',async refresh(){setLast('hardware-refresh')}};
      return <><div className="app-shell">{settingsOpen?<SettingsSidebar modelSetup={setup} category={category} onChange={category=>{setInitialSpeech(false);setCategory(category)}} onBack={()=>setSettingsOpen(false)} onHome={()=>{setSettingsOpen(false);setHome(true)}}/>:<aside className="sidebar"><div className="sidebar-topline"><button className="workspace-label" onClick={()=>setHome(true)}>CosmoCode</button></div><div className="sidebar-lists"><p>Проекты</p><p>Предыдущий чат</p><p>MCP и скиллы</p></div><button className="settings-button" onClick={()=>setSettingsOpen(true)}>Настройки</button></aside>}<main className="main-panel"><>{settingsOpen?<SettingsPage initialSpeech={initialSpeech} category={category} modelSetup={setup} advisor={advisor} assessment={assessment} hardwareWarningsEnabled={true} onToggleHardwareWarnings={()=>{}} settings={settings} patchSettings={patch=>{setSettings(s=>({...s,...patch,...(patch.modelContexts?{modelContexts:{...s.modelContexts,...patch.modelContexts}}:{})}));setLast('settings:'+JSON.stringify(patch))}} onBackup={async()=>''} archivedChats={[]} onRestore={()=>{}} onDeleteArchived={()=>{}}/>:<section style={{padding:40}}><h1>{home?'Главная':'Предыдущий чат'}</h1><VoiceInput voice={voice}/><textarea aria-label="Черновик чата" value={draft} onChange={event=>setDraft(event.target.value)}/></section>}</></main></div><div id="fixture-controls" style={{position:'fixed',bottom:0,left:0,zIndex:5000,background:'var(--side)',padding:4,fontSize:10}}><button onClick={()=>setConnected(v=>!v)}>Test connection</button><button onClick={()=>{for(const job of downloads){if(job.state==='running'){finishTransfer(ids.current.get(job.model),'completed');setModels(items=>items.some(item=>item.name===job.model)?items:[...items,{name:job.model,size:1073741824,details:{parameter_size:'14B',quantization_level:'Q4_K_M'}}]);}}setDownloads(items=>items.map(item=>({...item,state:'completed',completed:item.total})));}}>Test complete</button><button onClick={()=>setBusyModels(v=>v.length?[]:['qwen3.5:9b'])}>Test busy</button><button onClick={()=>setSettings(s=>({...s,theme:s.theme==='dark'?'light':'dark'}))}>Test theme</button><button onClick={()=>void setLanguage('en')}>Test English</button><output aria-label="Fixture actions">{last}</output></div></>;
    }
    function MonitorFixture(){const setup=useModelSetup(),advisor=useHardwareAdvisor('qwen3.5:4b',true);return <main style={{padding:40}}><ModelSetup setup={setup}/><p data-testid="model-count">{setup.models.length}</p><p data-testid="free-memory">{advisor.hardware?.availableRAMGB}</p><button onClick={()=>{globalThis.__monitor.connected=!globalThis.__monitor.connected}}>External runtime switch</button><button onClick={()=>{globalThis.__monitor.free=12.5}}>External memory change</button></main>}
    createRoot(document.getElementById('root')).render(new URLSearchParams(location.search).has('monitor')?<MonitorFixture/>:<Fixture/>);
  ` },
  outfile: path.join(out, 'preview.js'), bundle: true, format: 'esm',
  loader: { '.svg': 'dataurl', '.png': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl' },
  plugins: [{ name: 'isolated-ipc', setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\// }, args => ({ path: args.path, namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ loader: 'js', contents: `
      export class Channel {onmessage=()=>{}};
      globalThis.__monitor={connected:false,free:21.4,counts:{},pendingRuntime:0,maxRuntime:0};
      globalThis.__hfRequests??=[];globalThis.__hfFixture??=${JSON.stringify(hfPage)};globalThis.__hfFiles??=${JSON.stringify(hfFiles)};
      export async function invoke(name,args={}){const m=globalThis.__monitor;m.counts[name]=(m.counts[name]??0)+1;
      if(name==='catalog_refresh')return {checkedAt:Date.now(),errors:[],mcps:[{id:'context7',name:'Context7',version:'1.0',latestVersion:'2.0',kind:'npm'}],skills:[{id:'json-canvas',name:'JSON Canvas',revision:'next'}]};
      if(name==='mcp_install_package'){globalThis.__mcpUpdated=args.update;return {id:'context7',catalogId:'context7',version:'2.0',name:'Context7',description:''}}
      if(name==='skills_install'){globalThis.__skillUpdated=true;return {id:args.id,revision:'next',installedAt:Date.now()/1000}}
      if(name==='library_models')return globalThis.__library??[];
      if(name==='model_repository_files')return {repo:args.repo,revision:'a'.repeat(40),task:'text-to-image',files:[{path:'model_index.json',bytes:10,sha256:null},{path:'unet/model.safetensors',bytes:30,sha256:'b'.repeat(64)},{path:'README.md',bytes:5,sha256:null}]};
      if(name==='download_model_repository')return new Promise((resolve,reject)=>{globalThis.__libraryJob={...args,resolve:()=>{globalThis.__library??=[];globalThis.__library.push({id:args.id,repo:args.repo,revision:args.revision,task:'text-to-image',bytes:40,installedAt:Date.now(),files:args.paths.map(path=>({path,bytes:20,sha256:null}))});globalThis.__libraryJob=null;resolve()},reject:()=>{globalThis.__libraryJob=null;reject('download_cancelled')}}});
      if(name==='cancel_library_download'){globalThis.__libraryJob?.reject();return}
      if(name==='open_model_folder'){globalThis.__openedModelFolder=args;return}
      if(name==='hf_catalog'){

        const q=args.query;globalThis.__hfRequests.push(q);
        await new Promise(resolve=>setTimeout(resolve,q.search==='slow'?1400:60));
        if(globalThis.__hfMode==='offline')throw 'hf_network';if(globalThis.__hfMode==='limited')throw 'hf_rate_limit';
        let items=globalThis.__hfFixture.items.map(model=>globalThis.__hfFiles?.id===model.id?globalThis.__hfFiles:model).filter(model=>(!q.search||model.id.toLowerCase().includes(q.search.toLowerCase()))&&(!q.families.length||q.families.includes(model.family))&&(!q.quants.length||model.variants.some(v=>q.quants.includes(v.quant)))&&(!q.maxParameters||model.billions<=q.maxParameters)&&(!q.maxBytes||model.variants.some(v=>v.bytes&&v.bytes<=q.maxBytes))&&(!q.excludeRepos?.includes(model.id)));
        items=items.filter(model=>(q.task?model.task===q.task:['','text-generation','image-text-to-text'].includes(model.task))&&(!q.censorship||(model.censorship??'unknown')===q.censorship)&&(!q.language||(q.language==='unknown'?!model.languages?.length:model.languages?.includes(q.language))));
        const offset=Number(q.cursor||0);return {items:items.slice(offset,offset+q.limit),nextCursor:offset+q.limit<items.length?String(offset+q.limit):null,scanned:items.length,stale:globalThis.__hfMode==='stale'};
      }
      if(name==='hf_catalog_facets'){const rows=globalThis.__hfFixture.items.filter(model=>args.task?model.task===args.task:['','text-generation','image-text-to-text'].includes(model.task));return {families:[...new Set(rows.map(model=>model.family))],quants:[...new Set(rows.flatMap(model=>model.variants.map(v=>v.quant)))],at:Date.now()/1000}}
      if(name==='hf_model_files')return globalThis.__hfFiles?.id===args.id?globalThis.__hfFiles:globalThis.__hfFixture.items.find(model=>model.id===args.id);
      if(name==='compute_limits')return {threads:globalThis.__threads??12};if(name==='delete_speech_model'){globalThis.__speechReady=(globalThis.__speechReady??[]).filter(id=>id!==args.model);globalThis.__deletedSpeech=args.model;return}
      if(name==='speech_status'){const config=JSON.parse(localStorage.getItem('cosmocode.speech-settings.v1')||'null')||{model:'base'};const models=[{id:'tiny',name:'Whisper tiny',bytes:77691713},{id:'base',name:'Whisper base',bytes:147951465},{id:'small',name:'Whisper small',bytes:487601967}].map(model=>({...model,ready:!!globalThis.__speechReady?.includes(model.id)}));if(globalThis.__customSpeech)models.push(globalThis.__customSpeech);return {runtimeReady:true,modelReady:models.find(model=>model.id===config.model)?.ready,microphoneAllowed:false,selectedModel:config.model,models,busy:!!globalThis.__speechJob}}
      if(name==='install_speech_model'){globalThis.__speechInstalls??=[];globalThis.__speechInstalls.push(args);return new Promise((resolve,reject)=>{globalThis.__speechJob={...args,resolve:()=>{globalThis.__speechReady??=[];globalThis.__speechReady.push(args.model);globalThis.__speechJob=null;resolve()},reject:()=>{globalThis.__speechJob=null;reject('speech_cancelled')}}})}
      if(name==='cancel_speech'){globalThis.__speechJob?.reject();return}
      if(name==='local_runtime_status'){m.pendingRuntime++;m.maxRuntime=Math.max(m.maxRuntime,m.pendingRuntime);await new Promise(resolve=>setTimeout(resolve,60));m.pendingRuntime--;return {connected:m.connected,installed:true}}
      if(name==='launch_ollama'){if(!new URLSearchParams(location.search).has('slowlaunch'))m.connected=true;return}
      if(name==='local_models')return {models:[{name:'qwen3.5:4b',details:{parameter_size:'4B'}}]};
      if(name==='model_downloads'||name==='busy_models')return [];
      if(name==='computer_hardware')return globalThis.__hardware??{cpuName:'Preview CPU',cores:8,ramGB:32,availableRAMGB:21.4,capturedAt:0,gpus:[]};
      if(name==='computer_resources')return {ramGB:32,availableRAMGB:m.free,capturedAt:Date.now()};
      if(name==='model_hardware_info')return globalThis.__modelMeta?{...globalThis.__modelMeta,name:args.model}:{name:args.model,info:null,details:null,sizeBytes:null,residentVRAMBytes:null,residentSizeBytes:null};if(name==='mcp_list')return {version:1,connections:[{config:{id:'context7',catalogId:'context7',version:globalThis.__mcpUpdated?'2.0':'1.0',name:'Context7',description:''}}]};if(name==='skills_list')return {updates:globalThis.__skillUpdated?[]:['json-canvas'],installed:[{id:'json-canvas',revision:globalThis.__skillUpdated?'next':'fixture',installedAt:1794480000}]};if(name==='storage_info')return {root:'Preview/UserData',backups:'Preview/backups'};if(name==='adapter_settings')return {config:{search_provider:'tavily',brave_storage_allowed:false,files:true,code:true,web:true,pages:true,pdf:true,docx:true,pptx:true},tavilyConfigured:false,braveConfigured:false};return []}
      export async function listen(){return ()=>{}};export async function getVersion(){return '0.1.0'};
      export async function openUrl(url){globalThis.__lastOpened=url};export async function openPath(){};export async function confirm(){return false};export async function open(){return null};export async function save(){return null};
      export function getCurrentWindow(){return {listen,async onCloseRequested(){return ()=>{}},async close(){},async hide(){},async show(){},async setFocus(){},async isFocused(){return true}}};
      export function getCurrentWebview(){return {async onDragDropEvent(){return ()=>{}}}};
      export const getCurrentWebviewWindow=getCurrentWebview;
      export async function isPermissionGranted(){return false};export async function requestPermission(){return 'denied'};export function sendNotification(){};
    ` }));
  } }],
});
await writeFile(path.join(out, 'index.html'), '<!doctype html><html><meta charset="utf-8"><link rel="icon" href="data:,"><title>CosmoCode model settings preview</title><link rel="stylesheet" href="/preview.css"><div id="root"></div><script type="module" src="/preview.js"></script></html>');
if(!process.argv.includes('--build-only'))createServer(async (req, res) => {
  try {
    const file = path.basename(new URL(req.url, 'http://localhost').pathname) || 'index.html';
    const bytes = await readFile(path.join(out, file));
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html'); res.end(bytes);
  } catch { res.writeHead(404); res.end(); }
}).listen(1436, '127.0.0.1', () => console.log('Isolated model settings preview: http://127.0.0.1:1436'));

