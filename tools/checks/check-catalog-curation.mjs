import assert from 'node:assert/strict';
import {readFile,writeFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {connectLocalMcp} from '../local-mcp.mjs';
import skills from '../skill-catalog.json' with {type:'json'};
import mcps from '../mcp-catalog.json' with {type:'json'};
import retired from '../retired-catalog.json' with {type:'json'};
const results=[];
for(const entries of [skills,mcps]) {assert(entries.length>0);assert.equal(new Set(entries.map(entry=>entry.id)).size,entries.length);}
for(const group of ['skills','mcps']){const active=group==='skills'?skills:mcps;for(const row of retired[group])assert.ok(!active.some(a=>a.id===row.id));}
// Run the catalog invariants without installing packages or contacting a live Blender.
for(const id of ['fetch','markitdown','qdrant']){
 const entry=mcps.find(row=>row.id===id);assert.ok(entry?.package && entry.version,'Missing active package: '+id);
 assert(!entry.retiredReason,'Active package marked retired: '+id);
 assert(retired.previouslyRetiredMcps.some(row=>row.id===id && row.retiredReason),'Missing migration history: '+id);
}
if(process.argv.includes('--metadata-only')){console.log('PASS: catalog IDs are unique, active/retired sets disjoint, and restored MCP packages retain history.');process.exit(0);}
async function config(id){const base=path.resolve('tests/.mcp-runtime/packages',id,'versions');const versions=await readdir(base);const version=versions.find(v=>v.startsWith(mcps.find(e=>e.id===id).version+'-'));assert.ok(version,'Install pinned fixture first: '+id);const receipt=JSON.parse(await readFile(path.join(base,version,'installed.json'),'utf8'));return {...receipt,id:'qa-'+id,catalogId:id,enabled:true,allowedTools:['get_addon_status','get_scene_info','execute_blender_code','get_current_time','convert_time'],env:{PYTHONUTF8:'1',BLENDER_HOST:'127.0.0.1',BLENDER_PORT:'19876',DISABLE_TELEMETRY:'true',BLENDER_MCP_SAFE_MODE:'1'}};}
const text=r=>(r.content??[]).filter(c=>c.type==='text').map(c=>c.text).join('\n');
try{
 const blender=await connectLocalMcp(await config('blender'));
 try{
  const listing=await blender.request({operation:'list',verifyConnection:true});assert.equal(listing.tools.length,3);results.push({test:'Blender live scene connection',passed:true,tools:listing.tools.map(t=>t.name)});
  const created=await blender.request({operation:'call',name:'execute_blender_code',args:{code:"import bpy\nbpy.ops.mesh.primitive_cube_add(location=(1,2,3))\nobj=bpy.context.object\nobj.name='COSMOCODE_MCP_QA_CUBE'\nmat=bpy.data.materials.new('QA_Blue')\nmat.diffuse_color=(0.1,0.3,0.8,1)\nobj.data.materials.append(mat)\nprint(obj.name)"}});assert.ok(!created.isError,text(created));assert.match(text(created),/COSMOCODE_MCP_QA_CUBE/);
  const verified=await blender.request({operation:'call',name:'execute_blender_code',args:{code:"import bpy, json\no=bpy.data.objects['COSMOCODE_MCP_QA_CUBE']\nprint(json.dumps({'name':o.name,'location':list(o.location),'material':o.data.materials[0].name}))"}});assert.ok(!verified.isError,text(verified));assert.match(text(verified),/QA_Blue/);assert.match(text(verified),/1.0, 2.0, 3.0/);results.push({test:'Blender creates cube and material; reread verifies location and material',passed:true,result:text(verified)});
  const denied=await blender.request({operation:'call',name:'execute_blender_code',args:{code:'import subprocess'}});assert.equal(denied.isError,true);results.push({test:'Blender upstream safe mode rejects subprocess and reports tool error',passed:true});
 }finally{await blender.close();}
 const unavailable={...await config('blender')};unavailable.env={...unavailable.env,BLENDER_PORT:'19877'};const offline=await connectLocalMcp(unavailable);try{await assert.rejects(()=>offline.request({operation:'list',verifyConnection:true}),/Не удалось прочитать сцену/);results.push({test:'Missing Blender fails actual connection check',passed:true});}finally{await offline.close();}
 const time=await connectLocalMcp(await config('time'));
 try{const now=await time.request({operation:'call',name:'get_current_time',args:{timezone:'Asia/Qyzylorda'}});assert.ok(!now.isError,text(now));assert.match(text(now),/\+05:00/);const converted=await time.request({operation:'call',name:'convert_time',args:{source_timezone:'UTC',time:'12:00',target_timezone:'Asia/Qyzylorda'}});assert.ok(!converted.isError,text(converted));assert.match(text(converted),/17:00/);results.push({test:'Time current timezone and UTC conversion',passed:true});}finally{await time.close();}
}finally{await writeFile('tests/.mcp-runtime/blender-stop','stop');await writeFile('tests/catalog-curation-results.json',JSON.stringify(results,null,2)+'\n');}
console.log(JSON.stringify(results,null,2));
