import {readFile,writeFile,mkdir,readdir,copyFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {homedir} from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const run=args=>execFileSync('cargo',args,{encoding:'utf8',windowsHide:true,maxBuffer:20000000});
export async function prepareRipgrep(destination){
 const source=JSON.parse(await readFile('tools/ripgrep-source-provenance.json','utf8'));
 const cache='tools/vendor/ripgrep-source.zip';let bytes=await readFile(cache).catch(()=>null);
 if(!bytes){const response=await fetch(source.archiveUrl,{signal:AbortSignal.timeout(120000)});if(!response.ok)throw Error('ripgrep source download failed: '+response.status);bytes=Buffer.from(await response.arrayBuffer());}
 if(sha(bytes)!==source.archiveSha256)throw Error('ripgrep source archive SHA-256 mismatch');
 const zip=await JSZip.loadAsync(bytes);const root=path.resolve('tools/vendor/ripgrep-source');await mkdir(root,{recursive:true});
 for(const entry of Object.values(zip.files)){if(entry.dir)continue;const relative=entry.name.split('/').slice(1).join('/');const file=path.resolve(root,relative);if(!file.startsWith(root+path.sep))throw Error('Unsafe source archive path');await mkdir(path.dirname(file),{recursive:true});await writeFile(file,await entry.async('nodebuffer'));}
 await writeFile(cache,bytes);
 const runtime=JSON.parse(await readFile('tools/rust-runtime-provenance.json','utf8'));
 const toolchain=execFileSync('rustc',['-vV'],{encoding:'utf8',windowsHide:true});if(!toolchain.includes('commit-hash: '+runtime.commit))throw Error('Update Rust runtime notices before changing the pinned build toolchain');
 if(!toolchain.includes('host: x86_64-pc-windows-msvc'))throw Error('ripgrep build requires x86_64-pc-windows-msvc Rust host');
 const manifest=path.join(root,'Cargo.toml');
 execFileSync('cargo',['build','--locked','--release','--no-default-features','--manifest-path',manifest],{stdio:'inherit',windowsHide:true});
 const tree=run(['tree','--locked','--offline','--manifest-path',manifest,'--target','x86_64-pc-windows-msvc','--edges','normal,build','--prefix','none','--format','{p}|{l}|{r}']);
 const registryRoot=path.join(process.env.CARGO_HOME??path.join(homedir(),'.cargo'),'registry','src');const registries=await readdir(registryRoot);
 const folder='legal/ripgrep';await mkdir(folder+'/licenses',{recursive:true});const components=[];const seen=new Set();
 async function collect(dir,label,depth=0){const notices=[];for(const entry of await readdir(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isFile()&&/^(licen[sc]e|copying|notice|copyright|unlicense)([._-]|$)/i.test(entry.name)){const out=label+'_'+entry.name;await copyFile(file,folder+'/licenses/'+out);notices.push({file:'ripgrep/licenses/'+out,sha256:sha(await readFile(file))});}else if(entry.isDirectory()&&depth<2&&!['target','tests','test','.git','src','benches','examples'].includes(entry.name))notices.push(...await collect(file,label+'_'+entry.name,depth+1));}return notices;}
 for(const line of tree.trim().split(/\r?\n/)){const [pkg,license,repository]=line.split('|');const match=pkg.match(/^([\w-]+) v([^\s]+)/);if(!match)throw Error('Unexpected cargo tree row');const [,name,version]=match;const id=name+'@'+version;if(seen.has(id))continue;seen.add(id);if(name.includes('pcre2'))throw Error('Unexpected PCRE2 in default build');
 let dir;const local=pkg.match(/\((.+)\)/);if(local)dir=local[1];else for(const registry of registries){const candidate=path.join(registryRoot,registry,name+'-'+version);if(await readFile(path.join(candidate,'Cargo.toml')).then(()=>true,()=>false)){dir=candidate;break;}}
 if(!dir)throw Error('Cannot locate crate source '+id);const notices=await collect(dir,id);if(!notices.length)throw Error('Missing crate notices '+id);
 const checksum=await readFile(path.join(dir,'.cargo-checksum.json'),'utf8').then(JSON.parse,()=>null);
 components.push({name,version,declaredLicense:license,selectedLicense:name==='encoding_rs'?'MIT AND BSD-3-Clause':/MIT/.test(license)&&!license.includes('AND')?'MIT':license,repository:repository.replace(/ \(\*\)$/,''),registryChecksum:checksum?.package??null,source:local?'pinned ripgrep source archive':'crates.io package',notices});
 }
 const binary=await readFile(path.join(root,'target/release/rg.exe'));const version=execFileSync(path.join(root,'target/release/rg.exe'),['--version'],{encoding:'utf8',windowsHide:true}).trim();if(!version.startsWith('ripgrep '+source.version)||version.includes('features:+pcre2'))throw Error('Unexpected ripgrep build features');
 for(const notice of runtime.notices){if(sha(await readFile('legal/upstream/'+notice.file))!==notice.sha256)throw Error('Rust runtime notice hash mismatch');}
 const runtimeNotices=runtime.notices.map(x=>({file:'licenses/upstream/'+x.file,sha256:x.sha256}));
 const inventory={schemaVersion:1,generatedAt:new Date().toISOString(),source,toolchain,runtimeNotices,command:'cargo build --locked --release --no-default-features',platform:'x86_64-pc-windows-msvc',scope:'Active normal/build Cargo dependency closure for Windows; no dev dependencies or PCRE2. Compiler/runtime notices are packaged separately.',components,binarySha256:sha(binary),version};
 await writeFile(folder+'/inventory.json',JSON.stringify(inventory,null,2)+'\n');await writeFile(folder+'/Cargo.lock',await readFile(path.join(root,'Cargo.lock')));
 const provenance={version:source.version,platform:inventory.platform,mode:'source-build',source,binarySha256:inventory.binarySha256,inventory:'ripgrep/inventory.json',inventorySha256:sha(await readFile(folder+'/inventory.json')),toolchain,embeddedDependencyInventory:'Active Cargo normal/build closure with copied full notices; PCRE2 disabled'};
 await writeFile('tools/ripgrep-provenance.json',JSON.stringify(provenance,null,2)+'\n');await writeFile('legal/upstream/ripgrep-provenance.json',JSON.stringify(provenance,null,2)+'\n');const existing=await readFile(destination).catch(()=>null);if(!existing||sha(existing)!==sha(binary))await writeFile(destination,binary);
 console.log('Source-built ripgrep with notices for '+components.length+' components.');
}
