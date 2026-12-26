import {readFile,readdir,mkdir,copyFile,cp,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {verifyCanvasNotices} from './canvas-notices.mjs';
const root=process.cwd(), legal=path.join(root,'legal');
const adapterRoot=process.env.COSMOCODE_ADAPTER_OUTPUT || 'src-tauri/resources/adapters';
const read=async file=>(await readFile(file,'utf8')).replace(/^\uFEFF/,'');
const json=async file=>JSON.parse(await read(file));
const hash=async file=>createHash('sha256').update(await readFile(file)).digest('hex');
await mkdir(path.join(legal,'licenses'),{recursive:true});
const problems=[],npm=[],rust=[],assets=[];
const supplements=await json('legal/upstream/supplements.json');
async function extraNotices(id){return Promise.all(supplements.filter(row=>row.id===id).map(async row=>({file:'licenses/upstream/'+row.file,sha256:await hash('legal/upstream/'+row.file),source:row.url})));}
const licenseFile=/^(licen[sc]e|copying|notice|unlicense)([._-]|$)/i;
async function notices(folder,label,depth=0){
 const found=[];
 for(const entry of await readdir(folder,{withFileTypes:true}).catch(()=>[])){
  const source=path.join(folder,entry.name);
  if(entry.isFile()&&licenseFile.test(entry.name)){
   const dest=label+'_'+entry.name;
   await copyFile(source,path.join(legal,'licenses',dest));
   found.push({file:'licenses/'+dest,sha256:await hash(source)});
  }else if(entry.isDirectory()&&depth<2&&!['node_modules','.git','target','test','tests','examples'].includes(entry.name)){
   found.push(...await notices(source,label+'_'+entry.name,depth+1));
  }
 }
 return found;
}
function selected(license){
 if(license==='(MIT OR GPL-3.0-or-later)')return 'MIT';
 if(/\bOR\b/.test(license)&&/\bMIT\b/.test(license)&&!license.includes('AND'))return 'MIT';
 if(/^(MIT\/Apache-2.0|Apache-2.0\/MIT|Apache-2.0 \/ MIT)$/.test(license))return 'MIT';
 return license;
}
const lock=await json('package-lock.json');
for(const [location,info]of Object.entries(lock.packages)){
 if(!location.startsWith('node_modules/'))continue;
 const folder=path.join(root,location), metadata=await json(path.join(folder,'package.json')).catch(()=>null);
 const name=metadata?.name??location.split('node_modules/').at(-1);
 let license=metadata?.license??metadata?.licenses?.map(entry=>entry.type).join(' OR ')??info.license??'UNKNOWN';
 const texts=metadata?await notices(folder,'npm_'+name.replaceAll('/','_')+'_'+info.version):[];
 if(name==='png-js'&&info.version==='1.1.0'&&texts.length)license='MIT'; // Actual installed LICENSE: Devon Govett, MIT.
 if(name==='duck'&&info.version==='0.1.12'&&texts.length)license='BSD-2-Clause'; // Actual installed two-clause LICENSE.
 texts.push(...await extraNotices(name+'@'+info.version));
 if(name==='@modelcontextprotocol/server-filesystem'&&info.version==='2026.8.31')license='Apache-2.0 AND MIT';
 // The https npm placeholder contains no code; Node resolves https to its built-in module.
 const metadataOnly=name==='https'&&info.version==='1.0.0'&&!!metadata&&(await readdir(folder)).every(file=>file==='package.json');
 const scope=metadataOnly?'metadata-only package; no executable code':info.dev?'development':'runtime dependency (conservative)';
 if(metadata&&!info.dev&&!metadataOnly&&texts.length===0)problems.push(`${name}@${info.version}: no packaged license text; inspect upstream copyright and embedded notices`);

 if(license==='UNKNOWN'||license==='SEE LICENSE IN LICENSE')problems.push(`${name}@${info.version}: unresolved license declaration`);
 if(['@foliojs-fork/fontkit@1.9.2','dfa@1.2.0','brotli@1.3.3'].includes(name+'@'+info.version))problems.push(name+'@'+info.version+': MIT declaration and standard terms documented; original copyright notice remains unconfirmed'+(name.includes('fontkit')?'; borrowed HarfBuzz portions require exact source attribution':''));
 if(name==='brotli'&&info.version==='1.3.3')license='MIT AND Apache-2.0'; // Decoder files explicitly carry Google Apache headers.
 npm.push({name,version:info.version,scope,metadataOnly:!!metadataOnly,installed:!!metadata,declaredLicense:info.license??null,selectedLicense:selected(license),source:metadata?.repository??info.resolved??null,integrity:info.integrity??null,notices:texts});
}
const metadata=JSON.parse(execFileSync('cargo',['metadata','--offline','--format-version','1','--filter-platform','x86_64-pc-windows-msvc','--manifest-path','src-tauri/Cargo.toml'],{encoding:'utf8',windowsHide:true,maxBuffer:40*1024*1024}));
for(const pkg of metadata.packages){
 if(!pkg.source)continue;
 const folder=path.dirname(pkg.manifest_path),texts=await notices(folder,'rust_'+pkg.name+'_'+pkg.version);
 texts.push(...await extraNotices('rust:'+pkg.name+'@'+pkg.version));
 let sourceBundle=null;
 if(pkg.license?.includes('MPL-2.0')){
  sourceBundle='sources/'+pkg.name+'-'+pkg.version;
  await cp(folder,path.join(legal,sourceBundle),{recursive:true,filter:source=>!['.git','target'].includes(path.basename(source))});
 }
 if(!texts.length)problems.push(`${pkg.name}@${pkg.version}: inspect missing Rust license text`);
 rust.push({name:pkg.name,version:pkg.version,declaredLicense:pkg.license,selectedLicense:selected(pkg.license??'UNKNOWN'),source:pkg.repository,registrySource:pkg.source,notices:texts,sourceBundle,modifications:'No application patches to upstream source recorded; verify release build'});
}
for(const file of [path.join(adapterRoot,'node.exe'),path.join(adapterRoot,'rg.exe'),'tools/fonts/NotoEmoji.ttf']){
 try{assets.push({file:path.basename(file),sha256:await hash(file)});}catch{problems.push(`Missing release asset: ${file}`);}
}
for(const binary of ['node','rg']){
 const executable=path.join(adapterRoot,binary+'.exe');
 const version=execFileSync(path.resolve(executable),['--version'],{encoding:'utf8',windowsHide:true}).trim();
 const item=assets.find(asset=>asset.file===binary+'.exe');if(item)item.version=version;
 if(binary==='node'&&version!=='v24.13.1')problems.push('Bundled Node version differs from pinned v24.13.1 license; update upstream notice.');
 if(binary==='rg'&&!version.startsWith('ripgrep 15.2.0'))problems.push('Bundled ripgrep version differs from pinned 15.2.0 license; update upstream notice.');
}
const rgProvenance=await json('tools/ripgrep-provenance.json');
const rgAsset=assets.find(asset=>asset.file==='rg.exe');
if(rgAsset){
 rgAsset.provenance=rgProvenance;rgAsset.notices=[];
 if(rgAsset.sha256!==rgProvenance.binarySha256)problems.push('Bundled ripgrep hash does not match its source-build provenance.');
 if(rgProvenance.mode!=='source-build')problems.push('ripgrep dependency inventory is only verified for the controlled source build.');
 const embedded=await json(path.join(legal,rgProvenance.inventory));
 if(await hash(path.join(legal,rgProvenance.inventory))!==rgProvenance.inventorySha256||embedded.binarySha256!==rgAsset.sha256)throw Error('ripgrep inventory hash/binary mismatch');
 if(embedded.version.includes('features:+pcre2')||embedded.components.some(x=>x.name.includes('pcre2')))throw Error('Unexpected PCRE2 in source build inventory');
 const source=await json('tools/ripgrep-source-provenance.json');if(JSON.stringify(source)!==JSON.stringify(embedded.source))throw Error('ripgrep source provenance mismatch');
 for(const component of embedded.components){if(!component.notices.length)throw Error('Missing ripgrep component notice: '+component.name);for(const notice of component.notices){if(await hash(path.join(legal,notice.file))!==notice.sha256)throw Error('ripgrep notice hash mismatch: '+notice.file);rgAsset.notices.push(notice);}}
 for(const notice of embedded.runtimeNotices){if(await hash(path.join(legal,'upstream',path.basename(notice.file)))!==notice.sha256)throw Error('Rust runtime notice hash mismatch');rgAsset.notices.push(notice);}
 rgAsset.componentInventory=rgProvenance.inventory;rgAsset.componentCount=embedded.components.length;
}
await cp('tools/licenses',path.join(legal,'licenses','fonts'),{recursive:true});
await cp(path.join(legal,'upstream'),path.join(legal,'licenses','upstream'),{recursive:true});
await copyFile('LICENSE',path.join(legal,'LICENSE'));
await copyFile('NOTICE',path.join(legal,'NOTICE'));
const modelProvenance=await read('MODEL_PROVENANCE.md').catch(error=>{
 if(error.code==='ENOENT')return read(path.join(legal,'MODEL_PROVENANCE.md'));
 throw error;
});
await writeFile(path.join(legal,'MODEL_PROVENANCE.md'),modelProvenance);
const nodeProvenance=await json('tools/node-provenance.json');
const nodeAsset=assets.find(asset=>asset.file==='node.exe');
if(nodeAsset){nodeAsset.provenance=nodeProvenance;nodeAsset.notices=[{file:'licenses/upstream/node-LICENSE',sha256:await hash('legal/upstream/node-LICENSE')}];if(nodeAsset.sha256!==nodeProvenance.sha256)problems.push('Bundled Node hash differs from official '+nodeProvenance.version+' win-x64 checksum.');}
try {
 const canvas=await verifyCanvasNotices(adapterRoot);
 assets.push(...canvas.artifacts);
} catch(error) {
 problems.push('Canvas/Skia notice inventory: '+error.message);
}
const futureRequirements=['Before offering a hosted service, shared search credentials, centralized result redistribution, or a paid contractual product, review provider contracts, seller/contact information and applicable terms.'];
let serviceReview=null;
try {
 serviceReview=await json('legal/search-review.json');
 if(serviceReview.schemaVersion!==1||serviceReview.distribution!=='free-mit-desktop'||serviceReview.hostedService!==false||serviceReview.sharedSearchCredentials!==false)throw Error('Distribution profile requires a new review');
 const requiredReviewFiles=['tools/search-api.mjs','tools/search-state.mjs','legal/SEARCH-REPLACEMENT.md'];
 if(!Array.isArray(serviceReview.files)||requiredReviewFiles.some(file=>!serviceReview.files.some(record=>record.file===file&&/^[a-f0-9]{64}$/.test(record.sha256))))throw Error('Search review is missing required implementation records');
 for(const record of serviceReview.files)if(await hash(record.file)!==record.sha256)throw Error('Reviewed search file changed: '+record.file);
}catch(error){problems.push('Search service review: '+error.message);}
const voiceProvenance=await json('tools/whisper-provenance.json');
for(const binary of voiceProvenance.binaries){const file='src-tauri/resources/whisper/'+binary.name;const actual=await hash(file);if(actual!==binary.sha256)throw Error('Whisper binary SHA-256 mismatch: '+binary.name);assets.push({file:'whisper/'+binary.name,sha256:actual,provenance:voiceProvenance,notices:voiceProvenance.notices});}
for(const notice of voiceProvenance.notices)if(await hash(path.join(legal,notice.file))!==notice.sha256)throw Error('Whisper notice checksum mismatch');
const audioCppManifest=await json('src-tauri/src/audio_inference/audiocpp_runtime_manifest.json');
assets.push({file:'optional-download/audio.cpp',selectedLicense:'Apache-2.0 (audio.cpp); independent terms for runtime dependencies and downloaded weights',provenance:audioCppManifest,notices:[{file:'audio-cpp/LICENSE',sha256:await hash('legal/audio-cpp/LICENSE')},{file:'audio-cpp/README.md',sha256:await hash('legal/audio-cpp/README.md')}],specSha256:Object.fromEntries(await Promise.all(['stable_audio','ace_step','moss_soundeffect','heartmula','magenta_realtime_3','magenta_realtime_2'].map(async n=>[n,await hash('src-tauri/src/audio_inference/'+n+'_spec.json')]))),runtimeBundled:false,modelsBundled:false});
const report={schemaVersion:1,generatedAt:new Date().toISOString(),application:{name:'CosmoCode',license:'MIT',sourceDistribution:'public-permitted',distribution:'free-mit-desktop'},scope:'License and documented service-use checks for free desktop distribution; conservative dependency inventory, not a linker SBOM, full product verification, or legal clearance',platform:'x86_64-pc-windows-msvc',npm,rust,assets,serviceReview,futureRequirements,releaseReady:problems.length===0,releaseQuestions:[...new Set(problems)]};
await writeFile(path.join(legal,'inventory.json'),JSON.stringify(report,null,2)+'\n');
await writeFile(path.join(legal,'REPORT.md'),`# License audit\n\nGenerated: ${report.generatedAt}\n\nnpm lock entries: ${npm.length}; Rust packages: ${rust.length}.\n\nFree MIT desktop distribution checks: **${report.releaseReady?'PASS':'FAIL — unresolved items'}**.\n\nScope: dependency notices, pinned binary/source hashes, required source archives, and the documented search-service review. This conservative inventory includes development and other-platform packages. It does not certify code signing, clean-machine installation, all application functions, or every use of external content.\n\n## Unresolved distribution checks\n\n${report.releaseQuestions.length?report.releaseQuestions.map(x=>'- '+x).join('\n'):'None in this audit scope.'}\n\n## Search-service review\n\nSee [SEARCH-REPLACEMENT.md](SEARCH-REPLACEMENT.md) and [search-review.json](search-review.json) for sources, conditions, and implementation hashes. User-owned API contracts and publisher rights continue to apply.\n\n## Future offerings\n\n${futureRequirements.map(x=>'- '+x).join('\n')}\n\nThese future conditions do not block the current free desktop distribution.\n\nRecords: [inventory.json](inventory.json), licenses/, sources/, and [canvas/](canvas/README.md). No inference is run by this audit.\n`);
for(const group of [npm,rust])for(const item of group)for(const notice of item.notices){const actual=await hash(path.join(legal,notice.file));if(actual!==notice.sha256)throw Error('License copy hash mismatch: '+notice.file);}
await cp(legal,'src-tauri/resources/legal',{recursive:true});
console.log(`License inventory: ${npm.length} npm entries, ${rust.length} Rust packages; ${report.releaseQuestions.length} release questions. See legal/REPORT.md.`);
if(process.argv.includes('--strict')&&!report.releaseReady)process.exitCode=1;
