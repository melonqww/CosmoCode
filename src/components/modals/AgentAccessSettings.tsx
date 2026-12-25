import { useEffect, useRef } from "react";
import { CloseIcon } from "../ui/CloseIcon";
import { t } from "../../i18n";
import { agentAccessKeys, agentAccessLabels, type AgentDataAccess } from "../../lib/agentAccess";
import "./AgentAccessSettings.css";

export function AgentAccessSettings({value,parent,onChange,disabled=false}:{value?:AgentDataAccess;parent?:AgentDataAccess;onChange:(value:AgentDataAccess)=>void;disabled?:boolean}){
  return <section className="agent-access-settings">
    <h3>{t("Agent data access")}</h3>
    {agentAccessKeys.map(key=><div key={key} className="agent-access-row">
      <span>{t(agentAccessLabels[key])}{parent?.[key]===false&&<small>{t("Disabled by project")}</small>}</span>
      <button type="button" role="switch" aria-label={t(agentAccessLabels[key])} aria-checked={parent?.[key]!==false&&value?.[key]!==false} className={"toggle "+(parent?.[key]!==false&&value?.[key]!==false?"on":"")} disabled={disabled||parent?.[key]===false} onClick={()=>onChange({...value,[key]:value?.[key]===false})}><span/></button>
    </div>)}
    <p className="agent-access-help">{t("Restrictions apply to new requests. Earlier messages stay visible but are not replayed to the model. Shell, MCP, subagents and other unconfined tools are unavailable while restrictions are active.")}</p>
    <p className="agent-access-help">{t("With file exclusions, older materials and new file attachments without verifiable source paths are withheld. Manually copied text cannot be automatically recognized as excluded data.")}</p>
  </section>;
}

export function AgentAccessDialog({onClose,...settings}:Parameters<typeof AgentAccessSettings>[0]&{onClose:()=>void}){
  const dialog=useRef<HTMLElement>(null);
  const done=useRef<HTMLButtonElement>(null);
  useEffect(()=>{const previous=document.activeElement;done.current?.focus();return()=>{if(previous instanceof HTMLElement&&previous.isConnected)previous.focus();};},[]);
  return <div className="modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)onClose();}}>
    <section ref={dialog} className="agent-access-dialog" role="dialog" aria-modal="true" aria-label={t("Agent data access")} onKeyDown={event=>{
      if(event.key==="Escape"){event.preventDefault();event.stopPropagation();onClose();}
      if(event.key==="Tab"){const buttons=Array.from(dialog.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")??[]);const first=buttons[0],last=buttons[buttons.length-1];if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
    }}>
      <button type="button" className="agent-access-close collapse-button" aria-label={t("Close")} data-tooltip={t("Close")} onClick={onClose}><CloseIcon/></button>
      <AgentAccessSettings {...settings}/>
      <div className="project-edit-actions"><button ref={done} className="create-button" type="button" onClick={onClose}>{t("Done")}</button></div>
    </section>
  </div>;
}
