import assert from "node:assert/strict";
import { build } from "esbuild";
import path from "node:path";
import { pathToFileURL } from "node:url";

await build({
  stdin:{contents:"export * from './src/lib/subagentRuntime';export {scopedSubagents} from './src/lib/subagents/history';export {toInferenceMessages} from './src/lib/inference/history';export {runWithTools} from './src/lib/agentTools';export {setActiveApiProvider} from './src/lib/inference/apiProvider';",resolveDir:process.cwd()},
  outfile: "output/subagent-runtime-test.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "mock-tauri-and-i18n",
      setup(b) {
        b.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "tauri-core", namespace: "mock" }));
        b.onResolve({ filter: /(^|\/)i18n$/ }, () => ({ path: "i18n", namespace: "mock" }));
        b.onLoad({ filter: /.*/, namespace: "mock" }, (args) => {
          if (args.path === "tauri-core") {
            return {
              loader: "js",
              contents:
                "export class Channel {}; export const invoke = (...a) => globalThis.__subagentInvoke(...a);",
            };
          }
          return {
            loader: "js",
            contents:
              "export const t = (key, vars) => vars ? key.replace(/\\{\\{(\\w+)\\}\\}/g, (_, k) => String(vars[k] ?? '')) : key;",
          };
        });
      },
    },
  ],
});

const mod = await import(pathToFileURL(path.resolve("output/subagent-runtime-test.mjs")).href);
const {
  checkLocalSubagentFit,
  listSubagentModels,
  mapSubagentEffort,
  resolveSubagentContextLimit,
  resolveSubagentModelOption,
  SubagentExecutionQueue,
  runSubagentTask,
} = mod;

const GiB = 1024 ** 3;
const localModels = [
  { name: "qwen4:35b", size: 22 * GiB },
  { name: "qwen3.5:4b", size: 2.5 * GiB },
  { name: "llama3:70b", size: 40 * GiB },
];
const hardware = {
  cpuName: "Test CPU",
  cores: 12,
  ramGB: 32,
  availableRAMGB: 9,
  capturedAt: Date.now(),
  gpus: [{ name: "RTX 4060 Ti", totalGB: 8, freeGB: 1.2, dedicated: true, source: "test" }],
};
const apiConfig = {
  enabled: true,
  preset: "google",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  hasCredential: true,
  model: "gemini-4-neon",
  models: ["gemini-4-neon"],
  providers: {
    google: {
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      hasCredential: true,
      model: "gemini-4-neon",
      models: ["gemini-4-neon", "gemini-2.5-flash"],
      modelContexts: { "gemini-4-neon": 256000 },
    },
  },
};

// 1. Model listing & memory fit checks
const options = listSubagentModels({
  parentModel: "qwen4:35b",
  localModels,
  apiConfig,
  hardware,
  reserveRAMGB: 4,
});
assert.equal(options.find((o) => o.id === "qwen4:35b").fitsNow, true, "Same local model should always fit");
assert.equal(options.find((o) => o.id === "qwen3.5:4b").fitsNow, true, "Small local model should fit in remaining RAM");
assert.equal(options.find((o) => o.id === "llama3:70b").fitsNow, false, "Oversized distinct local model must be rejected");
assert.equal(options.find((o) => o.id === "api:google:gemini-4-neon").fitsNow, true, "API model must always fit");
assert.equal(resolveSubagentModelOption("qwen-3.5-4b", options)?.id, "qwen3.5:4b", "Fuzzy model match should resolve hyphenated qwen-3.5-4b");
assert.equal(resolveSubagentModelOption("Qwen3.5 4B", options)?.id, "qwen3.5:4b", "Fuzzy model match should resolve display label Qwen3.5 4B");
assert.equal(resolveSubagentModelOption("gemini-4-neon", options)?.id, "api:google:gemini-4-neon", "Fuzzy model match should resolve bare API model ID");

const rejected = checkLocalSubagentFit({
  targetModel: "llama3:70b",
  parentModel: "qwen4:35b",
  targetContext: 32000,
  localModels,
  hardware,
  reserveRAMGB: 4,
  availableOptions: options,
});
assert.equal(rejected.fits, false);
assert.match(rejected.reason, /Complete this task directly without delegating/i, "Rejected delegation must recommend direct execution");
assert.ok(rejected.alternatives.includes("qwen4:35b"));
assert.ok(rejected.alternatives.includes("api:google:gemini-4-neon"));

