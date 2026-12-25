import {invoke} from "@tauri-apps/api/core";
import {locale,t} from "../i18n";
import {streamLocalChat, resolveApiTarget, type InferenceMessage} from "./localInference";
import {flushPreferences} from "./workspaceStorage";
import type {ToolApproval} from "./agentTools";
import type {AuditReport,AuditTarget} from "./securityAudit";
import {buildAuditAnalysisMessages} from "./securityAudit";
import type {ToolDefinition} from "./taskTools";

export type AuditChatResult={report?:AuditReport;analysis?:string;text:string};
export type AuditCandidate={id:string;target:AuditTarget;kind:string};
/** Explicit requests to perform a review, not ordinary questions about security. */
export function securityAuditIntent(text:string):boolean{
  const value=text.replace(/(?:```[\s\S]*?```|~~~[\s\S]*?~~~)/g,"").split("\n").filter(line=>!line.trimStart().startsWith(">")).join(" ").trim().toLowerCase();
  if(!value||/^(?:(?:пожалуйста,?\s+)?(?:не\s+(?:надо\s+|нужно\s+|хочу\s+)?|отмени\s+|останови\s+)|(?:please\s+)?(?:don't\s+|do not\s+|never\s+))(?:провод|провер|дела|запуска|делать|аудит|run|perform|audit|scan)/iu.test(value))return false;
  if(/^(?:what is|what does|why|how does|что такое|зачем|как работает|можешь ли ты объяснить|объясни|расскажи о)/iu.test(value))return false;
  return /(?:\b(?:audit|review|check|assess|scan)\b.{0,100}\b(?:security|vulnerabilit\w*|my (?:site|app|code|project|repo)|our (?:site|app|code|project|repo)|this (?:site|app|code|project|repo))\b|\b(?:security audit|vulnerability review)\b.{0,80}\b(?:run|perform|do|start)\b|^(?:please\s+)?(?:run|perform|do|start)\s+(?:a\s+)?(?:security\s+)?audit\b|(?:проведи|проверь|провести|проверить|сделай|сделать|запусти|выполни|поищи|найди|посмотри|пройдись).{0,110}(?:безопасност|уязвимост|аудит (?:моего |нашего |этого |своего )?(?:сайт|приложен|проект|код|программ)|аудит безопасности|защищ[её]нност)|(?:аудит безопасности|проверку безопасности).{0,50}(?:проект|приложен|сайт|код|сред))/iu.test(value);
}
export function auditCandidates(text:string,links:string[],roots:string[],environmentId?:string):AuditCandidate[]{
  // URLs are taken only from the user's current input, never from model output or page redirects.
  const urls=[...new Set(links)].filter(raw=>{try{const u=new URL(raw);return u.protocol==="https:"&&!u.username&&!u.password&&!u.search&&!u.hash&&(!u.port||u.port==="443");}catch{return false;}});
  const lower=text.toLowerCase();
  if(links.length)return urls.map((url,i)=>({id:"site-"+(i+1),kind:"user-provided HTTPS site",target:{kind:"site",url}}));
  if(/(?:test environment|sandbox|тестов[а-яё]*\s+сред|песочниц)/iu.test(lower)){
    return environmentId?[{id:"environment",kind:"current Test environment",target:{kind:"testEnvironment",environmentId}}]:[];
  }
  const exact=roots.filter(root=>lower.includes(root.toLowerCase())||lower.includes(root.replace(/\\/g,"/").toLowerCase()));
  const selected=exact.length?exact:roots;
  if(/(?:\bsite\b|website|сайт)/iu.test(lower)&&!/(?:\bproject\b|проект|локальн)/iu.test(lower))return [];
  if(selected.length)return selected.map((root,i)=>({id:"project-"+(i+1),kind:"connected project folder "+(i+1),target:{kind:"project",root}}));
  return [];
}
export function auditRouteTool(candidates:AuditCandidate[]):ToolDefinition{
  return {type:"function",function:{name:"security_audit",description:"Request one read-only defensive audit of a user-authorized target. The app will ask the user to confirm ownership and exact scope before collecting any evidence.",parameters:{type:"object",additionalProperties:false,properties:{targetId:{type:"string",enum:candidates.map(c=>c.id)}},required:["targetId"]}}};
}
export function auditRouteMessages(text:string,candidates:AuditCandidate[]):InferenceMessage[]{
  // No prior context, connected path names, environment IDs, retrieved data, or website response.
  // Strip URLs from the route request; their exact user-supplied values stay in the trusted host.
  return [{role:"system",content:"You are routing an explicit defensive security-review request. Select the single appropriate target using security_audit. Only use the provided target IDs. No other tools, attack, exploitation, external probing, shell, secret disclosure or unrelated work. The app will request ownership confirmation before running the read-only audit. If no target matches, do not call the tool."},
    {role:"user",content:JSON.stringify({request:text.replace(/(?:https?:\/\/|www\.)[^\s<>"']+/gi,"[user-provided URL]").slice(0,1200),targets:candidates.map(({id,kind})=>({id,kind}))})}];
}
export function selectedAuditCandidate(candidates:AuditCandidate[],calls:unknown):AuditCandidate|null{
  if(!Array.isArray(calls)||calls.length!==1)return null;
  const call=calls[0] as {function?:{name?:string;arguments?:Record<string,unknown>}};
  const args=call.function?.arguments;
  if(call.function?.name!=="security_audit"||!args||Object.keys(args).length!==1||typeof args.targetId!=="string")return null;
  return candidates.find(c=>c.id===args.targetId)??null;
}
type Args={requestId:string;chatId:string;projectId:string|null;model:string;text:string;links:string[];roots:string[];limit:number;
  approve:(approval:ToolApproval)=>Promise<boolean>;canceled:()=>boolean;onReport:(report:AuditReport,analysis?:string)=>void};
export async function runSecurityAuditChat(args:Args):Promise<AuditChatResult>{
  const {requestId,chatId,projectId,model,text,links,roots,approve,canceled,onReport}=args;
  const auditId=requestId+"-audit";
  const env=await invoke<{exists:boolean;environmentId?:string}>("test_environment_status",{owner:{chatId,projectId,apiModel:model.startsWith("api:")}}).catch(()=>null);
  const candidates=auditCandidates(text,links,roots,env?.exists?env.environmentId:undefined);
  if(!candidates.length)return {text:t("Choose a connected project folder, an existing Test environment or an exact public HTTPS URL in your request.")};
  // Never guess among multiple folders or site URLs. The user can specify one target in the next request.
  if(candidates.length!==1)return {text:t("Several audit targets match. Specify one exact connected folder or HTTPS URL.")};
  if(canceled())return {text:t("Audit cancelled.")};
  const candidate=candidates[0];
  let routed=false;
  try{
    const result=await streamLocalChat(requestId,model,auditRouteMessages(text,candidates),Math.max(2048,Math.min(4096,args.limit)),160,()=>{},"Среднее","chat",[auditRouteTool(candidates)],{enabled:false});
    routed=selectedAuditCandidate(candidates,result.toolCalls)?.id===candidate.id;
  }catch{ /* A model without tool support cannot grant permission; exact host scope can still be confirmed. */ }
  if(canceled())return {text:t("Audit cancelled.")};
  const target=candidate.target;
  const scope=target.kind==="project"?target.root:target.kind==="site"?target.url:t("Only the current disposable environment is reviewed. No programs are executed.");
  const accepted=await approve({name:"security_audit",args:{kind:target.kind},reason:t("Confirm that you own this target or have explicit permission for a read-only review."),preview:scope+"\n\n"+t(target.kind==="site"?"One HTTPS HEAD request. No redirects, cookies, credentials, query parameters or page body.":"Limited static checks only. No execution, exploitation, dependency advisory lookup or comprehensive security guarantee.")});
  if(!accepted||canceled())return {text:t("Audit was not authorized. No review was performed.")};
  let timer:ReturnType<typeof setInterval>|undefined;
  try{
    await flushPreferences();if(canceled())return {text:t("Audit cancelled.")};
    timer=setInterval(()=>{if(canceled())void invoke("security_audit_cancel",{requestId:auditId}).catch(()=>{});},100);
    const report=await invoke<AuditReport>("security_audit_run",{request:{requestId:auditId,authorized:true,chatId,projectId,target}});
    if(canceled())return {text:t("Audit cancelled.")};
    onReport(report);
    const resultText=t(routed?"Read-only audit completed. Review the evidence below.":"Read-only audit completed from the confirmed scope. The model did not select the tool; the app used the exact authorized target.");
    let share=false;
    const providerKey=()=>{const p=resolveApiTarget(model);return p?JSON.stringify([p.providerId,p.modelId,p.baseUrl]):"";};
    const beforeApproval=model.startsWith("api:")?providerKey():"";
    if(model.startsWith("api:")){
      if(!beforeApproval)return {report,text:resultText+" "+t("Model analysis was unavailable; the native evidence remains available.")};
      share=await approve({name:"security_audit_evidence",args:{model},reason:t("Allow redacted audit evidence to be sent to the selected API provider."),preview:t("The model receives only finding IDs, fixed observations and line numbers. No paths, URLs, file contents, credentials or other chat data.")});
      if(!share||canceled()||providerKey()!==beforeApproval)return {report,text:resultText};
    }
    if(canceled())return {report,text:resultText};
    let analysis="";
    try{
      await flushPreferences();
      const evidence=await invoke("security_audit_evidence",{requestId:auditId,model,shareEvidence:share});
      if(canceled()||(model.startsWith("api:")&&providerKey()!==beforeApproval))return {report,text:resultText};
      let lastUpdate=0;
      const result=await streamLocalChat(requestId,model,buildAuditAnalysisMessages(evidence,model,locale()),Math.max(2048,Math.min(8192,args.limit)),1024,update=>{
        if(!canceled()){analysis=update.content;if(Date.now()-lastUpdate>=100||update.done){lastUpdate=Date.now();onReport(report,analysis);}}
      },"Среднее","chat",[],{enabled:false});
      analysis=result.content||analysis;return {report,analysis,text:resultText};
    }catch{return {report,analysis,text:resultText+" "+t("Model analysis was unavailable; the native evidence remains available.")};}
  }finally{if(timer)clearInterval(timer);void invoke("security_audit_cancel",{requestId:auditId}).catch(()=>{});}
}
