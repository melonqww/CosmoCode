import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
const records=[];
async function save(id,urls){for(const url of urls){try{const res=await fetch(url);if(!res.ok)continue;const body=await res.text();if(!/Permission is hereby granted|TERMS AND CONDITIONS|Redistribution and use|Mozilla Public License|licensed for use/i.test(body))continue;const file=id.replace(/[^a-zA-Z0-9._@-]/g,'_')+'_'+new URL(url).pathname.split('/').at(-1);await writeFile('legal/upstream/'+file,body);records.push({id,file,url,retrievedAt:new Date().toISOString()});return true;}catch{}}return false;}
for(const name of ['@foliojs-fork/fontkit','@modelcontextprotocol/server-filesystem','@napi-rs/canvas','@nodable/entities','brotli','dfa']){
 const pkg=JSON.parse(await readFile('node_modules/'+name+'/package.json','utf8'));
 const meta=await (await fetch('https://registry.npmjs.org/'+encodeURIComponent(name)+'/'+pkg.version)).json();
 const repo=(meta.repository?.url??'').match(/github.com[/:]([^/]+\/[^/#]+?)(?:\.git)?$/)?.[1];
 if(!repo||!meta.gitHead){console.log('No exact source commit:',name);continue;}
 const prefix=`https://raw.githubusercontent.com/${repo}/${meta.gitHead}/`;
 const found=await save(name+'@'+pkg.version,['LICENSE','LICENSE.md','LICENSE.txt','LICENSE-MIT','license'].map(x=>prefix+x));
 console.log(name,meta.gitHead,found?'license recorded':'license unresolved');
 if(name==='brotli'&&found){await save(name+'@'+pkg.version+':decoder',['https://raw.githubusercontent.com/google/brotli/master/LICENSE']);}
}
for(const name of ['hash.js','isarray']){
 const pkg=JSON.parse(await readFile('node_modules/'+name+'/package.json','utf8'));
 const file=(name+'@'+pkg.version).replaceAll('/','_')+'_README-license.md';
 const body=await readFile('node_modules/'+name+'/README.md','utf8');
 await writeFile('legal/upstream/'+file,body.slice(body.search(/(?:####|##) LICENSE|## License/)));
 records.push({id:name+'@'+pkg.version,file,url:'installed package README.md',retrievedAt:new Date().toISOString()});
}
const canvas=records.find(x=>x.id==='@napi-rs/canvas@1.0.10');
if(canvas)records.push({...canvas,id:'@napi-rs/canvas-win32-x64-msvc@1.0.10',note:'Wrapper license only; Skia and binary attribution remain unresolved'});
const cargo=JSON.parse(execFileSync('cargo',['metadata','--offline','--format-version','1','--filter-platform','x86_64-pc-windows-msvc','--manifest-path','src-tauri/Cargo.toml'],{encoding:'utf8',windowsHide:true,maxBuffer:40*1024*1024}));
for(const name of ['alloc-stdlib','defmt-parser','selectors','tauri-plugin','webview2-com','webview2-com-macros','webview2-com-sys']){
 const pkg=cargo.packages.find(x=>x.name===name);if(!pkg)continue;
 const info=JSON.parse(await readFile(path.join(path.dirname(pkg.manifest_path),'.cargo_vcs_info.json'),'utf8').catch(()=>'{}'));
 const repo=pkg.repository?.match(/github.com[/:]([^/]+\/[^/#]+?)(?:\.git)?$/)?.[1];
 if(!repo||!info.git?.sha1)continue;
 const prefix=`https://raw.githubusercontent.com/${repo}/${info.git.sha1}/`;
 for(const suffix of ['LICENSE','LICENSE-MIT','LICENSE-APACHE','LICENSE-MPL','LICENSE_APACHE','LICENSE_MIT','LICENSE.txt'])await save('rust:'+name+'@'+pkg.version,[prefix+suffix, prefix+(info.path_in_vcs?info.path_in_vcs+'/':'')+suffix]);
}
await writeFile('legal/upstream/supplements.json',JSON.stringify(records,null,2)+'\n');
