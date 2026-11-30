import {mkdir,readFile,writeFile,rename,rm,stat,realpath,lstat,copyFile} from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {AsyncLocalStorage} from 'node:async_hooks';
import JSZip from 'jszip';
import catalog from './mcp-catalog.json' with {type:'json'};
import retired from './retired-catalog.json' with {type:'json'};
import runtimes from './mcp-runtimes.json' with {type:'json'};
import locks from './mcp-locks.mjs';
import {loadSources,json} from './catalog-sources.mjs';
const exec=promisify(execFile);
const events=new AsyncLocalStorage();
function progress(phase,downloadedBytes=0,totalBytes=0){events.getStore()?.({phase,downloadedBytes,totalBytes});}
async function downloadBatch(artifacts,save){
 const unique=new Map();for(const artifact of artifacts){const previous=unique.get(artifact.url);if(previous&&(previous.sha256??previous.integrity)!==(artifact.sha256??artifact.integrity))throw Error('Conflicting dependency checksums');unique.set(artifact.url,artifact);}artifacts=[...unique.values()];
 // Known wheel sizes and npm tarball Content-Length form one byte-based download plan.
 for(let offset=0;offset<artifacts.length;offset+=6)await Promise.all(artifacts.slice(offset,offset+6).map(async artifact=>{if(artifact.bytes)return;const response=await fetch(artifact.url,{method:'HEAD',signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error('Dependency HEAD failed: '+response.status);artifact.bytes=Number(response.headers.get('content-length'))||0;}));
 const total=artifacts.every(a=>a.bytes>0)?artifacts.reduce((n,a)=>n+a.bytes,0):0;const loaded=new Map();const emit=events.getStore();let cursor=0;
 const workers=Array.from({length:Math.min(2,artifacts.length)},async()=>{while(cursor<artifacts.length){const artifact=artifacts[cursor++];const bytes=await events.run(event=>{loaded.set(artifact.url,event.downloadedBytes);emit?.({...event,file:artifact.filename??artifact.name,downloadedBytes:total?[...loaded.values()].reduce((a,b)=>a+b,0):event.downloadedBytes,totalBytes:total||event.totalBytes});},()=>download(artifact.url,artifact));await save(artifact,bytes);}});
 const results=await Promise.allSettled(workers);const failed=results.find(result=>result.status==='rejected');if(failed)throw failed.reason;
}
const exists=async p=>!!(await stat(p).catch(()=>null));
function inside(root,relative){const target=path.resolve(root,relative);if(!target.startsWith(path.resolve(root)+path.sep))throw Error('Invalid package path');return target;}
async function checkedTarget(root,target){
 if(!target.startsWith(root+path.sep))throw Error('Path is outside managed MCP data');
 const relative=path.relative(root,target);let current=root;
 for(const part of relative.split(path.sep)){current=path.join(current,part);const meta=await lstat(current).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!meta)break;if(meta.isSymbolicLink()||!(await realpath(current)).startsWith(root+path.sep))throw Error('Linked MCP folders are not supported');}
 return target;
}
async function removeManaged(root,target){await checkedTarget(root,target);await rm(target,{recursive:true,force:true});}
async function download(url,verification){
 const abort=new AbortController();const deadline=setTimeout(()=>abort.abort(),1800000);let idle=setTimeout(()=>abort.abort(),60000);
 try{
 const response=await fetch(url,{signal:abort.signal});if(!response.ok)throw Error('Download failed: '+response.status);
 const expected=verification.bytes??Number(response.headers.get('content-length')??0);progress('downloading',0,expected);
 const chunks=[];let total=0,last=0;for await(const chunk of response.body){clearTimeout(idle);idle=setTimeout(()=>abort.abort(),60000);total+=chunk.length;if(total>100*1024*1024)throw Error('Archive exceeds 100 MB');chunks.push(chunk);if(Date.now()-last>80){progress('downloading',total,expected);last=Date.now();}}
 const bytes=Buffer.concat(chunks);
 if(verification.bytes&&bytes.length!==verification.bytes)throw Error('Download size mismatch');
 if(verification.sha256&&createHash('sha256').update(bytes).digest('hex')!==verification.sha256)throw Error('Archive checksum mismatch');
 if(verification.integrity&&'sha512-'+createHash('sha512').update(bytes).digest('base64')!==verification.integrity)throw Error('Archive integrity mismatch');progress('downloading',total,total);return bytes;
 }finally{clearTimeout(idle);clearTimeout(deadline);abort.abort();}
}
async function unzip(bytes,target){
 const zip=await JSZip.loadAsync(bytes);let total=0;
 for(const entry of Object.values(zip.files)){if(entry.dir)continue;if(entry.unsafeOriginalName&&entry.unsafeOriginalName!==entry.name)throw Error('Invalid archive path');if((entry.unixPermissions&0o170000)===0o120000)throw Error('Archive symlinks are not supported');const file=inside(target,entry.name);const bytes=await entry.async('nodebuffer');total+=bytes.length;if(total>300*1024*1024)throw Error('Expanded archive too large');await mkdir(path.dirname(file),{recursive:true});await writeFile(file,bytes);}
}
async function runtimeFolder(root,kind,install){
 const destination=await checkedTarget(root,inside(root,'runtimes/'+kind));if(await exists(path.join(destination,'ready.json')))return destination;
 if(await exists(destination))throw Error('Existing unmanaged runtime folder must not be overwritten');
 const stage=inside(root,'runtimes/.install-'+kind+'-'+randomUUID());await mkdir(stage,{recursive:true});
 try{await install(stage);await writeFile(path.join(stage,'ready.json'),JSON.stringify({kind}));await rename(stage,destination);return destination;}finally{await removeManaged(root,stage);}
}
async function npmRuntime(root){return runtimeFolder(root,'npm-'+runtimes.npm.version,async stage=>{
 const archive=path.join(stage,'npm.tgz');await writeFile(archive,await download(runtimes.npm.url,runtimes.npm));
 const tar=path.join(process.env.SystemRoot??'C:\\Windows','System32','tar.exe');
 const {stdout}=await exec(tar,['-tzf',archive],{windowsHide:true,maxBuffer:4*1024*1024});
 for(const name of stdout.split(/\r?\n/).filter(Boolean)){if(!name.startsWith('package/')||name.split('/').includes('..'))throw Error('Invalid npm archive');inside(stage,name);}
 await exec(tar,['-xzf',archive,'-C',stage],{windowsHide:true,timeout:60000});await rm(archive);
});}
async function uvRuntime(root){return runtimeFolder(root,'uv-'+runtimes.uv.version,async stage=>{
 await unzip(await download(runtimes.uv.url,runtimes.uv),stage);
 // Runtime notices travel with the managed distribution.
 for(const name of ['LICENSE-MIT','LICENSE-APACHE']){const url='https://raw.githubusercontent.com/astral-sh/uv/'+runtimes.uv.version+'/'+name;const response=await fetch(url,{signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error('uv license unavailable');await writeFile(path.join(stage,name),await response.text());}
});}
async function pythonRuntime(root){
 const existing=await checkedTarget(root,inside(root,'runtimes/python/cpython-'+runtimes.python.version+'-windows-x86_64-none/python.exe'));
 if(await exists(existing)){const result=await exec(existing,['--version'],{windowsHide:true,timeout:15000});if(result.stdout.trim()==='Python '+runtimes.python.version)return existing;}
 const folder=await runtimeFolder(root,'python-'+runtimes.python.version,async stage=>{
  const archive=path.join(stage,'python.tar.gz');await writeFile(archive,await download(runtimes.python.url,runtimes.python));
  const tar=path.join(process.env.SystemRoot??'C:\\Windows','System32','tar.exe');
  const list=await exec(tar,['-tzf',archive],{windowsHide:true,maxBuffer:4*1024*1024});for(const name of list.stdout.split(/\r?\n/).filter(Boolean)){if(!name.startsWith('python/')||name.split('/').includes('..'))throw Error('Unsafe Python archive');inside(stage,name);}
  const details=await exec(tar,['-tvzf',archive],{windowsHide:true,maxBuffer:8*1024*1024});if(details.stdout.split(/\r?\n/).some(line=>/^[lh]/.test(line)))throw Error('Python archive links are not supported');
  await exec(tar,['-xzf',archive,'-C',stage],{windowsHide:true,timeout:60000});await rm(archive);
 });
 return path.join(folder,'python/python.exe');
}
function browserDownload(command,args,options){return new Promise((resolve,reject)=>{
 const child=spawn(command,args,{cwd:options.cwd,env:options.env,windowsHide:true,stdio:['ignore','pipe','pipe']});let output='',tail='';const timer=setTimeout(()=>child.kill(),900000);
 const receive=chunk=>{output+=chunk.toString();if(output.length>8*1024*1024){child.kill();return;}tail=(tail+chunk.toString()).slice(-4000);for(const match of tail.matchAll(/(\d{1,3})% of ([\d.]+) (MiB|KiB|GiB)/g)){const total=Math.round(Number(match[2])*({KiB:1024,MiB:1048576,GiB:1073741824}[match[3]]));progress('downloading',Math.round(total*Number(match[1])/100),total);}tail=tail.slice(-100);};child.stdout.on('data',receive);child.stderr.on('data',receive);
 child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('close',code=>{clearTimeout(timer);if(code===0)resolve();else reject(Error('Browser download failed: '+output.slice(-2000)));});
});}
export async function resolveLock(root,entry,env){
 const folder=await checkedTarget(root,inside(root,'cache/resolve-'+randomUUID()));await mkdir(folder,{recursive:true});
 try{
  const lock={id:entry.id,version:entry.version,platform:'win32-x64',python:'3.12',artifacts:[]};progress('resolving');
  if(entry.kind==='npm'){
   const npm=await npmRuntime(root);await writeFile(path.join(folder,'package.json'),JSON.stringify({name:'cosmocode-mcp-'+entry.id,private:true,dependencies:{[entry.package]:entry.version}}));
   await exec(process.execPath,[path.join(npm,'package/bin/npm-cli.js'),'install','--package-lock-only','--ignore-scripts','--omit=dev','--no-audit','--no-fund'],{cwd:folder,env,windowsHide:true,timeout:180000,maxBuffer:4*1024*1024});
   lock.packageLock=JSON.parse(await readFile(path.join(folder,'package-lock.json'),'utf8'));
   for(const [name,pkg] of Object.entries(lock.packageLock.packages)){if(!name)continue;if(!pkg.version||!/^https:\/\/registry\.npmjs\.org\//.test(pkg.resolved)||!/^sha512-/.test(pkg.integrity)||pkg.link)throw Error('Dependency is not pinned to the official registry');lock.artifacts.push({name,version:pkg.version,url:pkg.resolved,integrity:pkg.integrity});}
   if(lock.packageLock.packages['node_modules/'+entry.package]?.integrity!==entry.integrity)throw Error('Top-level package integrity changed');
  }else{
   const uv=path.join(await uvRuntime(root),'uv.exe');await writeFile(path.join(folder,'requirements.in'),entry.package+'=='+entry.version);
   const output=path.join(folder,'requirements.txt');
   await exec(uv,['pip','compile',path.join(folder,'requirements.in'),'--python-version','3.12','--python-platform','x86_64-pc-windows-msvc','--generate-hashes','--only-binary',':all:','--no-header','--no-annotate','-o',output],{cwd:folder,env,windowsHide:true,timeout:300000,maxBuffer:8*1024*1024});
   const compiled=await readFile(output,'utf8');
   for(const match of compiled.matchAll(/^([\w.-]+)==([^\s\\]+).*$/gm)){
    const [,name,version]=match;const data=await json('https://pypi.org/pypi/'+encodeURIComponent(name)+'/'+encodeURIComponent(version)+'/json');
    const candidates=data.urls.filter(f=>!f.yanked&&f.packagetype==='bdist_wheel').map(f=>{
     const [py,abi,platform]=f.filename.slice(0,-4).split('-').slice(-3);let rank=Infinity;
     if(platform==='win_amd64'&&py==='cp312'&&['cp312','abi3','none'].includes(abi))rank=0;
     if(platform==='win_amd64'&&abi==='abi3'&&/^cp3(?:[2-9]|1[01])$/.test(py))rank=20-Number(py.slice(3));
     if(['any','win_amd64'].includes(platform)&&abi==='none'&&py.split('.').some(t=>['py3','py312'].includes(t)))rank=50;
     return {f,rank};
    }).filter(x=>Number.isFinite(x.rank)&&compiled.includes('sha256:'+x.f.digests.sha256)).sort((a,b)=>a.rank-b.rank);
    const f=candidates[0]?.f;if(!f)throw Error('No locked Windows Python 3.12 wheel: '+name);
    lock.artifacts.push({name,version,url:f.url,filename:f.filename,bytes:f.size,sha256:f.digests.sha256});
   }
   if(!lock.artifacts.length)throw Error('Empty Python lock');lock.requirements=lock.artifacts.map(f=>f.name+'=='+f.version+' --hash=sha256:'+f.sha256).join('\n')+'\n';
  }
  return lock;
 }finally{await removeManaged(root,folder);}
}
export async function installMcpPackage(input){return events.run(input.onProgress??(()=>{}),()=>install(input));}
async function install(input){
 const root=await realpath(input.root);
 const sources=await loadSources(path.join(root,'..','catalog'));let entry=(sources.mcps??catalog).find(row=>row.id===input.id);if(!entry)throw Error('Unknown reviewed MCP package');
 if(input.update&&entry.latestVersion)entry={...entry,version:entry.latestVersion,integrity:entry.latestIntegrity};
 if(!/^[a-z0-9][a-z0-9.-]{0,79}$/i.test(entry.version))throw Error('Invalid package version');
 for(const folder of ['packages','runtimes','cache','data','locks']){const target=await checkedTarget(root,inside(root,folder));await mkdir(target,{recursive:true});}
 const env={...process.env,UV_CACHE_DIR:inside(root,'cache/uv'),UV_PYTHON_INSTALL_DIR:inside(root,'runtimes/python'),UV_TOOL_DIR:inside(root,'runtimes/tools'),UV_NO_PROGRESS:'1',PYTHONUTF8:'1',HF_HOME:inside(root,'cache/huggingface'),FASTEMBED_CACHE_PATH:inside(root,'cache/fastembed'),PLAYWRIGHT_BROWSERS_PATH:inside(root,'runtimes/browsers'),npm_config_cache:inside(root,'cache/npm'),npm_config_registry:'https://registry.npmjs.org/',PATH:path.dirname(process.execPath)+path.delimiter+(process.env.PATH??'')};
 if(entry.kind==='npm'&&!entry.integrity){const metadata=await json('https://registry.npmjs.org/'+encodeURIComponent(entry.package)+'/'+encodeURIComponent(entry.version));entry={...entry,integrity:metadata.dist.integrity};}
 let lock=locks[entry.id];
 if(entry.kind!=='github'&&(!lock||lock.version!==entry.version)){
  const lockDir=await checkedTarget(root,inside(root,'locks'));const lockFile=await checkedTarget(root,path.join(lockDir,entry.id+'-'+entry.version+'.json'));
  try{lock=JSON.parse(await readFile(lockFile,'utf8'));if(lock.id!==entry.id||lock.version!==entry.version)throw Error('MCP dependency lock identity mismatch');}
  catch(error){if(error.code!=='ENOENT')throw error;lock=await resolveLock(root,entry,env);await writeFile(lockFile,JSON.stringify(lock,null,2),{flag:'wx'});}
 }
 if(lock){const file=await checkedTarget(root,inside(root,'locks/'+entry.id+'-'+entry.version+'.json'));if(!await exists(file))await writeFile(file,JSON.stringify(lock,null,2),{flag:'wx'});}
 const binary=entry.kind==='github'&&entry.version!==catalog.find(row=>row.id===entry.id)?.version?entry.latestArchive:runtimes.github;
 if(entry.kind==='github'&&(!binary?.sha256||!binary.url.startsWith('https://github.com/'+entry.repository+'/releases/download/')))throw Error('No verified release archive');
 const lockHash=createHash('sha256').update(JSON.stringify(lock??binary)).digest('hex');
 const packageBase=await checkedTarget(root,inside(root,'packages/'+entry.id));
 if(await exists(packageBase)&&!await exists(path.join(packageBase,'installed.json'))&&!await exists(path.join(packageBase,'.installing'))&&!await exists(path.join(packageBase,'.managed')))throw Error('Existing unmanaged MCP folder must not be overwritten');
 await mkdir(packageBase,{recursive:true});await writeFile(path.join(packageBase,'.managed'),'CosmoCode MCP');
 // Versioned environments preserve absolute Python launchers and the previous installation.
 const destination=await checkedTarget(root,inside(root,'packages/'+entry.id+'/versions/'+entry.version+'-'+lockHash.slice(0,12)));await mkdir(path.dirname(destination),{recursive:true});const receipt=path.join(destination,'installed.json');
 if(await exists(receipt)){const saved=JSON.parse(await readFile(receipt,'utf8'));if(saved.lockHash===lockHash){progress('done',1,1);return saved;}throw Error('MCP lock mismatch');}
 // A previous failed install is removable only with its explicit incomplete marker.
 if(await exists(destination)){if(!await exists(path.join(destination,'.installing')))throw Error('Existing MCP folder must not be overwritten');await removeManaged(root,destination);}
 await mkdir(destination);await writeFile(path.join(destination,'.installing'),entry.version);
 try{
  let command,args=[],support=null;
  if(entry.kind==='npm'){
   const npm=await npmRuntime(root);
   await writeFile(path.join(destination,'package.json'),JSON.stringify({...lock.packageLock.packages[''],private:true}));
   await writeFile(path.join(destination,'package-lock.json'),JSON.stringify(lock.packageLock));
   const require=createRequire(path.join(npm,'package/package.json'));const cacache=require('cacache');
   const missing=[];
   for(const artifact of lock.artifacts){
    if(!/^https:\/\/registry\.npmjs\.org\//.test(artifact.url)||!/^sha512-/.test(artifact.integrity))throw Error('Unverified npm lock');
    let cached=false;try{await cacache.get.byDigest(env.npm_config_cache+'/_cacache',artifact.integrity);cached=true;}catch{}
    if(!cached)missing.push({...artifact});
   }
   await downloadBatch(missing,async(artifact,bytes)=>{await cacache.put(env.npm_config_cache+'/_cacache',artifact.url,bytes,{integrity:artifact.integrity});});
   progress('installing');
   await exec(process.execPath,[path.join(npm,'package/bin/npm-cli.js'),'ci','--offline','--ignore-scripts','--omit=dev','--no-audit','--no-fund','--prefix',destination],{cwd:destination,env,windowsHide:true,timeout:900000,maxBuffer:4*1024*1024});
   const packageRoot=inside(destination,'node_modules/'+entry.package);const metadata=JSON.parse(await readFile(path.join(packageRoot,'package.json'),'utf8'));
   if(metadata.version!==entry.version)throw Error('Unexpected MCP package version');
   const installedLock=JSON.parse(await readFile(path.join(destination,'package-lock.json'),'utf8'));if(installedLock.packages['node_modules/'+entry.package]?.integrity!==entry.integrity)throw Error('MCP package integrity changed');
   const bin=typeof metadata.bin==='string'?metadata.bin:metadata.bin?.[entry.bin]??(Object.keys(metadata.bin??{}).length===1?Object.values(metadata.bin)[0]:null);
   if(!bin)throw Error('Specify the MCP executable name in the source descriptor');command=process.execPath;args=[inside(packageRoot,bin)];
   if(entry.id==='playwright'){
    const chromeCandidates=[path.join(process.env.ProgramFiles??'C:/Program Files','Google/Chrome/Application/chrome.exe'),path.join(process.env['ProgramFiles(x86)']??'C:/Program Files (x86)','Google/Chrome/Application/chrome.exe')];
    let chrome;for(const candidate of chromeCandidates)if(await exists(candidate)){chrome=candidate;break;}
    if(chrome){args.push('--browser','chromium','--headless','--isolated','--executable-path',chrome);}else{
    const candidates=['playwright','@playwright/test/node_modules/playwright','@playwright/mcp/node_modules/playwright'];let cli;
    for(const candidate of candidates){const file=inside(destination,'node_modules/'+candidate+'/cli.js');if(await exists(file)){cli=file;break;}}
    if(!cli)throw Error('Playwright browser installer not found');
    await browserDownload(process.execPath,[cli,'install','chromium','--only-shell'],{cwd:destination,env});args.push('--browser','chromium','--headless','--isolated');
    }
   }
   if(entry.id==='chrome-devtools')args.push('--no-usage-statistics');
  }else if(entry.kind==='python'){
   const uv=path.join(await uvRuntime(root),'uv.exe');const venv=path.join(destination,'venv');
   progress('preparing');
   const python=await pythonRuntime(root);progress('preparing');
   await exec(uv,['venv','--python',python,'--no-python-downloads',venv],{cwd:destination,env,windowsHide:true,timeout:600000,maxBuffer:4*1024*1024});
   const wheels=await checkedTarget(root,inside(root,'cache/wheels'));await mkdir(wheels,{recursive:true});
   const missing=[];
   for(const artifact of lock.artifacts){
    if(!/^https:\/\/files\.pythonhosted\.org\//.test(artifact.url)||path.basename(artifact.filename)!==artifact.filename||!artifact.filename.endsWith('.whl'))throw Error('Unverified Python lock');
    const file=await checkedTarget(root,path.join(wheels,artifact.filename));let cached=false;try{cached=createHash('sha256').update(await readFile(file)).digest('hex')===artifact.sha256;}catch{}
    if(!cached)missing.push({...artifact});
   }
   await downloadBatch(missing,async(artifact,bytes)=>{const file=await checkedTarget(root,path.join(wheels,artifact.filename));const pending=file+'.pending-'+randomUUID();await writeFile(pending,bytes,{flag:'wx'});await rename(pending,file);});
   await writeFile(path.join(destination,'requirements.lock.txt'),lock.requirements);progress('installing');
   await exec(uv,['pip','install','--python',path.join(venv,'Scripts/python.exe'),'--no-index','--no-deps','--require-hashes','--only-binary',':all:','--find-links',wheels,'-r',path.join(destination,'requirements.lock.txt')],{cwd:destination,env,windowsHide:true,timeout:900000,maxBuffer:4*1024*1024});
   await exec(uv,['pip','check','--python',path.join(venv,'Scripts/python.exe')],{cwd:destination,env,windowsHide:true,timeout:30000});
   command=path.join(venv,'Scripts',entry.bin+'.exe');
   if(entry.id==='blender'){
    const source=path.join(venv,'Lib/site-packages/blender_mcp/bundled/addon.py');const bytes=await readFile(source);
    const folder=path.join(destination,'blender-addon');await mkdir(folder);await copyFile(source,path.join(folder,'addon.py'));
    support={folder,addonSha256:createHash('sha256').update(bytes).digest('hex')};
   }
   const {stdout}=await exec(uv,['pip','freeze','--python',path.join(venv,'Scripts/python.exe')],{cwd:destination,env,windowsHide:true,timeout:30000});await writeFile(path.join(destination,'installed-packages.txt'),stdout);
  }else{await unzip(await download(binary.url,binary),destination);command=path.join(destination,'github-mcp-server.exe');args=['stdio','--toolsets','repos,issues,pull_requests,actions'];}
  if(!await exists(command))throw Error('MCP executable not found');
  const saved={id:entry.id,version:entry.version,lockHash,command,args,installedAt:Date.now(),repository:entry.repository,support};
  await writeFile(path.join(destination,'dependency-lock.json'),JSON.stringify(lock??binary,null,2));
  await writeFile(receipt+'.pending',JSON.stringify(saved,null,2));await rename(receipt+'.pending',receipt);await rm(path.join(destination,'.installing'));
  progress('done',1,1);return saved;
 }catch(error){await removeManaged(root,destination);const detail=String(error.stderr??error.message??error).slice(-3000);throw Error('MCP installation failed: '+detail);}
}
export async function removeMcpPackage(input){const entry=[...catalog,...retired.mcps].find(row=>row.id===input.id);if(!entry)throw Error('Unknown MCP package');const root=await realpath(input.root);const target=inside(root,'packages/'+entry.id);await checkedTarget(root,target);if(await exists(target)&&!await exists(path.join(target,'installed.json'))&&!await exists(path.join(target,'.installing'))&&!await exists(path.join(target,'.managed')))throw Error('Unmanaged MCP folder cannot be removed');await removeManaged(root,target);return {removed:true};}