// A distinct local model that cannot sit alongside 35B in free RAM still fits when parent unloads first.
const midModels = [...localModels, { name: "qwen3.5:14b", size: 10 * GiB }];
const handoffFit = checkLocalSubagentFit({
  targetModel: "qwen3.5:14b",
  parentModel: "qwen4:35b",
  targetContext: 32000,
  localModels: midModels,
  hardware,
  reserveRAMGB: 4,
});
assert.equal(handoffFit.fits, true, "Mid-size local subagent should fit once parent model unloads");
assert.equal(handoffFit.requiresParentUnload, true, "Distinct local subagent must signal parent unload");
const sameModelFit = checkLocalSubagentFit({
  targetModel: "qwen4:35b",
  parentModel: "qwen4:35b",
  targetContext: 32000,
  localModels: midModels,
  hardware,
  reserveRAMGB: 4,
});
assert.equal(sameModelFit.fits, true);
assert.equal(sameModelFit.requiresParentUnload, false, "Same local model must not request parent unload");
console.log("PASS local memory guard allows same/fitting local & API models, signals parent unload when needed, and rejects oversized models with direct-execution guidance");

// 2. Context window snapping (strict discrete supported choices) & effort mapping
assert.equal(resolveSubagentContextLimit(15000, "qwen3.5:4b", 128000, 32000), 16000);
assert.equal(resolveSubagentContextLimit(50000, "qwen3.5:4b", 128000, 32000), 64000);
assert.equal(resolveSubagentContextLimit(500000, "qwen3.5:4b", 64000, 32000), 64000);
assert.equal(resolveSubagentContextLimit(100000, "api:google:gemini-4-neon", 256000, 32000), 128000);
assert.equal(mapSubagentEffort("low"), "Минимальное");
assert.equal(mapSubagentEffort("medium"), "Среднее");
assert.equal(mapSubagentEffort("xhigh"), "Максимальное");
console.log("PASS subagent contextLimit snapping and effort mapping");

// 3. Queue concurrency: local serial (1) vs API parallel (up to 4), no hard total count limit
const queue = new SubagentExecutionQueue();
let activeLocal = 0;
let maxLocal = 0;
await Promise.all(
  Array.from({ length: 5 }, async () => {
    const release = await queue.acquire("local", () => false);
    activeLocal++;
    maxLocal = Math.max(maxLocal, activeLocal);
    await new Promise((r) => setTimeout(r, 15));
    activeLocal--;
    release();
  }),
);
assert.equal(maxLocal, 1, "Local subagents must execute serially");

let activeApi = 0;
let maxApi = 0;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    const release = await queue.acquire("api", () => false);
    activeApi++;
    maxApi = Math.max(maxApi, activeApi);
    await new Promise((r) => setTimeout(r, 25));
    activeApi--;
    release();
  }),
);
assert.ok(maxApi >= 2 && maxApi <= 4, `API subagents should run in parallel (pool 4), saw ${maxApi}`);
console.log("PASS resource-aware queue runs local subagents serially and API subagents in parallel without total count cap");

// 4. End-to-end runSubagentTask: always 'auto' mode, child chat creation, message_parent, approval label, resume
const invokeLog = [];
globalThis.__subagentInvoke = async (cmd, payload) => {
  invokeLog.push({ cmd, payload });
  if (cmd === "prepare_agent_tools") return { tools: [] };
  return {};
};

let chats = [
  { id: "parent-1", title: "Main Project Chat", projectId: "proj-1", messages: [] },
];
const approvalTitles = [];
const parentEvents = [];

const host = {
  parentChatId: "parent-1",
  parentChatTitle: "Main Project Chat",
  parentMessageId: "msg-1",
  parentRequestId: "req-1",
  parentModel: "qwen4:35b",
  parentContextLimit: 32000,
  parentEffort: "Среднее",
  project: { id: "proj-1", name: "Demo Project", folders: ["D:/demo"] },
  accessMode: "full", // Even when parent is 'full', subagent MUST get 'auto' ("Подтверждать за меня")
  settings: { effort: "Среднее", reserveRAMGB: 4, apiProvider: apiConfig },
  localModels,
  hardware,
  getChats: () => chats,
  setChats: (updater) => {
    chats = typeof updater === "function" ? updater(chats) : updater;
  },
  requestToolApproval: async (_req, _reqId, chatTitle) => {
    approvalTitles.push(chatTitle);
    return true;
  },
  resolveToolApproval: () => {},
};

