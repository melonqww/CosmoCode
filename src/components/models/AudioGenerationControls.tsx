import {t} from "../../i18n";
import {measuredAudioSpeed,type SpeedData} from "../../lib/modelSpeed";
import {AudioSpeedValue} from "./AudioSpeedValue";
import {useAudioSettings,type AudioCapabilities} from "../../lib/audio";
import {CatalogSelect} from "../ui/CatalogSelect";
import "./ImageGenerationControls.css";
export function AudioGenerationControls({model,capabilities,speedData}:{model:string;capabilities:AudioCapabilities;speedData?:SpeedData|null}){
 const [settings,update]=useAudioSettings(model,capabilities);if(!capabilities.generator)return null;
 return <div className="image-gen-controls" aria-label={t("Audio settings")}><div className="image-gen-heading">{t("Audio settings")}</div>
 <AudioSpeedValue sample={measuredAudioSpeed(model,capabilities,settings,speedData??null)} count={settings.count??1}/>
 <p className="image-gen-auto-note">{t(capabilities.kind==="music"?"Describe the original music you want to generate.":"Describe the sound effect you want to generate.")}</p>
 <div className="image-gen-row"><span className="image-gen-label">{t("Audio format")}</span><CatalogSelect label={t("Audio format")} value={settings.outputFormat??"wav"} onChange={outputFormat=>update({outputFormat})} options={capabilities.formats.map(value=>({value,label:value.toUpperCase()}))}/></div>
 {capabilities.lyrics&&<label className="image-gen-row"><span className="image-gen-label">{t("Original lyrics (optional)")}</span><textarea maxLength={4000} rows={3} value={settings.lyrics??""} onChange={event=>update({lyrics:event.target.value})}/></label>}
 {capabilities.duration&&<label className="image-gen-row"><span className="image-gen-label">{t("Audio duration")}</span><input type="range" min={capabilities.minDuration??1} max={capabilities.maxDuration??120} step={capabilities.durationStep??1} value={settings.duration??30} onChange={event=>update({duration:Number(event.target.value)})}/><span>{settings.duration} {t("sec.")}</span></label>}
 {Number(capabilities.maxCount)>1&&<div className="image-gen-row"><span className="image-gen-label">{t("Audio count")}</span><div className="image-gen-pills" role="group" aria-label={t("Audio count")}>{Array.from({length:Math.min(4,capabilities.maxCount!)},(_,i)=>i+1).map(count=><button type="button" key={count} className={(settings.count??1)===count?"active":""} aria-pressed={(settings.count??1)===count} onClick={()=>update({count})}>{count}</button>)}</div></div>}
 {capabilities.duration&&<p className="image-gen-auto-note">{t("Audio duration affects generation time and output size.")}</p>}{Number(capabilities.maxCount)>1&&<p className="image-gen-auto-note">{t("Clips are generated one at a time.")}</p>}</div>;
}
