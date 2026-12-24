import { useCallback,useEffect,useRef,useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../i18n";
import "./TestEnvironmentBadge.css";

type Owner={chatId:string;projectId:string|null;apiModel:boolean};
export type TestEnvironmentInfo={exists:boolean;environmentId?:string;capacityBytes?:number;usedBytes?:number;unsafeEntries?:number;overQuota?:boolean;inventoryError?:boolean;};
export function TestEnvironmentBadge({chatId,projectId}:{chatId:string;projectId:string|null}){
  const [info,setInfo]=useState<TestEnvironmentInfo|null>(null);
  const [open,setOpen]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [confirmDelete,setConfirmDelete]=useState(false);
  const menuRef=useRef<HTMLDivElement>(null);
  const buttonRef=useRef<HTMLButtonElement>(null);
  const epoch=useRef(0);
  const owner:Owner={chatId,projectId,apiModel:false};
  const refresh=useCallback(async()=>{
    const call=++epoch.current;
    try{
      const result=await invoke<TestEnvironmentInfo>("test_environment_status",{owner:{chatId,projectId,apiModel:false}});
      if(call!==epoch.current)return;
      setInfo(result);
      if(!result.exists){setOpen(false);setConfirmDelete(false);}
    }catch{
      if(call!==epoch.current)return;
      setError(t("Unable to inspect Test environment. Try again."));
    }
  },[chatId,projectId]);
  useEffect(()=>{
    setInfo(null);setOpen(false);setError("");setConfirmDelete(false);
    void refresh();
    const update=()=>void refresh();
    window.addEventListener("cosmocode-test-environment-changed",update);
    window.addEventListener("focus",update);
    const timer=window.setInterval(update,6000);
    return ()=>{++epoch.current;window.removeEventListener("cosmocode-test-environment-changed",update);window.removeEventListener("focus",update);window.clearInterval(timer);};
  },[refresh]);
  useEffect(()=>{
    if(!open)return;
    const onPointer=(event:PointerEvent)=>{if(event.target instanceof Node&&!menuRef.current?.contains(event.target)){setOpen(false);setConfirmDelete(false);}};
    const onKey=(event:KeyboardEvent)=>{if(event.key==="Escape"){event.stopPropagation();setOpen(false);setConfirmDelete(false);buttonRef.current?.focus();}};
    document.addEventListener("pointerdown",onPointer);
    document.addEventListener("keydown",onKey);
    return()=>{document.removeEventListener("pointerdown",onPointer);document.removeEventListener("keydown",onKey);};
  },[open]);
  async function doAction(action:"open"|"delete"){
    if(!info?.environmentId||busy)return;
    setBusy(true);setError("");
    try{
      await invoke(action==="open"?"test_environment_open":"test_environment_delete",{owner,environmentId:info.environmentId});
      if(action==="delete"){setOpen(false);setConfirmDelete(false);setInfo({exists:false});}
      await refresh();
    }catch{setError(t("Test environment changed or is unavailable. Refresh and try again."));await refresh();}
    finally{setBusy(false);}
  }
  if(!info?.exists)return null;
  const size=(n:number|undefined)=>n===undefined?"—":(n/1048576<1&&n>0?Math.max(1,Math.round(n/1024))+" "+t("KB"):Math.round((n/1048576)*10)/10+" "+t("MB"));
  const percent=info.capacityBytes&&info.usedBytes!==undefined?Math.min(100,info.usedBytes/info.capacityBytes*100):0;
  return <div className="test-environment-control" ref={menuRef}>
    <button ref={buttonRef} type="button" className={"test-environment-trigger"+(open?" active":"")} aria-label={t("Test environment")} aria-expanded={open}
      data-tooltip={t("Test environment")+" · "+size(info.usedBytes)+" / "+size(info.capacityBytes)} onClick={()=>{setOpen(v=>!v);setConfirmDelete(false);void refresh();}}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4m-4-12 2 2-2 2m5 0h3"/></svg>
      <span>{size(info.usedBytes)}</span>
    </button>
    {open&&<section className="test-environment-panel" aria-label={t("Test environment")}>
      <div className="test-environment-head"><strong>{t("Test environment")}</strong><button type="button" className="test-environment-close" aria-label={t("Close")} data-tooltip={t("Close")} onClick={()=>{setOpen(false);setConfirmDelete(false);buttonRef.current?.focus();}}><svg viewBox="0 0 16 16" width="16" height="16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button></div>
      <div className="test-environment-usage">{size(info.usedBytes)} / {size(info.capacityBytes)}<span>{Math.round(percent)}%</span></div>
      <div role="meter" aria-label={t("Test environment storage")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} className="test-environment-meter"><i style={{width:percent+"%"}}/></div>
      <p>{t("Available installed programs run in an isolated Windows process. Public HTTPS text requires approval. No shell, child processes or direct network.")}</p>
      {(info.overQuota||info.unsafeEntries||info.inventoryError)&&<p role="status" className="test-environment-warning">{t("Storage is over capacity or contains unsupported files. Open its folder to remove them.")}</p>}
      {error&&<p role="alert" className="test-environment-warning">{error}</p>}
      {confirmDelete?<div className="test-environment-confirm">
        <p>{t("Delete this Test environment and all its temporary files? Project files and chat history will remain. A later task can create a new environment.")}</p>
        <div><button type="button" className="test-environment-secondary" onClick={()=>setConfirmDelete(false)}>{t("Cancel")}</button><button type="button" className="test-environment-danger" disabled={busy} onClick={()=>void doAction("delete")}>{t("Delete Test environment")}</button></div>
      </div>:<div className="test-environment-actions">
        <button disabled={busy} type="button" onClick={()=>void doAction("open")}>{t("Open folder")}</button>
        <button disabled={busy} type="button" className="test-environment-danger" onClick={()=>setConfirmDelete(true)}>{t("Delete Test environment")}</button>
      </div>}
    </section>}
  </div>;
}
