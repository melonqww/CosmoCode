import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, readFile, rm } from 'node:fs/promises';

if (!globalThis.document) {
  globalThis.document = { documentElement: { lang: 'ru' } };
}
if (!globalThis.window) {
  const store = new Map();
  globalThis.window = {
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
  };
  globalThis.localStorage = globalThis.window.localStorage;
}

const dir = 'tests/.lifecycle-budget-runtime';
await rm(dir, { recursive: true, force: true });
await mkdir(dir, { recursive: true });

await build({
  entryPoints: {
    recovery: 'src/lib/inferenceRecovery.ts',
    automations: 'src/lib/automations.ts',
    lifecycle: 'src/lib/chatLifecycle.ts',
    checkpoint: 'src/lib/runCheckpoint.ts',
    budget: 'src/lib/inference/budget.ts',
  },
  outdir: dir,
  bundle: true,
  platform: 'node',
  format: 'esm',
  outExtension: { '.js': '.mjs' },
  external: ['@tauri-apps/api/core', '@tauri-apps/api/event'],
});

const recovery = await import(`../../${dir}/recovery.mjs`);
const automations = await import(`../../${dir}/automations.mjs`);
const lifecycle = await import(`../../${dir}/lifecycle.mjs`);
const budget = await import(`../../${dir}/budget.mjs`);

// 0. Local output budgets scale by 12B parameter threshold (12K vs 30K), not context/2.
assert.equal(budget.outputBudget(16000, 'qwen3.5:4b'), 12000);
assert.equal(budget.outputBudget(256000, 'qwen3.5:4b'), 12000);
assert.equal(budget.outputBudget(256000, 'qwen3.5:9b-q4_K_M'), 12000);
assert.equal(budget.outputBudget(256000, 'deepseek-r1:8b'), 12000);
assert.equal(budget.outputBudget(256000, 'hf.co/turintech/Qwen3.5-0.8B-Artemis-GGUF:Q5_K_M'), 12000);
assert.equal(budget.outputBudget(32000, 'gemma4:12b'), 30000);
assert.equal(budget.outputBudget(64000, 'qwen3:14b'), 30000);
assert.equal(budget.outputBudget(256000, 'qwen4:35b-a3b-q4_K_M'), 30000);
assert.equal(budget.outputBudget(16000, 'qwen4:35b-a3b-q4_K_M'), 16000);
console.log('PASS Local output budget gives 12K (<12B) and 30K (>=12B), never scaling to 128K on 256K context');

// 1. OOM / RAM / context errors must NEVER trigger automatic retry loops.
assert.equal(
  recovery.isRecoverableLocalEngineError(
    new Error('llama-server завершился при загрузке: CUDA failed to allocate 14.2 GiB'),
    'qwen4:35b-a3b-q4_K_M',
    false,
  ),
  false,
  'OOM crash with llama-server in message must NOT be treated as retryable',
);
assert.equal(
  recovery.isRecoverableLocalEngineError(
    new Error('Не хватило оперативной памяти или видеопамяти для запуска модели.'),
    'qwen4:35b-a3b-q4_K_M',
    false,
  ),
  false,
);
assert.equal(
  recovery.isRecoverableLocalEngineError(
    new Error('Запрос не помещается в выбранный контекст.'),
    'qwen3.5:9b-q4_K_M',
    false,
  ),
  false,
);
assert.equal(
  recovery.isRecoverableLocalEngineError(
    new Error('llama-server connection refused'),
    'qwen3.5:4b',
    false,
  ),
  true,
  'Transient transport disconnect on local engine should remain recoverable',
);
assert.equal(
  recovery.isRecoverableLocalEngineError(
    new Error('llama-server connection refused'),
    'qwen3.5:4b',
    true,
  ),
  false,
  'Canceled run must never retry',
);
assert.equal(
  recovery.isRecoverableLocalEngineError(
    new Error('connection refused'),
    'api:openrouter/gpt-4o',
    false,
  ),
  false,
  'API models use API retry path, not local engine retry loop',
);
console.log('PASS OOM and context errors never loop retries while transient local disconnects remain recoverable');

