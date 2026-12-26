import {useEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {CloseIcon} from "../ui/CloseIcon";
import {CatalogSelect} from "../ui/CatalogSelect";
import {invoke} from "@tauri-apps/api/core";
import {t} from "../../i18n";
import type {AudioRecord} from "../../lib/audio";
import "./AudioGallery.css";
export function AudioPreview({record,onClose}:{record:AudioRecord;onClose:()=>void}){
 const dialog=useRef<HTMLDivElement>(null);
 useEffect(()=>{const previous=document.activeElement;dialog.current?.focus();return()=>{if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};},[]);
 return createPortal(<div className="audio-library-preview" ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("Аудио")} onPointerDown={event=>{if(event.target===event.currentTarget)onClose();}} onKeyDown={event=>{
  if(event.key==="Escape"){event.preventDefault();event.stopPropagation();onClose();}
  if(event.key==="Tab"){const items=[...dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),audio[controls],[tabindex="0"]')??[]],first=items[0],last=items[items.length-1];if(event.shiftKey&&(document.activeElement===first||document.activeElement===dialog.current)){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
 }}><button type="button" onClick={onClose} data-tooltip={t("Закрыть аудио")} aria-label={t("Закрыть аудио")}><CloseIcon size={15}/></button><AudioCard record={record}/></div>,document.body);
}
export function AudioGallery({records}:{records:AudioRecord[]}){return <div className="generated-audio-gallery">{records.map(record=><AudioCard key={record.id} record={record}/>)}</div>;}
export function AudioCard({record}:{record:AudioRecord}){
 const [url,setUrl]=useState(""),[error,setError]=useState(""),[loading,setLoading]=useState(false);
 const [exportFormats,setExportFormats]=useState<string[]>([]),[exportFormat,setExportFormat]=useState("wav"),[exporting,setExporting]=useState(false),[exportOpen,setExportOpen]=useState(false);
 const epoch=useRef(0);
 useEffect(()=>{epoch.current++;setUrl("");setError("");setLoading(false);setExportOpen(false);return()=>{epoch.current++;};},[record.path]);
 const load=async()=>{if(loading||url)return;const current=epoch.current;setLoading(true);try{const value=await invoke<string>("read_generated_audio",{path:record.path});if(epoch.current===current)setUrl(value);}catch{if(epoch.current===current)setError(t("Аудиофайл удалён или недоступен."));}finally{if(epoch.current===current)setLoading(false);}};
 const action=(command:string)=>void invoke(command,{path:record.path}).catch(()=>setError(t("Не удалось открыть или сохранить аудио.")));
 const openExport=async()=>{if(exportOpen){setExportOpen(false);return;}try{const formats=await invoke<string[]>("audio_export_formats",{originalFormat:record.format});setExportFormats(formats);setExportFormat(formats[0]??"wav");setExportOpen(true);}catch{setError(t("Не удалось открыть или сохранить аудио."));}};
 const convert=async()=>{setExporting(true);try{await invoke("export_stored_audio_format",{path:record.path,format:exportFormat});setExportOpen(false);}catch{setError(t("Не удалось преобразовать аудио."));}finally{setExporting(false);}};
 return <section className="generated-audio-card"><div className="generated-audio-heading"><span className="generated-audio-glyph" aria-hidden="true">♫</span><div><strong>{record.prompt.slice(0,80)||t("Аудио")}</strong><small>{record.format} · {(record.bytes/1024/1024).toFixed(1)} MB</small>{record.model.startsWith("audio-gen:")&&<small>{record.attribution??t("Powered by Stability AI")}</small>}</div></div>
 {url?<audio controls preload="metadata" src={url} aria-label={t("Прослушать аудио")} onError={()=>setError(t("Браузер не поддерживает этот аудиоформат."))}/>:<button type="button" className="audio-load" onClick={()=>void load()} disabled={loading} data-tooltip={t("Загрузить аудио для прослушивания")}>{t(loading?"Загрузка…":"Прослушать аудио")}</button>}
 <footer><button type="button" onClick={()=>action("export_stored_audio_download")} data-tooltip={t("Скачать аудио в Загрузки")}>{t("Скачать")}</button><button type="button" onClick={()=>void openExport()} aria-expanded={exportOpen} data-tooltip={t("Скачать в другом формате")}>{t("Формат аудио")}</button><button type="button" onClick={()=>action("reveal_stored_audio")} data-tooltip={t("Показать аудио в проводнике")}>{t("Папка")}</button></footer>{exportOpen&&<div className="audio-export-row">{exportFormats.length>0&&<><CatalogSelect label={t("Формат аудио")} value={exportFormat} options={exportFormats.map(value=>({value,label:value.toUpperCase()}))} onChange={setExportFormat}/><button type="button" disabled={exporting} onClick={()=>void convert()}>{t(exporting?"Подготовка аудио…":"Скачать")}</button></>}{exportFormats.length<=1&&<small>{t("Для других форматов установите FFmpeg.")}</small>}</div>}{error&&<p role="alert">{error}</p>}</section>;
}
