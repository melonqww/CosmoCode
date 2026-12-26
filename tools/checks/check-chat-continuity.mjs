import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir} from 'node:fs/promises';
await mkdir('tests/.continuity-runtime',{recursive:true});
await build({stdin:{contents:"export * from './src/lib/chatLifecycle';export * from './src/lib/chatScroll';export * from './src/lib/liveFollowUps';",resolveDir:process.cwd()},outfile:'tests/.continuity-runtime/check.mjs',bundle:true,platform:'node',format:'esm',plugins:[{name:'labels',setup(b){b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const t=s=>s',loader:'js'}));}}]});
const {runElapsed,resumeRunTiming,recoverRun,followChatBottom,ActiveTaskClock,consumeFollowUps,followUpSegments}=await import('../../tests/.continuity-runtime/check.mjs');
let run={startedAt:1000,finishedAt:11000,status:'interrupted',demo:false};
assert.equal(runElapsed(run,999999),10000);
run={...resumeRunTiming(run,100000),status:'running',demo:false};assert.equal(runElapsed(run,105000),15000);
run={...run,finishedAt:107000,status:'interrupted'};assert.equal(runElapsed(run),17000);
run=JSON.parse(JSON.stringify(run));run={...resumeRunTiming(run,500000),status:'running',demo:false};assert.equal(runElapsed(run,503000),20000);
const crashed={startedAt:1000,elapsedMs:12000,updatedAt:4000,status:'running',demo:false};assert.equal(resumeRunTiming(crashed,9999999).elapsedMs,15000);assert.equal(runElapsed(recoverRun(crashed,9999999)),15000);
assert.equal(resumeRunTiming(undefined,500).elapsedMs,0);console.log('PASS resumed duration accumulates segments, survives restart and excludes stopped time');
let mono=100;const clock=new ActiveTaskClock(5000,()=>mono);
mono=2100;assert.equal(clock.elapsed(),7000);const pause=clock.pause();mono=12100;assert.equal(clock.elapsed(),7000);const nested=clock.pause();pause();mono=14100;assert.equal(clock.elapsed(),7000);nested();mono=16100;assert.equal(clock.elapsed(),9000);
const snap=clock.snapshot();assert.equal(runElapsed({...snap,startedAt:0,status:'running',demo:false},snap.activeClockAt+1000),10000);
const reloaded=JSON.parse(JSON.stringify({...snap,startedAt:0,status:'running',demo:false,updatedAt:snap.activeClockAt}));assert.equal(resumeRunTiming(reloaded,900000).elapsedMs,9000);
clock.finish();mono+=999999;assert.equal(clock.elapsed(),9000);
const rows=[{id:'a',text:'first',sentAt:1,elapsedMs:1500,status:'queued'},{id:'b',text:'second',sentAt:2,elapsedMs:3000,status:'queued'}];
const saved=JSON.parse(JSON.stringify(rows)),consumed=consumeFollowUps(saved);
assert.equal(consumed.messages.length,1);assert(consumed.messages[0].content.indexOf('first')<consumed.messages[0].content.indexOf('second'));assert.deepEqual(consumeFollowUps(consumed.rows).messages,[]);assert.equal(rows[0].status,'queued');
assert.equal(consumeFollowUps([]).messages.length,0);
const timing=followUpSegments(consumed.rows,9000);assert.deepEqual(timing.segments.map(x=>x.duration),[1500,1500]);assert.equal(timing.remaining,6000);assert.equal(timing.total,9000);
console.log('PASS monotonic active time, nested waits, persisted follow-ups, chronological and exactly-once consumption');
const frames=new Map();let frameId=0,observer;
globalThis.requestAnimationFrame=callback=>{frames.set(++frameId,callback);return frameId;};globalThis.cancelAnimationFrame=id=>frames.delete(id);
const draw=()=>{const work=[...frames.values()];frames.clear();for(const fn of work)fn();};
class Element extends EventTarget{closest(){return null;}}
globalThis.Element=Element;
const document=new EventTarget();document.fonts=new EventTarget();document.fonts.ready=Promise.resolve();globalThis.document=document;
globalThis.ResizeObserver=class{constructor(fn){this.notify=fn;observer=this;}observe(){}disconnect(){this.disconnected=true;}};
class Panel extends Element{
 scrollHeight=1000;clientHeight=400;clientWidth=800;clientLeft=0;top=0;
 get scrollTop(){return this.top;}set scrollTop(value){this.top=Math.max(0,Math.min(value,this.scrollHeight-this.clientHeight));}
 querySelector(){return null;}getBoundingClientRect(){return {left:0};}
}
const panel=new Panel(),follow={current:true};const dispatch=(name,properties={})=>{const event=new Event(name);Object.assign(event,properties);panel.dispatchEvent(event);};
const close=followChatBottom(panel,new Element(),follow);draw();assert.equal(panel.scrollTop,600);
for(const height of [2000,4500,9000]){panel.scrollHeight=height;dispatch('scroll');observer.notify();draw();assert.equal(panel.scrollTop,height-400);}
console.log('PASS repeated late layout/formula growth stays at the bottom instead of disabling follow');
dispatch('wheel',{deltaY:-40});panel.scrollTop-=40;dispatch('scroll');assert.equal(follow.current,false);
const reading=panel.scrollTop;panel.scrollHeight+=2000;observer.notify();draw();assert.equal(panel.scrollTop,reading);
document.fonts.dispatchEvent(new Event('loadingdone'));draw();assert.equal(panel.scrollTop,reading);console.log('PASS even a small upward scroll prevents later blocks/fonts from pulling the reader down');
dispatch('wheel',{deltaY:500});panel.scrollTop=panel.scrollHeight-420;dispatch('scroll');assert(follow.current);panel.scrollHeight+=500;observer.notify();draw();assert.equal(panel.scrollTop,panel.scrollHeight-400);
dispatch('keydown',{key:'PageUp'});assert(!follow.current);dispatch('keydown',{key:'End'});draw();assert.equal(panel.scrollTop,panel.scrollHeight-400);assert(follow.current);
console.log('PASS scrolling back to the bottom and End restore following; PageUp pauses it');
observer.notify();close();draw();assert(observer.disconnected);assert.equal(frames.size,0);await Promise.resolve();assert.equal(frames.size,0);console.log('PASS cleanup disconnects observers, listeners, frames and late font callbacks');
