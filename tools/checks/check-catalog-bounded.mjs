import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {checkSources} from '../catalog-sources.mjs';
const root=await mkdtemp(path.resolve('output/catalog-check-'));
const originalFetch=globalThis.fetch;
let active=0,peak=0,count=0;
try{
 globalThis.fetch=async (_url,opts)=>{assert(opts.signal);active++;peak=Math.max(peak,active);count++;await new Promise(resolve=>setTimeout(resolve,15));active--;return new Response('',{status:503});};
 const result=await checkSources({root,force:true});
 assert.equal(result.skills.length,23);assert.equal(result.mcps.length,19);
 assert.equal(result.errors.length,42);assert.equal(count,42);assert(peak>1&&peak<=6,`unexpected concurrency ${peak}`);
 assert.equal(JSON.parse(await readFile(path.join(root,'catalog.json'),'utf8')).errors.length,42);
 globalThis.fetch=()=>{throw Error('cached operation used network')};
 const cached=await checkSources({root,cachedOnly:true});assert.equal(cached.errors.length,42);
 console.log(`PASS ${count} failing sources retained; concurrency ${peak}; cached check remains offline`);
}finally{globalThis.fetch=originalFetch;await rm(root,{recursive:true,force:true});}