const result = await runSubagentTask({
  host,
  args: {
    name: "Deck Builder",
    task: "Build Q4 slides",
    model: "api:google:gemini-4-neon",
    effort: "high",
    contextLimit: 128000,
  },
  parentCanceled: () => false,
  onParentEventUpdate: (patch, status) => parentEvents.push({ patch, status }),
  queue,
  executeLoop: async (loopInput) => {
    assert.equal(loopInput.contextLimit, 128000);
    assert.equal(loopInput.effort, "Максимальное");
    assert.deepEqual(loopInput.thinkingPreference, { enabled: true, level: "high" });
    await loopInput.approve({ name: "run_command", args: {}, reason: "Test" });
    loopInput.onMessageParent("Drafted 5 slides", "progress");
    loopInput.onUpdate({
      content: "Presentation ready.",
      thinking: "",
      done: true,
      promptTokens: 100,
      outputTokens: 20,
      doneReason: "stop",
      stage: "answer",
      resetContent: false,
      contextTokens: 120,
    });
    return {
      content: "Presentation ready.",
      thinking: "",
      done: true,
      promptTokens: 100,
      outputTokens: 20,
      doneReason: "stop",
      stage: "answer",
      resetContent: false,
      contextTokens: 120,
    };
  },
});

const prepCall = invokeLog.find((c) => c.cmd === "prepare_agent_tools");
assert.equal(prepCall.payload.mode, "auto", "Subagent must always prepare tools with 'auto' (Подтверждать за меня)");
assert.match(prepCall.payload.requestId, /^[a-zA-Z0-9-]+$/, "Subagent requestId must be checkpoint-safe (no colons)");
assert.deepEqual(approvalTitles, ["Субагент «Deck Builder»"]);
assert.equal(result.status, "completed");
assert.equal(result.answer, "Presentation ready.");
assert.equal(result.messagesToParent.length, 1);
assert.equal(result.messagesToParent[0].text, "Drafted 5 slides");
const childChat = chats.find((c) => c.id === result.chatId);
assert.ok(childChat && childChat.parentChatId === "parent-1");
assert.equal(childChat.messages.length, 2);
assert.equal(childChat.messages[0].text, "Build Q4 slides");
assert.equal(childChat.messages[1].text, "Presentation ready.");
assert.ok(parentEvents.some((e) => e.patch.status === "completed"));
console.log("PASS runSubagentTask enforces 'auto' permissions, creates child chat, delivers message_parent, and tags approval requests");

// Explicit per-child controls must reach the shared loop without changing model preferences.
for (const scenario of [
  { model: "api:google:gemini-4-neon", args: { thinking: false, effort: "high" }, expected: { enabled: false } },
  { model: "qwen3.5:4b", support: { mode: "configurable", values: [false, true] }, args: { thinking: false }, expected: { enabled: false } },
  { model: "qwen3.5:4b", support: { mode: "always", values: [true], default: true }, args: { thinking: false }, expected: { enabled: true } },
  { model: "qwen3.5:4b", support: { mode: "configurable", values: ["low", "medium", "high", false], default: "medium" }, args: { effort: "low" }, expected: { enabled: true, level: "low" } },
]) {
  globalThis.__subagentInvoke = async (cmd, payload) => {
    invokeLog.push({ cmd, payload });
    if (cmd === "model_thinking_support") return scenario.support;
    if (cmd === "prepare_agent_tools") return { tools: [] };
    return {};
  };
  const nativePreferencesBefore = JSON.stringify(host.settings);
  const res = await runSubagentTask({
    host: { ...host, parentModel: scenario.model },
    args: { name: "Controls check", task: "Reply briefly", model: scenario.model, ...scenario.args },
    parentCanceled: () => false,
    onParentEventUpdate() {}, queue,
    executeLoop: async input => {
      assert.equal(input.model, scenario.model);
      assert.deepEqual(input.thinkingPreference, scenario.expected);
      return { content: "OK", thinking: "", done: true, promptTokens: 10, outputTokens: 1, doneReason: "stop", stage: "answer", resetContent: false, contextTokens: 11 };
    },
  });
  assert.equal(res.status, "completed");
  assert.equal(JSON.stringify(host.settings), nativePreferencesBefore);
}
console.log("PASS local toggle, mandatory reasoning, exact effort levels and API child controls stay isolated from saved settings");

