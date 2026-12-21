import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
const directory='tests/.usage-runtime';await mkdir(directory,{recursive:true});await build({entryPoints:['src/lib/tokenUsage.ts'],outfile:directory+'/usage.mjs',bundle:true,platform:'node',format:'esm'});const {mergeTokenUsage,summarizeTokens}=await import('../../'+directory+'/usage.mjs');
const records=[];const record=(id,purpose,input,output,extra={})=>({id,requestId:'task',taskId:'goal',model:'fixture',purpose,reasoning:purpose==='chat',contextLimit:32000,startedAt:1,status:'completed',inputTokens:input,outputTokens:output,...extra});
let result=mergeTokenUsage(records,record('reason','chat',null,null,{status:'running'}));result=mergeTokenUsage(result,record('reason','chat',100,20));result=mergeTokenUsage(result,record('reason','chat',100,20));result=mergeTokenUsage(result,record('reason','chat',null,null,{status:'running'}));assert.equal(result.length,1);assert.equal(result[0].inputTokens,100);console.log('PASS Duplicate and late start events cannot double-count or erase counters');
for(const r of [record('final','finalization',120,30),record('compact','compaction',80,10),record('tools','chat',150,40)])result=mergeTokenUsage(result,r);let total=summarizeTokens(result);assert.equal(total.input,450);assert.equal(total.output,100);assert.equal(total.maxInput,150);assert.equal(total.calls,4);console.log('PASS Tools, compaction and native finalization are included once');
result=mergeTokenUsage(result,record('partial','chat',null,null,{status:'incomplete'}));total=summarizeTokens(result);assert.equal(total.incomplete,1);assert.equal(total.inputKnown,4);assert.equal(summarizeTokens([result[result.length-1]]).inputKnown,0);assert.equal(summarizeTokens([record('zero','chat',0,0)]).inputKnown,1);console.log('PASS Missing counters stay distinct from actual zero usage');
result=mergeTokenUsage(result,record('resume','chat',70,9,{requestId:'task',taskId:'goal'}));result=mergeTokenUsage(result,record('followup','chat',20,3,{requestId:'next',taskId:'goal'}));result=mergeTokenUsage(result,record('new','chat',10,2,{requestId:'new',taskId:'new-goal'}));const task=summarizeTokens(result.filter(r=>r.taskId==='goal')),chat=summarizeTokens(result);assert.equal(task.input,540);assert.equal(chat.input,550);console.log('PASS Resume and follow-up task totals remain separate from whole-chat totals');
const metadata={id:'chat',tokenUsage:result,messages:[{id:'task',role:'assistant',text:'',unloaded:true}]};await writeFile(directory+'/metadata.json',JSON.stringify(metadata));assert.deepEqual(JSON.parse(await readFile(directory+'/metadata.json')),metadata);console.log('PASS Usage ledger survives message eviction and JSON persistence');
console.log('5 token usage checks passed');
const {averageTokenSpeed}=await import('../../'+directory+'/usage.mjs');
assert.equal(averageTokenSpeed([record('fast','chat',10,10,{generationMs:1000}),record('slow','chat',10,30,{generationMs:9000})]),4);
assert.equal(averageTokenSpeed([record('missing','chat',10,20)]),null);
assert.equal(averageTokenSpeed([record('zero','chat',10,0,{generationMs:500})]),0);
assert.equal(averageTokenSpeed([record('partial','chat',null,20,{status:'incomplete',generationMs:1000})]),null);
console.log('PASS Weighted generation speed, missing timings, real zero and incomplete requests');
const {lastGenerationRecords,summarizeCost,summarizeCompactionCost}=await import('../../'+directory+'/usage.mjs');
const generations=[record('old','chat',900,90,{requestId:'old',taskId:'same',startedAt:1}),record('new','chat',20,3,{requestId:'new',taskId:'same',startedAt:2}),record('new-tool','chat',30,4,{requestId:'new',taskId:'same',startedAt:3}),record('new-compact','compaction',40,5,{requestId:'new:compact:1',taskId:'same',startedAt:4,source:'api',model:'gemini-2.5-flash',estimatedCostUSD:0.0012})];
assert.equal(summarizeTokens(lastGenerationRecords(generations)).input,90);
assert.equal(summarizeTokens(lastGenerationRecords(generations,'old')).input,900);
assert.deepEqual(lastGenerationRecords(generations,'not-started'),[]);
console.log('PASS Latest generation groups physical calls and :compact: sub-requests by base request');

