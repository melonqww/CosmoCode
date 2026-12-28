import {VideoPreview} from "../chat/VideoGallery";
import type {VideoRecord} from "../../lib/video";
import { CloseIcon } from "../ui/CloseIcon";
import {useEffect,useMemo,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {t,locale} from "../../i18n";
import type {Chat,Message} from "../../types/workspace";
import {collectChatMaterials,filterChatMaterials,type MaterialFilters} from "../../lib/chatMaterials";
import {modelDisplayName} from "../../lib/modelCatalog";
import type {GeneratedImageRecord} from "../../lib/imageGeneration";
import {ImageViewer} from "../chat/ImageViewer";
import {AudioCard} from "../chat/AudioGallery";
import type {AudioRecord} from "../../lib/audio";
import {CatalogSelect} from "../ui/CatalogSelect";
import "./ChatMaterialsPanel.css";

export function ChatMaterialsPanel({chat,onClose,onDocument,loadMessages}:{chat:Chat;onClose:()=>void;onDocument:(id:string)=>void;loadMessages?:(chat:Chat)=>Promise<Message[]>}) {
 const [videoViewer,setVideoViewer]=useState<VideoRecord|null>(null),[storedVideo,setStoredVideo]=useState<VideoRecord[]>([]);
 useEffect(()=>{let alive=true;setStoredVideo([]);setVideoViewer(null);const refresh=()=>void invoke<VideoRecord[]>("list_stored_video",{chatId:chat.id}).then(rows=>{if(alive)setStoredVideo(Array.isArray(rows)?rows:[])}).catch(()=>{});refresh();window.addEventListener("stored-video-changed",refresh);return()=>{alive=false;window.removeEventListener("stored-video-changed",refresh)}},[chat.id]);
 const [audioViewer,setAudioViewer]=useState<AudioRecord|null>(null),[storedAudio,setStoredAudio]=useState<AudioRecord[]>([]),[audioError,setAudioError]=useState("");
 useEffect(()=>{let alive=true,epoch=0;setAudioError("");const refresh=()=>{const seq=++epoch;void invoke<AudioRecord[]>("list_stored_audio",{chatId:chat.id}).then(value=>{if(alive&&seq===epoch){setStoredAudio(Array.isArray(value)?value:[]);setAudioError("");}}).catch(()=>{if(alive&&seq===epoch)setAudioError(t("Не удалось загрузить материалы чата."));});};refresh();window.addEventListener("stored-audio-changed",refresh);return()=>{alive=false;window.removeEventListener("stored-audio-changed",refresh);};},[chat.id]);
 const [history,setHistory]=useState<Message[]>([]),[stored,setStored]=useState<GeneratedImageRecord[]>([]),[error,setError]=useState(""),[loading,setLoading]=useState(false),[filters,setFilters]=useState<MaterialFilters>({order:"newest",kind:"all",model:"all",origin:"all"}),[viewer,setViewer]=useState<GeneratedImageRecord|null>(null);
 useEffect(()=>{let alive=true;setLoading(false);setHistory([]);setStored([]);setViewer(null);setAudioViewer(null);setStoredAudio([]);setError("");setFilters({order:"newest",kind:"all",model:"all",origin:"all"});if(chat.messages.some(m=>m.unloaded)&&loadMessages){setLoading(true);void loadMessages(chat).then(messages=>{if(alive)setHistory(messages);}).catch(()=>{if(alive)setError(t("Не удалось загрузить материалы чата."));}).finally(()=>{if(alive)setLoading(false);});}return()=>{alive=false;};},[chat.id]);
 useEffect(()=>{let alive=true;const refresh=()=>void invoke<GeneratedImageRecord[]>("list_stored_images", {chatId:chat.id}).then(images=>{if(alive)setStored(images);}).catch(()=>{if(alive)setError(t("Не удалось загрузить материалы чата."));});refresh();window.addEventListener("stored-images-changed",refresh);return()=>{alive=false;window.removeEventListener("stored-images-changed",refresh);};},[chat.id]);
 const messages=useMemo(()=>chat.messages.map((message,index)=>message.unloaded?history[index]??message:message),[chat.messages,history]);
 const all=useMemo(()=>collectChatMaterials(messages,stored,chat.id,storedAudio,storedVideo),[messages,stored,chat.id,storedAudio,storedVideo]);
 const materials=useMemo(()=>filterChatMaterials(all,filters),[all,filters]);
 const images=materials.flatMap(m=>m.image?[m.image]:[]);
 const change=(key:keyof MaterialFilters,value:string)=>setFilters(current=>({...current,[key]:value}));
 const models=[...new Set(all.map(item=>item.model).filter(Boolean))].sort();
 const filter=(label:string,key:keyof MaterialFilters,options:{value:string;label:string}[])=><div className="chat-materials-filter"><span>{t(label)}</span><CatalogSelect label={t(label)} value={filters[key]} onChange={value=>change(key,value)} options={options}/></div>;
 return <aside className="chat-materials-panel" aria-label={t("Созданные")}><header><strong>{t("Созданные")}</strong><button type="button" onClick={onClose} aria-label={t("Закрыть материалы чата")} data-tooltip={t("Закрыть материалы чата")}><CloseIcon size={15} /></button></header>
 <div className="chat-materials-filters">
 {filter("По дате","order",[{value:"newest",label:t("Сначала новые")},{value:"oldest",label:t("Сначала старые")}])}
 {filter("Тип материала","kind",[{value:"all",label:t("Все типы")},...[...new Set(all.map(item=>item.kind))].sort().map(value=>({value,label:t(({image:"Изображения",document:"Документы",video:"Видео",audio:"Аудио",other:"Другие файлы"})[value])}))])}
 {filter("Модель","model",[{value:"all",label:t("Все модели")},...models.map(value=>({value,label:modelDisplayName(value)||value})),...(all.some(item=>!item.model)?[{value:"unknown",label:t("Модель не указана")}]:[])])}
 {filter("Автор","origin",[{value:"all",label:t("Все авторы")},{value:"model",label:t("Создано моделью")},{value:"user",label:t("Пользователь")}])}
 </div>
 <div className="chat-materials-list">{loading&&<p role="status">{t("Загрузка:")}</p>}{(error||audioError)&&<p role="alert">{error||audioError}</p>}{!materials.length&&!loading&&<p>{t(all.length?"Нет материалов по выбранным фильтрам.":"В этом чате пока нет документов и фото.")}</p>}{materials.map(item=><button type="button" className="chat-material-row" key={item.key} onClick={()=>{if(item.video)setVideoViewer(item.video);else if(item.audio)setAudioViewer(item.audio);else if(item.image)setViewer(item.image);else if(item.document)onDocument(item.document.id);else if(item.attachment)void invoke("open_attachment_in_default_app",{name:item.name,dataUrl:item.attachment.dataUrl}).catch(()=>setError(t("Не удалось открыть файл.")));}}>
 <span className="chat-material-kind" aria-hidden="true">{item.image?<svg viewBox="0 0 24 24"><path d="M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6"/><circle cx="15" cy="8" r="1"/></svg>:<svg viewBox="0 0 24 24"><path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h7"/></svg>}</span><span><strong>{item.name}</strong><small>{item.origin==="user"?t("Пользователь"):t("Создано моделью")}{item.model?` · ${modelDisplayName(item.model)||item.model}`:""}{item.date?` · ${new Date(item.date).toLocaleDateString(locale())}`:""}{item.image?.editedByUser?` · ${t("Изменено пользователем")}`:""}</small></span></button>)}</div>
 {videoViewer&&<VideoPreview record={videoViewer} chatId={chat.id} onClose={()=>setVideoViewer(null)}/>}
 {audioViewer&&<div className="audio-panel-preview"><button type="button" onClick={()=>setAudioViewer(null)} aria-label={t("Закрыть аудио")} data-tooltip={t("Закрыть аудио")}><CloseIcon size={15}/></button><AudioCard record={audioViewer}/></div>}
 {viewer&&<ImageViewer images={images} initialIndex={Math.max(0,images.findIndex(i=>i.path===viewer.path))} onClose={()=>setViewer(null)}/>}</aside>;
}
