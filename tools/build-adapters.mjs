import {prepareWhisper} from "./prepare-whisper.mjs";
import { execFileSync } from "node:child_process";
import {build} from "esbuild";
import {mkdir,copyFile,readdir,readFile,writeFile,cp,rm} from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import {prepareRipgrep} from "./prepare-ripgrep.mjs";
await prepareWhisper();
const out=process.env.COSMOCODE_ADAPTER_OUTPUT || "src-tauri/resources/adapters";
await mkdir(out+"/licenses",{recursive:true});
const banner='import { createRequire as photonCreateRequire } from "node:module"; const require = photonCreateRequire(import.meta.url);';
for(const [entry,name] of [["tools/local-mcp-host.mjs","local-mcp-host"],["tools/development-worker.mjs","development-worker"],["tools/process-host.mjs","process-host"],["tools/adapter.mjs","adapter"],["tools/browser-worker.mjs","browser-worker"],["node_modules/@modelcontextprotocol/server-filesystem/dist/index.js","filesystem"]]){
 await build({entryPoints:[entry],outfile:out+"/"+name+".mjs",bundle:true,platform:"node",target:"node24",format:"esm",banner:{js:banner},external:["canvas","@napi-rs/canvas","pdfjs-dist","pdfjs-dist/*","mammoth"]});
}
await copyFile('tools/windows-ocr.ps1', path.join(out, 'windows-ocr.ps1'));
const {createRequire,isBuiltin}=await import('node:module');
const visited=new Set();
const lockPackages=JSON.parse(await readFile('package-lock.json','utf8')).packages;
async function copyRuntimePackage(name,from=path.resolve('package.json')){
 if(isBuiltin(name))return;
 const resolver=createRequire(from);let folder;
 for(const candidate of resolver.resolve.paths(name)??[]){const target=path.join(candidate,name);try{const metadata=JSON.parse(await readFile(path.join(target,'package.json'),'utf8'));if(metadata.name===name){folder=target;break;}}catch{}}
 if(!folder)throw new Error('Cannot locate runtime package '+name);
 if(visited.has(folder))return;visited.add(folder);
 const relative=path.relative(process.cwd(),folder);if(!relative.startsWith('node_modules'+path.sep))throw new Error('Runtime package is outside node_modules');
 await cp(folder,path.join(out,relative),{recursive:true,filter:source=>source===folder||path.basename(source)!=='node_modules'});
 const metadata=JSON.parse(await readFile(path.join(folder,'package.json'),'utf8'));
 for(const dependency of Object.keys(metadata.dependencies??{}))await copyRuntimePackage(dependency,path.join(folder,'package.json'));
 for(const dependency of Object.keys(metadata.optionalDependencies??{})){const finder=createRequire(path.join(folder,'package.json'));if((finder.resolve.paths(dependency)??[]).some(candidate=>Object.keys(lockPackages).some(key=>path.resolve(key)===path.join(candidate,dependency)))){try{await copyRuntimePackage(dependency,path.join(folder,'package.json'));}catch(error){if(error.message.startsWith('Cannot locate runtime package'))continue;throw error;}}}
}
await copyRuntimePackage('pdfjs-dist');
await copyRuntimePackage('mammoth');
await copyRuntimePackage('exceljs');
await copyRuntimePackage('typescript-language-server');
await copyRuntimePackage('typescript');
await copyRuntimePackage('@napi-rs/canvas');
// Remove stale copied packages after dependency removal; restrict deletion to adapter runtime.
const runtimeRoot=path.resolve(out,'node_modules');
const retained=new Set([...visited].map(folder=>path.resolve(out,path.relative(process.cwd(),folder))));
async function pruneRuntime(parent){for(const entry of await readdir(parent,{withFileTypes:true}).catch(()=>[])){if(!entry.isDirectory())continue;const folder=path.resolve(parent,entry.name);if(!folder.startsWith(runtimeRoot+path.sep))throw Error('Unsafe runtime cleanup path');if(entry.name.startsWith('@')){await pruneRuntime(folder);continue;}if(!retained.has(folder))await rm(folder,{recursive:true,force:true});}}
await pruneRuntime(runtimeRoot);
for(const relative of ['fonts/NotoEmoji.ttf','licenses/NotoEmoji-OFL.txt','licenses/Roboto-LICENSE.txt']){const target=path.resolve(out,relative);if(!target.startsWith(path.resolve(out)+path.sep))throw Error('Unsafe asset cleanup path');await rm(target,{force:true});}
const nodeProvenance=JSON.parse(await readFile('tools/node-provenance.json','utf8'));
const nodeBytes=await readFile(process.execPath);
if(createHash('sha256').update(nodeBytes).digest('hex')!==nodeProvenance.sha256)throw Error('Build requires verified official '+nodeProvenance.version+' win-x64 runtime: '+nodeProvenance.url);
// Windows locks running executables. A verified identical runtime needs no
// replacement; do not disrupt app-owned MCP/worker processes during a build.
const existingNode=await readFile(out+'/node.exe').catch(()=>null);
if(!existingNode||createHash('sha256').update(existingNode).digest('hex')!==nodeProvenance.sha256)await writeFile(out+'/node.exe',nodeBytes);
await prepareRipgrep(out+"/rg.exe");
const lock=JSON.parse(await readFile("package-lock.json","utf8"));const notices=[];
for(const [folder,metadata] of Object.entries(lock.packages)){
 if(!folder.startsWith("node_modules/"))continue;
 const name=folder.replace(/^node_modules\//,"");const files=await readdir(folder).catch(()=>[]);
 const licenses=files.filter(f=>/^(licen[sc]e|copying|notice)(\.|$)/i.test(f));
 for(const file of licenses)await copyFile(path.join(folder,file),out+"/licenses/"+name.replaceAll("/","_")+"_"+file);
 notices.push({name,version:metadata.version,license:metadata.license,files:licenses});
}
await writeFile(out+"/licenses/dependencies.json",JSON.stringify(notices,null,2));
execFileSync(process.execPath,["tools/audit-licenses.mjs"],{stdio:"inherit",windowsHide:true});
console.log("Adapter bundles and dependency licenses prepared.");


