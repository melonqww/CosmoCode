import { writeFile } from 'node:fs/promises';
const model = process.argv[2] || 'hf.co/turintech/Qwen3.5-0.8B-Artemis-GGUF:Q5_K_M';
const tags = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(10000) }).then(response => response.json());
if (!tags.models?.some(item => item.name === model)) throw Error('Requested model is not installed; no download was started');
const report = { model, checks: [] };
for (const [name, messages] of [
  ['late-system', [{ role: 'system', content: 'Ты полезный помощник.' }, { role: 'user', content: 'Привет' }, { role: 'system', content: 'Ответь кратко.' }]],
  ['system-at-start', [{ role: 'system', content: 'Ты полезный помощник.\n\nОтветь кратко.' }, { role: 'user', content: 'Привет' }]],
]) {
  const response = await fetch('http://127.0.0.1:11434/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(60000),
    body: JSON.stringify({ model, messages, stream: false, think: false, keep_alive: '60s', options: { num_ctx: 4096, num_predict: name === 'late-system' ? 128 : 512 } }),
  });
  const result = await response.json();
  report.checks.push({ name, status: response.status, error: result.error, done: result.done,
    outputCharacters: result.message?.content?.length ?? 0, thinkingCharacters: result.message?.thinking?.length ?? 0 });
}
await writeFile('output/hf-chat-template-check.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report));
if (report.checks[1].status !== 200 || !report.checks[1].done || !report.checks[1].outputCharacters) process.exitCode = 1;
