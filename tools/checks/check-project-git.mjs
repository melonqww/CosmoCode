import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {projectGit,githubUrl,observeAgentGit} from '../project-git.mjs';
// Local Git/packaged-adapter integration, not a network test. Prerequisites are explicit.
try { execFileSync('git',['--version'],{encoding:'utf8',windowsHide:true,stdio:'pipe'}); }
catch { if(process.env.CI)throw Error('Git is required for CI integration checks.');console.log('SKIP project-git: Git is not installed; URL validation remains covered by unit checks.'); process.exit(0); }
if(process.platform==='win32') {
 const {existsSync}=await import('node:fs');const gitExec=execFileSync('git',['--exec-path'],{encoding:'utf8',windowsHide:true}).trim();
 const shCandidates=[path.resolve(gitExec,'../../../bin/sh.exe'),path.resolve(gitExec,'../../../usr/bin/sh.exe'),path.resolve(gitExec,'../bin/sh.exe')];
 if(!shCandidates.some(p=>existsSync(p))) {if(process.env.CI)throw Error('Git for Windows sh.exe is required for CI integration checks.');console.log('SKIP project-git: Git for Windows sh.exe prerequisite is absent. No network/SSH connection is required.');process.exit(0);}
}
const base=await mkdtemp(path.join(tmpdir(),'cosmocode-git-check-')),root=path.join(base,'project'),remote=path.join(base,'remote.git'),clone=path.join(base,'other');await mkdir(root,{recursive:true});
const git=(args,cwd=root)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
const checks=[];async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
const call=(operation,args={})=>projectGit({root,operation,...args});
await check('GitHub URLs reject credentials, options, non-GitHub hosts and injected paths',()=>{
 assert.equal(githubUrl('https://github.com/owner/repo'),'https://github.com/owner/repo.git');assert.equal(githubUrl('git@github.com:owner/repo.git'),'git@github.com:owner/repo.git');
 for(const v of ['https://user:secret@github.com/a/b','https://evil.test/a/b','--upload-pack=evil','https://github.com/a/../x','https://github.com/a/b?token=x','https://github.com/a/b#x'])assert.throws(()=>githubUrl(v));
});
assert.equal((await call('status')).canInitialize,true);assert.equal((await call('init')).repository,true);git(['config','user.name','CosmoCode Fixture']);git(['config','user.email','fixture@example.invalid']);git(['config','commit.gpgSign','false']);git(['symbolic-ref','HEAD','refs/heads/main']);
await writeFile(path.join(root,'.gitignore'),'ignored.txt\n');await writeFile(path.join(root,'ignored.txt'),'private fixture');await writeFile(path.join(root,'note.txt'),'one');await writeFile(path.join(root,'remove.txt'),'remove me');
await check('Full commit includes untracked files, respects gitignore and records actual hash',async()=>{const p=await call('preview_commit');assert(!p.files.some(f=>f.path==='ignored.txt'));const result=await call('commit',{previewId:p.previewId,fingerprint:p.fingerprint,message:'Initial fixture'});assert.equal(result.hash,git(['rev-parse','HEAD']));assert(!git(['ls-files']).includes('ignored.txt'));assert.equal((await call('status')).actions[0].actor,'user');});
await check('Changed untracked contents invalidate commit preview, with no commit',async()=>{await writeFile(path.join(root,'new.txt'),'before');const p=await call('preview_commit'),head=git(['rev-parse','HEAD']);await writeFile(path.join(root,'new.txt'),'after');await assert.rejects(()=>call('commit',{previewId:p.previewId,fingerprint:p.fingerprint,message:'stale'}),/изменились/);assert.equal(git(['rev-parse','HEAD']),head);});
await check('Full commit preserves file contents and records tracked deletions',async()=>{const {unlink}=await import('node:fs/promises');await unlink(path.join(root,'remove.txt'));await writeFile(path.join(root,'note.txt'),'changed');git(['add','note.txt']);await writeFile(path.join(root,'note.txt'),'latest');const p=await call('preview_commit');await call('commit',{previewId:p.previewId,fingerprint:p.fingerprint,message:'All changes'});assert.equal(git(['show','HEAD:note.txt']),'latest');assert(!git(['ls-files']).includes('remove.txt'));assert.equal((await call('status')).files.length,0);});
await check('Project inside a parent repository is rejected',async()=>{const child=path.join(root,'nested');await mkdir(child);const state=await projectGit({root:child,operation:'status'});assert.equal(state.repository,false);assert.equal(state.canInitialize,false);await assert.rejects(()=>projectGit({root:child,operation:'init'}),/корневую/);await assert.rejects(()=>projectGit({root:child,operation:'preview_commit'}),/корневую/);});
git(['init','--bare',remote],base);const url='https://github.com/cosmocode-fixture/local.git';git(['config','url.'+pathToFileURL(remote).href+'.insteadOf',url]);git(['config','protocol.file.allow','always']);
await check('Push is bound to the reviewed URL, before any write to a remote',async()=>{const p=await call('preview_push',{url});await assert.rejects(()=>call('push',{previewId:p.previewId,url:'https://github.com/other/destination'}),/Адрес изменился/);assert.equal(git(['--git-dir',remote,'for-each-ref','--format=%(refname)']), '');});
await check('Push preview and verified push use a real isolated bare remote',async()=>{const p=await call('preview_push',{url});assert.equal(p.count,2);await call('push',{previewId:p.previewId,url:p.url});assert.equal(git(['--git-dir',remote,'rev-parse','refs/heads/main']),git(['rev-parse','HEAD']));assert.equal((await call('status')).actions[0].verified,true);});
git(['remote','add','origin',url]);git(['config','branch.main.remote','origin']);git(['config','branch.main.merge','refs/heads/main']);
await check('Agent attribution follows successful actual commit and push effects',async()=>{await writeFile(path.join(root,'note.txt'),'agent edit');git(['add','note.txt']);await observeAgentGit(root,'git commit','request-fixture',async()=>{git(['commit','-m','Agent fixture']);return {exitCode:0};});await observeAgentGit(root,'git push origin','request-fixture',async()=>{git(['push','origin']);return {exitCode:0};});const actions=(await call('status')).actions;assert(actions.some(a=>a.kind==='commit'&&a.actor==='agent'&&a.requestId==='request-fixture'));assert(actions.some(a=>a.kind==='push'&&a.actor==='agent'&&a.verified));const count=actions.length;await observeAgentGit(root,'git commit','failed',async()=>({exitCode:1}));assert.equal((await call('status')).actions.length,count);});
await check('Stale push preview cannot send a newly created commit',async()=>{const p=await call('preview_push',{url});await writeFile(path.join(root,'note.txt'),'new local');git(['add','.']);git(['commit','-m','New after preview']);await assert.rejects(()=>call('push',{previewId:p.previewId,url:p.url}),/изменились/);});
git(['clone','--branch','main',remote,clone],base);git(['config','user.name','Other fixture'],clone);git(['config','user.email','other@example.invalid'],clone);git(['config','commit.gpgSign','false'],clone);
await check('Remote changed after review is rejected and divergence cannot force push',async()=>{const p=await call('preview_push',{url});await writeFile(path.join(clone,'other.txt'),'other');git(['add','.'],clone);git(['commit','-m','Remote change'],clone);git(['push','origin','main'],clone);const remoteHead=git(['--git-dir',remote,'rev-parse','refs/heads/main']);await assert.rejects(()=>call('push',{previewId:p.previewId,url:p.url}),/Удалённая ветка изменилась/);await assert.rejects(()=>call('preview_push',{url}),/Истории разошлись/);assert.equal(git(['--git-dir',remote,'rev-parse','refs/heads/main']),remoteHead);});
await check('Packaged adapter preserves structured Git status above the model output limit',async()=>{
 const unicode=path.join(base,'Новый проект');await mkdir(unicode);
 const request=(operation)=>JSON.parse(execFileSync(path.resolve('src-tauri/resources/adapters/node.exe'),[path.resolve('src-tauri/resources/adapters/adapter.mjs')],{input:JSON.stringify({action:'project_git',root:unicode,operation}),encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024}));
 assert.equal(request('status').result.canInitialize,true);
 assert.equal(request('init').result.repository,true);
 await Promise.all(Array.from({length:325},(_,i)=>writeFile(path.join(unicode,'file-'+i+'.txt'),'fixture '+i)));
 await writeFile(path.join(unicode,'.git/cosmocode/actions.jsonl'),Array.from({length:100},(_,i)=>JSON.stringify({id:String(i),at:Date.now(),kind:'commit',actor:'user',hash:'a'.repeat(40),message:'Test '.repeat(200)})).join('\n')+'\n');
 const frame=request('status');assert.equal(frame.ok,true);assert.equal(frame.result.repository,true);assert.equal(frame.result.truncated,undefined);assert.equal(frame.result.fileCount,325);assert.equal(frame.result.files.length,200);assert(JSON.stringify(frame.result).length>48000);
 const review=request('preview_commit');assert.equal(review.result.fileCount,325);assert.equal(review.result.files.length,200);assert(review.result.previewId);
 assert.equal(request('init').result.repository,true);
});
await writeFile(path.join(base,'results.json'),JSON.stringify({passed:true,checks,scope:'Real Git repositories and local bare remote; GitHub HTTPS URLs redirected only by fixture-local Git config; no actual GitHub writes.'},null,2));console.log(checks.length+' Git checks passed');
