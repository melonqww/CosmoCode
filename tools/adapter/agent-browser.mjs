// Actual Chromium read-only snapshot. Network is handled by the native exact-URL broker.
// Untrusted page HTML NEVER reaches Chromium as markup; it is reconstructed with a
// small inert semantic allowlist, no resource attributes, scripts or forms.
import {parseHTML} from 'linkedom';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {writeFile,stat,readdir,lstat} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import path from 'node:path';
const MAX_HTML=128*1024,MAX_DOM=9000,MAX_LINKS=40,MAX_LOGS=20;
const ENGINES=Object.freeze({chrome:{exe:'chrome.exe',label:'Google Chrome'},edge:{exe:'msedge.exe',label:'Microsoft Edge'},brave:{exe:'brave.exe',label:'Brave'}});
const esc=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const active=new Set(['script','style','iframe','frame','frameset','object','embed','svg','math','form','video','audio','img','link','meta','base','source','canvas','template','noscript','input','textarea','select','button','picture','applet']);
const semantic=new Set(['main','article','section','header','footer','nav','aside','p','div','h1','h2','h3','h4','h5','h6','ul','ol','li','dl','dt','dd','table','thead','tbody','tfoot','tr','th','td','blockquote','pre','code','strong','b','em','i','span','br','hr','details','summary']);
function safeLink(raw,base){try{const u=new URL(raw,base);if(u.protocol!=='https:'||u.username||u.password||u.port&&u.port!=='443'||u.search||u.href.length>2048||u.hostname==='localhost'||u.hostname.endsWith('.local')||u.hostname.endsWith('.internal')||u.hostname.endsWith('.localhost')||/^\d|^\[/.test(u.hostname))return null;u.hash='';return u.href;}catch{return null;}}
export function inertPage(html,url){
 if(typeof html!=='string'||Buffer.byteLength(html)>MAX_HTML||typeof url!=='string')throw Error('Invalid bounded browser snapshot');
 const {document}=parseHTML(html);const title=(document.title||new URL(url).hostname).trim().slice(0,240);let nodes=0,blocked=0,truncated=false,markup='';
 function walk(n,depth){if(depth>48||++nodes>8192){truncated=true;return '';}if(n.nodeType===3)return esc(n.nodeValue??'');if(n.nodeType!==1)return '';const tag=n.localName?.toLowerCase();if(!tag)return '';if(active.has(tag)||n.hasAttribute('hidden')||n.getAttribute('aria-hidden')==='true'){blocked++;return '';}
  let inner='';for(const child of n.childNodes){inner+=walk(child,depth+1);if(inner.length>MAX_HTML){inner=inner.slice(0,MAX_HTML);truncated=true;break;}}
  if(tag==='a'){const link=safeLink(n.getAttribute('href')??'',url);return link?`<a data-public-url="${esc(link)}">${inner}</a>`:inner;}
  if(!semantic.has(tag))return inner;if(tag==='br'||tag==='hr')return `<${tag}>`;return `<${tag}>${inner}</${tag}>`;
 }
 // Some servers supply fragment HTML without a real body. Never transfer raw markup.
 const root=document.body?.childNodes?.length?document.body:document.documentElement??document;
 for(const child of root.childNodes){if(child.localName==='head')continue;markup+=walk(child,0);if(markup.length>MAX_HTML){markup=markup.slice(0,MAX_HTML);truncated=true;break;}}
 return {title,blocked,truncated,html:`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; img-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"><title>${esc(title)}</title><style>body{font:16px/1.45 system-ui,sans-serif;max-width:860px;margin:32px auto;padding:0 16px}a{color:#2055a6;text-decoration:underline}pre{white-space:pre-wrap}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:4px}</style></head><body>${markup}</body></html>`};
}
export async function browserSnapshot({browserPath,browserKind,profilePath,url,html,measureResources=false}){
 if(process.platform!=='win32'||typeof browserPath!=='string'||typeof profilePath!=='string'||!Object.hasOwn(ENGINES,browserKind)||path.basename(browserPath).toLowerCase()!==ENGINES[browserKind].exe)throw Error('Controlled browser is unavailable');
 const snapshot=inertPage(html,url);const logs=[];const log=(level,text,source='chromium')=>{if(logs.length<MAX_LOGS)logs.push({level,text:String(text??'').replaceAll(profilePath,'<browser-profile>').slice(0,500),source});};
 const marker=randomUUID();const input=path.join(profilePath,'snapshot.html');await writeFile(input,snapshot.html.replace('<body>','<body data-cosmocode-render-probe='+JSON.stringify(marker)+'>'),{flag:'wx'});
 // Separate disposable browser profile, no debugging port and never a remote
 // page URL. All untrusted page content is inert and CSP blocks all resources.
 const env={SystemRoot:process.env.SystemRoot??'C:\\Windows',WINDIR:process.env.SystemRoot??'C:\\Windows',TEMP:profilePath,TMP:profilePath,USERPROFILE:profilePath,LOCALAPPDATA:profilePath,APPDATA:profilePath};
 const flags=['--headless=new','--dump-dom','--disable-gpu',`--user-data-dir=${path.join(profilePath,'chrome')}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--disable-default-apps','--disable-extensions','--disable-client-side-phishing-detection','--disable-breakpad','--disable-crash-reporter','--enable-logging=stderr','--disable-quic','--no-pings','--disk-cache-size=1048576','--media-cache-size=1048576','--disable-gpu-shader-disk-cache','--disable-features=MediaRouter,OptimizationHints,Translate,AutofillServerCommunication,PreconnectToSearch,SpeculationRulesPrefetch,Prerender2'+(browserKind==='brave'?',BraveStatsHeadlessRefcode':''),'--proxy-server=http://blocked.invalid:9','--proxy-bypass-list=<-loopback>','--host-resolver-rules=MAP * ~NOTFOUND','--window-size=1100,800',pathToFileURL(input).href];
 const chrome=spawn(browserPath,flags,{cwd:profilePath,env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output=Buffer.alloc(0),stderr=Buffer.alloc(0),timedOut=false,oversize=false,profileTooLarge=false,checking=false;
 const timer=setTimeout(()=>{timedOut=true;chrome.kill();},12000);
 let peakProfile=0,profileSamples=0;
 async function profileBytes(){let total=0,count=0;const queue=[profilePath];while(queue.length){const folder=queue.pop();let entries;try{entries=await readdir(folder,{withFileTypes:true});}catch(e){if(e.code==='ENOENT')continue;throw e;}for(const ent of entries){if(++count>4096)throw Error('profile entries');const full=path.join(folder,ent.name);let m;try{m=await lstat(full)}catch(e){if(e.code==='ENOENT')continue;throw e;}if(m.isSymbolicLink())throw Error('profile link');if(m.isDirectory())queue.push(full);else if(m.isFile())total+=m.size;if(total>64*1024*1024)throw Error('profile quota');}}peakProfile=Math.max(peakProfile,total);profileSamples++;return total;}
 const monitor=setInterval(async()=>{if(checking||chrome.exitCode!==null)return;checking=true;try{await profileBytes();}catch{profileTooLarge=true;chrome.kill();}finally{checking=false;}},measureResources?100:500);chrome.stdout.on('data',b=>{if(output.length+b.length>512*1024){oversize=true;chrome.kill();return;}output=Buffer.concat([output,b]);});chrome.stderr.on('data',b=>{if(stderr.length<32768)stderr=Buffer.concat([stderr,b.subarray(0,32768-stderr.length)]);});
 try{const [code]=await once(chrome,'close');for(const line of stderr.toString('utf8').split(/\r?\n/)){if(/ERROR|WARNING/i.test(line))log(/ERROR/i.test(line)?'error':'warning',line);}if(timedOut||oversize||profileTooLarge||code!==0||!output.length)throw Error(`Controlled Chromium rendering failed (${timedOut?'timeout':oversize?'output limit':profileTooLarge?'profile limit':code}): ${logs.slice(0,2).map(x=>x.text).join('; ')}`);
  const finalProfileBytes=await profileBytes();const profile=await stat(path.join(profilePath,'chrome','Local State')).catch(()=>null);if(!profile?.isFile())throw Error('Fresh Chromium profile could not be verified');const {document}=parseHTML(output.toString('utf8'));if(document.title!==snapshot.title||document.body?.getAttribute('data-cosmocode-render-probe')!==marker)throw Error('Unexpected Chromium document or DOM compatibility marker');
  const body=document.body;for(const node of body.querySelectorAll('script,style'))node.remove();for(const node of body.querySelectorAll('br,p,div,section,article,h1,h2,h3,h4,h5,h6,li,tr,pre,blockquote'))node.appendChild(document.createTextNode('\n'));
  const text=String(body.textContent??'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
  const links=[...body.querySelectorAll('a[data-public-url]')].slice(0,MAX_LINKS).map(a=>({text:a.textContent.trim().slice(0,200),url:a.getAttribute('data-public-url')})).filter(a=>safeLink(a.url,url)===a.url);
  const headings=[...body.querySelectorAll('h1,h2,h3')].slice(0,25).map(h=>h.textContent.trim().slice(0,200));
  return {url,title:document.title,text:text.slice(0,MAX_DOM),truncated:snapshot.truncated||text.length>MAX_DOM,headings,links,logs,blockedActiveElements:snapshot.blocked,browserEngine:ENGINES[browserKind].label+' (Chromium headless)',browserKind,mode:'offline_read_only_snapshot',siteScriptsExecuted:false,verification:{status:'verified'},...(measureResources?{profileResources:{peakSampledLogicalBytes:peakProfile,finalLogicalBytes:finalProfileBytes,samples:profileSamples}}:{})};
 }finally{clearTimeout(timer);clearInterval(monitor);if(chrome.exitCode===null){chrome.kill();try{await Promise.race([once(chrome,'exit'),new Promise(r=>setTimeout(r,1000))]);}catch{}}}
}
