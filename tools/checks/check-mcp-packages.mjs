import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {installMcpPackage} from '../mcp-packages.mjs';
import {connectLocalMcp} from '../local-mcp.mjs';
import catalog from '../mcp-catalog.json' with {type:'json'};
const base=path.resolve('tests/.mcp-runtime');await mkdir(base,{recursive:true});const root=await realpath(base);await mkdir(path.join(root,'data'),{recursive:true});
const reports=[];
const selected=process.argv[2]==='--only'?catalog.filter(row=>row.id===process.argv[3]):catalog;
for(const entry of selected){
 console.log('INSTALL '+entry.id+' '+entry.version);
 try{
  let last=0;const saved=await installMcpPackage({id:entry.id,root,onProgress:event=>{if(Date.now()-last>5000){console.log(entry.id+' '+event.phase+' '+(event.totalBytes?Math.floor(event.downloadedBytes/event.totalBytes*100)+'%':'')+(event.file?' '+event.file:''));last=Date.now();}}});
  const config={...saved,catalogId:entry.id,id:'qa-'+entry.id,enabled:true,allowedTools:[],env:{DISABLE_TELEMETRY:'true',BLENDER_MCP_SAFE_MODE:'1',PLAYWRIGHT_BROWSERS_PATH:path.join(root,'runtimes/browsers'),PYTHONUTF8:'1',MEMORY_FILE_PATH:path.join(root,'data/memory.jsonl'),HF_HOME:path.join(root,'cache/huggingface'),FASTEMBED_CACHE_PATH:path.join(root,'cache/fastembed'),QDRANT_LOCAL_PATH:path.join(root,'data/qdrant'),COLLECTION_NAME:'cosmocode-test'}};
  if(entry.id==='filesystem'){const folder=path.join(root,'data/files');await mkdir(folder,{recursive:true});await writeFile(path.join(folder,'sample.txt'),'CosmoCode MCP fixture');config.args=[config.args[0],folder];}
  if(entry.id==='git'){const repo=path.join(root,'data/git');await mkdir(repo,{recursive:true});execFileSync('git',['init',repo],{windowsHide:true,stdio:'ignore'});config.args=['--repository',repo];}
  if(entry.id==='github'){execFileSync(saved.command,['--version'],{windowsHide:true,timeout:30000,stdio:'ignore'});reports.push({id:entry.id,installed:true,handshake:'Requires user token; executable version checked'});console.log('PASS '+entry.id+' binary');continue;}
  const session=await connectLocalMcp(config);
  try{const result=await session.request({operation:'list'});assert.ok(result.tools.length>0);reports.push({id:entry.id,installed:true,tools:result.tools.map(tool=>tool.name)});console.log('PASS '+entry.id+' tools='+result.tools.length);
   if(entry.id==='filesystem'){config.allowedTools=['read_text_file'];const read=await session.request({operation:'call',name:'read_text_file',args:{path:path.join(root,'data/files/sample.txt')}});assert.ok(JSON.stringify(read).includes('CosmoCode MCP fixture'));}
  }finally{await session.close();}
 }catch(error){reports.push({id:entry.id,error:String(error)});console.log('FAIL '+entry.id+' '+String(error));}
 await writeFile(path.join(root,'report.json'),JSON.stringify(reports,null,2));
}
await writeFile(path.join(root,'report.json'),JSON.stringify(reports,null,2));if(reports.some(row=>row.error))process.exitCode=1;