// 2. Recovery suggestions adapt to standalone vs project context floors and available lighter models.
const installedModels = [
  { name: 'qwen4:35b-a3b-q4_K_M', size: 22e9 },
  { name: 'qwen3.5:9b-q4_K_M', size: 6.5e9 },
  { name: 'qwen3.5:4b', size: 3.1e9 },
];
const standaloneOom = recovery.suggestRecoveryOptions({
  error: new Error('CUDA out of memory while allocating KV cache'),
  model: 'qwen4:35b-a3b-q4_K_M',
  currentContext: 32000,
  isStandalone: true,
  localModels: installedModels,
});
assert.equal(standaloneOom?.kind, 'memory');
assert.equal(standaloneOom?.smallerContext, 16000);
assert.equal(standaloneOom?.lighterModel?.id, 'qwen3.5:9b-q4_K_M');

const projectOomAt32k = recovery.suggestRecoveryOptions({
  error: new Error('CUDA out of memory while allocating KV cache'),
  model: 'qwen4:35b-a3b-q4_K_M',
  currentContext: 32000,
  isStandalone: false,
  localModels: installedModels,
});
assert.equal(projectOomAt32k?.kind, 'memory');
assert.equal(projectOomAt32k?.smallerContext, undefined, 'Project chats must not suggest dropping below 32K floor');
assert.equal(projectOomAt32k?.lighterModel?.id, 'qwen3.5:9b-q4_K_M');

const projectOomAt64k = recovery.suggestRecoveryOptions({
  error: new Error('Не хватило оперативной памяти или видеопамяти для запуска модели.'),
  model: 'qwen4:35b-a3b-q4_K_M',
  currentContext: 64000,
  isStandalone: false,
  localModels: installedModels,
});
assert.equal(projectOomAt64k?.smallerContext, 32000);

const ctxTooSmall = recovery.suggestRecoveryOptions({
  error: new Error('Не удалось освободить достаточно места в контексте.'),
  model: 'qwen3.5:4b',
  currentContext: 16000,
  isStandalone: true,
  localModels: installedModels,
});
assert.equal(ctxTooSmall?.kind, 'context');
assert.equal(ctxTooSmall?.largerContext, 32000);
console.log('PASS Recovery suggestions respect project/standalone context floors and pick next lighter model');

// 3. Missed automations outside grace window wait for explicit user decision instead of auto-firing.
const now = new Date('2026-12-21T12:00:00.000Z');
const staleDaily = {
  id: 'a-stale',
  name: 'Morning Digest',
  prompt: 'Summarize commits',
  enabled: true,
  schedule: { kind: 'daily', time: '09:00' },
  nextRunAt: '2026-12-21T09:00:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
  runCount: 3,
};
const withinGrace = {
  id: 'a-recent',
  name: 'Quick Check',
  prompt: 'Check status',
  enabled: true,
  schedule: { kind: 'interval', minutes: 60 },
  nextRunAt: '2026-12-21T11:55:00.000Z',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-21T10:55:00.000Z',
  runCount: 1,
};
const staleOnce = {
  id: 'a-once',
  name: 'One-off Reminder',
  prompt: 'Run migration check',
  enabled: true,
  schedule: { kind: 'once', runAt: '2026-12-21T08:00:00.000Z' },
  nextRunAt: '2026-12-21T08:00:00.000Z',
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
  runCount: 0,
};

const { updated: collected, newlyMissed } = automations.collectMissedAutomations(
  [staleDaily, withinGrace, staleOnce],
  now,
);
assert.equal(newlyMissed.length, 2);
const updatedDaily = collected.find((a) => a.id === 'a-stale');
const updatedRecent = collected.find((a) => a.id === 'a-recent');
const updatedOnce = collected.find((a) => a.id === 'a-once');
assert.equal(updatedDaily.missedRuns?.length, 1);
assert.equal(updatedDaily.missedRuns[0].scheduledAt, '2026-12-21T09:00:00.000Z');
assert.ok(new Date(updatedDaily.nextRunAt).getTime() > now.getTime(), 'Daily missed automation must advance nextRunAt past now');
assert.equal(updatedRecent.missedRuns, undefined, 'Automation within 15m grace window stays due without missed marker');
assert.equal(updatedRecent.nextRunAt, '2026-12-21T11:55:00.000Z');
assert.equal(updatedOnce.missedRuns?.length, 1);
assert.equal(updatedOnce.nextRunAt, null, 'Missed one-shot automation clears nextRunAt so it does not auto-fire');
assert.equal(updatedOnce.enabled, false, 'Missed one-shot automation disables itself until user explicitly runs it');
console.log('PASS Missed automations past grace window record missedRuns and advance/clear schedule without auto-firing');

