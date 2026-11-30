import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
const onlyPage=process.argv.includes("--page-only");
process.argv[2]="--library";
const {runAdapter}=await import("../../src-tauri/resources/adapters/adapter.mjs");
const root=await mkdtemp(path.join(tmpdir(),"photon-qwen-tools-"));
const config={files:true,code:true,web:true,pages:true};
const input={config,roots:[root]};
const catalog=await runAdapter({...input,action:"catalog"});
const report=[];
async function scenario(label,prompt,verify){
 const messages=[{role:"system",content:"Ты помощник CosmoCode. Используй инструменты для чтения файлов, поиска и правок. Не придумывай результаты. Все файлы находятся в "+root+". Для веб-поиска приводи фактические ссылки из результатов. Отвечай кратко по-русски."},{role:"user",content:prompt}];
 const calls=[];const sources=[];let output="";
 for(let step=0;step<10;step++){
  const r=await fetch("http://127.0.0.1:11434/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:"qwen3.5:4b",messages,tools:catalog.tools,stream:false,think:true,options:{num_ctx:32000,num_predict:2048,temperature:1,top_p:0.95,top_k:20}}),signal:AbortSignal.timeout(180000)});
  if(!r.ok)throw new Error("Ollama HTTP "+r.status);
  const result=await r.json();
  const current=result.message;messages.push(current);
  console.log(JSON.stringify({label,step,doneReason:result.done_reason,tokens:result.eval_count,calls:current.tool_calls?.map(c=>c.function.name)||[],answer:current.content?.slice(0,120)}));
  if(!current.tool_calls?.length){
   if(current.content?.trim()){output=current.content;break;}
   const retry=await fetch("http://127.0.0.1:11434/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:"qwen3.5:4b",messages:[...messages,{role:"user",content:"Теперь дай финальный ответ по полученным результатам, без нового анализа."}],tools:catalog.tools,stream:false,think:false,options:{num_ctx:32000,num_predict:1024}}),signal:AbortSignal.timeout(180000)});
   const recovery=await retry.json();if(recovery.message?.tool_calls?.length){messages.push(recovery.message);current.tool_calls=recovery.message.tool_calls;}else{output=recovery.message?.content||"";break;}
  }
  for(const call of current.tool_calls){
   calls.push(call.function.name);
   const args=call.function.arguments;
   let value;try{value=await runAdapter({...input,name:call.function.name,args});}catch(e){value={error:String(e)};}
   if(value.results) sources.push(...value.results.map(r=>r.url).filter(Boolean));
   if(value.url)sources.push(value.url);
   messages.push({role:"tool",tool_name:call.function.name,content:JSON.stringify(value)});
  }
 }
 assert(output.trim(),"No final answer");
 await verify({calls,output,sources});
 const entry={label,ok:true,calls,output,sources};report.push(entry);console.log(JSON.stringify(entry));
}
try{
 await writeFile(path.join(root,"sample.ts"),'export const photonMarker = "PHOTON_TEST_4821";\n',"utf8");
 if(!onlyPage){
 await scenario("Qwen reads and searches code","Найди в коде проекта photonMarker и сообщи его точное значение и имя файла.",({calls,output})=>{assert(calls.some(n=>["code_search","read_text_file","read_multiple_files"].includes(n)));assert(output.includes("PHOTON_TEST_4821"));});
 await scenario("Qwen code_search","Используй именно code_search для поиска строки PHOTON_TEST_4821 в проекте. Сообщи файл, строку и значение.",({calls,output})=>{assert(calls.includes("code_search"));assert(output.includes("4821"));});
 await scenario("Qwen edits file","Прочитай sample.ts и замени только PHOTON_TEST_4821 на PHOTON_TEST_4822 с помощью edit_file. Остальной код сохрани. Затем кратко сообщи результат.",async({calls})=>{assert(calls.includes("edit_file"));assert((await import("node:fs/promises")).readFile);const text=await (await import("node:fs/promises")).readFile(path.join(root,"sample.ts"),"utf8");assert(text.includes("4822"));assert(text.includes("export const photonMarker"));});
 await scenario("Qwen news and images","Вызови news_search для одной новости о технологиях и image_search для одной фотографии хлеба. Дай ссылки на результаты и лицензию изображения. Не выполняй других действий.",({calls,output})=>{assert(calls.includes("news_search"));assert(calls.includes("image_search"));assert(output.includes("http"));});
 await scenario("Qwen web search with sources","Найди в интернете официальную документацию Tauri и дай две ссылки из найденных результатов. Обязательно используй web_search.",({calls,output,sources})=>{assert(calls.includes("web_search"));assert(/https:\/\/(?:v2\.)?tauri\.app/.test(output));const cited=output.match(/https?:\/\/[^\s)<>*\]]+/g)||[];assert(cited.some(url=>sources.includes(url)),"Answer must cite an actual returned source");});
 }
 await scenario("Qwen reads web page","Используй read_web_page, чтобы прочитать https://v2.tauri.app/start/ и кратко сказать, что такое Tauri по этой странице. Приведи её ссылку.",({calls,output})=>{assert(calls.includes("read_web_page"));assert(output.includes("Tauri"));});
 await writeFile(onlyPage?"tests/qwen-page-results.json":"tests/qwen-tool-results.json",JSON.stringify({time:new Date().toISOString(),model:"qwen3.5:4b",report},null,2));
}finally{await rm(root,{recursive:true,force:true});}