// Confirm mode from parent must not be silently escalated to 'auto', and legacy 2-segment API refs keep a non-empty display name.
invokeLog.length = 0;
const confirmRes = await runSubagentTask({
  host: { ...host, accessMode: "confirm", parentModel: "api:gpt-4o" },
  args: { name: "Confirm check", task: "Inspect safely" },
  parentCanceled: () => false,
  onParentEventUpdate() {}, queue,
  executeLoop: async () => ({ content: "OK", thinking: "", done: true, promptTokens: 10, outputTokens: 1, doneReason: "stop", stage: "answer", resetContent: false, contextTokens: 11 }),
});
const confirmPrep = invokeLog.find((c) => c.cmd === "prepare_agent_tools");
assert.equal(confirmPrep?.payload?.mode, "confirm", "Subagent must inherit 'confirm' mode when parent requires confirmation");
assert.match(confirmRes.modelDisplayName, /gpt[\s-]*4o/i, "Legacy 2-segment api:<modelId> must keep a readable display name");
console.log("PASS subagent inherits 'confirm' mode and formats legacy 2-segment API model names");

// Actual subagent orchestration with synthetic native audio output; no provider calls.
globalThis.window=new EventTarget();const audioModel={name:"audio-gen:fixture",size:1.5*GiB,capabilities:["audio-generation"],readiness:"ready",audioKind:"sound"};const audioConfig=structuredClone(apiConfig);audioConfig.providers.google.models.push("lyria-4");audioConfig.providers.elevenlabs={baseUrl:"https://api.elevenlabs.io/v1",hasCredential:true,model:"eleven_text_to_sound_v2",models:["eleven_text_to_sound_v2"]};let allowCloud=true,generated=0,fail=false;globalThis.__subagentInvoke=async(cmd,payload)=>{if(cmd==="audio_model_capabilities")return{generator:true,kind:payload.model.includes("lyria")?"music":"sound",formats:payload.model.startsWith("api:")?["mp3"]:["wav"],duration:!payload.model.includes("lyria"),defaultDuration:8,maxDuration:30};if(cmd==="generate_audio"){if(fail)throw Error("audio_provider_empty");generated++;const req=payload.request;return{id:"audio-"+generated,path:req.chatId+"/audio-"+generated+"."+req.outputFormat,bytes:100,model:req.model,prompt:req.prompt,format:req.outputFormat.toUpperCase(),mimeType:"audio/"+req.outputFormat,createdAt:Date.now()};}return{};};const audioHost={...host,localModels:[...localModels,audioModel],hardware:{...hardware,availableRAMGB:20},settings:{...host.settings,apiProvider:audioConfig},requestToolApproval:async()=>allowCloud};
for(const model of [audioModel.name,"api:google:lyria-4","api:elevenlabs:eleven_text_to_sound_v2"]){const events=[];const result=await runSubagentTask({host:audioHost,args:{name:"Audio child",task:"Original quiet texture",model,audioDuration:5},parentCanceled:()=>false,onParentEventUpdate:patch=>events.push(patch),queue,executeLoop:async()=>{throw Error("Audio model must not enter chat completion");}});assert.equal(result.status,"completed",JSON.stringify(result));const record=result.generatedAudio[0];assert(record.path.startsWith(result.chatId+"/"));assert(chats.find(c=>c.id===result.chatId).messages.at(-1).generatedAudio.some(a=>a.path===record.path));assert(events.at(-1).generatedAudio.some(a=>a.path===record.path));}
assert.equal(generated,3);allowCloud=false;let denied=await runSubagentTask({host:audioHost,args:{name:"Audio deny",task:"Original texture",model:"api:google:lyria-4"},parentCanceled:()=>false,onParentEventUpdate() {},queue,executeLoop:async()=>{throw Error("No text fallback");}});assert.equal(denied.status,"failed");assert.equal(generated,3);allowCloud=true;fail=true;let failed=await runSubagentTask({host:audioHost,args:{name:"Audio error",task:"Original texture",model:"api:google:lyria-4"},parentCanceled:()=>false,onParentEventUpdate() {},queue,executeLoop:async()=>{throw Error("No text fallback");}});assert.equal(failed.status,"failed");assert(!failed.generatedAudio?.length);console.log("PASS local+Google+Eleven audio subagents, child storage, parent linkage, paid approval denial and errors");

