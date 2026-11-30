import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {accessPolicy, authorize} from '../access-policy.mjs';
import {checkpointBefore, checkpointAfter, checkpointAction} from '../checkpoints.mjs';
const temporary=await mkdtemp(path.join(tmpdir(),'cosmocode-system-audit-'));
const checks=[];
async function check(name,run){await run();checks.push(name);console.log('PASS '+name);}
try {
 const root=path.join(temporary,'project');await mkdir(root);
 const outside=path.join(temporary,'outside.txt');await writeFile(outside,'outside');
 const base={roots:[root],mode:'auto',args:{path:'one.txt'}};
 await check('All tools require confirmation in confirm mode',async()=>{
  for(const name of ['web_search','read_text_file','write_file','run_command'])assert.equal((await accessPolicy({...base,mode:'confirm',name})).requiresApproval,true);
 });
 await check('Auto permits reads/writes, asks for deletion and outside paths',async()=>{
  await writeFile(path.join(root,'one.txt'),'before');
  for(const name of ['web_search','read_text_file','write_file'])assert.equal((await accessPolicy({...base,name})).requiresApproval,false);
  assert.equal((await accessPolicy({...base,name:'delete_path'})).requiresApproval,true);
  assert.equal((await accessPolicy({...base,name:'read_text_file',args:{path:outside}})).requiresApproval,true);
 });
 await check('Full access stays confined; arbitrary scripts still require approval',async()=>{
  assert.equal((await accessPolicy({...base,mode:'full',name:'delete_path'})).requiresApproval,false);
  assert.equal((await accessPolicy({...base,mode:'full',name:'write_file',args:{path:outside}})).requiresApproval,true);
  assert.equal((await accessPolicy({...base,mode:'full',name:'run_command',args:{path:root,command:'npm run build'}})).requiresApproval,true);
 });
 await check('Authorization cannot reuse approval for changed paths',async()=>{
  const input={...base,name:'write_file',args:{path:outside}};
  await assert.rejects(()=>authorize(input));
  const policy=await accessPolicy(input);
  assert.equal((await authorize({...input,approved:true,approvedPaths:policy.paths})).args.path,await realpath(outside));
  await assert.rejects(()=>authorize({...input,approved:true,approvedPaths:[root]}));
 });
 const checkpoint={roots:[root],checkpointDir:path.join(temporary,'snapshots'),requestId:'audit',name:'write_file'};
 const first=path.join(root,'one.txt'),second=path.join(root,'two.txt');
 await writeFile(second,'second original');
 for(const [file,content] of [[first,'first edited'],[second,'second edited']]){
  const input={...checkpoint,args:{path:file}};
  const pending=await checkpointBefore(input);await writeFile(file,content);await checkpointAfter(input,pending);
 }
 await check('Diff lists actual changes; rollback only touches the selected file',async()=>{
  const list=await checkpointAction({...checkpoint,action:'changes_list'});assert.equal(list.files.length,2);
  const diff=await checkpointAction({...checkpoint,action:'changes_diff',path:first});assert(diff.lines.some(line=>line.kind==='added'));
  await checkpointAction({...checkpoint,action:'changes_restore',path:first});
  assert.equal(await readFile(first,'utf8'),'before');assert.equal(await readFile(second,'utf8'),'second edited');
 });
 await check('Rollback refuses to overwrite manual changes',async()=>{
  await writeFile(second,'manual change');
  await assert.rejects(()=>checkpointAction({...checkpoint,action:'changes_restore',path:second}));
  assert.equal(await readFile(second,'utf8'),'manual change');
 });
 await check('Deleted files can be restored byte for byte',async()=>{
  const input={...checkpoint,requestId:'deletion',name:'delete_path',args:{path:first}};
  const pending=await checkpointBefore(input);await rm(first);await checkpointAfter(input,pending);
  await checkpointAction({...input,action:'changes_restore',path:first});assert.equal(await readFile(first,'utf8'),'before');
 });
 await build({entryPoints:['src/lib/hardwareAdvisor.ts'],outfile:'tests/hardware-audit.bundle.mjs',bundle:true,platform:'node',format:'esm',plugins:[{name:'no-ipc',setup(b){b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'i18n',namespace:'i18n-mock'}));b.onLoad({filter:/.*/,namespace:'i18n-mock'},()=>({contents:'export const t=(s)=>s;export const locale=()=>"en";',loader:'js'}));b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'no-ipc',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export function invoke(){throw new Error("No model or hardware calls allowed in offline tests");}',loader:'js'}));}}]});
 const {assessHardware}=await import('../../tests/hardware-audit.bundle.mjs');
 const GiB=1024**3;
 const model={name:'fixture',sizeBytes:3*GiB,info:{'general.architecture':'qwen35','qwen35.block_count':32,'qwen35.attention.head_count':16,'qwen35.attention.head_count_kv':Array.from({length:32},(_,i)=>i%4===3?4:0),'qwen35.attention.key_length':256,'qwen35.attention.value_length':256,'qwen35.context_length':262144}};
 const hardware={cpuName:'fixture',ramGB:32,availableRAMGB:24,gpus:[{name:'fixture',dedicated:true,totalGB:16,freeGB:14}]};
 await check('Hardware estimate respects occupied VRAM, CPU, and unknown cards',async()=>{
  assert.equal(assessHardware(hardware,model,32000).status,'optimal');
  assert.equal(assessHardware({...hardware,gpus:[{...hardware.gpus[0],freeGB:1}]},model,32000).status,'caution');
  assert.equal(assessHardware({...hardware,gpus:[]},model,32000).status,'caution');
  assert.equal(assessHardware({...hardware,gpus:[...hardware.gpus,...hardware.gpus]},model,32000).status,'unknown');
  assert.equal(assessHardware({...hardware,gpus:[{...hardware.gpus[0],totalGB:null}]},model,32000).status,'unknown');
 });
 console.log(`${checks.length} offline system checks passed. No inference or app launched.`);
}finally{
 // Delete only the uniquely created fixture directory under the OS temp directory.
 assert(path.dirname(temporary)===tmpdir());assert(path.basename(temporary).startsWith('cosmocode-system-audit-'));
 await rm(temporary,{recursive:true,force:true});
}