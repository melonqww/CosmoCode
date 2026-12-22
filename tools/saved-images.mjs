import path from 'node:path';
import {realpath,stat,open} from 'node:fs/promises';
export const imageReference=id=>'cosmocode-image:'+encodeURIComponent(id);
const within=(root,file)=>{const rel=path.relative(root,file);return rel!==''&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);};
export async function savedImagePath(input,source){
 if(!source.startsWith('cosmocode-image:'))return null;
 const id=decodeURIComponent(source.slice('cosmocode-image:'.length));let root,file;
 if(id.startsWith('library-upload:')){const key=id.slice(15);if(!/^\d{1,40}$/.test(key))throw Error('Invalid saved image ID.');root=await realpath(input.libraryUploadDir);file=await realpath(path.join(root,key,'content'));if(path.dirname(path.dirname(file)).toLowerCase()!==root.toLowerCase())throw Error('Image is outside upload storage.');}
 else {if(!input.imageDir||path.isAbsolute(id)||id.split(/[\\/]/).some(p=>!p||p==='.'||p==='..'))throw Error('Invalid saved image ID.');root=await realpath(input.imageDir);file=await realpath(path.join(root,id));if(!within(root,file))throw Error('Image is outside image storage.');}
 const meta=await stat(file);if(!meta.isFile()||meta.size>40*1024*1024)throw Error('Saved image file is missing or too large.');
 const handle=await open(file,'r');const header=Buffer.alloc(12);let bytesRead;try{({bytesRead}=await handle.read(header,0,12,0));}finally{await handle.close();}
 const raster=header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||(header[0]===255&&header[1]===216&&header[2]===255)||(header.subarray(0,4).toString()==='RIFF'&&header.subarray(8,12).toString()==='WEBP')||['GIF87a','GIF89a'].includes(header.subarray(0,6).toString());
 if(bytesRead<6||!raster)throw Error('Only raster saved images can be embedded in documents.');return file;
}
