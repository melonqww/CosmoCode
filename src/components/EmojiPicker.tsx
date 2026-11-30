import {useEffect,useId,useLayoutEffect,useRef,useState} from "react";
import {createPortal} from "react-dom";
import {t} from "../i18n";
import {useWorkspaceValue} from "../lib/workspaceStorage";
import {emojiCategories,findProjectEmojis,normalizeRecentEmojis,projectEmojis,type EmojiCategory} from "../lib/projectEmojis";
import {CloseIcon} from "./ui/CloseIcon";
import "./EmojiPicker.css";

const categoryPaths: Record<EmojiCategory,string> = {
  popular:"m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9Z",
  faces:"M8 14s1.5 3 4 3 4-3 4-3M8 9h.01M16 9h.01M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z",
  people:"M8 12V6a2 2 0 0 1 4 0v5-7a2 2 0 0 1 4 0v7-5a2 2 0 0 1 4 0v8c0 5-3 8-7 8-3 0-5-2-7-5l-3-5a2 2 0 0 1 3-2l2 2Z",
  nature:"M20 3C9 2 3 7 5 14c3 9 14 4 15-11ZM4 21 15 10",
  food:"M12 7c-7-5-13 2-7 12 2 3 4 2 7 1 3 1 5 2 7-1 6-10 0-17-7-12ZM12 7c0-4 2-5 5-5",
  travel:"m22 2-7 20-4-9-9-4 20-7ZM11 13 22 2",
  activities:"M7 3h10v5a5 5 0 0 1-10 0V3ZM7 5H3v3a4 4 0 0 0 5 4m9-7h4v3a4 4 0 0 1-5 4M12 13v7m-5 1h10",
  objects:"M9 18h6m-5 3h4M8 15a7 7 0 1 1 8 0l-1 3H9Z",
  symbols:"M20 5a5 5 0 0 0-8 1 5 5 0 0 0-8-1c-5 6 8 15 8 15S25 11 20 5Z",
};
export function EmojiPicker({value,onChange}:{value:string;onChange:(value:string)=>void}) {
  const [open,setOpen]=useState(false),[query,setQuery]=useState("");
  const [category,setCategory]=useState<EmojiCategory>("popular");
  const [recent,setRecent]=useWorkspaceValue<string[]>("cosmocode.project-emojis.v1",[],normalizeRecentEmojis);
  const [position,setPosition]=useState<{left:number;top:number;maxHeight:number}|null>(null);
  const trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null),search=useRef<HTMLInputElement>(null);
  const id=useId();
  const entries=findProjectEmojis(query,category);
  function close(restoreFocus=false) {
    setOpen(false);
    if(restoreFocus)trigger.current?.focus({preventScroll:true});
  }
  function choose(emoji:string) {
    onChange(emoji);
    setRecent(current=>normalizeRecentEmojis([emoji,...current]));
    close(true);
  }
  useLayoutEffect(()=>{
    if(!open)return;
    function place() {
      const anchor=trigger.current?.getBoundingClientRect(),box=panel.current?.getBoundingClientRect();
      if(!anchor||!box)return;
      const left=Math.max(12,Math.min(anchor.left,window.innerWidth-box.width-12));
      const below=anchor.bottom+8;
      const belowSpace=window.innerHeight-below-12,aboveSpace=anchor.top-20;
      const useBelow=belowSpace>=Math.min(402,box.height)||belowSpace>=aboveSpace;
      const maxHeight=Math.max(80,Math.min(402,useBelow?belowSpace:aboveSpace));
      const top=Math.max(12,useBelow?below:anchor.top-Math.min(box.height,maxHeight)-8);
      setPosition(previous=>previous?.left===left&&previous.top===top&&previous.maxHeight===maxHeight?previous:{left,top,maxHeight});
    }
    place();
    const observer=new ResizeObserver(place);
    if(panel.current)observer.observe(panel.current);
    window.addEventListener("resize",place);
    window.addEventListener("scroll",place,true);
    return ()=>{observer.disconnect();window.removeEventListener("resize",place);window.removeEventListener("scroll",place,true);};
  },[open]);
  useEffect(()=>{
    if(!open)return;
    search.current?.focus({preventScroll:true});
    function outside(event:PointerEvent) {
      const target=event.target as Node;
      if(!panel.current?.contains(target)&&!trigger.current?.contains(target))setOpen(false);
    }
    document.addEventListener("pointerdown",outside);
    return ()=>document.removeEventListener("pointerdown",outside);
  },[open]);
  function options(emojis:string[]) {
    return <div className="project-emoji-grid">{emojis.map(emoji=>{
      const entry=projectEmojis.find(item=>item.emoji===emoji);
      return <button type="button" key={emoji} className="project-emoji-option" data-selected={value===emoji} aria-pressed={value===emoji} aria-label={entry?t("Эмодзи: "+entry.name):emoji} data-tooltip={entry?t("Эмодзи: "+entry.name):emoji} onClick={()=>choose(emoji)}>{emoji}</button>;
    })}</div>;
  }
  return <>
    <button ref={trigger} type="button" className="project-emoji-trigger" aria-label={t("Эмблема проекта")} data-tooltip={t("Выбрать эмодзи")} aria-haspopup="dialog" aria-expanded={open} aria-controls={open?id:undefined} onClick={()=>{setPosition(null);setQuery("");setOpen(current=>!current);}}>{value}</button>
    {open&&createPortal(<div ref={panel} id={id} className="project-emoji-panel" role="dialog" aria-label={t("Выбрать эмодзи")} style={{left:position?.left??0,top:position?.top??0,maxHeight:position?.maxHeight,visibility:position?undefined:"hidden"}}
      onBlur={event=>{if(event.relatedTarget&&!event.currentTarget.contains(event.relatedTarget as Node)&&event.relatedTarget!==trigger.current)close();}}
      onKeyDown={event=>{
        if(event.key==="Escape"){event.preventDefault();event.stopPropagation();close(true);return;}
        const buttons=Array.from(panel.current?.querySelectorAll<HTMLButtonElement>(".project-emoji-option")??[]);
        if(event.target===search.current){
          if(event.key==="Enter")event.preventDefault();
          if(event.key==="ArrowDown"){event.preventDefault();buttons[0]?.focus();}
          return;
        }
        const index=buttons.indexOf(event.target as HTMLButtonElement);
        if(index<0)return;
        const shifts:Record<string,number>={ArrowLeft:-1,ArrowRight:1,ArrowUp:-8,ArrowDown:8};
        if(event.key in shifts){event.preventDefault();buttons[Math.max(0,Math.min(buttons.length-1,index+shifts[event.key]))]?.focus();}
      }}>
      <div className="project-emoji-heading"><strong>{t("Эмодзи")}</strong><button type="button" className="project-emoji-close" aria-label={t("Закрыть")} data-tooltip={t("Закрыть")} onClick={()=>close(true)}><CloseIcon size={14}/></button></div>
      <input ref={search} className="project-emoji-search" type="search" value={query} maxLength={80} placeholder={t("Поиск эмодзи")} aria-label={t("Поиск эмодзи")} onChange={event=>setQuery(event.target.value)}/>
      <div className="project-emoji-categories" role="group" aria-label={t("Категории эмодзи")}>{emojiCategories.map(item=><button type="button" key={item.id} aria-label={t(item.label)} data-tooltip={t(item.label)} aria-pressed={category===item.id&&!query} onClick={()=>{setCategory(item.id);setQuery("");panel.current?.querySelector(".project-emoji-scroll")?.scrollTo({top:0});}}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={categoryPaths[item.id]}/></svg></button>)}</div>
      <div className="project-emoji-scroll">
        {!query&&category==="popular"&&recent.length>0&&<section><h3>{t("Недавно использованные")}</h3>{options(recent)}</section>}
        <section><h3>{query?t("Результаты поиска"):t(emojiCategories.find(item=>item.id===category)!.label)}</h3>
          {entries.length?options(entries.map(item=>item.emoji)):<p className="project-emoji-empty">{t("Эмодзи не найдены")}</p>}
        </section>
      </div>
    </div>,document.body)}
  </>;
}
