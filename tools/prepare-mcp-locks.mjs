// Record the complete, already exercised Windows x64 / Python 3.12 environments.
import {readFile,writeFile,mkdir,readdir,access} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import catalog from './mcp-catalog.json' with {type:'json'};
const base='tests/.mcp-runtime';
const tags=JSON.parse(execFileSync(base+'/packages/git/venv/Scripts/python.exe',['-c','import json; from packaging.tags import sys_tags; print(json.dumps([str(t) for t in sys_tags()]))'],{encoding:'utf8',windowsHide:true}));
await mkdir('tools/mcp-locks',{recursive:true});
const summary=[];
for(const entry of catalog){
 if(entry.kind==='github')continue;
 let packageDir=base+'/packages/'+entry.id;
 try{await access(packageDir+(entry.kind==='npm'?'/package-lock.json':'/venv'));}catch{const versions=await readdir(packageDir+'/versions');const version=versions.find(v=>v.startsWith(entry.version+'-'));if(!version)throw Error('Install reviewed version first: '+entry.id);packageDir+='/versions/'+version;}
 const lock={id:entry.id,version:entry.version,platform:'win32-x64',python:'3.12',artifacts:[]};
 if(entry.kind==='npm'){
  lock.packageLock=JSON.parse(await readFile(packageDir+'/package-lock.json','utf8'));
  for(const [folder,pkg] of Object.entries(lock.packageLock.packages)){
   if(!folder)continue;
   if(!pkg.version||!/^https:\/\/registry\.npmjs\.org\//.test(pkg.resolved)||!/^sha512-/.test(pkg.integrity))throw Error('Unpinned npm dependency '+folder);
   lock.artifacts.push({name:folder,version:pkg.version,url:pkg.resolved,integrity:pkg.integrity});
  }
 }else{
  const freeze=execFileSync(base+'/runtimes/uv-0.13.1/uv.exe',['pip','freeze','--python',packageDir+'/venv/Scripts/python.exe'],{encoding:'utf8',windowsHide:true});
  for(const line of freeze.trim().split(/\r?\n/)){
   const match=/^([a-z0-9_.-]+)==([^\s]+)$/i.exec(line);if(!match)throw Error('Unpinned Python dependency '+line);
   const [,name,version]=match;
   let data;for(let attempt=0;attempt<3;attempt++){try{const r=await fetch('https://pypi.org/pypi/'+encodeURIComponent(name)+'/'+encodeURIComponent(version)+'/json',{signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error('PyPI '+r.status);data=await r.json();break;}catch(e){if(attempt===2)throw e;}}
   const ranked=data.urls.filter(f=>f.packagetype==='bdist_wheel'&&!f.yanked).map(f=>{
    const parts=f.filename.slice(0,-4).split('-');const [py,abi,platform]=parts.slice(-3);let rank=Infinity;
    for(const p of py.split('.'))for(const a of abi.split('.'))for(const s of platform.split('.')){const i=tags.indexOf(p+'-'+a+'-'+s);if(i>=0)rank=Math.min(rank,i);}
    return {file:f,rank};
   }).filter(x=>Number.isFinite(x.rank)).sort((a,b)=>a.rank-b.rank);
   if(!ranked.length)throw Error('No reviewed Windows wheel: '+name+'=='+version);
   const f=ranked[0].file;lock.artifacts.push({name,version,url:f.url,filename:f.filename,bytes:f.size,sha256:f.digests.sha256,license:data.info.license_expression??data.info.license??''});
  }
  lock.requirements=lock.artifacts.map(f=>f.name+'=='+f.version+' --hash=sha256:'+f.sha256).join('\n')+'\n';
 }
 await writeFile('tools/mcp-locks/'+entry.id+'.json',JSON.stringify(lock,null,2)+'\n');summary.push({id:entry.id,version:entry.version,dependencies:lock.artifacts.length});console.log(JSON.stringify(summary.at(-1)));
}
await writeFile('tools/mcp-locks/index.json',JSON.stringify(summary,null,2)+'\n');
