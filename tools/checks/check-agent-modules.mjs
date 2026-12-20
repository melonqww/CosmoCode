import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.resolve('Architecture/validation/agent-modules');
await mkdir(directory, { recursive: true });
await build({
  stdin: { contents: `export {executeNativeTool} from './src/lib/agent/nativeTool';
    export {executeMcpTool} from './src/lib/agent/mcpTool';
    export {executeObsidianTool} from './src/lib/agent/obsidianTool';
    export {ToolLoopGuard} from './src/lib/toolLoopGuard';
    export {runWithTools} from './src/lib/agentTools';
    export {toInferenceMessages} from './src/lib/localInference';
    export {mcpFunctionName} from './src/lib/mcpAgent';
    export {restoreRunCheckpoint} from './src/lib/runCheckpoint';`, resolveDir: process.cwd() },
  outfile: path.join(directory, 'modules.mjs'), bundle: true, platform: 'node', format: 'esm', packages: 'external',
  plugins: [{ name: 'isolated-native', setup(b) {
    b.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'native', namespace: 'fixture' }));
    b.onResolve({ filter: /(^|\/)i18n$/ }, () => ({ path: 'labels', namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path: p }) => ({ loader: 'js', contents: p === 'native'
      ? 'export class Channel {onmessage=()=>{}}; export const invoke=(...args)=>globalThis.agentModuleIPC(...args);'
      : 'export const t=s=>s;' }));
  } }],
});
const { executeNativeTool, executeMcpTool, executeObsidianTool, ToolLoopGuard, runWithTools, toInferenceMessages, mcpFunctionName, restoreRunCheckpoint } = await import(pathToFileURL(path.join(directory, 'modules.mjs')).href);
const check = async (name, run) => { await run(); console.log('PASS ' + name); };
const basePolicy = { requiresApproval: false, paths: ['project/sample.txt'], outsidePaths: [], reason: 'fixture', unconfinedCommand: false };
function context(name, changes = {}) {
  const events = [], failures = [];
  const options = { requestId: 'module-check', canceled: () => false, approve: async () => false, onActivity: e => events.push({ ...e }), ...changes };
  const event = { id: 'tool-check', kind: 'tool', title: name, status: 'running', actionState: 'planned' };
  const ctx = { options, name, args: { path: 'project/sample.txt' }, event, guard: new ToolLoopGuard(), pendingParentWrites: new Map(), onAttempt() {}, onFailure: (kind, blocked) => failures.push({ kind, blocked }) };
  return { ctx, events, failures };
}

await check('A declined native approval cannot dispatch or reuse permissions for another path', async () => {
  let executions = 0, reviewed;
  globalThis.agentModuleIPC = async command => {
    if (command === 'agent_tool_policy') return { ...basePolicy, requiresApproval: true };
    executions++; throw Error('Denied action executed');
  };
  const { ctx } = context('write_file', { approve: async request => { reviewed = request; return false; } });
  const output = JSON.parse(await executeNativeTool(ctx));
  assert.equal(output.executed, false); assert.equal(ctx.event.actionState, 'denied'); assert.equal(executions, 0);
  assert.deepEqual(reviewed.paths, basePolicy.paths);
  assert(ctx.guard.check('edit_file', { path: 'project/sample.txt' }, basePolicy.paths));
});

await check('Native dispatch forwards only reviewed paths and preserves verification evidence', async () => {
  let executed;
  globalThis.agentModuleIPC = async (command, args) => {
    if (command === 'agent_tool_policy') return { ...basePolicy, requiresApproval: true };
    assert.equal(command, 'execute_agent_tool'); executed = args;
    return { content: 'actual file contents', verification: { status: 'verified' } };
  };
  const { ctx } = context('read_text_file', { approve: async () => true });
  await executeNativeTool(ctx);
  assert.equal(executed.approved, true); assert.deepEqual(executed.approvedPaths, basePolicy.paths);
  assert.equal(ctx.event.evidence.status, 'verified');
});

await check('Cancellation during native approval stops before executing the action', async () => {
  let canceled = false, executions = 0;
  globalThis.agentModuleIPC = async command => {
    if (command === 'agent_tool_policy') return { ...basePolicy, requiresApproval: true };
    executions++; throw Error('Canceled action executed');
  };
  const { ctx } = context('write_file', { canceled: () => canceled, approve: async () => { canceled = true; return true; } });
  await assert.rejects(() => executeNativeTool(ctx), /остановлена/); assert.equal(executions, 0);
});

await check('A disconnected MCP becomes uncertain, ignores late events and leaves native tools usable', async () => {
  let channel, mcpCalls = 0;
  globalThis.agentModuleIPC = async (command, args) => {
    if (command === 'mcp_agent_policy') return { requiresApproval: false };
    if (command === 'mcp_agent_call') {
      mcpCalls++; channel = args.onEvent; channel.onmessage({ phase: 'starting' }); throw Error('fixture disconnect');
    }
    if (command === 'agent_tool_policy') return basePolicy;
    if (command === 'execute_agent_tool') return { content: 'local survives', verification: { status: 'verified' } };
    throw Error('Unexpected command ' + command);
  };
  const { ctx, events, failures } = context('mcp_fixture');
  Object.assign(ctx, { entry: { serverId: 'fixture', serverName: 'Fixture MCP', name: 'fixture_call' }, mcpUncertain: new Set() });
  await assert.rejects(() => executeMcpTool(ctx), /fixture disconnect/);
  const count = events.length; channel.onmessage({ phase: 'connected' }); assert.equal(events.length, count);
  assert(ctx.mcpUncertain.has(ctx.name)); assert.equal(failures.at(-1).kind, 'uncertain');
  await assert.rejects(() => executeMcpTool(ctx), /неизвестен/); assert.equal(mcpCalls, 1);
  const local = context('read_text_file'); await executeNativeTool(local.ctx); assert.equal(local.ctx.event.evidence.status, 'verified');
});

