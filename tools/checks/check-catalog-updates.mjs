import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile,realpath} from 'node:fs/promises';
import path from 'node:path';
import {installMcpPackage} from '../mcp-packages.mjs';
import {connectLocalMcp} from '../local-mcp.mjs';
import {saveSources} from '../catalog-sources.mjs';
const base=path.resolve('tests/.mcp-update-runtime');await mkdir(path.join(base,'mcp'),{recursive:true});
const root=await realpath(path.join(base,'mcp'));const sources=JSON.parse(await readFile('tests/fixtures/catalog-sources.json','utf8'));await saveSources(path.join(base,'catalog'),sources);
const reports=[];
for(const id of ['chrome-devtools','context7']){
 const source=sources.mcps.find(row=>row.id===id);const events=[];console.log('UPDATE '+id+' '+source.latestVersion);
 const previous=await installMcpPackage({id,root});
 const saved=await installMcpPackage({id,root,update:true,onProgress:event=>events.push(event)});
 assert.equal(saved.version,source.latestVersion);assert.ok(events.some(e=>e.phase==='done'));assert.ok(events.every(e=>e.totalBytes===0||e.downloadedBytes<=e.totalBytes));
 if(saved.version!==previous.version){assert.notDeepEqual(saved.args,previous.args);await readFile(previous.args[0]);}
 const session=await connectLocalMcp({...saved,id:'qa-'+id,catalogId:id,enabled:true,allowedTools:[]});let tools;
 try{tools=(await session.request({operation:'list'})).tools;}finally{await session.close();}
 assert.ok(tools.length);reports.push({id,previous:previous.version,updated:saved.version,tools:tools.length,progressEvents:events.length,byteProgress:events.some(e=>e.totalBytes>100&&e.downloadedBytes>0),oldEnvironmentRetained:true});console.log('PASS '+id);
 await writeFile('tests/catalog-update-results.json',JSON.stringify(reports,null,2));
}
