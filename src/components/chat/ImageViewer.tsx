import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import { readGeneratedImageUrl, type GeneratedImageRecord } from "../../lib/imageGeneration";
import "./ImageViewer.css";
import {ImageMaterialPanel} from "./ImageMaterialPanel";
import { ImageEditor } from "./ImageEditor";
export function ImageViewer({images,initialIndex,onClose}:{images:GeneratedImageRecord[];initialIndex:number;onClose:()=>void}) {
 const [index,setIndex]=useState(initialIndex),[zoom,setZoom]=useState(100),[pan,setPan]=useState({x:0,y:0}),[url,setUrl]=useState(""),[error,setError]=useState("");
 const dialog=useRef<HTMLElement>(null),canvas=useRef<HTMLDivElement>(null),drag=useRef<{x:number;y:number;px:number;py:number}|null>(null);
 const [versions,setVersions]=useState<GeneratedImageRecord[]>([]),[editing,setEditing]=useState(false),[preview,setPreview]=useState(""),[placing,setPlacing]=useState(false);
 const [baseImages]=useState(images);
 const list=[...baseImages,...versions.filter(v=>!baseImages.some(i=>i.path===v.path))];
 const active=list[index]??list[0];
 const close=()=>{if(!editing||window.confirm(t("Закрыть редактор без сохранения правок?")))onClose();};
 const scale=(n:number)=>setZoom(z=>Math.max(25,Math.min(400,z+n)));
 const reset=()=>{setZoom(100);setPan({x:0,y:0});};
 useEffect(()=>{let alive=true;setZoom(100);setPan({x:0,y:0});setUrl("");setError("");if(active)void readGeneratedImageUrl(active.path).then(u=>{if(alive)setUrl(u);}).catch(()=>{if(alive)setError(t("Не удалось открыть изображение."));});return()=>{alive=false;};},[active?.id,active?.path]);
 useEffect(()=>{const previous=document.activeElement;dialog.current?.focus();return()=>{if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};},[]);
 useEffect(()=>{const n=canvas.current;const wheel=(e:WheelEvent)=>{e.preventDefault();if(e.deltaY)scale(e.deltaY<0?10:-10);};n?.addEventListener("wheel",wheel,{passive:false});return()=>n?.removeEventListener("wheel",wheel);},[]);
 useEffect(()=>{if(!editing)dialog.current?.focus();},[editing]);
 useEffect(()=>{if(index>=list.length)setIndex(0);},[index,list.length]);
 if(!active)return null;
 const reveal=async()=>{try{await invoke("reveal_generated_image",{path:active.path});}catch{setError(t("Не удалось открыть расположение изображения."));}};
 return createPortal(<div className="image-viewer-overlay" onPointerDown={e=>{if(e.target===e.currentTarget)close();}}><section className="image-viewer" ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={t("Просмотр изображения")} onKeyDown={e=>{
 if(e.key==="Escape"){e.preventDefault();e.stopPropagation();close();}if(e.key!=="Tab"&&e.target instanceof HTMLElement && (e.target.closest(".image-editor") || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)))return;if((editing||placing)&&["ArrowLeft","ArrowRight"].includes(e.key))return;if(e.key==="ArrowLeft"){e.preventDefault();setIndex(i=>Math.max(0,i-1));}if(e.key==="ArrowRight"){e.preventDefault();setIndex(i=>Math.min(list.length-1,i+1));}if(e.key==="+"||e.key==="="){e.preventDefault();scale(10);}if(e.key==="-"){e.preventDefault();scale(-10);}if(e.key==="0")reset();
 if(e.key==="Tab"){const items=Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]')??[]),first=items[0],last=items[items.length-1];if(e.shiftKey&&(document.activeElement===first||document.activeElement===dialog.current)){e.preventDefault();last?.focus();}else if(!e.shiftKey&&(document.activeElement===last||document.activeElement===dialog.current)){e.preventDefault();first?.focus();}}}}>
 <header className="image-viewer-toolbar"><span>{t("Изображение {{current}} из {{total}}",{current:index+1,total:list.length})}{active.editedByUser&&<small className="image-viewer-provenance">{t("Изменено пользователем")}</small>}</span><div className="image-viewer-actions">
 {active.originalPath&&<button type="button" disabled={editing} aria-label={t("Открыть оригинал")} data-tooltip={t("Открыть оригинал")} onClick={()=>{const existing=list.findIndex(i=>i.path===active.originalPath);if(existing>=0)setIndex(existing);else{const original={...active,id:active.originalPath!,path:active.originalPath!,editedByUser:false,originalPath:undefined};setVersions(v=>[...v,original]);setIndex(list.length);}}}>↶</button>}
 <button type="button" disabled={active.path.startsWith("data:")} aria-label={t("Показать изображение в папке")} data-tooltip={t("Показать изображение в папке")} onClick={()=>void reveal()}><svg viewBox="0 0 24 24"><path d="M3 7V5h6l2 2h10v13H3Z"/></svg></button>
 <button type="button" disabled={placing||!url||active.path.startsWith("data:")} aria-label={t("Мини-редактор")} data-tooltip={t("Мини-редактор")} aria-pressed={editing} onClick={()=>{if(!editing||window.confirm(t("Закрыть редактор без сохранения правок?"))){setEditing(!editing);setPreview("");}}}><svg viewBox="0 0 24 24"><path d="M14 5H4v15h15V10M9 15l1-4L19 2l3 3-9 9Z"/></svg></button>
 <button type="button" disabled={editing||!url||active.path.startsWith("data:")} aria-label={t("Использовать изображение")} data-tooltip={t("Использовать изображение")} onClick={()=>setPlacing(v=>!v)}><svg viewBox="0 0 24 24"><path d="M3 4h11v16H3zM8 9v6m-3-3h6m5 0h6m-3-3 3 3-3 3"/></svg></button>
 <button type="button" aria-label={t("Закрыть просмотр")} data-tooltip={t("Закрыть просмотр")} onClick={close}><svg viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18"/></svg></button></div></header>
 <div className="image-viewer-body"><div className="image-viewer-main"><div className="image-viewer-canvas" ref={canvas} onPointerDown={e=>{if(e.button!==0||!url)return;e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,y:e.clientY,px:pan.x,py:pan.y};}} onPointerMove={e=>{const d=drag.current;if(d)setPan({x:d.px+e.clientX-d.x,y:d.py+e.clientY-d.y});}} onPointerUp={e=>{drag.current=null;if(e.currentTarget.hasPointerCapture(e.pointerId))e.currentTarget.releasePointerCapture(e.pointerId);}} onPointerCancel={()=>{drag.current=null;}}>
 {url?<img draggable={false} src={editing&&preview?preview:url} alt={active.prompt||t("Сгенерированное изображение")} style={{transform:"translate("+pan.x+"px,"+pan.y+"px) scale("+zoom/100+")"}} onError={()=>setError(t("Не удалось открыть изображение."))}/>:!error&&<span>{t("Загрузка изображения…")}</span>}</div>
 {list.length>1&&!editing&&!placing&&<><button type="button" className="image-viewer-prev" disabled={index===0} aria-label={t("Предыдущее изображение")} data-tooltip={t("Предыдущее изображение")} onClick={()=>setIndex(i=>i-1)}>‹</button><button type="button" className="image-viewer-next" disabled={index===list.length-1} aria-label={t("Следующее изображение")} data-tooltip={t("Следующее изображение")} onClick={()=>setIndex(i=>i+1)}>›</button></>}
 {error&&<p className="image-viewer-error" role="alert">{error}</p>}
 <footer className="image-viewer-footer"><button type="button" disabled={zoom===25} aria-label={t("Уменьшить масштаб")} data-tooltip={t("Уменьшить масштаб")} onClick={()=>scale(-10)}>−</button><button type="button" className="image-viewer-scale" aria-label={t("Сбросить масштаб")} data-tooltip={t("Сбросить масштаб")} onClick={reset}><output aria-live="polite">{zoom}%</output></button><button type="button" disabled={zoom===400} aria-label={t("Увеличить масштаб")} data-tooltip={t("Увеличить масштаб")} onClick={()=>scale(10)}>+</button></footer>
 </div>{editing&&url&&<ImageEditor surface={canvas} key={active.path} image={active} url={url} onPreview={setPreview} onClose={()=>{setEditing(false);setPreview("");}} onSaved={saved=>{setVersions(v=>[...v,saved]);setIndex(list.length);setEditing(false);setPreview("");}}/>}{placing&&<ImageMaterialPanel image={active} onClose={()=>{setPlacing(false);dialog.current?.focus();}}/>}</div>
 </section></div>,document.body);
}