// 4. Restart recovery marks interruptedReason = 'restart'.
const recovered = lifecycle.recoverRun(
  { startedAt: 1000, updatedAt: 2000, status: 'running', demo: false },
  5000,
);
assert.equal(recovered.status, 'interrupted');
assert.equal(recovered.interruptedReason, 'restart');
console.log('PASS Restart recovery marks interruptedReason as restart');

// 5. Wiring assertions across frontend & Rust backend for 0.4.3 and 0.4.4.
const [
  modelTuningSrc,
  automationsWsSrc,
  schedulerSrc,
  insightsSrc,
  convSrc,
  activitySrc,
  sendRunnerSrc,
  appSrc,
  loopSrc,
  rustInfSrc,
  rustLlamaSrc,
  rustStreamSrc,
] = await Promise.all([
  readFile('src/components/models/ModelTuning.tsx', 'utf8'),
  readFile('src/components/AutomationsWorkspace.tsx', 'utf8'),
  readFile('src/lib/useAutomationScheduler.ts', 'utf8'),
  readFile('src/components/ProjectInsights.tsx', 'utf8'),
  readFile('src/components/app/ConversationMessages.tsx', 'utf8'),
  readFile('src/components/chat/AgentActivity.tsx', 'utf8'),
  readFile('src/lib/chatSendRunner.ts', 'utf8'),
  readFile('src/App.tsx', 'utf8'),
  readFile('src/lib/agent/loop.ts', 'utf8'),
  readFile('src-tauri/src/inference.rs', 'utf8'),
  readFile('src-tauri/src/llama_engine.rs', 'utf8'),
  readFile('src-tauri/src/api_inference/stream.rs', 'utf8'),
]);

assert.ok(modelTuningSrc.includes('Освобождать сразу') && modelTuningSrc.includes('Держать 5 мин'), 'ModelTuning residency presets');
assert.ok(automationsWsSrc.includes('runningAutomationIds') && automationsWsSrc.includes('dismissMissedAutomation'), 'AutomationsWorkspace missed & running guards');
assert.ok(schedulerSrc.includes('inFlightRef') && schedulerSrc.includes('recordMissedAutomations'), 'useAutomationScheduler concurrency & missed detection');
assert.ok(insightsSrc.includes('summarizeCostBreakdown') && insightsSrc.includes('token-budget-row'), 'ProjectTokensPanel confirmed/estimated + budget');
assert.ok(convSrc.includes('recovery-actions') && convSrc.includes('onApplyRecovery'), 'ConversationMessages inline recovery controls');
assert.ok(activitySrc.includes('interruptedReason === "restart"') && activitySrc.includes('interruptedReason === "budget"'), 'AgentActivity paused labels');
assert.ok(sendRunnerSrc.includes('unload_idle_model') && sendRunnerSrc.includes('paidRequestPending') && sendRunnerSrc.includes('BUDGET_LIMIT_PAUSED'), 'chatSendRunner handoff + checkpoint + budget');
assert.ok(appSrc.includes('applyRecoveryAction') && appSrc.includes('background-tasks-pill') && appSrc.includes('budget-modal-card'), 'App.tsx recovery, bg pill and budget modal');
assert.ok(loopSrc.includes('unload_idle_model'), 'agent/loop.ts unloads idle subagent weights before parent reload');
assert.ok(rustInfSrc.includes('pub async fn unload_idle_model'), 'Rust unload_idle_model command');
assert.ok(rustLlamaSrc.includes('if !ttl.is_zero()') && rustLlamaSrc.includes('notify_changed'), 'Rust immediate keep_alive=0 unload');
assert.ok(rustStreamSrc.includes('confirmed_cost_usd'), 'Rust stream extracts provider confirmed cost');
console.log('PASS All 0.4.3 and 0.4.4 frontend and Rust wiring checks passed');

await rm(dir, { recursive: true, force: true });
