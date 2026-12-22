import assert from 'node:assert/strict';import {build} from 'esbuild';
await build({entryPoints:['src/components/settings/ApiProviderSettings.tsx'],outfile:'output/context-provider-test.mjs',bundle:true,platform:'node',format:'esm',loader:{'.css':'empty','.svg':'dataurl'}});
globalThis.document={documentElement:{lang:''}};const {getApiModelContextWindow}=await import('../../output/context-provider-test.mjs');
const cfg={preset:'google',baseUrl:'https://google.example',hasCredential: false,model:'',modelContexts:{'same':999999},providers:{google:{baseUrl:'https://google.example',hasCredential: false,model:'',modelContexts:{same:32000}},openai:{baseUrl:'https://openai.example',hasCredential: false,model:'',modelContexts:{same:64000}}}};
assert.equal(getApiModelContextWindow(cfg,'api:google:same'),32000);assert.equal(getApiModelContextWindow(cfg,'api:openai:same'),64000);delete cfg.providers.openai.modelContexts.same;assert.equal(getApiModelContextWindow(cfg,'api:openai:same'),undefined);delete cfg.providers.google.modelContexts.same;assert.equal(getApiModelContextWindow(cfg,'api:google:same'),undefined);
const legacy={...cfg,providers:{},model:'same',modelContexts:{same:128000}};assert.equal(getApiModelContextWindow(legacy,'api:google:same'),128000);
console.log('PASS provider-specific contexts never leak across providers; legacy context preserved');


