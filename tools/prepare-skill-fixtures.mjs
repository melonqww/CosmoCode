import {readFile,writeFile,mkdir,access} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
const catalog=JSON.parse(await readFile('tools/skill-catalog.json','utf8'));
const missing=[];
for(const skill of catalog)for(const file of skill.files){
 if(!/^[a-z0-9-]+$/.test(skill.id)||!/^[0-9a-f]{40}$/.test(skill.revision)||file.path.split('/').some(part=>!part||part==='.'||part==='..')||file.path.includes('\\'))throw Error('Unsafe fixture path');
 const target=path.resolve('tests/.skills-fixtures',skill.id,file.path);
 try{await access(target);}catch{missing.push({skill,file,target});}
}
let next=0;
await Promise.all(Array.from({length:4},async()=>{while(next<missing.length){const {skill,file,target}=missing[next++];
 const source=file.source??`${skill.folder}/${file.path}`;
 const url=`https://raw.githubusercontent.com/${skill.repository}/${skill.revision}/${source.split('/').map(encodeURIComponent).join('/')}`;
 const response=await fetch(url,{signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error(`${response.status}: ${skill.id}/${file.path}`);
 const bytes=Buffer.from(await response.arrayBuffer());
 if(bytes.length!==file.bytes||createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw Error(`Fixture integrity mismatch: ${skill.id}/${file.path}`);
 await mkdir(path.dirname(target),{recursive:true});await writeFile(target,bytes,{flag:'wx'});
}}));
console.log(`Verified and prepared ${missing.length} missing pinned skill fixture files; no skill was installed or executed.`);
