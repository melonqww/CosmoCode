import assert from 'node:assert/strict';
import {mkdir,readFile} from 'node:fs/promises';
import {build} from 'esbuild';
import {renderToStaticMarkup} from 'react-dom/server';
import {createElement} from 'react';
await mkdir('tests/.sounds-runtime',{recursive:true});
const plugins=[{name:'native-stubs',setup(b){
 b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'stub'}));
 b.onResolve({filter:/^@tauri-apps\//},args=>({path:args.path,namespace:'stub'}));
 b.onLoad({filter:/.*/,namespace:'stub'},args=>({contents:args.path==='labels'?'export const t=s=>s':args.path.endsWith('core')?'export const invoke=(...args)=>globalThis.nativeInvoke(...args)':'export const isPermissionGranted=async()=>globalThis.notificationPermission??true;export const requestPermission=async()=>"granted"',loader:'js'}));
}}];
await build({entryPoints:{completionSounds:'src/lib/completionSounds.ts',notifications:'src/lib/notifications.ts',CompletionSoundSettings:'src/components/CompletionSoundSettings.tsx'},outdir:'tests/.sounds-runtime',outExtension:{'.js':'.mjs'},bundle:true,platform:'node',format:'esm',packages:'external',loader:{'.css':'empty'},plugins});
const audio=await import('../../tests/.sounds-runtime/completionSounds.mjs');
assert.equal(audio.defaultCompletionSound.enabled,true);
assert.equal(audio.defaultCompletionSound.volume,100);
for(const [value,expected] of [[undefined,100],[NaN,100],[Infinity,100],[-1,0],[0,0],[50,50],[100,100],[175.6,176],[200,200],[300,200]])assert.equal(audio.completionSoundVolume(value),expected);
const notifications=await import('../../tests/.sounds-runtime/notifications.mjs');
const {CompletionSoundSettings}=await import('../../tests/.sounds-runtime/CompletionSoundSettings.mjs');
for(const volume of [undefined,0,100,175,200]){
 const preference=JSON.parse(JSON.stringify({enabled:true,id:'soft',volume}));
 const html=renderToStaticMarkup(createElement(CompletionSoundSettings,{value:preference,onChange(){}}));
 assert.ok(html.includes('type="range"'));assert.ok(html.includes('min="0"'));assert.ok(html.includes('max="200"'));assert.ok(html.includes(`value="${volume??100}"`));
}
const calls=[];globalThis.nativeInvoke=async(command,args)=>{calls.push({command,args});return command==='completion_notifications_enabled'?(globalThis.nativeNotificationsEnabled??true):{id:'custom-123',name:args?.name};};
globalThis.window=globalThis;
let metadataDuration=.4;
globalThis.Audio=class{duration=metadataDuration;set src(v){queueMicrotask(()=>this.onloadedmetadata?.());}removeAttribute(){}load(){}};
let renderLength;
globalThis.OfflineAudioContext=class{
 constructor(channels,frames,rate){this.length=frames;this.destination={};assert.equal(rate,22050);}
 async decodeAudioData(){return {duration:.45,length:9923};}
 createBufferSource(){return {connect(){},start(){}};}
 async startRendering(){renderLength=this.length;return {getChannelData:()=>new Float32Array(this.length).fill(.9)};}
};
const wav=audio.encodeCompletionWav(new Float32Array([0,2,-2,.1,0]));
assert.equal(Buffer.from(wav).toString('ascii',0,4),'RIFF');assert.equal(wav.length,54);
assert.equal(new DataView(wav.buffer).getUint32(24,true),22050);
for(let i=44;i<wav.length;i+=2)assert.ok(Math.abs(new DataView(wav.buffer).getInt16(i,true))<=16384);
assert.throws(()=>audio.encodeCompletionWav(new Float32Array(22050*5+1)));
assert.throws(()=>audio.encodeCompletionWav(new Float32Array([NaN])));
await audio.importCompletionSound(new File(['source'],'custom.mp3'));
assert.equal(renderLength,9923,'render uses actual decoded duration, not approximate MP3 metadata');
assert.equal(calls.at(-1).command,'import_completion_sound');
assert.equal(Buffer.from(calls.at(-1).args.data,'base64').length,44+9923*2);
assert.equal(calls.at(-1).args.name,'custom');
await audio.updateCompletionSound('custom-123','  My sound  ');
assert.deepEqual(calls.at(-1),{command:'update_completion_sound',args:{id:'custom-123',name:'My sound',data:null}});
await audio.updateCompletionSound('custom-123','🎵'.repeat(75),new File(['source'],'replace.wav'));
assert.equal(calls.at(-1).args.id,'custom-123');assert.ok(calls.at(-1).args.data);
await assert.rejects(audio.updateCompletionSound('custom-123','x'.repeat(76)));
await assert.rejects(audio.updateCompletionSound('custom-123','   '));
const before=calls.length;
await assert.rejects(audio.importCompletionSound(new File(['no'],'not-audio.exe')));
metadataDuration=6;await assert.rejects(audio.importCompletionSound(new File(['source'],'too-long.wav')));
assert.equal(calls.length,before,'invalid audio is never imported');
await audio.playCompletionSound('soft',true);assert.deepEqual(calls.at(-1),{command:'play_completion_sound',args:{id:'soft',preview:true,volume:100}});
for(const volume of [0,50,200]){await audio.playCompletionSound('soft',false,volume);assert.equal(calls.at(-1).args.volume,volume);}
await audio.removeCompletionSound('custom-123');assert.equal(calls.at(-1).command,'remove_completion_sound');
await notifications.notifyChatFinished('My task','# Complete');
assert.equal(calls.at(-1).command,'show_completion_notification');assert.equal(calls.at(-1).args.title,'CosmoCode · My task');assert.equal(calls.at(-1).args.options,undefined);
const notificationCount=()=>calls.filter(call=>call.command==='show_completion_notification').length;const visibleCount=notificationCount();await notifications.notifyChatFinished('Visible task','Answer',false,'chat:active',()=>false);assert.equal(notificationCount(),visibleCount);await notifications.notifyChatFinished('Background task','Answer',false,'chat:other',()=>true);assert.equal(notificationCount(),visibleCount+1);
await notifications.enableChatNotifications();assert.equal(calls.at(-1).command,'completion_notifications_enabled');
globalThis.nativeNotificationsEnabled=false;assert.equal(await notifications.enableChatNotifications(),false);delete globalThis.nativeNotificationsEnabled;
globalThis.notificationPermission=false;await assert.rejects(notifications.notifyChatFinished('Task','Answer'));delete globalThis.notificationPermission;
for(const id of ['soft','click','notes']){const file=await readFile(`src-tauri/resources/sounds/${id}.wav`);assert.ok(file.length<44144);assert.equal(file.readUInt32LE(40),file.length-44);}
console.log('PASS: upload conversion, duration/format limits, peak limiting, preview/removal commands, native notification routing and 3 lightweight presets.');