await check('Vault execution uses the selected root and read-only execution rejects mutations', async () => {
  const calls = [];
  globalThis.agentModuleIPC = async (command, args) => { calls.push({ command, args }); return 'selected-vault contents'; };
  const value = await executeObsidianTool('obsidian_read_note', { root: 'other-vault', relativePath: 'sample.md' }, { vaultPath: 'selected-vault', readOnly: true });
  assert.equal(value.result.content, 'selected-vault contents'); assert.equal(calls[0].args.root, 'selected-vault');
  await assert.rejects(() => executeObsidianTool('obsidian_write_note', { relativePath: 'sample.md', content: 'change' }, { vaultPath: 'selected-vault', readOnly: true }), /read-only/);
  await assert.rejects(() => executeObsidianTool('unknown_tool', {}, { vaultPath: 'selected-vault' }), /Unknown Obsidian/);
  assert.equal(calls.length, 1);
});

await check('An MCP failure permits ordinary tools and survives saved history/checkpoint reopening without replay', async () => {
  const entry = { serverId: 'reopen-fixture', serverName: 'Fixture', serverDescription: 'Fixture remote action', name: 'remote_action', description: 'Fixture remote action' };
  const remote = mcpFunctionName(entry), events = [];
  const call = (name, args) => ({ function: { name, arguments: args } });
  let step = 0, remoteCalls = 0, reads = 0;
  const done = { content: '', thinking: '', done: true, promptTokens: 10, outputTokens: 10, contextTokens: 100, doneReason: 'stop', stage: 'answer', resetContent: false };
  globalThis.agentModuleIPC = async (command, args) => {
    if (command === 'skills_list') return { installed: [], custom: [], damaged: [] };
    if (command === 'mcp_index') return [entry];
    if (command === 'mcp_catalog') return { tools: [{ name: entry.name, description: entry.description, inputSchema: { type: 'object', properties: {}, additionalProperties: false } }] };
    if (command === 'count_local_tokens') return { tokens: 100, estimated: true };
    if (command === 'local_chat') {
      const calls = [call('find_mcp_tools', { query: 'Fixture remote action' }), call('request_tools', { names: [remote] }), call(remote, {}), call('read_text_file', { path: 'sample.txt' })];
      const update = step < calls.length ? { ...done, toolCalls: [calls[step++]] } : { ...done, content: 'Local file read; remote action outcome remains unknown.' };
      args.onEvent.onmessage(update); return update;
    }
    if (command === 'mcp_agent_policy') return { requiresApproval: false };
    if (command === 'mcp_agent_call') { remoteCalls++; throw Error('fixture MCP disconnected during action'); }
    if (command === 'agent_tool_policy') return { ...basePolicy, paths: ['sample.txt'] };
    if (command === 'execute_agent_tool') { assert.equal(args.name, 'read_text_file'); reads++; return { content: 'LOCAL_FILE_MARKER', verification: { status: 'verified' } }; }
    throw Error('Unexpected native command ' + command);
  };
  const catalog = { tools: [{ type: 'function', function: { name: 'read_text_file', description: 'Read a file.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } }], status: [] };
  const options = { requestId: 'reopen-check', model: 'fixture-local', profile: 'qwen3.5:9b', limit: 16000, budget: 1024, effort: 'Среднее', catalog, canceled: () => false, onUpdate() {}, onActivity: e => events.push({ ...e }), approve: async () => true };
  const guard = new ToolLoopGuard(), messages = [{ role: 'user', content: 'Use Fixture remote action, then read sample.txt.' }];
  const result = await runWithTools({ ...options, messages, guard });
  assert.equal(remoteCalls, 1); assert.equal(reads, 1);
  assert(events.some(e => e.toolName === remote && e.status === 'failed'));
  assert(events.some(e => e.toolName === 'read_text_file' && e.actionState === 'verified'));
  const saved = { checkpoint: { version: 1, guard: guard.snapshot(), enabledTools: [remote], savedAt: Date.now() }, history: [{ role: 'assistant', text: result.content, toolTrace: messages.slice(1) }] };
  const file = path.join(directory, 'reopened-task.json'); await writeFile(file, JSON.stringify(saved));
  const reopened = JSON.parse(await readFile(file, 'utf8')), trace = toInferenceMessages(reopened.history);
  assert(trace.some(m => m.role === 'tool' && m.tool_name === remote && m.content.includes('disconnected')));
  const restored = new ToolLoopGuard(); restoreRunCheckpoint(restored, reopened.checkpoint, trace);
  assert(restored.uncertainMcp.has(remote));
  step = 0;
  await runWithTools({ ...options, requestId: 'reopened-check', guard: restored, messages: [...trace, { role: 'user', content: 'Continue reading sample.txt. Do not repeat an unknown remote action.' }] });
  assert.equal(remoteCalls, 1, 'Reopening must never silently replay an uncertain external operation');
  assert.equal(reads, 2, 'Ordinary file tools remain available after restoring the restrictions');
});
