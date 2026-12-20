import {buildCatalog} from '../adapter/catalog.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,copyFile,readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {build} from 'esbuild';
const parent=path.resolve('Architecture/validation');await mkdir(parent,{recursive:true});
const directory=await mkdtemp(path.join(parent,'adapter-modules-'));
const bundle=path.join(directory,'adapter.mjs');
await build({entryPoints:['tools/adapter.mjs'],outfile:bundle,bundle:true,platform:'node',target:'node24',format:'esm',banner:{js:'import {createRequire as adapterCreateRequire} from "node:module";const require=adapterCreateRequire(import.meta.url);'},external:['canvas','@napi-rs/canvas','pdfjs-dist','pdfjs-dist/*','mammoth']});
await copyFile('src-tauri/resources/adapters/filesystem.mjs',path.join(directory,'filesystem.mjs'));
process.argv[2]='--library';const {runAdapter}=await import(pathToFileURL(bundle).href);
const root=path.join(directory,'project');await mkdir(root);await writeFile(path.join(root,'sample.txt'),'MODULE_MARKER\nsecond line\n');
const key='synthetic-private-key-must-not-escape';
const config={files:true,code:true,web:true,pages:true,pdf:true,docx:true,pptx:true,xlsx:true,search_api_key:key,apiKey:key};
const input={config,roots:[root],searchReady:true};
const catalog=await runAdapter({...input,action:'catalog'});
const names=catalog.tools.map(tool=>tool.function.name);
assert.deepEqual(names,['create_document','edit_document','read_word_document','create_spreadsheet','read_spreadsheet','edit_spreadsheet','convert_document','read_text_file','read_multiple_files','write_file','edit_file','create_directory','list_directory','search_files','get_file_info','delete_path','run_command','read_document','code_search','process_session','code_intelligence','apply_patch','read_web_page','web_search','news_search','image_search']);
assert(!JSON.stringify(catalog).includes(key));
for(const tool of catalog.tools){assert.equal(tool.type,'function');assert(tool.function.description.length>20);assert(!/[А-Яа-яЁё]/.test(tool.function.description));assert.equal(tool.function.parameters.type,'object');}
console.log('PASS complete bundled adapter catalog retains 26 tools, English descriptions and no configured keys');
const disabled=await runAdapter({...input,action:'catalog',config:{},roots:[]});assert.deepEqual(disabled.tools,[]);
const gated=await runAdapter({...input,action:'catalog',searchReady:false});assert(!gated.tools.some(t=>t.function.name==='web_search'));assert(gated.status.length);
console.log('PASS capability switches remove unavailable tools without disabling unrelated catalog entries');
const degraded=await buildCatalog(input,async()=>{throw Error('transport failure '+key);});
assert(degraded.tools.some(t=>t.function.name==='create_document'));
assert(degraded.tools.some(t=>t.function.name==='web_search'));
assert(!degraded.tools.some(t=>t.function.name==='write_file'));
assert(!degraded.tools.some(t=>t.function.name==='run_command'));
assert(degraded.status.some(message=>message.includes('Filesystem integration unavailable')));
assert(!JSON.stringify(degraded).includes(key));
console.log('PASS failed filesystem discovery preserves independent capabilities without exposing transport errors or keys');
const read=await runAdapter({...input,action:'execute',name:'read_text_file',args:{path:'sample.txt',startLine:1,lineCount:1}});assert(JSON.stringify(read).includes('MODULE_MARKER'));assert(!JSON.stringify(read).includes('second line'));
const outside=path.join(directory,'private.txt');await writeFile(outside,'PRIVATE_OUTSIDE_MARKER');
await assert.rejects(()=>runAdapter({...input,action:'execute',name:'read_text_file',args:{path:outside}}),error=>!error.message.includes(key)&&!error.message.includes('PRIVATE_OUTSIDE_MARKER'));
await assert.rejects(()=>runAdapter({...input,action:'execute',name:'write_file',mode:'confirm',args:{path:'sample.txt',content:'not authorized'}}));assert((await readFile(path.join(root,'sample.txt'),'utf8')).startsWith('MODULE_MARKER'));
await assert.rejects(()=>runAdapter({...input,action:'execute',name:'read_web_page',args:{url:'http://127.0.0.1:11434/api/tags'}}));
console.log('PASS actual bounded file read works; outside reads, unapproved writes and private web targets are blocked');
const cli=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[bundle],{windowsHide:true,stdio:['pipe','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);child.on('error',reject);child.on('close',code=>resolve({code,stdout,stderr}));child.stdin.end(JSON.stringify({...input,action:'execute',name:'read_text_file',args:{path:'sample.txt',startLine:2,lineCount:1}}));});
assert.equal(cli.code,0,cli.stderr);const response=JSON.parse(cli.stdout);assert(response.ok);assert(JSON.stringify(response.result).includes('second line'));assert(!cli.stdout.includes(key));
console.log('PASS standalone bundled CLI preserves one JSON response and resolves adjacent filesystem resources');

for (const raw of [JSON.stringify({action: {apiKey:key}}), '{"apiKey":"'+key+'" BAD_JSON']) {
 const malformed=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[bundle],{windowsHide:true,stdio:['pipe','pipe','pipe']});let stdout='';child.stdout.on('data',d=>stdout+=d);child.on('error',reject);child.on('close',code=>resolve({code,stdout}));child.stdin.end(raw);});
 assert.equal(malformed.code,1);assert.equal(JSON.parse(malformed.stdout).ok,false);assert(!malformed.stdout.includes(key));
}
console.log('PASS malformed JSON and non-string actions return bounded generic errors without echoing request secrets');
