import assert from "node:assert/strict";
import { build } from "esbuild";

globalThis.document = { documentElement: { lang: "" } };
globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
globalThis.localStorage = { getItem() { return null; }, setItem() {} };

await build({
  entryPoints: ["src/lib/contextMemory.ts", "src/lib/compactionSettings.ts", "src/lib/systemPrompt.ts", "src/lib/contextBuilder.ts"],
  outdir: "output/compaction-test",
  bundle: true,
  format: "esm",
  platform: "node",
  external: ["@tauri-apps/api/core"],
});

const { validateSummary, preserveSummaryAnchors, buildDeterministicSummary } = await import("../../output/compaction-test/contextMemory.js");
const { resolveCompactionTarget, normalizeCompactionSettings } = await import(
  "../../output/compaction-test/compactionSettings.js"
);

// 1. Markdown-fenced and prose-wrapped JSON extraction
const fenced = 'Here is the summary:\n```json\n{"goal":"Fix bug","facts":["Checked logs"]}\n```\nDone.';
const parsed = JSON.parse(validateSummary(fenced));
assert.equal(parsed.goal, "Fix bug");
assert.deepEqual(parsed.facts, ["Checked logs"]);
assert.deepEqual(parsed.requirements, []);
assert.deepEqual(parsed.uncertainties, []);

// 2. Rejects missing goal
assert.throws(() => validateSummary('{"facts":["No goal"]}'));

// 3. Default uses chat model
const def = resolveCompactionTarget({
  chatModel: "qwen3.5:4b",
  chatLimit: 64000,
  settings: normalizeCompactionSettings({}),
});
assert.deepEqual(def, { model: "qwen3.5:4b", limit: 64000, isCustom: false });

// 4. Shared model overrides both local and API chats
const sharedOnLocal = resolveCompactionTarget({
  chatModel: "qwen3.5:9b",
  chatLimit: 64000,
  modelContexts: { "qwen3.5:2b": 32000 },
  settings: normalizeCompactionSettings({ useSharedModel: true, sharedModel: "qwen3.5:2b" }),
});
assert.deepEqual(sharedOnLocal, { model: "qwen3.5:2b", limit: 32000, isCustom: true });

// 5. Split mode: local model compressing an API 200K chat clamps to valid local context
const localForApi = resolveCompactionTarget({
  chatModel: "api:openrouter:anthropic/claude-sonnet-4",
  chatLimit: 200000,
  modelContexts: { "qwen3.5:2b": 64000 },
  settings: normalizeCompactionSettings({
    useSharedModel: false,
    apiModel: "qwen3.5:2b",
    localModel: "qwen3.5:4b",
  }),
});
assert.deepEqual(localForApi, { model: "qwen3.5:2b", limit: 64000, isCustom: true });

// 6. Split mode: local chat uses localModel setting
const localForLocal = resolveCompactionTarget({
  chatModel: "qwen3.5:9b",
  chatLimit: 64000,
  modelContexts: { "qwen3.5:4b": 32000 },
  settings: normalizeCompactionSettings({
    useSharedModel: false,
    apiModel: "qwen3.5:2b",
    localModel: "qwen3.5:4b",
  }),
});
assert.deepEqual(localForLocal, { model: "qwen3.5:4b", limit: 32000, isCustom: true });

console.log("PASS Compaction JSON extraction and model target resolution (6/6)");

const anchored=JSON.parse(preserveSummaryAnchors(validateSummary(JSON.stringify({goal:"wrong",facts:[]})),"User goal",["Never delete files"]));
assert.equal(anchored.goal,"User goal");assert(anchored.requirements.includes("Never delete files"));
const emergency=buildDeterministicSummary({previousSummary:"",sourceGroup:[{id:"a",role:"user",text:"details"}],activeEntries:[{kind:"constraint",quote:"Keep backups"}],maxChars:2000});assert(JSON.parse(emergency).requirements.includes("Keep backups"));
const tiny=resolveCompactionTarget({chatModel:"qwen3.5:4b",chatLimit:64000,modelContexts:{tiny:8192},settings:normalizeCompactionSettings({useSharedModel:true,sharedModel:"tiny"})});assert.equal(tiny.limit,8192);
console.log("PASS memory anchors, emergency summary and small context limits");

const {buildSystemPrompt,buildObsidianReference}=await import("../../output/compaction-test/systemPrompt.js");
const {buildConversationContext}=await import("../../output/compaction-test/contextBuilder.js");
const vault={name:"Knowledge",totalNotes:1,notes:[{relativePath:"note.md",excerpt:"EXTERNAL_NOTE_CONTENT"}]};
const system=buildSystemPrompt({model:"test",dateInstruction:"today",accessModeLabel:"auto",accessModeDescription:"automatic",planningTask:false,projectRoots:[],restoredFiles:[],toolStatus:[],obsidianVault:vault});
assert(!system.includes("EXTERNAL_NOTE_CONTENT"));
const reference=buildObsidianReference(vault);assert(reference.includes("EXTERNAL_NOTE_CONTENT"));
const conversation=buildConversationContext({systemPrompt:system,summary:"",previous:[],historyStart:0,current:[{role:"user",content:"current request"}],referenceMessages:[{role:"user",content:reference}]});
assert.equal(conversation[1].role,"user");assert.equal(conversation.at(-1).content,"current request");
console.log("PASS Obsidian sources remain available outside system instructions");