// Main chat agent really dispatches spawn_subagent via tool loop; synthetic native provider results only.
const {runWithTools,setActiveApiProvider,spawnSubagentTool}=mod;setActiveApiProvider(audioConfig);let parentCalls=0;const loopEvents=[];const loopAudio=[];globalThis.__subagentInvoke=async(cmd,payload)=>{if(cmd==="api_stream_chat"){parentCalls++;const result={content:parentCalls===1?"":"Audio artifact is ready",thinking:"",done:true,promptTokens:20,outputTokens:5,contextTokens:25,doneReason:parentCalls===1?"tool_calls":"stop",stage:"answer",resetContent:false,...(parentCalls===1?{toolCalls:[{function:{name:"spawn_subagent",arguments:{name:"Sound worker",task:"Original quiet wind",model:"api:elevenlabs:eleven_text_to_sound_v2",audioDuration:4}}}]}:{})};payload.onEvent.onmessage(result);return result;}if(cmd==="count_local_tokens")return{tokens:10,estimated:true};if(cmd==="audio_model_capabilities")return{generator:true,kind:"sound",formats:["mp3"],duration:true,maxDuration:30};if(cmd==="generate_audio"){const req=payload.request;const record={id:"main-loop-audio",path:req.chatId+"/main-loop-audio.mp3",bytes:100,model:req.model,prompt:req.prompt,format:"MP3",mimeType:"audio/mpeg",createdAt:1};loopAudio.push(record);return record;}return{};};const loopHost={...audioHost,parentModel:"api:google:gemini-4-neon",requestToolApproval:async()=>true};const loopResult=await runWithTools({requestId:"audio-parent",model:loopHost.parentModel,messages:[{role:"user",content:"Delegate audio generation using spawn_subagent."}],limit:32000,budget:1024,effort:"medium",catalog:{tools:[spawnSubagentTool],status:[]},query:"Delegate sound generation with a subagent",taskQuery:"Delegate sound generation with a subagent",goalMode:true,subagentHost:loopHost,canceled:()=>false,approve:async()=>true,onUpdate(){},onActivity:e=>loopEvents.push(structuredClone(e))});assert.equal(loopAudio.length,1);assert(loopEvents.some(e=>e.subagent?.generatedAudio?.some(a=>a.path===loopAudio[0].path)));assert.equal(loopResult.content,"Audio artifact is ready");console.log("PASS main chat agent spawn_subagent tool loop to generated audio child and parent activity");

// Public ordinary chats: same coordinator; no project-root, sibling, or implicit attachments.
const parent="ordinary-parent", sibling="ordinary-sibling";
const refMedia={id:"graphic-1",path:"child-id/graphic-1.png",mimeType:"image/png",bytes:4,model:"still",prompt:"Original shape"};
const refSound={id:"sound-1",path:"child-id/sound-1.wav",mimeType:"audio/wav",bytes:4,duration:.4,model:"sfx",prompt:"Tap",format:"wav"};
const wav="data:audio/wav;base64,AAAA";
const refVideo={id:"vid-1",path:"child-id/vid-1.webm",mimeType:"video/webm",bytes:5,duration:.5,model:"video",prompt:"Original silent motion",format:"webm"};
const img="data:image/png;base64,AAAA", vid="data:video/webm;base64,AAAA";
chats.push({id:parent,title:"Ordinary",projectId:null,messages:[{id:"m1",role:"assistant",text:"",activity:[{kind:"tool",title:"Child",subagent:{generatedImages:[refMedia],generatedVideo:[refVideo],generatedAudio:[refSound]}}]}]},
 {id:sibling,title:"Private sibling",projectId:null,messages:[{id:"s1",role:"user",text:"",attachments:[{name:"private.txt",type:"text/plain",dataUrl:"data:text/plain;base64,c2VjcmV0",size:6}]}]});
const ordinary={...host,project:null,parentChatId:parent};
const ordinaryEvents=[];
const nativeCalls=[];
globalThis.__subagentInvoke=async(cmd,payload)=>{
 nativeCalls.push({cmd,payload});
 if(cmd==="read_generated_audio")return wav;
 if(cmd==="read_generated_image")return img;
 if(cmd==="read_generated_video")return vid;
 if(cmd==="prepare_agent_tools")return {tools:[]};
 return {};
};
const execute=(args={},h=ordinary,cb=async i=>({content:"done",done:true}))=>runSubagentTask({
 host:h,args:{name:"Worker",task:"Describe the expressly selected items",model:"api:google:gemini-4-neon",...args},
 parentCanceled:()=>false,onParentEventUpdate:e=>ordinaryEvents.push(e),queue,executeLoop:cb});
