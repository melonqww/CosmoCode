import assert from 'node:assert/strict';
import { build } from 'esbuild';
const fixture = { saved: [], writes: 0, pending: [] };
globalThis.transferFixture = fixture;
globalThis.window = {};
const result = await build({
  stdin: { resolveDir: process.cwd(), contents: `export * from './src/lib/transferActivity';export {localMcp} from './src/lib/mcp';`, loader: 'ts' },
  write: false, bundle: true, platform: 'node', format: 'esm',
  plugins: [{ name: 'isolated-transfer-contract', setup(builder) {
    builder.onResolve({ filter: /(^|\/)workspaceStorage$/ }, () => ({ path: 'storage', namespace: 'fixture' }));
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'core', namespace: 'fixture' }));
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ loader: 'js', contents: args.path === 'storage' ? `
      export function readPreference(key){return key==='cosmocode.download-notifications.v1'?false:structuredClone(globalThis.transferFixture.saved)};
      export async function writePreference(key,value){globalThis.transferFixture.saved=structuredClone(value);globalThis.transferFixture.writes++};
    ` : `export class Channel{onmessage=()=>{}};export function invoke(name,args){return new Promise((resolve,reject)=>globalThis.transferFixture.pending.push({name,args,resolve,reject}))}` }));
  } }],
});
const source = result.outputFiles[0].text;
const load = suffix => import('data:text/javascript;base64,' + Buffer.from(source + '\n//' + suffix).toString('base64'));
const api = await load('first-process');
const progress = [];
const installation = api.localMcp.install('context7', item => progress.push(item), true);
assert.equal(fixture.saved[0].kind, 'mcp');
assert.equal(fixture.saved[0].operation, 'update');
assert.equal(fixture.pending[0].name, 'mcp_install_package');
assert.equal(fixture.pending[0].args.update, true);
fixture.pending[0].args.onEvent.onmessage({ phase: 'downloading', downloadedBytes: 250, totalBytes: 1000 });
assert.equal(progress[0].downloadedBytes, 250);
assert.equal(fixture.writes, 1, 'Progress must not persist every chunk');
fixture.pending[0].resolve({ id: 'context7', version: 'fixture' });
assert.equal((await installation).id, 'context7');
assert.equal(fixture.saved[0].status, 'completed');
assert(fixture.saved[0].completedAt >= fixture.saved[0].startedAt);
assert.equal(fixture.saved[0].downloadedBytes, 250);
console.log('PASS MCP wrapper preserves callbacks/results and persists actual completion time');

const failure = api.localMcp.install('broken-fixture');
fixture.pending[1].reject(Error('fixture install failure'));
await assert.rejects(failure, /fixture install failure/);
assert.equal(fixture.saved[0].status, 'failed');
assert.match(fixture.saved[0].error, /fixture install failure/);
console.log('PASS failed installations remain errors, without successful installation dates');

const before = fixture.writes;
const model = api.beginTransfer('model', 'qwen3.5:4b', 'Qwen3.5 4B', 'download');
for (let i = 0; i < 100; i++) api.updateTransfer(model, { phase: 'downloading', downloadedBytes: i, totalBytes: 100 });
assert.equal(fixture.writes, before + 1);
api.finishTransfer(model, 'cancelled');
assert.equal(fixture.saved[0].status, 'cancelled');
assert.equal(fixture.saved[0].downloadedBytes, 99);
const terminalWrites = fixture.writes;
api.finishTransfer(model, 'completed');
assert.equal(fixture.writes, terminalWrites);
assert.equal(fixture.saved[0].status, 'cancelled');
console.log('PASS chunk updates avoid disk writes and cancelled operations cannot later become successful');

const interrupted = api.beginTransfer('skill', 'fixture-skill', 'Fixture skill');
const restarted = await load('restarted-process');
restarted.beginTransfer('catalog', 'catalog', 'Update check', 'check');
assert.equal(fixture.saved.find(item => item.id === interrupted).status, 'interrupted');
assert.equal(fixture.pending.length, 2, 'Reloading history must not replay native installations');
for (let i = 0; i < 205; i++) { const id=restarted.beginTransfer('model', `fixture-${i}`, 'Fixture');restarted.finishTransfer(id,'completed'); }
assert.equal(fixture.saved.filter(item=>!['running','paused'].includes(item.status)).length, 200);
assert(fixture.saved.some(item=>item.resourceId==='catalog'&&item.status==='running'),'Active checks must survive history trimming');
console.log('PASS restart marks uncertain transfers interrupted, never replays them, and bounds history');

const paused = restarted.beginTransfer('model', 'hf.co/author/model:Q4_K_M', 'Paused model', 'download');
restarted.updateTransfer(paused, { phase: 'downloading', downloadedBytes: 542, totalBytes: 738 });
restarted.finishTransfer(paused, 'paused');
const afterPause = await load('paused-restart');
for (let i = 0; i < 205; i++) { const id=afterPause.beginTransfer('catalog', `pause-history-${i}`, 'Check', 'check');afterPause.finishTransfer(id,'completed'); }
assert.equal(fixture.saved.find(item => item.id === paused).status, 'paused');
assert.equal(fixture.saved.find(item => item.id === paused).downloadedBytes, 542);
const resumed = afterPause.beginTransfer('model', 'hf.co/author/model:Q4_K_M', 'Paused model', 'download');
assert.equal(resumed, paused, 'resuming must reuse the existing row');
assert.equal(fixture.saved.find(item => item.id === paused).downloadedBytes, 542);
afterPause.finishTransfer(resumed, 'paused');
afterPause.cancelPausedTransfers('model', 'hf.co/author/model:Q4_K_M');
assert.equal(fixture.saved.find(item => item.id === paused).status, 'cancelled');
assert.equal(fixture.pending.length, 2, 'paused downloads must not auto-resume after restart');
console.log('PASS pause persists bytes across restart and history trimming; resume reuses the row; explicit cancellation dismisses it');
delete globalThis.window;
