import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const outDir = "tests/.resource-queue-runtime";
await mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, "scheduler.mjs");

const invokeCalls = [];
globalThis.__rqInvoke = async (cmd, payload) => {
  invokeCalls.push({ cmd, payload });
  return true;
};

await build({
  entryPoints: ["src/lib/resourceScheduler.ts"],
  outfile: outFile,
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "mock-tauri-react-i18n",
      setup(b) {
        b.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "core", namespace: "mock" }));
        b.onResolve({ filter: /^@tauri-apps\/api\/event$/ }, () => ({ path: "event", namespace: "mock" }));
        b.onResolve({ filter: /^react$/ }, () => ({ path: "react", namespace: "mock" }));
        b.onResolve({ filter: /(^|\/)i18n$/ }, () => ({ path: "i18n", namespace: "mock" }));
        b.onLoad({ filter: /.*/, namespace: "mock" }, (args) => {
          if (args.path === "core") {
            return { loader: "js", contents: "export const invoke = (...a) => globalThis.__rqInvoke(...a);" };
          }
          if (args.path === "event") {
            return { loader: "js", contents: "export const listen = async () => () => {};" };
          }
          if (args.path === "react") {
            return { loader: "js", contents: "export const useEffect=()=>{}; export const useRef=(v)=>({current:v}); export const useState=(v)=>[v,()=>{}];" };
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

const mod = await import(pathToFileURL(path.resolve(outFile)).href);
const { describeResourceWait, pauseResourceTask, promoteResourceTask, cancelResourceTask } = mod;

// 1. Busy different model vs busy same model vs memory vs VRAM vs paused
const otherBusy = describeResourceWait(
  {
    requestId: "r2",
    model: "qwen3.5:4b",
    status: "waiting",
    reason: "model_busy",
    freeRamGb: 14,
    reserveRamGb: 7,
    extraRamGb: 3,
    context: 32000,
    blockingModels: ["qwen3.5:9b"],
  },
  (id) => (id === "qwen3.5:9b" ? "Qwen3.5 9B" : id),
);
assert.match(otherBusy.headline, /Не хватает ресурсов, так как работает другая модель \(Qwen3\.5 9B\)/);

const sameBusy = describeResourceWait(
  {
    requestId: "r3",
    model: "qwen3.5:9b",
    status: "waiting",
    reason: "model_busy",
    freeRamGb: 14,
    reserveRamGb: 7,
    extraRamGb: 1,
    context: 32000,
    blockingModels: ["qwen3.5:9b"],
  },
  (id) => (id === "qwen3.5:9b" ? "Qwen3.5 9B" : id),
);
assert.match(sameBusy.headline, /Очередь к занятой модели \(Qwen3\.5 9B\)/);

const memWithVram = describeResourceWait({
  requestId: "r4",
  model: "qwen3.5:9b",
  status: "waiting",
  reason: "memory",
  freeRamGb: 8.5,
  reserveRamGb: 7.0,
  extraRamGb: 4.2,
  freeVramGb: 5.5,
  extraVramGb: 4.5,
  context: 32000,
  blockingModels: [],
});
assert.match(memWithVram.headline, /освободится память/);
assert.match(memWithVram.detail, /8\.5 ГБ RAM/);
assert.match(memWithVram.detail, /VRAM 5\.5 ГБ/);

const paused = describeResourceWait({
  requestId: "r5",
  model: "qwen3.5:4b",
  status: "waiting",
  reason: "paused",
  paused: true,
  freeRamGb: 14,
  reserveRamGb: 7,
  extraRamGb: 2,
  context: 32000,
});
assert.match(paused.headline, /на паузе/);
console.log("PASS describeResourceWait distinguishes busy other model, busy same model, RAM/VRAM memory, and paused states");

// 2. Queue control IPC helpers
await pauseResourceTask("req-1", true);
await promoteResourceTask("req-2");
await cancelResourceTask("req-3");
assert.deepEqual(invokeCalls, [
  { cmd: "resource_queue_pause", payload: { requestId: "req-1", paused: true } },
  { cmd: "resource_queue_promote", payload: { requestId: "req-2" } },
  { cmd: "resource_queue_cancel", payload: { requestId: "req-3" } },
]);
console.log("PASS Queue controls invoke native pause, promote, and cancel commands");

// 3. UI & IPC wiring checks
const [activitySrc, obsidianSrc, subagentsPanelSrc, insightsSrc, appSrc, loopSrc] = await Promise.all([
  readFile("src/components/chat/AgentActivity.tsx", "utf8"),
  readFile("src/components/obsidian/ObsidianMiniChat.tsx", "utf8"),
  readFile("src/components/app/ProjectSubagentsPanel.tsx", "utf8"),
  readFile("src/components/ProjectInsights.tsx", "utf8"),
  readFile("src/App.tsx", "utf8"),
  readFile("src/lib/agent/loop.ts", "utf8"),
]);
assert.match(activitySrc, /describeResourceWait/);
assert.match(activitySrc, /pauseResourceTask/);
assert.match(activitySrc, /promoteResourceTask/);
assert.match(activitySrc, /cancelResourceTask/);
assert.match(obsidianSrc, /useResourceScheduleTasks/);
assert.match(obsidianSrc, /payload\.requestId\.startsWith/);
assert.match(subagentsPanelSrc, /useResourceScheduleTasks/);
assert.match(subagentsPanelSrc, /useEffect\(\(\) => \{\s*setTokensOpen\(false\);\s*\}, \[activeChatId\]\)/);
assert.match(insightsSrc, /summarizeCompactionCost/);
assert.match(insightsSrc, /Стоимость сжатия контекста/);
assert.match(appSrc, /payload\.requestId\.startsWith/);
assert.match(loopSrc, /suspend_model_task/);
assert.match(loopSrc, /resume_model_task/);
assert.match(loopSrc, /model_handoff/);
console.log("PASS Inline queue UI, Obsidian/subagent wiring, parent model handoff, and API compaction cost wiring are intact");
