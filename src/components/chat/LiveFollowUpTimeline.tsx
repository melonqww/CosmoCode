import {useEffect,useState} from "react";
import {t} from "../../i18n";
import {formatDuration,isRunActive,runElapsed,type AgentRun} from "../../lib/chatLifecycle";
import {followUpSegments,type LiveFollowUp} from "../../lib/liveFollowUps";
import "./LiveFollowUpTimeline.css";
export function LiveFollowUpTimeline({rows,run}:{rows:LiveFollowUp[];run:AgentRun}){
 const [now,setNow]=useState(Date.now);
 useEffect(()=>{setNow(Date.now());if(!isRunActive(run))return;const timer=window.setInterval(()=>setNow(Date.now()),1000);return()=>window.clearInterval(timer);},[run.status,run.startedAt]);
 const total=Math.max(runElapsed(run,now),rows[rows.length-1]?.elapsedMs??0);
 const {segments,remaining}=followUpSegments(rows,total);
 return <div className="live-followups" aria-label={t("Task follow-ups")}>
 {segments.map(({row,duration})=><div className="live-followup" key={row.id}>
   <small className="live-followup-time">{t("Worked for {{duration}}",{duration:formatDuration(duration)})}</small>
   <div className="live-followup-bubble"><div>{row.text}</div><small>{t(row.status==="included"?"Included in task":isRunActive(run)?"Queued for next safe step":"Not sent; resume task to deliver")}</small></div>
 </div>)}
 <small className="live-followup-time">{t("Worked for {{duration}}",{duration:formatDuration(remaining)})}</small>
 <small className="live-followup-total">{t("Total task time: {{duration}}",{duration:formatDuration(total)})}</small>
 </div>;
}
