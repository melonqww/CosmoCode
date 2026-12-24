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
