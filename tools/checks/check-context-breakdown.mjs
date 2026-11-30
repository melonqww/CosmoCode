import assert from "node:assert/strict";
import { build } from "esbuild";

await build({ entryPoints: ["src/lib/contextBreakdown.ts"], outfile: "output/context-breakdown-test.mjs", bundle: true, platform: "node", format: "esm" });
globalThis.document = { documentElement: {} };
const { measureContextBreakdown } = await import("../../output/context-breakdown-test.mjs");
const calls = [];
const count = async (_model, text) => { calls.push(text); return { tokens: text.length }; };
const result = await measureContextBreakdown("api:test", "request-1", [
  { role: "system", content: "instructionsMEMORY" },
  { role: "user", content: "Найденные фрагменты прошлых источников: recall" },
  { role: "user", content: "question" },
  { role: "tool", content: "result" },
], [{ name: "read" }], "MEMORY", count);
assert.equal(result.requestId, "request-1");
assert.equal(calls.length, 3);
assert.ok(calls[0].includes("instructions") && calls[0].includes("read") && !calls[0].includes("MEMORY"));
assert.ok(calls[1].includes("MEMORY") && calls[1].includes("recall"));
assert.ok(calls[2].includes("question") && calls[2].includes("result"));
assert.equal(result.system, calls[0].length);
console.log("PASS context is measured from actual instructions, memory, tools and retained messages");