const isolated=await execute({files:[refMedia.path,refVideo.id,refSound.path]},ordinary,async i=>{
 assert.deepEqual(i.roots,[]);assert.deepEqual(i.messages.at(-1).images,[img]);
 assert.equal(i.messages.at(-1).videos[0].dataUrl,vid);
 assert.equal(i.messages.at(-1).audios[0].dataUrl,wav);
 assert.deepEqual(i.forwardedAttachments.map(x=>x.name),["graphic-1.png","vid-1.webm","sound-1.wav"]);
 return {content:"selected media received",done:true};
});
assert(isolated.completed,JSON.stringify(isolated));assert.equal(chats.find(c=>c.id===isolated.chatId).projectId,null);
const preparedChild=nativeCalls.find(x=>x.cmd==="prepare_agent_tools").payload;
assert.equal(preparedChild.restrictedScope,true);assert.deepEqual(preparedChild.roots,[]);assert.equal(preparedChild.materialChatId,isolated.chatId);
assert.equal(mod.scopedSubagents(chats,null,parent).length,1);assert.deepEqual(mod.scopedSubagents(chats,null,sibling),[]);assert.deepEqual(mod.scopedSubagents(chats,null,null),[]);
assert(!mod.scopedSubagents(chats,"proj-1","parent-1").some(c=>c.id===isolated.chatId));
const referenceContext=mod.toInferenceMessages(chats.find(c=>c.id===parent).messages)[0].content;
assert(referenceContext.includes(refMedia.path));assert(referenceContext.includes(refSound.path));assert(referenceContext.includes(refVideo.path));assert(!referenceContext.includes("data:"));
await assert.rejects(execute({files:["private.txt"]}),/not an attachment/);
await assert.rejects(execute({subagentId:isolated.chatId},{...ordinary,parentChatId:sibling}),/not found/);
await assert.rejects(execute({},{...ordinary,parentChatId:"missing-parent"}),/no longer available/);
assert((await execute({subagentId:isolated.chatId})).completed);assert.equal(mod.scopedSubagents(chats,null,parent).length,1);
queue.register("same-live","req-1");assert.throws(()=>queue.register("same-live","req-2"),/already running/);queue.unregister("same-live");
console.log("PASS ordinary parent, explicit image/audio/video bytes, native scope, persisted metadata, continuation, missing parent, empty sibling, and duplicate live run");

// A user stop is scoped to the running child; late events never resurrect deleted history.
let enter,releaseRun;
const inside=new Promise(r=>enter=r),released=new Promise(r=>releaseRun=r);
const stoppedPromise=execute({name:"Cancel me"},ordinary,async i=>{
 enter();await released;if(i.canceled())throw Error("Stopped by user");return {content:"unexpected",done:true};
});
await inside;const cancelChild=mod.scopedSubagents(chats,null,parent).find(c=>c.title==="Cancel me");
assert(cancelChild);queue.stop(cancelChild.id);releaseRun();const stopped=await stoppedPromise;
assert(!stopped.completed);assert.equal(stopped.status,"stopped");assert.equal(chats.find(c=>c.id===cancelChild.id).subagent.status,"stopped");
const siblingCount=mod.scopedSubagents(chats,null,sibling).length;
const missingHost={...ordinary,parentChatId:"delete-live-parent"};
chats.push({id:missingHost.parentChatId,projectId:null,messages:[],title:"Delete test"});
const orphan=await execute({},missingHost,async i=>{
 chats=chats.filter(c=>c.id!==missingHost.parentChatId&&c.parentChatId!==missingHost.parentChatId);
 assert(i.canceled(),"Deleting the owner invalidates the live child run");
 i.onUpdate({content:"Late event",thinking:"",done:false,promptTokens:0,outputTokens:1,contextTokens:1});
 return {content:"Late result",done:true};
});
assert(!chats.some(c=>c.id===orphan.chatId));assert.equal(mod.scopedSubagents(chats,null,sibling).length,siblingCount);
console.log("PASS scoped child stop, persisted stopped status, and no orphan after late completion against deleted parent");
