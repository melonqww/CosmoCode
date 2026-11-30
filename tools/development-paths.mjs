import path from 'node:path';
import {lstat,realpath} from 'node:fs/promises';
export const within=(root,file)=>{const rel=path.relative(root,file);return rel===''||rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);};
export const versionKey=file=>path.resolve(file).replaceAll('\\','/').toLowerCase();
// Unlike realpath-only checks, reject links inside the workspace as well.
export async function safeDevelopmentPath(roots,target){
 if(!roots.length||typeof target!=='string'||!target.trim()||target.includes('\0'))throw Error('Нужен путь внутри подключённой папки проекта.');
 const canonical=await Promise.all(roots.map(root=>realpath(root)));
 const file=path.resolve(canonical[0],target),root=canonical.filter(root=>within(root,file)).sort((a,b)=>b.length-a.length)[0];
 if(!root)throw Error('Путь находится вне разрешённых папок проекта: '+target);
 let current=root;
 for(const part of path.relative(root,file).split(path.sep).filter(Boolean)){
  if(process.platform==='win32'&&(/[<>:"|?*]/.test(part)||/[. ]$/.test(part)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))throw Error('Недопустимый путь Windows (device/stream/alias): '+part);
  current=path.join(current,part);
  try{if((await lstat(current)).isSymbolicLink())throw Error('Символические ссылки и junction не поддерживаются: '+current);}catch(error){if(error.code!=='ENOENT')throw error;}
 }
 return file;
}
