import assert from "node:assert/strict";
import { build } from "esbuild";
import path from "node:path";
import { pathToFileURL } from "node:url";

await build({
  entryPoints: ["src/lib/subagentRuntime.ts"],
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
