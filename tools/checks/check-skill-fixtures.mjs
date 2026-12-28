import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {fetchPinnedSkillFixture} from '../skill-fixture-download.mjs';
const good=Buffer.from('Pinned offline fixture');
const file={bytes:good.length,sha256:createHash('sha256').update(good).digest('hex')};
const label='systematic-debugging/CREATION-LOG.md',url='https://example.invalid/pinned';
const run=sequence=>{
 const calls=[],waits=[],retries=[];
 const promise=fetchPinnedSkillFixture(url,file,label,{
  fetchImpl:async(request,options)=>{assert.equal(request,url);assert(options.signal instanceof AbortSignal);calls.push(request);const value=sequence.shift();assert(value!==undefined,'Unexpected extra fetch');if(value instanceof Error)throw value;return value;},
  wait:async ms=>waits.push(ms),onRetry:(error,attempt)=>retries.push([error.message,attempt])
 });
 return {promise,calls,waits,retries};
};
let x=run([new Response('temporary',{status:503}),new Response(good)]);
assert.deepEqual(await x.promise,good);assert.equal(x.calls.length,2);assert.deepEqual(x.waits,[1000]);assert.match(x.retries[0][0],/503: systematic-debugging/);
console.log('PASS CI fixture 503 retries successfully with exact bytes and digest');
x=run([new TypeError('fetch failed'),new DOMException('timeout','TimeoutError'),new Response('busy',{status:429,headers:{'Retry-After':'120'}}),new Response(good)]);
assert.deepEqual(await x.promise,good);assert.deepEqual(x.waits,[1000,2000,10000]);assert.equal(x.calls.length,4);
console.log('PASS bounded network, timeout and rate-limit retries');
x=run([new Response('not found',{status:404})]);await assert.rejects(x.promise,/404/);assert.equal(x.calls.length,1);assert.deepEqual(x.waits,[]);
x=run(Array.from({length:4},()=>new Response('unavailable',{status:503})));await assert.rejects(x.promise,/503/);assert.equal(x.calls.length,4);assert.deepEqual(x.waits,[1000,2000,4000]);
console.log('PASS permanent HTTP failures and exhausted transient retries still fail');
x=run([new Response(Buffer.alloc(good.length)),new Response(good)]);await assert.rejects(x.promise,/Fixture integrity mismatch/);assert.equal(x.calls.length,1);assert.deepEqual(x.waits,[]);
console.log('PASS corrupted fixture fails closed without retrying or accepting altered content');
