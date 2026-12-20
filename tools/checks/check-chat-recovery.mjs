import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build } from 'esbuild';

const bundle = await build({ entryPoints: ['src/lib/chat/contextRecovery.ts'], bundle: true, platform: 'node', format: 'cjs', write: false });
const module = { exports: {} };
vm.runInNewContext(bundle.outputFiles[0].text, { module, exports: module.exports });
const { ContextRecoveryGuard } = module.exports;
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
