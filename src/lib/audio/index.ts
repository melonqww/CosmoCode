import {useCallback,useEffect,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {listen} from "@tauri-apps/api/event";
import {flushPreferences,readPreference,useWorkspaceValue} from "../workspaceStorage";
import type {AudioCapabilities,AudioRecord,AudioSettings} from "./types";
import {readableAudioError} from "./errors";
export type {AudioRecord,AudioSettings,AudioCapabilities} from "./types";
export const EMPTY_AUDIO:AudioCapabilities={generator:false,kind:"none",formats:[],duration:false,source:""};
export async function loadAudioCapabilities(model:string):Promise<AudioCapabilities>{
  if(!model.startsWith("audio-gen:"))return EMPTY_AUDIO;
  try{return {...EMPTY_AUDIO,...await invoke<AudioCapabilities>("audio_model_capabilities",{model})};}catch{return EMPTY_AUDIO;}
}
export function useAudioCapabilities(model:string){const [state,setState]=useState({model:"",caps:EMPTY_AUDIO});useEffect(()=>{let alive=true,epoch=0;const refresh=()=>{const revision=++epoch;void loadAudioCapabilities(model).then(caps=>{if(alive&&revision===epoch)setState({model,caps});});};refresh();window.addEventListener("cosmocode-audio-models-changed",refresh);return()=>{alive=false;window.removeEventListener("cosmocode-audio-models-changed",refresh);};},[model]);return state.model===model?state.caps:EMPTY_AUDIO;}
const KEY="cosmocode.audio-settings.v1";
export function normalizedAudioSettings(settings:AudioSettings,caps:AudioCapabilities):AudioSettings{
  return {outputFormat:caps.formats.includes(settings.outputFormat??"")?settings.outputFormat:caps.formats[0],...(caps.duration?{duration:Math.round(Math.max(1,Math.min(caps.maxDuration??120,Number(settings.duration)||(caps.defaultDuration??(caps.kind==="sound"?8:30)))))}:{}),...(caps.lyrics&&settings.lyrics?{lyrics:settings.lyrics.slice(0,4000)}:{})};
}
export function readAudioSettings(model:string,caps:AudioCapabilities){const store=readPreference<Record<string,AudioSettings>>(KEY,{});return normalizedAudioSettings(store?.[model]??{},caps);}
export function useAudioSettings(model:string,caps:AudioCapabilities):[AudioSettings,(patch:AudioSettings)=>void]{const [store,set]=useWorkspaceValue<Record<string,AudioSettings>>(KEY,{});const update=useCallback((patch:AudioSettings)=>set(current=>({...current,[model]:normalizedAudioSettings({...current[model],...patch},caps)})),[model,caps,set]);return [normalizedAudioSettings(store[model]??{},caps),update];}
export async function generateAudio(requestId:string,chatId:string,model:string,prompt:string,caps:AudioCapabilities,onProgress?:(stage:string)=>void):Promise<AudioRecord>{
  if(!model.startsWith("audio-gen:")||!caps.generator)throw readableAudioError("audio_protocol_unsupported");
  const settings=readAudioSettings(model,caps);await flushPreferences();
  const unlisten=onProgress?await listen<{requestId:string;stage:string}>("audio-generation-progress",event=>{if(event.payload.requestId===requestId)onProgress(event.payload.stage);}).catch(()=>undefined):undefined;
  let result:AudioRecord;try{result=await invoke<AudioRecord>("generate_audio",{request:{requestId,chatId,model,prompt,outputFormat:settings.outputFormat??null,duration:settings.duration??null,lyrics:settings.lyrics??null}}).catch(reason=>{throw readableAudioError(reason);});}finally{unlisten?.();}
  window.dispatchEvent(new Event("stored-audio-changed"));return result;
}
export async function stopAudioGeneration(requestId:string){await invoke("stop_audio_generation",{requestId}).catch(()=>{});}
