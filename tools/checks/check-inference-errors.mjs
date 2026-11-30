import {build} from 'esbuild';import assert from 'node:assert/strict';
await build({entryPoints:['src/lib/inferenceErrors.ts'],outfile:'output/inference-errors-test.mjs',bundle:true,platform:'node',format:'esm',plugins:[{name:'labels',setup(b){b.onResolve({filter:/(^|\/)i18n$/},()=>({path:'labels',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const t=s=>s',loader:'js'}));}}]});
const {readableInferenceError,LocalInferenceError}=await import('../../output/inference-errors-test.mjs');
const raw='llama-server chat error: map[code:500 message:The model produced output that does not match the expected peg-native format type:server_error]';
const mapped=readableInferenceError(raw,'deepseek-r1:8b',[{function:{name:'read_text_file'}}]);
assert.ok(mapped instanceof LocalInferenceError);assert.ok(!String(mapped).includes('map['));assert.ok(String(mapped).includes('Запрос остановлен'));
assert.deepEqual(JSON.parse(mapped.details),{model:'deepseek-r1:8b',tools:['read_text_file'],error:raw});
const canceled=new Error('Генерация остановлена');assert.equal(readableInferenceError(canceled,'model',[]),canceled);
console.log('PASS Friendly format errors preserve technical details; unrelated errors remain intact');