// Cloud compaction cost appears ONLY for API compaction records with known pricing.
assert.equal(summarizeCompactionCost([record('local-c','compaction',100,20,{source:'local',model:'qwen3.5:4b',estimatedCostUSD:0.01})]),null);
assert.equal(summarizeCompactionCost([record('api-unpriced','compaction',100,20,{source:'api',model:'custom-model',estimatedCostUSD:null})]),null);
assert.equal(summarizeCompactionCost([record('api-chat','chat',100,20,{source:'api',model:'gemini-2.5-flash',estimatedCostUSD:0.05})]),null);
const pricedCompaction=summarizeCompactionCost([
  record('api-chat','chat',100,20,{source:'api',model:'gemini-2.5-flash',estimatedCostUSD:0.05}),
  record('api-c1','compaction',400,50,{requestId:'m1:compact:1',source:'api',model:'gemini-2.5-flash',estimatedCostUSD:0.0015}),
  record('api-c2','compaction',300,40,{requestId:'m2:compact:1',source:'api',model:'gemini-2.5-flash',estimatedCostUSD:0.0025}),
  record('api-c3','compaction',200,30,{requestId:'m3:compact:1',source:'api',model:'unpriced-api',estimatedCostUSD:null}),
]);
assert.ok(pricedCompaction);
assert.ok(Math.abs(pricedCompaction.value-0.004)<1e-9);
assert.equal(pricedCompaction.incomplete,true);
assert.equal(pricedCompaction.calls,3);
assert.ok(Math.abs(summarizeCost([
  record('api-chat','chat',100,20,{source:'api',model:'gemini-2.5-flash',estimatedCostUSD:0.05}),
  record('api-c1','compaction',400,50,{requestId:'m1:compact:1',source:'api',model:'gemini-2.5-flash',estimatedCostUSD:0.0015}),
]).value-0.0515)<1e-9);
console.log('PASS API compaction cost is reported only when API compaction has known pricing');

const {summarizeCostBreakdown,formatCost}=await import('../../'+directory+'/usage.mjs');
const mixedCosts=[
  record('c-confirmed','chat',100,20,{source:'api',model:'openrouter/gpt',confirmedCostUSD:0.012,estimatedCostUSD:0.015}),
  record('c-estimated','chat',200,40,{source:'api',model:'openrouter/gpt',estimatedCostUSD:0.008}),
  record('c-local','chat',50,10,{source:'local',model:'qwen3.5:4b'}),
];
const mixedSum=summarizeCost(mixedCosts);
assert.ok(Math.abs(mixedSum.value-0.02)<1e-9,'confirmed cost must take precedence over estimated cost without double counting');
assert.equal(mixedSum.allConfirmed,false);
const bd=summarizeCostBreakdown(mixedCosts);
assert.ok(Math.abs(bd.confirmed-0.012)<1e-9);
assert.ok(Math.abs(bd.estimated-0.008)<1e-9);
assert.equal(bd.confirmedCalls,1);
assert.equal(bd.estimatedCalls,1);
const allConfirmedSum=summarizeCost([mixedCosts[0]]);
assert.equal(allConfirmedSum.allConfirmed,true);
assert.equal(formatCost(allConfirmedSum,'en-US').startsWith('$'),true);
assert.equal(formatCost(mixedSum,'en-US').startsWith('≈ $'),true);
console.log('PASS Provider-confirmed billing stays separate from catalog estimates without double counting');
