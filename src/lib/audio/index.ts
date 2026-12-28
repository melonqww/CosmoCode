import {useCallback,useEffect,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {flushPreferences,readPreference,useWorkspaceValue} from "../workspaceStorage";
import type {AudioCapabilities,AudioRecord,AudioSettings,AudioProgressEvent,AudioGenerationState} from "./types";
import type {TokenUsage} from "../tokenUsage";
import {knownAudioModelRef} from "./apiCapabilities";
import {readableAudioError} from "./errors";
export type {AudioRecord,AudioSettings,AudioCapabilities,AudioProgressEvent,AudioGenerationState} from "./types";
export const EMPTY_AUDIO:AudioCapabilities={generator:false,kind:"none",formats:[],duration:false,source:""};
export async function loadAudioCapabilities(model:string):Promise<AudioCapabilities>{
  if(!model.startsWith("audio-gen:")&&!knownAudioModelRef(model))return EMPTY_AUDIO;
  try{if(model.startsWith("api:"))await flushPreferences();return {...EMPTY_AUDIO,...await invoke<AudioCapabilities>("audio_model_capabilities",{model})};}catch{return EMPTY_AUDIO;}
}
export function useAudioCapabilities(model:string,apiConfig?:import("../../types/workspace").ApiProviderConfig){const [state,setState]=useState({model:"",caps:EMPTY_AUDIO});useEffect(()=>{let alive=true,epoch=0;const refresh=()=>{const revision=++epoch;void loadAudioCapabilities(model).then(caps=>{if(alive&&revision===epoch)setState({model,caps});});};refresh();window.addEventListener("cosmocode-audio-models-changed",refresh);return()=>{alive=false;window.removeEventListener("cosmocode-audio-models-changed",refresh);};},[model,model.startsWith("api:")?apiConfig:undefined]);return state.model===model?state.caps:EMPTY_AUDIO;}
const KEY="cosmocode.audio-settings.v1";
export function normalizedAudioSettings(settings:AudioSettings,caps:AudioCapabilities):AudioSettings{
  const step=caps.durationStep??1;const duration=Math.max(caps.minDuration??1,Math.min(caps.maxDuration??120,Math.round((Number(settings.duration)||(caps.defaultDuration??(caps.kind==="sound"?8:30)))/step)*step));
  return {outputFormat:caps.formats.includes(settings.outputFormat??"")?settings.outputFormat:caps.formats[0],...(caps.duration?{duration}:{}),...(Number(caps.maxCount)>1?{count:Math.max(1,Math.min(Math.min(4,caps.maxCount!),Math.floor(Number(settings.count)||1)))}:{}),...(caps.lyrics&&settings.lyrics?{lyrics:settings.lyrics.slice(0,4000)}:{})};
}
export function inheritedAudioSettings(model:string,caps:AudioCapabilities,overrides:{duration?:number;count?:number;outputFormat?:string}):AudioSettings{
  return normalizedAudioSettings({...readAudioSettings(model,caps),...Object.fromEntries(Object.entries(overrides).filter(([,value])=>value!==undefined))},caps);
}
export function readAudioSettings(model:string,caps:AudioCapabilities){const store=readPreference<Record<string,AudioSettings>>(KEY,{});return normalizedAudioSettings(store?.[model]??{},caps);}
export function useAudioSettings(model:string,caps:AudioCapabilities):[AudioSettings,(patch:AudioSettings)=>void]{const [store,set]=useWorkspaceValue<Record<string,AudioSettings>>(KEY,{});const update=useCallback((patch:AudioSettings)=>set(current=>({...current,[model]:normalizedAudioSettings({...current[model],...patch},caps)})),[model,caps,set]);return [normalizedAudioSettings(store[model]??{},caps),update];}
type AudioJob={token:string;cancelled:boolean;invoked:boolean};
const activeAudioJobs=new Map<string,AudioJob>();
export async function generateAudio(requestId:string,chatId:string,model:string,prompt:string,caps:AudioCapabilities,onProgress?:(stage:string,event:AudioProgressEvent)=>void,override?:AudioSettings,isCanceled?:()=>boolean,onUsage?:(record:TokenUsage,discard?:boolean)=>void|Promise<void>):Promise<AudioRecord>{
  if((!model.startsWith("audio-gen:")&&!knownAudioModelRef(model))||!caps.generator)throw readableAudioError("audio_protocol_unsupported");
  if(activeAudioJobs.has(requestId))throw readableAudioError("audio_busy");
  const job={token:crypto.randomUUID(),cancelled:false,invoked:false};activeAudioJobs.set(requestId,job);
  const check=()=>{if(job.cancelled||isCanceled?.())throw readableAudioError("audio_cancelled");};
  let unlisten:(()=>void)|undefined;
  try{
    check();const settings=override?normalizedAudioSettings(override,caps):readAudioSettings(model,caps);await flushPreferences();check();
    unlisten=onProgress?await listen<AudioProgressEvent>("audio-generation-progress",event=>{if(event.payload.requestId===requestId&&event.payload.jobToken===job.token&&!job.cancelled&&!isCanceled?.())onProgress(event.payload.stage,event.payload);}).catch(()=>undefined):undefined;
    check();
    // One conservative ledger entry per physical attempt, not per logical message.
    // These providers do not return a documented currency total in this adapter;
    // an unknown charge is never displayed as a confirmed zero.
    const usage:TokenUsage|undefined=model.startsWith("api:")?{id:"audio-attempt:"+job.token,requestId,model,purpose:"audio_generation",source:"api",reasoning:false,contextLimit:0,startedAt:Date.now(),status:"incomplete",inputTokens:null,outputTokens:null,confirmedCostUSD:null}:undefined;
    try{if(usage)await onUsage?.(usage);check();}
    catch(error){// This attempt is known not to have reached the native transport.
      if(usage)await onUsage?.(usage,true);
      throw error;
    }
    job.invoked=true;
    const result=await invoke<AudioRecord>("generate_audio",{request:{requestId,jobToken:job.token,chatId,model,prompt,outputFormat:settings.outputFormat??null,duration:settings.duration??null,lyrics:settings.lyrics??null,batchCount:settings.count??1}}).catch(reason=>{throw readableAudioError(reason);});
    if(usage)await onUsage?.({...usage,status:"completed",durationMs:Date.now()-usage.startedAt});
    window.dispatchEvent(new Event("stored-audio-changed"));return result;
  }finally{unlisten?.();if(activeAudioJobs.get(requestId)===job)activeAudioJobs.delete(requestId);}
}
export async function stopAudioGeneration(requestId:string){const job=activeAudioJobs.get(requestId);if(!job)return;job.cancelled=true;if(job.invoked)await invoke("stop_audio_generation",{requestId,jobToken:job.token}).catch(()=>{});}

export function createAudioGeneration(model:string,prompt:string,settings:AudioSettings,caps:AudioCapabilities,previous?:AudioGenerationState):AudioGenerationState{
 if(previous&&(previous.model!==model||previous.prompt!==prompt))previous=undefined;
 const normalized=normalizedAudioSettings(previous?.settings??settings,caps);if(model.startsWith("api:"))delete normalized.count;const count=normalized.count??1;
 return {active:true,model,prompt,settings:normalized,startedAt:Date.now(),slots:Array.from({length:count},(_,index)=>{const slot=previous?.slots[index];return slot?.audio?{...slot,status:"completed"}:{index,status:"queued"};})};
}
export function audioRecords(state:AudioGenerationState|undefined){return state?.slots.flatMap(slot=>slot.audio?[slot.audio]:[])??[];}
export async function generateAudioBatch(requestId:string,chatId:string,state:AudioGenerationState,caps:AudioCapabilities,onState:(state:AudioGenerationState)=>void,isCanceled:()=>boolean,onUsage?:(record:TokenUsage,discard?:boolean)=>void|Promise<void>){
 if(state.slots.length<1||state.slots.length>Math.min(4,state.model.startsWith("api:")?1:caps.maxCount??1))throw readableAudioError("audio_request");
 let current=state;const emit=(next:AudioGenerationState)=>{current=next;onState(next)};const patch=(index:number,update:Partial<AudioGenerationState["slots"][number]>)=>emit({...current,slots:current.slots.map(slot=>slot.index===index?{...slot,...update}:slot)});
 for(const slot of current.slots){if(slot.audio)continue;if(isCanceled())throw readableAudioError("audio_cancelled");patch(slot.index,{status:"generating",stage:"preparing",completedStages:undefined,totalStages:undefined});try{
   const audio=await generateAudio(requestId,chatId,current.model,current.prompt,caps,(stage,event)=>{if(isCanceled())return;const old=current.slots[slot.index];const valid=Number.isInteger(event.completedStages)&&Number.isInteger(event.totalStages)&&event.totalStages!>0&&event.completedStages!>=0&&event.completedStages!<event.totalStages!;patch(slot.index,{stage,completedStages:valid?Math.max(old.completedStages??0,event.completedStages!):old.completedStages,totalStages:valid?event.totalStages:old.totalStages});},current.settings,isCanceled,onUsage);
   patch(slot.index,{status:"completed",audio,stage:"completed"});if(isCanceled())throw readableAudioError("audio_cancelled");
 }catch(reason){if(!current.slots[slot.index].audio)patch(slot.index,{status:"failed",error:readableAudioError(reason).message});emit({...current,active:false});throw reason;}}
 emit({...current,active:false});return audioRecords(current);
}
