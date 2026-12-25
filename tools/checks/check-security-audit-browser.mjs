import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
const out=path.resolve('Architecture/validation/security-audit-browser');fs.mkdirSync(out,{recursive:true});
const entry=String.raw`
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
import {SecurityAuditReport} from './src/components/chat/SecurityAuditReport';
import {ToolApprovalDialog} from './src/components/ToolApprovalDialog';
import {securityAuditIntent,auditCandidates,auditRouteTool,auditRouteMessages,selectedAuditCandidate,runSecurityAuditChat} from './src/lib/securityAuditChat';
import {buildAuditAnalysisMessages,auditRules} from './src/lib/securityAudit';
import {toInferenceMessages} from './src/lib/inference/history';
import {t,setLanguage} from './src/i18n';
import {initializeWorkspace} from './src/lib/workspaceStorage';import './src/index.css';import './src/App.css';
const checks=[];const check=(ok,label)=>{if(!ok)throw Error(label);checks.push(label);};
const pause=(n=30)=>new Promise(r=>setTimeout(r,n));async function wait(fn){for(let i=0;i<150;i++){const v=fn();if(v)return v;await pause();}throw Error('Timeout '+document.body.innerText.slice(0,1000));}
async function capture(name){await pause(200);globalThis.fixtureCaptureDone=false;globalThis.fixtureCapture=name;await wait(()=>globalThis.fixtureCaptureDone);}
const root=createRoot(document.getElementById('fixture'));const calls=globalThis.auditCalls=[];const inference=globalThis.auditInference=[];globalThis.providerEndpoint='https://fixture.invalid';
let startDemo;
function Demo(){const[approval,setApproval]=useState(null);const[report,setReport]=useState(null);const[result,setResult]=useState(null);
 startDemo=async(model='qwen3.5:4b',text='Проверь безопасность проекта',links=[],roots=['D:/fixture'])=>{
  setReport(null);setResult(null);
  return runSecurityAuditChat({requestId:crypto.randomUUID(),chatId:'fixture-chat',projectId:'fixture-project',model,text,links,roots,limit:4096,canceled:()=>false,
   approve:request=>new Promise(resolve=>setApproval({request,resolve})),onReport:(r,analysis)=>setReport({...r,analysis})})
   .then(value=>{setResult(value);return value;});
 };
 return <div style={{maxWidth:650,margin:'18px auto',padding:'0 10px'}}>{report&&<SecurityAuditReport report={report}/>}
  {result&&<p id="result-text">{result.text}</p>}{approval&&<ToolApprovalDialog request={approval.request} onReply={allowed=>{setApproval(null);approval.resolve(allowed);}}/>}</div>;
}
const approvalButton=allowed=>[...document.querySelectorAll('.tool-approval button')].find(b=>b.textContent===t(allowed?'Разрешить':'Отказать'));
async function run(){
 const params=new URLSearchParams(location.search);document.documentElement.dataset.theme=params.get('theme');document.body.style.minWidth='0';await initializeWorkspace();await setLanguage(params.get('lang'));
 const fake={findings:[{id:'F-01',rule:'literal_secret',severity:'medium',confidence:'medium',source:'PRIVATE_PATH_CANARY',line:2}],site:null,truncated:false};
 const a=buildAuditAnalysisMessages(fake,'qwen3.5:4b','en'),b=buildAuditAnalysisMessages(fake,'qwen3.5:9b','ru');check(a.length===2&&b.length===2&&!JSON.stringify(a).includes('PRIVATE_PATH_CANARY'),'model request excludes source path and history');check(a[0].content.includes('three short')&&b[0].content.includes('Russian'),'4B versus 9B English instructions');check(!JSON.stringify(toInferenceMessages([{role:'assistant',text:'Audit completed',auditReport:{...fake,analysis:'PRIVATE_ANALYSIS_CANARY'}}])).includes('PRIVATE_'),'later model history cannot receive scope-specific report or model analysis');
 for(const rule of Object.values(auditRules))for(const message of Object.values(rule))check(typeof t(message)==='string'&&t(message).length>0,'translated fixed observation');
 for(const text of ['Проверь безопасность проекта','Проведи аудит моего приложения','Найди уязвимости в проекте','Проведи аудит сайта','Review security of my app','Run a security audit'])check(securityAuditIntent(text),'explicit natural intent '+text);
 for(const text of ['Что такое аудит безопасности?','How does security audit work?','Не проверяй безопасность проекта','Do not audit my site','Напиши документ','Посмотри расписание','Расскажи о безопасности','Не надо проводить аудит безопасности проекта','Please do not audit my site','> Проверь безопасность проекта'])check(!securityAuditIntent(text),'ordinary or negated prompt '+text);
 const candidates=auditCandidates('Проверь безопасность проекта',[],['D:/fixture'],'env-fixture');
 check(candidates.length===1&&candidates[0].target.kind==='project','project routing');
 check(auditCandidates('Проверь безопасность тестовой среды',[],['D:/fixture'],'env-fixture')[0].target.kind==='testEnvironment','environment routing');
 check(auditCandidates('Audit security of my site',[],['D:/fixture']).length===0,'site without provided URL requires clarification');check(auditCandidates('Audit security of my project',[],[],'env-fixture').length===0,'missing project does not silently audit a different environment');
 check(auditCandidates('Audit security of my site',['http://example.com'],['D:/fixture']).length===0,'HTTP rejected');
 check(auditCandidates('Audit security of my site',['https://example.com/?token=sensitive'],['D:/fixture']).length===0,'query rejected');
 check(auditCandidates('Audit security of my site',['https://example.com/a'],['D:/fixture'])[0].target.kind==='site','exact user HTTPS URL');
 check(auditCandidates('Audit security of my site',['https://example.com/a','https://example.com/b'],[]).length===2,'ambiguous targets');
 check(auditRouteTool(candidates).function.parameters.properties.targetId.enum.length===1,'single schema enumerates authorized candidate');
 check(!JSON.stringify(auditRouteMessages('Audit security https://example.com/private',candidates)).includes('https://example.com/private'),'route hides URL');
 check(!selectedAuditCandidate(candidates,[{function:{name:'security_audit',arguments:{targetId:'unknown'}}}]),'unavailable tool target rejected');
 check(!selectedAuditCandidate(candidates,[{function:{name:'run_command',arguments:{targetId:candidates[0].id}}}]),'unrelated tool rejected');
 root.render(<Demo/>);await wait(()=>startDemo);
 let pending=startDemo();await wait(()=>approvalButton(false));check(!calls.some(c=>c.name==='security_audit_run'),'no scan before ownership consent');
 check(document.querySelector('.tool-approval').textContent.includes('D:/fixture'),'exact target shown in standard approval');
 await capture('approval');approvalButton(false).click();await pending;
 check(!calls.some(c=>c.name==='security_audit_run'),'denied approval performs no scan');
 pending=startDemo();await wait(()=>approvalButton(true));approvalButton(true).click();const done=await pending;await wait(()=>document.querySelector('.audit-finding'));
 check(done.report.findings.length===1&&done.analysis==='F-01: review the credential.','actual route finished with fixture result');
 check(document.querySelector('.audit-source').textContent==='app.py:2','local report maps exact source');
 const routeCall=inference.find(c=>c.tools.length===1);check(routeCall.tools[0].function.name==='security_audit','model sees only the audit tool');
 const answerCall=inference.find(c=>c.tools.length===0);check(answerCall&&!JSON.stringify(answerCall.messages).includes('app.py'),'analysis sees no source path, no tools');
 const card=document.querySelector('.audit-results').getBoundingClientRect();check(card.width<=innerWidth,'report fits viewport');await capture('report');
 const before=calls.filter(c=>c.name==='security_audit_evidence').length;
 pending=startDemo('api:fixture');await wait(()=>approvalButton(true));approvalButton(true).click();await wait(()=>document.querySelector('.tool-approval')?.textContent.includes(t('Allow redacted audit evidence to be sent to the selected API provider.')));
 check(calls.filter(c=>c.name==='security_audit_evidence').length===before,'API evidence not requested before separate consent');
 await capture('api-consent');approvalButton(false).click();const denied=await pending;check(denied.report&&!denied.analysis&&calls.filter(c=>c.name==='security_audit_evidence').length===before,'API denial preserves local evidence');
 pending=startDemo('api:fixture');await wait(()=>approvalButton(true));approvalButton(true).click();await wait(()=>document.querySelector('.tool-approval')?.textContent.includes(t('Allow redacted audit evidence to be sent to the selected API provider.')));approvalButton(true).click();const accepted=await pending;
 check(accepted.analysis&&calls.filter(c=>c.name==='security_audit_evidence').at(-1).args.shareEvidence===true,'API explicit consent used');
 pending=startDemo('api:fixture');await wait(()=>approvalButton(true));approvalButton(true).click();await wait(()=>document.querySelector('.tool-approval')?.textContent.includes(t('Allow redacted audit evidence to be sent to the selected API provider.')));const beforeChanged=calls.filter(c=>c.name==='security_audit_evidence').length;globalThis.providerEndpoint='https://other-fixture.invalid';approvalButton(true).click();await pending;check(calls.filter(c=>c.name==='security_audit_evidence').length===beforeChanged,'changed provider revokes consent');
 check(calls.some(c=>c.name==='security_audit_cancel'),'native report cleanup');
}
run().then(()=>{document.getElementById('result').textContent=btoa(unescape(encodeURIComponent(JSON.stringify({ok:true,checks}))));},e=>{document.getElementById('result').textContent=btoa(unescape(encodeURIComponent(JSON.stringify({ok:false,error:String(e),checks}))));});
`;
const native=`export class Channel{onmessage=()=>{}};export async function invoke(name,args){if(name.startsWith('security_audit_')){globalThis.auditCalls.push({name,args});if(name==='security_audit_run')return {filesExamined:2,bytesRead:128,manifests:1,truncated:false,findings:[{id:'F-01',rule:'literal_secret',severity:'medium',confidence:'medium',source:'app.py',line:2}]};if(name==='security_audit_evidence')return {filesExamined:2,findings:[{id:'F-01',rule:'literal_secret',severity:'medium',confidence:'medium',line:2}]};if(name==='security_audit_cancel')return;}if(name==='test_environment_status')return {exists:true,environmentId:'env-fixture'};if(name==='load_workspace_values')return {};return {};}`;
const modelStub=`export async function streamLocalChat(requestId,model,messages,context,output,update,effort,purpose,tools){globalThis.auditInference.push({model,messages,tools});if(tools.length)return {content:'',toolCalls:[{function:{name:'security_audit',arguments:{targetId:tools[0].function.parameters.properties.targetId.enum[0]}}}]};const result={content:'F-01: review the credential.',done:true};update(result);return result;} export function resolveApiTarget(model){return {providerId:"fixture",modelId:model,baseUrl:globalThis.providerEndpoint};}`;
await build({stdin:{contents:entry,resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'iife',platform:'browser',outfile:path.join(out,'preview.js'),loader:{'.svg':'dataurl','.png':'dataurl','.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl'},plugins:[{name:'isolated-native-boundary',setup(b){
 b.onResolve({filter:/^\.\/localInference$/},args=>args.importer.endsWith('securityAuditChat.ts')?{path:'audit-model',namespace:'audit-model'}:undefined);
 b.onLoad({filter:/.*/,namespace:'audit-model'},()=>({loader:'js',contents:modelStub}));
 b.onResolve({filter:/^@tauri-apps\//},args=>({path:args.path,namespace:'native-fixture'}));
 b.onLoad({filter:/.*/,namespace:'native-fixture'},({path:p})=>({loader:'js',contents:p.endsWith('/core')?native:p.endsWith('/event')?'export const listen=async()=>()=>{};':p.includes('notification')?'export const isPermissionGranted=async()=>true;export const requestPermission=async()=>"granted";':p.includes('dialog')?'export const open=async()=>null;export const save=async()=>null;':p.includes('opener')?'export const openUrl=async()=>{};':`const window=new Proxy({},{get:(_,key)=>async()=>key==='isMaximized'?false:()=>{}});export const getCurrentWindow=()=>window;export const getCurrentWebviewWindow=()=>window;`}));
}}]});
fs.writeFileSync(path.join(out,'index.html'),`<meta charset="utf-8"><link rel="stylesheet" href="preview.css"><style>#result{display:none}</style><div id="fixture"></div><pre id="result"></pre><script>window.__TAURI_INTERNALS__={};</script><script src="preview.js"></script>`);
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
  const shot=await tab.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(out,name+'.png'),Buffer.from(shot.data,'base64'));fs.writeFileSync(path.join(out,name+'-results.json'),JSON.stringify(report,null,2));console.log(`PASS ${name}: ${report.checks.length} real rendered React audit checks; screenshot ${path.join(out,name+'.png')}`);
 }finally{tab?.close();if(browser){await browser.send('Browser.close').catch(()=>{});browser.close();}else child.kill();}
}
