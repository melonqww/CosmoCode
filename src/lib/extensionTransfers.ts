import { t } from "../i18n";
import {beginTransfer,updateTransfer,finishTransfer,resumeTransferRecord,type TransferRecord} from "./transferActivity";
type Kind="skill"|"mcp";
type Progress={phase:string;downloadedBytes:number;totalBytes:number};
type Job={intent:"running"|"paused"|"cancelled";restart:boolean;stop:()=>Promise<unknown>;wake?:()=>void;promise:Promise<unknown>;receipt:string};
const jobs=new Map<string,Job>();
const key=(kind:Kind,id:string)=>kind+":"+id;
export class InstallCancelled extends Error { constructor(){super(t("Установка отменена"));this.name="InstallCancelled";} }

export function runExtensionInstall<T,P extends Progress>(options:{kind:Kind;id:string;name:string;operation?:"install"|"update";execute:(progress:(value:P)=>void)=>Promise<T>;stop:()=>Promise<unknown>;onProgress:(value:P)=>void}):Promise<T> {
  const id=key(options.kind,options.id),existing=jobs.get(id);
  if(existing)return existing.promise as Promise<T>;
  const receipt=beginTransfer(options.kind,options.id,options.name,options.operation??"install");
  const job:Job={intent:"running",restart:false,stop:options.stop,receipt,promise:Promise.resolve()};
  jobs.set(id,job);
  const intent=()=>job.intent;
  let stopping:Promise<unknown>|undefined;
  const stop=()=>{stopping??=options.stop().finally(()=>{stopping=undefined;});return stopping;};
  job.stop=stop;
  job.promise=(async()=>{
    try {
      for(;;){
        if(job.intent==="paused")await new Promise<void>(resolve=>{job.wake=resolve;});
        job.wake=undefined;
        if(intent()==="cancelled")throw new InstallCancelled();
        resumeTransferRecord(receipt);
        job.restart=false;
        try {
          const result=await options.execute(progress=>{
            if(job.intent!=="running"){void stop().catch(()=>{});return;}
            updateTransfer(receipt,progress);options.onProgress(progress);
          });
          // Publication can win a pause/cancel race. Report the actual installed result.
          finishTransfer(receipt,"completed");
          if(typeof window!=="undefined" && typeof window.dispatchEvent==="function")window.dispatchEvent(new Event(options.kind==="skill"?"cosmocode-skills-changed":"cosmocode-mcp-changed"));
          return result;
        }catch(error){
          if(job.restart && intent()!=="cancelled")continue;
          if(intent()==="cancelled")throw new InstallCancelled();
          throw error;
        }
      }
    }catch(error){finishTransfer(receipt,error instanceof InstallCancelled?"cancelled":"failed",String(error));throw error;}
    finally{jobs.delete(id);}
  })();
  return job.promise as Promise<T>;
}
export async function pauseExtension(record:TransferRecord) {
  const job=jobs.get(key(record.kind as Kind,record.resourceId));if(!job || job.intent!=="running")return;
  job.intent="paused";job.restart=true;finishTransfer(job.receipt,"paused");
  try{await job.stop();}catch(error){job.intent="running";job.restart=false;resumeTransferRecord(job.receipt);job.wake?.();throw error;}
}
export async function resumeExtension(record:TransferRecord) {
  const job=jobs.get(key(record.kind as Kind,record.resourceId));
  if(job){job.intent="running";resumeTransferRecord(job.receipt);job.wake?.();return;}
  // Resolve the install wrappers lazily: both wrappers use this job manager.
  if(record.kind==="skill"){const {localSkills}=await import("./skills");void localSkills.install(record.resourceId,()=>{},record.operation==="update").catch(()=>{});}
  else if(record.kind==="mcp"){const {localMcp}=await import("./mcp");void localMcp.install(record.resourceId,()=>{},record.operation==="update").catch(()=>{});}
}
export async function cancelExtension(record:TransferRecord) {
  const job=jobs.get(key(record.kind as Kind,record.resourceId));
  if(!job){finishTransfer(record.id,"cancelled");return;}
  job.intent="cancelled";job.wake?.();await job.stop();
}
export async function cancelExtensionResource(kind:Kind,id:string,fallback:()=>Promise<unknown>) {
  const job=jobs.get(key(kind,id));if(!job)return fallback();
  job.intent="cancelled";job.wake?.();return job.stop();
}
