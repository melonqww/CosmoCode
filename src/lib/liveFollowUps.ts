import type {InferenceMessage} from "./inference/types";
export type LiveFollowUp = {id:string;text:string;sentAt:number;elapsedMs:number;status:"queued"|"included"};
export const FOLLOW_UP_LIMIT=20;
export function consumeFollowUps(rows:LiveFollowUp[]):{rows:LiveFollowUp[];messages:InferenceMessage[]} {
  const queued=rows.filter(row=>row.status==="queued");
  if(!queued.length)return {rows,messages:[]};
  return {rows:rows.map(row=>row.status==="queued"?{...row,status:"included"}:row),messages:[{
    role:"user",content:"Additional user messages received while this task was running, in chronological order:\n\n"+queued.map(row=>row.text).join("\n\n")
  }]};
}
export function followUpSegments(rows:LiveFollowUp[],total:number) {
 let previous=0; const segments=rows.map(row=>{const end=Math.max(previous,Math.min(total,row.elapsedMs));const duration=end-previous;previous=end;return {row,duration};});
 return {segments,remaining:Math.max(0,total-previous),total};
}

// Monotonic active time survives wall-clock adjustments and excludes user
// approval/clarification waits. Snapshot fields make reload/resume durable.
export class ActiveTaskClock {
 private accrued:number;
 private runningSince:number;
 private holds=0;
 private finished=false;
 constructor(previous=0,private readonly monotonic=()=>performance.now()){
  this.accrued=Math.max(0,previous);this.runningSince=monotonic();
 }
 elapsed(){return this.accrued+(this.finished||this.holds?0:Math.max(0,this.monotonic()-this.runningSince));}
 pause(){
  if(this.finished)return ()=>{};
  if(!this.holds)this.accrued=this.elapsed();
  this.holds++;
  let released=false;
  return ()=>{if(released)return;released=true;if(--this.holds===0)this.runningSince=this.monotonic();};
 }
 finish(){if(!this.finished){this.accrued=this.elapsed();this.finished=true;}}
 snapshot(){return {activeElapsedMs:this.elapsed(),activeClockAt:Date.now(),activeClockRunning:!this.finished&&!this.holds};}
}
