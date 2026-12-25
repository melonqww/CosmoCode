import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/lib/chat/contextRecovery.ts'], bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} };
vm.runInNewContext(bundle.outputFiles[0].text, { module, exports: module.exports });
const { ContextRecoveryGuard, HistoryCompactionGate } = module.exports;
const idle = new ContextRecoveryGuard();
assert.equal(idle.canRecover([]), true); assert.equal(idle.canRecover([]), true); assert.equal(idle.canRecover([]), false);
const result = { toolName: 'read_text_file', status: 'completed', actionState: 'verified', detail: 'Actual new file contents' };
const repeated = new ContextRecoveryGuard([result]);
assert.equal(repeated.canRecover([{ ...result, id: 'different-event' }]), true);
assert.equal(repeated.canRecover([{ ...result, id: 'another-event' }]), true);
assert.equal(repeated.canRecover([{ ...result, id: 'third-event' }]), false);
const bookkeeping = new ContextRecoveryGuard();
for (let i = 0; i < 3; i++) {
  const events = [{ ...result, toolName: 'update_plan', detail: String(i) }, { ...result, actionState: 'failed', detail: String(i) }];
  assert.equal(bookkeeping.canRecover(events), i < 2);
}
const productive = new ContextRecoveryGuard();
for (let i = 0; i < 12; i++) assert.equal(productive.canRecover([{ ...result, detail: 'Verified contents of different file ' + i }]), true);
console.log('PASS repeated context-limit without new verified work stops; repeated IDs, failures and bookkeeping do not reset the guard');
console.log('PASS productive tasks can compact repeatedly beyond three recoveries');

const gate = new HistoryCompactionGate();
assert.equal(gate.claim(0, 0, false), false, 'active verified tools are not historical material');
assert.equal(gate.claim(0, 4, false), true);
assert.equal(gate.accepts(0, 2067, 0, 2082), false, 'observed 16K no-progress summary');
assert.equal(gate.claim(0, 4, false), false, 'never repeat compaction at same boundary');
assert.equal(gate.claim(4, 4, true), true, 'existing historical summary can be shortened once');
assert.equal(gate.accepts(4, 3000, 4, 2500), true);
assert.equal(gate.claim(4, 4, true), false);
assert.equal(gate.accepts(0, 18082, 4, 12116), true, 'observed productive 32K compaction');
console.log('PASS no empty-history compaction, no repeated boundary, and no acceptance of growing same-boundary memory');

// Keep the new pagination and active-journal regressions in the existing offline suite.
await import('./check-context-working-read.mjs');
