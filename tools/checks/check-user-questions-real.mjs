// Local Ollama only; CPU inference, no user profile or filesystem mutations.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {build} from 'esbuild';
await mkdir('tests/.questions-runtime',{recursive:true});
await build({stdin:{contents:"export {runWithTools} from './src/lib/agentTools';export {UserQuestionSession} from './src/lib/userQuestions';",resolveDir:process.cwd()},outfile:'tests/.questions-runtime/real.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{name:'local-inference',setup(b){
 b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'labels'}));b.onLoad({filter:/.*/,namespace:'labels'},()=>({contents:'export const t=s=>s',loader:'js'}));
 b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'ipc',namespace:'ipc'}));b.onLoad({filter:/.*/,namespace:'ipc'},()=>({contents:'export class Channel{};export const invoke=(...args)=>globalThis.questionIPC(...args)',loader:'js'}));
}}]});
const report={model:'qwen3.5:4b',scope:'Production tool loop and real CPU Ollama. Simulated answers; native transport and UI not exercised.',generations:[],questions:[]};
globalThis.questionIPC=async(name,args)=>{
 if(name==='skills_list')return {installed:[],custom:[],damaged:[]};
 if(name==='mcp_index')return [];
 if(name==='count_local_tokens')return {tokens:Math.ceil(JSON.stringify(args.text??args.messages??'').length/2),estimated:true};
 if(name!=='local_chat')throw Error('Unexpected native call: '+name);
 if(report.generations.length>=8)throw Error('Test generation limit');
 const request=args.request;
 const response=await fetch('http://127.0.0.1:11434/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:report.model,messages:request.messages,tools:request.tools,stream:false,think:false,options:{num_ctx:8192,num_predict:768,num_gpu:0,temperature:0},keep_alive:0}),signal:AbortSignal.timeout(120000)});
 if(!response.ok)throw Error('Ollama: '+response.status);
 const data=await response.json(),message=data.message;
 report.generations.push({calls:message.tool_calls??[],content:message.content,doneReason:data.done_reason});
 console.log(JSON.stringify({step:report.generations.length,calls:message.tool_calls?.map(c=>c.function.name)??[],answer:message.content?.slice(0,120)}));
 const result={content:message.content??'',thinking:message.thinking??'',toolCalls:message.tool_calls??[],done:true,promptTokens:data.prompt_eval_count??0,outputTokens:data.eval_count??0,doneReason:data.done_reason??'stop',stage:'answer',resetContent:false,contextTokens:(data.prompt_eval_count??0)+(data.eval_count??0)};
 args.onEvent.onmessage(result);return result;
};
const {runWithTools,UserQuestionSession}=await import('../../tests/.questions-runtime/real.mjs');
const session=new UserQuestionSession('real-question-test',[],records=>report.questions=records,waiting=>{
 if(waiting){const question=session.pending();console.log('ANSWER '+question.question);queueMicrotask(()=>session.answer(question.id,report.questions.length===1?'JSON':'Без повторов'));}
});
try{
 const result=await runWithTools({questions:session,requestId:'real-question-test',model:report.model,profile:'qwen3.5:4b',messages:[{role:'system',content:'Отвечай по-русски. Используй инструменты уточнения.'},{role:'user',content:'Обсудим навык извлечения email из текста. Сначала спроси у меня формат результата. После моего ответа отдельным вопросом уточни, оставлять ли повторяющиеся адреса. После второго ответа кратко перечисли выбранные требования. Ничего пока не создавай.'}],limit:8192,budget:768,effort:'Минимальное',catalog:{tools:[],status:[]},canceled:()=>false,onUpdate:()=>{},onActivity:()=>{},approve:async()=>false});
 report.output=result.content;assert.equal(report.questions.length,2);assert.ok(report.questions.every(q=>q.status==='answered'));assert.match(result.content,/JSON/i);report.passed=true;console.log('PASS Photon mini: two sequential questions and final response.');
}catch(error){report.error=String(error);process.exitCode=1;console.error(String(error));}
await writeFile('tests/.questions-runtime/real-results.json',JSON.stringify(report,null,2));
