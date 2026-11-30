import assert from 'node:assert/strict';
import {readFile,writeFile,readdir,access} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import locks from '../mcp-locks.mjs';
const base='tests/.mcp-runtime',uv=base+'/runtimes/uv-0.13.1/uv.exe';const reports=[];
for(const [id,lock] of Object.entries(locks)){
 let packageDir=base+'/packages/'+id;
 try{await access(packageDir+'/venv');}catch{if(!lock.packageLock){const versions=await readdir(packageDir+'/versions');packageDir+='/versions/'+versions.find(v=>v.startsWith(lock.version+'-'));}}
 assert.ok(lock.artifacts.length);const names=new Set();
 for(const artifact of lock.artifacts){assert.ok(artifact.version);assert.ok(!names.has(artifact.name));names.add(artifact.name);assert.ok(artifact.integrity?.startsWith('sha512-')||/^[a-f0-9]{64}$/.test(artifact.sha256??''));}
 if(lock.packageLock){
  const installed=JSON.parse(await readFile(base+'/packages/'+id+'/package-lock.json','utf8'));
  assert.deepEqual(installed.packages,lock.packageLock.packages);
 }else{
  const python=packageDir+'/venv/Scripts/python.exe';
  const frozen=execFileSync(uv,['pip','freeze','--python',python],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/).sort();
  assert.deepEqual(frozen,lock.artifacts.map(a=>a.name+'=='+a.version).sort());
  execFileSync(uv,['pip','check','--python',python],{windowsHide:true,stdio:'pipe'});
  assert.equal(lock.requirements.trim().split('\n').length,lock.artifacts.length);
 }
 reports.push({id,version:lock.version,packages:lock.artifacts.length,completeHashes:true,installedGraphMatches:true,dependencyCheck:lock.packageLock?'package-lock graph matches exercised environment':'uv pip check passed'});console.log('PASS '+id+' '+lock.artifacts.length+' locked packages');
}
await writeFile('tests/mcp-lock-results.json',JSON.stringify(reports,null,2)+'\n');
