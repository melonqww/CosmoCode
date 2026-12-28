import {useEffect,useId,useState,type ReactNode} from "react";
import {invoke} from "@tauri-apps/api/core";
import {t,locale} from "../../i18n";
import {type VideoRecord,type VideoCapabilities,type VideoSettings,type VideoRange,useVideoSettings,videoApiEstimate,useVideoCapabilities,isVideoApi} from "../../lib/video";
import {getEnabledApiModels} from "../../lib/apiPresets";
import {modelDisplayName} from "../../lib/modelCatalog";
import type {ApiProviderConfig} from "../../types/workspace";
import {CatalogSelect} from "../ui/CatalogSelect";
import {AnimatedDisclosure} from "../ui/AnimatedDisclosure";
import {SnapSlider} from "../ui/SnapSlider";
import "./ImageGenerationControls.css";
import "./VideoGenerationControls.css";

type Update=(patch:Partial<VideoSettings>)=>void;
function Row({label,help,full,children}:{label:string;help?:string;full?:boolean;children:ReactNode}){
 return full?<div className="tuning-parameter video-tuning-row"><div><span className="video-tuning-label">{label}</span>{help&&<p>{help}</p>}</div><div className="tuning-value-control video-tuning-value">{children}</div></div>:<div className="image-gen-row"><span className="image-gen-label">{label}</span>{children}{help&&<small className="image-gen-auto-note">{help}</small>}</div>;
}
function Choice({label,values,value,onChange,full,help}:{label:string;values:{value:string;label:string}[];value:string;onChange:(value:string)=>void;full?:boolean;help?:string}){
 if(!values.length)return null;
 return <Row label={label} help={help} full={full}>{values.length>6?<CatalogSelect label={label} value={value} options={values} onChange={onChange}/>:<div className="image-gen-pills video-choice-pills" role="group" aria-label={label}>{values.map(v=><button key={v.value} type="button" aria-pressed={value===v.value} className={value===v.value?"active":""} onClick={()=>onChange(v.value)}>{v.label}</button>)}</div>}</Row>;
}
const seconds=(n:number)=>t("{{seconds}} sec.",{seconds:n.toLocaleString(locale(),{maximumFractionDigits:1})});
function NumberField({label,help,range,value,onChange,full,integer=true,slider=false}:{label:string;help?:string;range:VideoRange;value:number;onChange:(value:number)=>void;full?:boolean;integer?:boolean;slider?:boolean}){
 const id=useId();const [draft,setDraft]=useState(String(value)),[invalid,setInvalid]=useState(false);
 useEffect(()=>{setDraft(String(value));setInvalid(false)},[value,range.min,range.max]);
 const commit=()=>{const n=Number(draft);if(!draft.trim()||!Number.isFinite(n)||n<range.min||n>range.max||(integer&&!Number.isInteger(n))){setInvalid(true);return}setInvalid(false);onChange(n)};
 const count=Math.min(12,range.max-range.min+1);const ticks=Array.from({length:count},(_,i)=>Math.round(range.min+i*(range.max-range.min)/Math.max(1,count-1)));
 return <Row label={label} help={help} full={full}><div className="video-number-field">{slider&&full&&range.max>range.min&&<SnapSlider label={label} min={range.min} max={range.max} marks={ticks} value={value} onChange={onChange}/>}<input id={id} type="number" aria-label={label} aria-invalid={invalid} aria-describedby={invalid?id+"-error":undefined} min={range.min} max={range.max} step={integer?1:0.1} value={draft} onChange={e=>{setDraft(e.target.value);setInvalid(false)}} onBlur={commit} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();e.currentTarget.blur()}if(e.key==="Escape"){e.stopPropagation();setDraft(String(value));setInvalid(false)}}}/>{invalid&&<small id={id+"-error"} role="alert">{t("Video value must be between {{min}} and {{max}}",{min:range.min,max:range.max})}</small>}</div></Row>;
}
function OutputFields({c,s,update,full}:{c:VideoCapabilities;s:VideoSettings;update:Update;full?:boolean}){
 const options=(values:(string|number)[],label?:(v:string|number)=>string)=>values.map(v=>({value:String(v),label:label?.(v)??String(v)}));
 return <div className={full?"video-tuning-fields":"video-compact-fields"}>
 <Choice label={t("Resolution")} values={options(c.resolutions??[],v=>c.local?String(v)+" px":String(v))} value={s.resolution} onChange={resolution=>update({resolution})} full={full} help={full?t("Video resolution affects detail, memory and generation time."):undefined}/>
 <Choice label={t("Aspect ratio")} values={options(c.aspects??[])} value={s.aspect} onChange={aspect=>update({aspect})} full={full}/>
 {c.frames&&<Choice label={t("Frames")} values={options(c.frames)} value={String(s.frames)} onChange={v=>update({frames:Number(v)})} full={full} help={full?t("More frames produce a longer clip at the same FPS."):undefined}/>}
 {c.fps&&<Choice label="FPS" values={options(c.fps)} value={String(s.fps)} onChange={v=>update({fps:Number(v)})} full={full}/>}
 {c.durations&&<Choice label={t("Duration")} values={options(c.durations,v=>seconds(Number(v)))} value={String(s.duration)} onChange={v=>update({duration:Number(v)})} full={full}/>}
 {(c.maxCount??1)>1&&<Choice label={t("Count")} values={options(Array.from({length:Math.min(4,c.maxCount!)},(_,i)=>i+1))} value={String(s.count)} onChange={v=>update({count:Number(v)})} full={full} help={full?t("Clips are generated one at a time."):undefined}/>}
 {!!c.qualities?.length&&<Choice label={t("Video quality")} values={[{value:"",label:t("Provider default")},...options(c.qualities,v=>v==="low"?t("Low quality"):v==="high"?t("High quality"):String(v))]} value={s.quality??""} onChange={quality=>update({quality:quality||undefined})} full={full}/>}
 </div>;
}
function AdvancedFields({c,s,update,full}:{c:VideoCapabilities;s:VideoSettings;update:Update;full?:boolean}){
 const a=c.advanced;const random=s.seed===undefined||s.seed===-1;
 return <div className={full?"video-tuning-fields":"video-compact-fields"}>
 {a&&<>
 <NumberField label={t("Sampling steps")} help={t("Number of denoising steps. More steps take longer.")+(a.extraHighNoiseSteps? " "+t("This recipe adds {{count}} high-noise steps.",{count:a.extraHighNoiseSteps}):"")} range={a.steps} value={s.steps??a.steps.default} onChange={steps=>update({steps})} full={full} slider/>
 <NumberField label={t("Guidance (CFG)")} help={t("Controls how strongly generation follows the prompt. Higher is not always better.")} range={a.guidance} value={s.guidance??a.guidance.default} onChange={guidance=>update({guidance})} integer={false} full={full}/>
 <NumberField label={t("CPU threads")} help={t("Computation threads used by the video runtime. GPU placement and memory offload remain automatic.")} range={a.threads} value={s.threads??a.threads.default} onChange={threads=>update({threads})} full={full} slider/>
 </>}
 {c.seedSupported&&<><Choice label={t("Seed mode")} values={[{value:"random",label:t(a?"Random seed":"Provider default")},{value:"fixed",label:t("Fixed seed")}]} value={random?"random":"fixed"} onChange={v=>update({seed:v==="random"?(a?-1:undefined):(a?.seedDefault??42)})} full={full} help={full?t("A fixed seed reuses starting noise; output can still differ across runtimes or providers."):undefined}/>
 {!random&&<NumberField label={t("Seed")} range={{min:0,max:2147483647,default:42}} value={s.seed??42} onChange={seed=>update({seed})} full={full}/>}</>}
 </div>;
}
function Summary({model,c,s}:{model:string;c:VideoCapabilities;s:VideoSettings}){
 const [samples,setSamples]=useState<VideoRecord[]>([]);
 useEffect(()=>{let live=true;const load=()=>void invoke<VideoRecord[]>("list_stored_video").then(rows=>{if(live)setSamples(Array.isArray(rows)?rows:[])}).catch(()=>{});load();window.addEventListener("stored-video-changed",load);return()=>{live=false;window.removeEventListener("stored-video-changed",load)}},[model,c.timingIdentity]);
 const a=c.advanced;
 const measured=samples.filter(v=>v.model===model&&v.timingIdentity&&v.timingIdentity===c.timingIdentity&&v.generationMs>0&&v.settings?.resolution===s.resolution&&v.settings?.aspect===s.aspect&&(v.settings?.frames??null)===(s.frames??null)&&(v.settings?.fps??null)===(s.fps??null)&&(v.settings?.duration??null)===(s.duration??null)&&(v.settings?.steps??a?.steps.default)===(s.steps??a?.steps.default)&&(v.settings?.guidance??a?.guidance.default)===(s.guidance??a?.guidance.default)&&(v.settings?.threads??a?.threads.default)===(s.threads??a?.threads.default)&&(v.settings?.quality??null)===(s.quality??null)).slice(0,8);
 const eta=measured.length?measured.reduce((n,v)=>n+v.generationMs,0)/measured.length/1000*s.count:undefined;
 return <div className="video-settings-summary"><div className="video-settings-metrics"><div><small>{t("Clip duration")}</small><strong>{s.frames&&s.fps?seconds(s.frames/s.fps):s.duration?seconds(s.duration):"—"}</strong></div><div><small>{t("Measured video generation estimate")}</small><strong>{eta===undefined?"—":seconds(Math.round(eta))}{eta!==undefined&&<small> ({measured.length})</small>}</strong></div>{!c.local&&<div><small>{t("Estimated output cost")}</small><strong>{videoApiEstimate(s,c)!==null?"$"+videoApiEstimate(s,c)!.toFixed(2):t("Provider price")}</strong></div>}</div>
 {eta===undefined&&<p className="image-gen-auto-note">{t("No measured video generation time yet")}</p>}
 {c.image&&<p className="image-gen-auto-note">{t(c.text?"Optional image reference":"Image reference required")}</p>}
 {!c.local&&<p className="image-gen-auto-note">{t("Input and provider charges may vary")}</p>}
 {c.remoteCancel===false&&<p className="image-gen-auto-note">{t("Stopping this cloud video may not cancel the provider job or charges")}</p>}
 </div>;
}
export function VideoGenerationControls({model,capabilities:c}:{model:string;capabilities:VideoCapabilities}){
 const [s,update,reset]=useVideoSettings(model,c);if(!c.generator)return null;
 return <div className="image-gen-controls video-settings-compact" aria-label={t("Video generation")}><div className="image-gen-heading">{t("Video generation")}</div><Summary model={model} c={c} s={s}/><OutputFields c={c} s={s} update={update}/>{(c.advanced||c.seedSupported)&&<details className="video-settings-advanced"><summary>{t("Advanced video settings")}</summary><AdvancedFields c={c} s={s} update={update}/></details>}<button type="button" className="video-settings-reset" onClick={reset}>{t("Reset video settings")}</button></div>;
}
export function VideoModelTuning({model,capabilities:c}:{model:string;capabilities:VideoCapabilities}){
 const [s,update,reset]=useVideoSettings(model,c);if(!c.generator)return <p className="tuning-auto-notice" role="status">{t("Video model or runtime unavailable")}</p>;
 return <div className="tuning-main-groups video-model-tuning" key={model}><div className="video-summary-card"><Summary model={model} c={c} s={s}/><button className="tuning-auto-button" type="button" onClick={reset}>{t("Reset video settings")}</button></div><AnimatedDisclosure title={t("Video output")} description={t("Resolution, aspect ratio, clip length and quantity")} defaultOpen><OutputFields c={c} s={s} update={update} full/></AnimatedDisclosure>{(c.advanced||c.seedSupported)&&<AnimatedDisclosure title={t("Advanced video settings")} description={t("Only parameters supported by the selected video model")} defaultOpen><AdvancedFields c={c} s={s} update={update} full/></AnimatedDisclosure>}</div>;
}
export function ApiVideoModelTuning({config}:{config:ApiProviderConfig}){
 const models=getEnabledApiModels(config).filter(m=>isVideoApi(m.preset,m.modelId,config.providers?.[m.preset]?.baseUrl??(m.preset===config.preset?config.baseUrl:""),config));
 const [selected,setSelected]=useState("");const model=models.some(m=>m.apiId===selected)?selected:models[0]?.apiId??"";
 const caps=useVideoCapabilities(model,config);
 if(!models.length)return null;
 return <section className="tuning-model-card video-api-tuning"><div className="tuning-model"><div><h2>{t("Video generation")}</h2><p>{t("Only parameters supported by the selected video model")}</p></div><CatalogSelect label={t("Video model")} value={model} onChange={setSelected} options={models.map(m=>({value:m.apiId,label:modelDisplayName(m.apiId)}))}/></div><VideoModelTuning key={model} model={model} capabilities={caps}/></section>;
}
