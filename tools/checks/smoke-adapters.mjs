import assert from "node:assert/strict";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
process.argv[2]="--library";
const {runAdapter}=await import("../../src-tauri/resources/adapters/adapter.mjs");
const root=await mkdtemp(path.join(tmpdir(),"photon-adapters-"));
const config={files:true,code:true,web:true,pages:true};
const input={config,roots:[root],searchReady:true};
const report=[];
async function check(name,action){try{const detail=await action();report.push({name,ok:true,detail});console.log(JSON.stringify(report.at(-1)));}catch(error){report.push({name,ok:false,error:String(error)});console.log(JSON.stringify(report.at(-1)));}}
try{
 await writeFile(path.join(root,"sample.ts"),'export const photonMarker = "PHOTON_TEST_4821";\n',"utf8");
 await check("MCP catalog",async()=>{const data=await runAdapter({...input,action:"catalog"});assert(data.tools.some(t=>t.function.name==="read_text_file"));assert(data.tools.some(t=>t.function.name==="web_search"));return data.tools.map(t=>t.function.name);});
 await check("MCP read",async()=>{const r=await runAdapter({...input,name:"read_text_file",args:{path:"sample.ts"}});assert(JSON.stringify(r).includes("PHOTON_TEST_4821"));return "fixture read";});
 await check("ripgrep",async()=>{const r=await runAdapter({...input,name:"code_search",args:{query:"PHOTON_TEST_4821"}});assert(r.output.includes("sample.ts"));return "match with file and line";});
 await check("MCP preview and edit",async()=>{const args={path:"sample.ts",edits:[{oldText:"PHOTON_TEST_4821",newText:"PHOTON_TEST_4822"}]};await runAdapter({...input,name:"edit_file",args:{...args,dryRun:true}});assert((await readFile(path.join(root,"sample.ts"),"utf8")).includes("4821"));await runAdapter({...input,name:"edit_file",args});assert((await readFile(path.join(root,"sample.ts"),"utf8")).includes("4822"));return "dry run preserved file; edit applied";});
 await check("MCP new file",async()=>{await runAdapter({...input,name:"write_file",args:{path:"new.txt",content:"created"}});assert.equal(await readFile(path.join(root,"new.txt"),"utf8"),"created");return "new file created";});
 await check("Outside project denied",async()=>{await assert.rejects(()=>runAdapter({...input,name:"read_text_file",args:{path:path.join(tmpdir(),"not-in-project.txt")}}));return "denied";});
 await check("Deletion denied",async()=>{await assert.rejects(()=>runAdapter({...input,name:"delete_file",args:{path:"sample.ts"}}));return "not exposed";});
 await check("Private web address denied",async()=>{await assert.rejects(()=>runAdapter({...input,name:"read_web_page",args:{url:"http://127.0.0.1:11434/api/tags"}}));return "denied";});
 await check("Web search",async()=>{const r=await runAdapter({...input,name:"web_search",args:{query:"Tauri documentation",count:3}});assert(r.results.length);assert(r.results.every(x=>x.url.startsWith("http")));return r.results.map(x=>({title:x.title,url:x.url}));});
 await check("News search",async()=>{const r=await runAdapter({...input,name:"news_search",args:{query:"технологии",count:3}});assert(r.results.length);return r.results.map(x=>({title:x.title,url:x.url}));});
 await check("Image search",async()=>{const r=await runAdapter({...input,name:"image_search",args:{query:"bread",count:3}});assert(r.results.length);assert(r.results.every(x=>x.image&&x.license_url));return r.results.map(x=>({title:x.title,url:x.url,license:x.license}));});
 await check("Read web page",async()=>{const r=await runAdapter({...input,name:"read_web_page",args:{url:"https://v2.tauri.app/"}});assert(r.text.length>100);return {url:r.url,title:r.title,characters:r.text.length};});
 await writeFile("tests/adapter-results.json",JSON.stringify({time:new Date().toISOString(),report},null,2));
}finally{await rm(root,{recursive:true,force:true});}
if(report.some(r=>!r.ok))process.exitCode=1;
