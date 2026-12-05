import {readFile,writeFile,mkdir,rename,lstat} from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import skills from './skill-catalog.json' with {type:'json'};
import mcps from './mcp-catalog.json' with {type:'json'};

let githubRetryAfter=0;
export async function json(url,deadline){const github=String(url).startsWith('https://api.github.com/');if(github&&Date.now()<githubRetryAfter)throw Error('GitHub временно ограничил проверки. Повторим после '+new Date(githubRetryAfter).toISOString());const r=await fetch(url,{headers:{'User-Agent':'CosmoCode/0.1','Accept':'application/json'},signal:requestSignal(deadline)});if(github&&(r.status===429||r.status===403&&r.headers.get('x-ratelimit-remaining')==='0')){githubRetryAfter=Math.max(Date.now()+60000,Number(r.headers.get('x-ratelimit-reset')||0)*1000);throw Error('GitHub временно ограничил проверки. Повторим после '+new Date(githubRetryAfter).toISOString())}if(!r.ok)throw Error('Source HTTP '+r.status);return r.json();}
const requestSignal=deadline=>deadline?AbortSignal.any([deadline,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000);
async function mapLimited(items,limit,worker){const results=new Array(items.length);let index=0;await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(index<items.length){const current=index++;results[current]=await worker(items[current]);}}));return results;}
const catalogRevision=createHash('sha256').update(JSON.stringify({skills,mcps})).digest('hex');
export async function loadSources(root){try{const state=JSON.parse(await readFile(path.join(root,'catalog.json'),'utf8'));if(state.catalogRevision!==catalogRevision)state.checkedAt=0;state.catalogRevision=catalogRevision;state.skills=skills.map(source=>{const saved=state.skills.find(s=>s.id===source.id&&s.repository===source.repository&&(s.folder===source.folder||s.folder?.split('/').at(-1)===source.folder.split('/').at(-1)));return saved?{...source,...saved,name:source.name,description:source.description}:source;});state.mcps=mcps.map(source=>{const saved=state.mcps.find(s=>s.id===source.id&&s.version===source.version);return {...saved,...source};});return state;}catch(e){if(e.code!=='ENOENT')throw e;return {skills,mcps,checkedAt:0,errors:[],catalogRevision};}}
export async function saveSources(root,state){await mkdir(root,{recursive:true});if((await lstat(root)).isSymbolicLink())throw Error('Linked catalog folder is not supported');const file=path.join(root,'catalog.json');const meta=await lstat(file).catch(()=>null);if(meta?.isSymbolicLink())throw Error('Linked catalog is not supported');const pending=file+'.pending-'+randomUUID();await writeFile(pending,JSON.stringify(state,null,2),{flag:'wx'});await rename(pending,file);}
export async function resolveSkill(source,deadline){
 if(deadline?.aborted)throw Error('Время проверки истекло');
 const isRoot=source.folder==='.';
 if(!/^[\w.-]+\/[\w.-]+$/.test(source.repository)||!source.folder||(!isRoot&&(source.folder.split('/').some(p=>!p||p==='..'||p==='.')||source.folder.includes('\\'))))throw Error('Invalid GitHub skill source');
 const repo='https://api.github.com/repos/'+source.repository;
 const commits=await json(repo+'/commits?path='+encodeURIComponent(isRoot?'SKILL.md':source.folder)+'&per_page=1',deadline);const revision=commits[0]?.sha;if(!/^[a-f0-9]{40}$/.test(revision))throw Error('Skill commit not found');
 if(revision===source.revision||revision===source.checkedCommit)return source;
 const tree=await json(repo+'/git/trees/'+revision+'?recursive=1',deadline);if(tree.truncated)throw Error('Repository tree is incomplete');
 let folder=source.folder;
 let selected=isRoot
  ? tree.tree.filter(f=>f.type==='blob'&&(f.path==='SKILL.md'||f.path===source.licenseSource||/^licen[sc]e(\.txt|\.md)?$/i.test(f.path)))
  : tree.tree.filter(f=>f.type==='blob'&&f.path.startsWith(folder+'/'));
 if(!isRoot&&!selected.some(file=>file.path===folder+'/SKILL.md')){
  const suffix='/'+source.folder.split('/').at(-1)+'/SKILL.md';
  const moved=tree.tree.filter(file=>file.type==='blob'&&file.mode!=='120000'&&file.path.endsWith(suffix));
  if(moved.length!==1)throw Error('Skill folder moved; no unique SKILL.md found');
  folder=moved[0].path.slice(0,-'/SKILL.md'.length);return resolveSkill({...source,folder,checkedCommit:undefined},deadline);
 }
 const license=source.licenseSource;if(license&&!isRoot&&!license.startsWith(source.folder+'/')){const f=tree.tree.find(f=>f.path===license);if(!f)throw Error('License source unavailable');selected.push(f);}
 if(!selected.length||selected.length>128||selected.some(f=>f.mode==='120000'||! /\.(md|txt|json|ts|sh|py|xml|html|js|cjs)$/i.test(f.path)&&!/^licen[sc]e/i.test(path.posix.basename(f.path)))||selected.reduce((n,f)=>n+f.size,0)>2*1024*1024)throw Error('Skill resources require review');
 const files=[];for(const f of selected){const r=await fetch('https://raw.githubusercontent.com/'+source.repository+'/'+revision+'/'+f.path,{signal:requestSignal(deadline)});if(!r.ok)throw Error('Skill resource unavailable');const b=Buffer.from(await r.arrayBuffer());if(b.length!==f.size||createHash('sha1').update(Buffer.concat([Buffer.from('blob '+b.length+'\0'),b])).digest('hex')!==f.sha)throw Error('Git blob mismatch');new TextDecoder('utf-8',{fatal:true}).decode(b);files.push({path:!isRoot&&f.path.startsWith(folder+'/')?f.path.slice(folder.length+1):path.posix.basename(f.path),source:f.path,bytes:b.length,sha256:createHash('sha256').update(b).digest('hex')});}
 if(!files.some(f=>f.path==='SKILL.md')||new Set(files.map(f=>f.path.toLowerCase())).size!==files.length)throw Error('SKILL.md missing or duplicate resources');
 if(folder===source.folder&&files.length===(source.files??[]).length&&files.every(file=>(source.files??[]).some(old=>old.path===file.path&&old.source===file.source&&old.sha256===file.sha256)))return {...source,checkedCommit:revision};
 return {...source,folder,revision,checkedCommit:revision,files};
}
export async function checkSources(input){
 const state=await loadSources(input.root);if(input.cachedOnly){await saveSources(input.root,state);return state;}if(!input.force&&(Date.now()<Number(state.retryAfter??0)||Date.now()-state.checkedAt<(state.errors?.length?10*60000:24*3600000)))return state;
 const errors=[];const deadline=AbortSignal.timeout(60000);
 const nextSkillsPromise=mapLimited(state.skills,3,async source=>{try{return await resolveSkill(source,deadline);}catch(e){errors.push({id:source.id,error:String(e)});return source;}});
 const nextMcpsPromise=mapLimited(state.mcps,3,async source=>{try{
  if(deadline.aborted)throw Error('Время проверки истекло');
  let version=source.version,integrity=source.integrity;
  if(source.kind==='npm'){const data=await json('https://registry.npmjs.org/'+encodeURIComponent(source.package)+'/latest',deadline);version=data.version;integrity=data.dist.integrity;}
  if(source.kind==='python'){const data=await json('https://pypi.org/pypi/'+encodeURIComponent(source.package)+'/json',deadline);version=data.info.version;}
  let latestArchive=source.latestArchive;
  if(source.kind==='github'){
   const release=await json('https://api.github.com/repos/'+source.repository+'/releases/latest',deadline);const asset=release.assets?.find(a=>/Windows_x86_64\.zip$/i.test(a.name));if(!asset)throw Error('Windows x64 release not found');
   const sha256=asset.digest?.replace(/^sha256:/,'');if(!/^[a-f0-9]{64}$/.test(sha256??''))throw Error('Release has no SHA256 digest; previous version retained');
   version=release.tag_name.replace(/^v/,'');latestArchive={url:asset.browser_download_url,sha256};
  }
  return {...source,latestVersion:version,latestIntegrity:integrity,latestArchive};
 }catch(e){errors.push({id:source.id,error:String(e)});return source;}});
 const [nextSkills,nextMcps]=await Promise.all([nextSkillsPromise,nextMcpsPromise]);
 const next={skills:nextSkills,mcps:nextMcps,checkedAt:Date.now(),errors,catalogRevision,retryAfter:githubRetryAfter};await saveSources(input.root,next);return next;
}
