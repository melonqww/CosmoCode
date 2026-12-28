import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {checkSources} from '../catalog-sources.mjs';
import skills from '../skill-catalog.json' with {type:'json'};
import mcps from '../mcp-catalog.json' with {type:'json'};
const expected=skills.length+mcps.length;assert(skills.length>0&&mcps.length>0);
const root=await mkdtemp(path.resolve('output/catalog-check-'));
const originalFetch=globalThis.fetch;
let active=0,peak=0,count=0;
try{
 globalThis.fetch=async (_url,opts)=>{assert(opts.signal);active++;peak=Math.max(peak,active);count++;await new Promise(resolve=>setTimeout(resolve,15));active--;return new Response('',{status:503});};
 const result=await checkSources({root,force:true});
 assert.deepEqual(result.skills.map(r=>r.id),skills.map(r=>r.id));assert.deepEqual(result.mcps.map(r=>r.id),mcps.map(r=>r.id));
 assert.equal(result.errors.length,expected);assert.equal(count,expected);assert(peak>1&&peak<=6,`unexpected concurrency ${peak}`);
 assert.equal(JSON.parse(await readFile(path.join(root,'catalog.json'),'utf8')).errors.length,expected);
 globalThis.fetch=()=>{throw Error('cached operation used network')};
 const cached=await checkSources({root,cachedOnly:true});assert.equal(cached.errors.length,expected);
 console.log(`PASS ${count} failing sources retained; concurrency ${peak}; cached check remains offline`);
}finally{globalThis.fetch=originalFetch;await rm(root,{recursive:true,force:true});}
