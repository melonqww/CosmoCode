import {t} from "../../i18n";
import {useAudioSettings,type AudioCapabilities} from "../../lib/audio";
import {CatalogSelect} from "../ui/CatalogSelect";
import "./ImageGenerationControls.css";
export function AudioGenerationControls({model,capabilities}:{model:string;capabilities:AudioCapabilities}){
 const [settings,update]=useAudioSettings(model,capabilities);if(!capabilities.generator)return null;
 return <div className="image-gen-controls" aria-label={t("Audio settings")}><div className="image-gen-heading">{t("Audio settings")}</div>
 <p className="image-gen-auto-note">{t(capabilities.kind==="music"?"Describe the original music you want to generate.":"Describe the sound effect you want to generate.")}</p>
 <div className="image-gen-row"><span className="image-gen-label">{t("Audio format")}</span><CatalogSelect label={t("Audio format")} value={settings.outputFormat??"wav"} onChange={outputFormat=>update({outputFormat})} options={capabilities.formats.map(value=>({value,label:value.toUpperCase()}))}/></div>
 {capabilities.lyrics&&<label className="image-gen-row"><span className="image-gen-label">{t("Original lyrics (optional)")}</span><textarea maxLength={4000} rows={3} value={settings.lyrics??""} onChange={event=>update({lyrics:event.target.value})}/></label>}
 {capabilities.duration&&<label className="image-gen-row"><span className="image-gen-label">{t("Audio duration")}</span><input type="range" min="1" max={capabilities.maxDuration??120} step="1" value={settings.duration??30} onChange={event=>update({duration:Number(event.target.value)})}/><span>{settings.duration} {t("sec.")}</span></label>}
 <p className="image-gen-auto-note">{t("Audio duration affects generation time and output size.")}</p></div>;
}
