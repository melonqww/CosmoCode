import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir,mkdtemp,rm,symlink} from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createPatch} from 'diff';
import {LanguageServers} from '../lsp-client.mjs';
import {ProcessSessions} from '../process-sessions.mjs';
import {digest} from '../multi-file-patch.mjs';
import {versionKey} from '../development-paths.mjs';
import {developmentTools} from '../development-tools.mjs';
import {validateToolInput,outcome} from '../tool-contracts.mjs';
const exec=promisify(execFile),base=path.resolve('tests/.development-runtime');await mkdir(base,{recursive:true});
const root=await mkdtemp(path.join(base,'fixture-')),outside=await mkdtemp(path.join(base,'outside-'));
const config={files:true,code:true,web:false,pages:false};
const input={roots:[root],config,mode:'auto',checkpointDir:path.join(base,'checkpoints'),requestId:path.basename(root),expectedVersions:{}};
const schemas=new Map(developmentTools.map(t=>[t.function.name,t.function.parameters]));
process.argv[2]='--library';const {runAdapter}=await import('../../src-tauri/resources/adapters/adapter.mjs');
const results=[];
async function check(name,run){try{await run();results.push({name,ok:true});console.log('PASS '+name);}catch(error){results.push({name,ok:false,error:error.stack});console.error('FAIL '+name+': '+error.stack);}}
const patch=(file,before,after)=>createPatch(file,before,after).replace(/^Index:.*\n=+\n/,'');
async function apply(text,extra={}){const result=await runAdapter({...input,action:'execute',name:'apply_patch',args:{patch:text,...extra},toolSchema:schemas.get('apply_patch')});if(result.isError){assert.equal(result.executed,false);throw Error(result.error);}return result;}
async function remember(file,content){await writeFile(path.join(root,file),content);input.expectedVersions[versionKey(path.join(root,file))]=digest(Buffer.from(content));}
// In-process tests exercise real servers/processes; native Job attachment and
// the Rust IPC path are tested separately by the debug native verification.
const attach=async()=>{},release=async(_id,child)=>{
 if(!child?.pid)return;
 if(process.platform==='win32')await exec('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true}).catch(()=>{});
 else try{process.kill(-child.pid,'SIGKILL');}catch{child.kill();}
};
const processes=new ProcessSessions(path.resolve('src-tauri/resources/adapters'),attach,release);
const lsp=new LanguageServers(path.resolve('src-tauri/resources/adapters'),attach,release);
const processCall=args=>processes.execute({...input,args});
try{
 await check('catalog and schemas expose all three tools',async()=>{
  const catalog=await runAdapter({...input,action:'catalog'});for(const name of schemas.keys())assert(catalog.tools.some(t=>t.function.name===name));
  assert(validateToolInput('process_session',{action:'start'},schemas.get('process_session')));
  assert(validateToolInput('process_session',{action:'poll',sessionId:'x',command:'bad'},schemas.get('process_session')));
  assert(validateToolInput('code_intelligence',{action:'definition',path:'a.ts'},schemas.get('code_intelligence')));
 });
 await check('multi-file patch validates all files, writes and checkpoint rollback',async()=>{
  await remember('a.txt','first\n');await remember('b.txt','second\n');
  const text=patch('a.txt','first\n','FIRST\n')+patch('b.txt','second\n','SECOND\n');
  const preview=await apply(text,{dryRun:true});assert.equal(preview.verification.kind,'preview');assert.equal(await readFile(path.join(root,'a.txt'),'utf8'),'first\n');
  const result=await apply(text);assert.equal(result.files.length,2);assert.equal(result.checkpointEffect.changedPaths,2);assert.equal(result.verification.status,'verified');
  assert.equal(await readFile(path.join(root,'b.txt'),'utf8'),'SECOND\n');
  const list=await runAdapter({...input,action:'changes_list'});assert.equal(list.files.length,2);
  await runAdapter({...input,action:'changes_restore',path:path.join(root,'a.txt')});assert.equal(await readFile(path.join(root,'a.txt'),'utf8'),'first\n');
 });
 await check('stale and unread second file prevent every write',async()=>{
  await remember('stale-a','alpha\n');await remember('stale-b','beta\n');await writeFile(path.join(root,'stale-b'),'external\n');
  const text=patch('stale-a','alpha\n','changed\n')+patch('stale-b','beta\n','changed\n');
  await assert.rejects(apply(text),/после чтения/);assert.equal(await readFile(path.join(root,'stale-a'),'utf8'),'alpha\n');
  delete input.expectedVersions[versionKey(path.join(root,'stale-b'))];await assert.rejects(apply(text),/не прочитан/);
 });
 await check('invalid hunk prevents all writes and preserves CRLF and Unicode',async()=>{
  await remember('crlf.txt','Привет\r\n');await remember('broken.txt','unchanged\n');
  await assert.rejects(apply(patch('crlf.txt','Привет\n','Мир\n')+patch('broken.txt','wrong\n','x\n')),/не совпадает/);
  assert.equal(await readFile(path.join(root,'crlf.txt'),'utf8'),'Привет\r\n');
  const result=await apply(patch('crlf.txt','Привет\n','Мир\n'));assert.equal(result.files.length,1);assert.equal(await readFile(path.join(root,'crlf.txt'),'utf8'),'Мир\r\n');
 });
 await check('create/delete permissions, traversal and symlinks',async()=>{
  const created=patch('nested/new.txt','','new\n').replace('--- nested/new.txt','--- /dev/null');await apply(created);
  assert.equal(await readFile(path.join(root,'nested/new.txt'),'utf8'),'new\n');
  const deletion=patch('nested/new.txt','new\n','').replace('+++ nested/new.txt','+++ /dev/null');
  const policy=await runAdapter({...input,action:'policy',name:'apply_patch',args:{patch:deletion},toolSchema:schemas.get('apply_patch')});assert(policy.requiresApproval);
  await assert.rejects(apply(deletion),/разрешение/);
  input.expectedVersions[versionKey(path.join(root,'nested/new.txt'))]=digest(Buffer.from('new\n'));
  const removed=await runAdapter({...input,action:'execute',name:'apply_patch',args:{patch:deletion},approved:true,approvedPaths:policy.paths,toolSchema:schemas.get('apply_patch')});assert.equal(removed.files[0].sha256,null);assert.equal(removed.verification.status,'verified');
  await runAdapter({...input,action:'changes_restore',path:path.join(root,'nested/new.txt')});
  await assert.rejects(apply(patch('../escape.txt','','bad\n').replace('--- ../escape.txt','--- /dev/null')),/вне/);
  await symlink(outside,path.join(root,'link'),'junction');
  await assert.rejects(apply(patch('link/bad.txt','','bad\n').replace('--- link/bad.txt','--- /dev/null')),/ссылки|junction/);
  if(process.platform==='win32')await assert.rejects(apply(patch('NUL','','bad\n').replace('--- NUL','--- /dev/null')),/Недопустимый/);
 });
 await check('background command returns early and streams logs with cursors',async()=>{
  const started=Date.now();const s=await processCall({action:'start',command:"[Console]::WriteLine('EARLY'); Start-Sleep -Seconds 2; [Console]::Error.WriteLine('LATE')"});assert(Date.now()-started<1500);assert.equal(s.status,'running');
  let cursor=0,events=[],result;for(let i=0;i<80;i++){result=await processCall({action:'poll',sessionId:s.sessionId,cursor});events.push(...result.events);cursor=result.nextCursor;if(result.status==='exited'&&!result.hasMore)break;await new Promise(r=>setTimeout(r,100));}
  assert.equal(result.exitCode,0);assert(events.some(e=>e.text.includes('EARLY')));assert(events.some(e=>e.stream==='stderr'&&e.text.includes('LATE')));
  const again=await processCall({action:'poll',sessionId:s.sessionId,cursor});assert.equal(again.events.length,0);assert.equal(outcome('process_session',result).status,'verified');
 });
 await check('stdin, timeout, project isolation and process tree stop',async()=>{
  const s=await processCall({action:'start',command:"$line = [Console]::ReadLine(); [Console]::WriteLine('GOT:' + $line); Start-Sleep -Seconds 30",timeoutSeconds:20});
  const policyInput=await processes.policyInput({...input,name:'process_session',args:{action:'write',sessionId:s.sessionId,data:'hello\n'}});
  const policy=await runAdapter({...policyInput,action:'policy'});assert.equal(policy.requiresApproval,true);
  await processCall({action:'write',sessionId:s.sessionId,data:'hello\n'});
  let output='';for(let i=0;i<25;i++){const p=await processCall({action:'poll',sessionId:s.sessionId});output=p.events.map(e=>e.text).join('');if(output.includes('GOT:hello'))break;await new Promise(r=>setTimeout(r,100));}assert(output.includes('GOT:hello'));
  await assert.rejects(processes.execute({...input,roots:[outside],args:{action:'stop',sessionId:s.sessionId}}),/не найдена/);
  const stopped=await processCall({action:'stop',sessionId:s.sessionId});assert.equal(stopped.status,'stopped');
  const timed=await processCall({action:'start',command:'Start-Sleep -Seconds 30',timeoutSeconds:1});await new Promise(r=>setTimeout(r,1800));assert.equal((await processCall({action:'poll',sessionId:timed.sessionId})).status,'timed_out');
 });
 await check('real TypeScript LSP definitions/references/hover and UTF-16 positions',async()=>{
  await writeFile(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{strict:true,target:'ES2022',module:'ESNext',moduleResolution:'Bundler'},include:['*.ts']}));
  await writeFile(path.join(root,'source.ts'),'export function twice(value: number): number { return value * 2; }\n');
  await writeFile(path.join(root,'use.ts'),'import { twice } from "../source";\nconst emoji = "😀"; const answer = twice(2);\n');
  const args={action:'definition',path:'use.ts',line:2,column:34};
  const line=(await readFile(path.join(root,'use.ts'),'utf8')).split('\n')[1];args.column=line.indexOf('twice')+1;
  const definition=await lsp.execute({...input,args});assert.equal(definition.available,true);assert(definition.items.some(item=>versionKey(item.path)===versionKey(path.join(root,'source.ts'))),JSON.stringify(definition));
  const references=await lsp.execute({...input,args:{...args,action:'references'}});assert(references.items.length>=2);
  const hover=await lsp.execute({...input,args:{...args,action:'hover'}});assert(hover.hover.includes('number'));
 });
 await check('LSP observes disk changes and diagnostics are real',async()=>{
  await writeFile(path.join(root,'source.ts'),'export function twice(value: number): number { return "wrong"; }\n');
  const diagnostic=await lsp.execute({...input,args:{action:'diagnostics',path:'source.ts'}});
  assert.equal(diagnostic.complete,true);assert(diagnostic.items.some(item=>item.code===2322));
  await writeFile(path.join(root,'source.ts'),'export function twice(value: number): number { return value * 2; }\n');
  const clean=await lsp.execute({...input,args:{action:'diagnostics',path:'source.ts'}});assert.equal(clean.complete,true);assert(!clean.items.some(item=>item.code===2322));
  const unknown=await lsp.execute({...input,args:{action:'symbols',path:'example.unknown'}});assert.equal(unknown.available,false);
  await assert.rejects(lsp.execute({...input,args:{action:'definition',path:path.join(outside,'secret.ts'),line:1,column:1}}),/вне/);
 });
}finally{
 await processes.close();await lsp.close();
 for(const folder of [root,outside]){assert.equal(path.dirname(folder),base);await rm(folder,{recursive:true,force:true});}
 await writeFile(path.join(base,'report.json'),JSON.stringify({scope:'Real bundled adapter + actual PowerShell and TypeScript LSP; native transport tested separately',passed:results.filter(r=>r.ok).length,total:results.length,results},null,2));
}
if(results.some(r=>!r.ok))process.exitCode=1;
