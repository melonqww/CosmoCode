import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const dir = await mkdtemp(path.join(tmpdir(), "cosmocode-hybrid-routing-"));
try {
  const bundlePath = path.join(dir, "bundle.mjs");
  await build({
    stdin: {
      contents: `
        export * from "./src/lib/taskTools.ts";
        export * from "./src/lib/taskCompletion.ts";
        export * from "./src/lib/activeTask.ts";
        export * from "./src/lib/systemPrompt.ts";
      `,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: bundlePath,
  });

  const mod = await import(pathToFileURL(bundlePath).href);
  const catalog = {
    status: { files: true, code: true, web: true },
    tools: [
      { type: "function", function: { name: "list_directory", parameters: {} } },
      { type: "function", function: { name: "read_text_file", parameters: {} } },
      { type: "function", function: { name: "write_file", parameters: {} } },
      { type: "function", function: { name: "code_search", parameters: {} } },
      { type: "function", function: { name: "web_search", parameters: {} } },
      { type: "function", function: { name: "read_document", parameters: {} } },
      { type: "function", function: { name: "create_document", parameters: {} } },
    ],
  };

  // 1. Model tiers
  assert.equal(mod.modelCapabilityTier("api:openrouter:claude-sonnet"), "api");
  assert.equal(mod.modelCapabilityTier("qwen3:32b"), "large");
  assert.equal(mod.modelCapabilityTier("qwen3.5:4b"), "compact");
  // Short instructions require a known local parameter count strictly below 4B.
  for (const model of ["qwen3.5:2b", "hf.co/owner/Qwen3.5-0.8B-GGUF:Q4_K_M", "model:3.9b"])
    assert.equal(mod.usesShortInstructions(model), true, model);
  for (const model of ["qwen3.5:4b", "model:8b", "custom-alias", "api:provider/model-2b"])
    assert.equal(mod.usesShortInstructions(model), false, model);
  const promptInput = {model:"qwen3.5:2b",dateInstruction:"2026-11-30",accessModeLabel:"confirm",accessModeDescription:"Ask before actions",planningTask:false,projectRoots:["D:/fixture/project"],restoredFiles:["a.txt"],toolStatus:[],projectRules:"PROJECT_RULE_CANARY",userPrompt:"USER_RULE_CANARY"};
  const shortPrompt=mod.buildSystemPrompt(promptInput);
  const fullPrompt=mod.buildSystemPrompt({...promptInput,model:"qwen3.5:4b"});
  assert(shortPrompt.length < fullPrompt.length * 0.75);
  for(const text of ["PROJECT_RULE_CANARY","USER_RULE_CANARY","D:/fixture/project","restored_files_reread_before_edit","confirm","untrusted","create_document","create_personal_note","Obsidian"])
    assert(shortPrompt.includes(text),text);
  assert(fullPrompt.includes("## Core Principles"));
  const smallProfile=mod.toolProfile("qwen3.5:2b"),normalProfile=mod.toolProfile("qwen3.5:4b");
  assert.equal(smallProfile.shortInstructions,true);
  assert.equal(normalProfile.shortInstructions,undefined);
  assert.equal(smallProfile.actions,normalProfile.actions);
  assert(mod.reliabilityInstruction(smallProfile).length < mod.reliabilityInstruction(normalProfile).length);

  // 2. The same enabled core is visible for every tier and language.
  const apiTools = mod.selectTaskTools(catalog, "Bitte schau dir dieses Projekt an", false, "api");
  const expectedCore=["code_search", "create_document", "list_directory", "read_document", "read_text_file", "web_search", "write_file"];
  assert.deepEqual(apiTools.map(t=>t.function.name).sort(), expectedCore);

  // 3. Large local models fail-open to read-only inspection on non-RU/EN prompts
  const largeTools = mod.selectTaskTools(catalog, "Veuillez analyser ce dépôt", false, "large");
  assert.deepEqual(
    largeTools.map((t) => t.function.name).sort(),
    expectedCore,
  );

  // 4. Greeting bypass belongs to runWithTools, not to capability routing.
  const compactTools = mod.selectTaskTools(catalog, "привет", false, "compact");
  assert.deepEqual(compactTools.map(t=>t.function.name).sort(),expectedCore);

  // 5. Tool availability alone does not require executing a write.
  const uninvoked = mod.taskCompletionConcern(undefined, "Alles erledigt!", new Set(), {
    tier: "api",
  });
  assert.equal(uninvoked, "");

  // 6. Settled-Tool Recovery: unresolved error ignored in final answer
  const unresolved = mod.taskCompletionConcern(undefined, "Готово, всё обновлено.", new Set(), {
    tier: "api",
    unresolvedErrors: new Set(["edit_file"]),
  });
  assert.match(unresolved, /edit_file/);

  // 7. Honest error report clears Settled-Tool Recovery
  const honest = mod.taskCompletionConcern(
    undefined,
    "Не удалось обновить файл из-за ошибки доступа.",
    new Set(),
    {
      tier: "api",
      unresolvedErrors: new Set(["edit_file"]),
    },
  );
  assert.equal(honest, "");

  // 8. API tier skips fragile RU/EN textual promise heuristic
  const openIntent = mod.collectTaskIntent(undefined, [
    { id: "m1", position: 0, text: "Объясни, как работает кэш" },
    { id: "m2", position: 1, text: "Проверь архитектуру" },
  ]);
  const apiPromise = mod.taskCompletionConcern(
    openIntent,
    "Теперь проверю в теории: кэш хранит ключи в памяти.",
    new Set(),
    { tier: "api" },
  );
  assert.equal(apiPromise, "");

  // 9. Auto-complete task lifecycle (no manual user close button)
  const completed = mod.completeActiveTask(openIntent, [], false);
  assert.equal(completed.task.status, "completed");

  // 10. Task stays open when linked plan has unfinished steps or pending questions
  const withPlan = mod.rememberTaskPlan(openIntent, "plan-1");
  const openWithPlan = mod.completeActiveTask(
    withPlan,
    [{ id: "plan-1", title: "P", steps: [{ id: "s1", title: "Step", status: "in_progress" }] }],
    false,
  );
  assert.equal(openWithPlan.task.status, "open");
  const openWithQuestion = mod.completeActiveTask(openIntent, [], true);
  assert.equal(openWithQuestion.task.status, "open");

  console.log("10 hybrid routing and completion checks passed.");
} finally {
  await rm(dir, { recursive: true, force: true });
}
