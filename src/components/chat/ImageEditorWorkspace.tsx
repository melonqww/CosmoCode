import { useEffect, useRef, useState } from "react";
import { t } from "../../i18n";
import { readGeneratedImageUrl, type GeneratedImageRecord } from "../../lib/imageGeneration";
import { ImageEditor } from "./ImageEditor";
import "./ImageEditorWorkspace.css";

export function ImageEditorWorkspace({image,onClose,onSaved}:{image:GeneratedImageRecord;onClose:()=>void;onSaved:(image:GeneratedImageRecord)=>void}) {
  const surface=useRef<HTMLDivElement>(null);
  const [url,setUrl]=useState(""),[preview,setPreview]=useState(""),[error,setError]=useState("");
  useEffect(()=>{let alive=true;setUrl("");setPreview("");setError("");void readGeneratedImageUrl(image.path).then(value=>{if(alive)setUrl(value);}).catch(()=>{if(alive)setError(t("Не удалось открыть изображение."));});return()=>{alive=false;};},[image.path]);
  return <section className="chat-image-editor" aria-label={t("Мини-редактор")}>
    <div className="chat-image-editor-preview" ref={surface}>{url&&<img src={preview||url} alt={image.prompt||t("Сгенерированное изображение")} draggable={false}/>}</div>
    {error&&<p role="alert">{error}</p>}
    {url?<ImageEditor key={image.path} image={image} url={url} surface={surface} onPreview={setPreview} onClose={onClose} onSaved={onSaved}/>:<button type="button" onClick={onClose}>{t("Закрыть редактор")}</button>}
  </section>;
}
