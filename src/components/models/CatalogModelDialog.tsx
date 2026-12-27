import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../../i18n";
import { CloseIcon } from "../ui/CloseIcon";

export function CatalogModelDialog({title,children,actions,onClose}:{
  title:string;children:ReactNode;actions:ReactNode;onClose:()=>void;
}) {
  const id=useId(), ref=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const last=document.activeElement;
    ref.current?.querySelector<HTMLButtonElement>(".modal-close")?.focus();
    return ()=>{if(last instanceof HTMLElement&&last.isConnected)last.focus();};
  },[]);
  return createPortal(<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}>
    <div className="rename-modal catalog-model-dialog" ref={ref} role="dialog" aria-modal="true" aria-labelledby={id} onKeyDown={e=>{
      if(e.key==="Escape"){e.preventDefault();onClose();}
      if(e.key==="Tab"){
        const items=[...ref.current!.querySelectorAll<HTMLElement>("button:not(:disabled),a[href],input:not(:disabled)")];
        const i=items.indexOf(document.activeElement as HTMLElement);
        if(e.shiftKey&&i<=0){e.preventDefault();items[items.length-1]?.focus();}
        else if(!e.shiftKey&&(i<0||i===items.length-1)){e.preventDefault();items[0]?.focus();}
      }
    }}>
      <div className="modal-title-row"><h2 id={id}>{title}</h2><button type="button" className="modal-close" aria-label={t("Закрыть")} onClick={onClose}><CloseIcon size={15}/></button></div>
      <div className="catalog-model-dialog-body">{children}</div>
      <div className="modal-actions">{actions}</div>
    </div>
  </div>,document.body);
}
