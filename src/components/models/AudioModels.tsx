import {useEffect,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {t} from "../../i18n";
import {readableAudioError} from "../../lib/audio/errors";
type Model={name:string;displayName:string;readiness:string;size:number};
export function AudioModels(){
 const [models,setModels]=useState<Model[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState("");
 useEffect(()=>{let alive=true;const refresh=()=>void invoke<Model[]>("local_audio_models").then(rows=>{if(alive)setModels(rows);}).catch(reason=>{if(alive)setError(readableAudioError(reason).message);});refresh();window.addEventListener("cosmocode-audio-models-changed",refresh);return()=>{alive=false;window.removeEventListener("cosmocode-audio-models-changed",refresh);};},[]);
 const remove=async(model:Model)=>{if(busy||!window.confirm(t("Remove audio model {{model}}?",{model:model.displayName})))return;setBusy(true);setError("");try{await invoke("delete_audio_model",{id:model.name});setModels(rows=>rows.filter(row=>row.name!==model.name));window.dispatchEvent(new Event("cosmocode-audio-models-changed"));window.dispatchEvent(new Event("cosmocode-library-changed"));}catch(reason){setError(readableAudioError(reason).message);}finally{setBusy(false);}};
 return <section className="tuning-model-card audio-models"><h3>{t("Installed sound and music models")}</h3><p>{t("Choose and download compatible audio models in the catalog. Only the selected model is loaded for generation.")}</p>
 {models.map(model=><div key={model.name}><strong>{model.displayName}</strong><small> · {(model.size/1024/1024).toFixed(1)} MB · {t(model.readiness==="ready"?"Ready":model.readiness==="missing-audio-model"?"Audio model files missing":"Audio runtime required")}</small><button type="button" disabled={busy} data-tooltip={t("Remove model")} onClick={()=>void remove(model)}>{t("Remove model")}</button></div>)}
 {error&&<p role="alert">{error}</p>}</section>;
}
