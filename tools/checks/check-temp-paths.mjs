import assert from 'node:assert/strict';
import {mkdtemp,mkdir,symlink,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {regressionOutput} from './regression-output.mjs';
const token='ghp_'+'X'.repeat(36),key='sk-proj-'+'Y'.repeat(40);
const redacted=regressionOutput('HTTP 401 useful error\nAuthorization: Bearer opaque-secret\n{"apiKey":"fixture-secret"} {"Authorization":"Bearer fixture-json-secret"} '+token+' '+key+' https://name:secret@example.invalid/v1');
for(const secret of [token,key,'opaque-secret','fixture-secret','fixture-json-secret','name:secret'])assert(!redacted.includes(secret));assert(redacted.includes('HTTP 401 useful error'));
console.log('PASS regression diagnostic redaction preserves error/status and removes synthetic credential forms');
const parent=await realpath(tmpdir()),base=await mkdtemp(path.join(parent,'cosmocode-temp-path-'));
assert.equal(path.dirname(base),parent);assert(path.basename(base).startsWith('cosmocode-temp-path-'));
const actual=path.join(base,'actual'),alias=path.join(base,'temp-alias');await mkdir(actual);await symlink(actual,alias,process.platform==='win32'?'junction':'dir');
const fixture=String.raw`
 import assert from 'node:assert/strict';
 import {mkdtemp,mkdir,writeFile,readFile,rm,rename,symlink,realpath,unlink} from 'node:fs/promises';
 import {tmpdir} from 'node:os';import path from 'node:path';import {pathToFileURL} from 'node:url';
 const {checkpointBefore,checkpointAfter,checkpointAction}=await import(pathToFileURL(path.resolve('tools/checkpoints.mjs')).href);
 const {readAttachment}=await import(pathToFileURL(path.resolve('tools/document-reader.mjs')).href);
 const work=await mkdtemp(path.join(tmpdir(),'owned-')),project=path.join(work,'project');await mkdir(project);
 const first=path.join(project,'one.txt');await writeFile(first,'before');
 const input={roots:[project],checkpointDir:path.join(work,'snapshots'),requestId:'edit',name:'write_file',args:{path:first}};
 const pending=await checkpointBefore(input);await writeFile(first,'after');await checkpointAfter(input,pending);
 assert((await checkpointAction({...input,action:'changes_diff',path:first})).lines.some(x=>x.kind==='added'));
 await checkpointAction({...input,action:'changes_restore',path:first});assert.equal(await readFile(first,'utf8'),'before');
 const deletion={...input,requestId:'delete',name:'delete_path'};const beforeDelete=await checkpointBefore(deletion);await rm(first);await checkpointAfter(deletion,beforeDelete);await checkpointAction({...deletion,action:'changes_restore',path:first});assert.equal(await readFile(first,'utf8'),'before');
 const outside=path.join(work,'outside');await mkdir(outside);const protectedFile=path.join(outside,'outside.txt');await writeFile(protectedFile,'untouched');
 await assert.rejects(()=>checkpointBefore({...input,requestId:'outside',args:{path:protectedFile}}),/вне проекта/);
 await assert.rejects(()=>checkpointBefore({...input,requestId:'root',name:'delete_path',args:{path:project}}),/корня проекта/);
 const link=path.join(project,'escape');await symlink(outside,link,process.platform==='win32'?'junction':'dir');await assert.rejects(()=>checkpointBefore({...input,requestId:'junction',args:{path:path.join(link,'outside.txt')}}));assert.equal(await readFile(protectedFile,'utf8'),'untouched');
 const inner=path.join(project,'inner');await mkdir(inner);await writeFile(path.join(inner,'data.txt'),'safe');const innerLink=path.join(project,'inner-link');await symlink(inner,innerLink,process.platform==='win32'?'junction':'dir');await assert.rejects(()=>checkpointBefore({...input,requestId:'inner-link',args:{path:path.join(innerLink,'data.txt')}}),/junction/);
 const sub=path.join(project,'sub'),kept=path.join(project,'kept-sub');await mkdir(sub);const target=path.join(sub,'target.txt');await writeFile(target,'original');
 const restoreInput={...input,requestId:'restore-link',args:{path:target}};const saved=await checkpointBefore(restoreInput);await writeFile(target,'edited');await checkpointAfter(restoreInput,saved);await rename(sub,kept);await writeFile(path.join(outside,'target.txt'),'outside-original');await symlink(outside,sub,process.platform==='win32'?'junction':'dir');
 try{await assert.rejects(()=>checkpointAction({...restoreInput,action:'changes_restore',path:target}));assert.equal(await readFile(path.join(outside,'target.txt'),'utf8'),'outside-original');}finally{await rm(sub,{recursive:true});await rename(kept,sub);}
 if(process.platform==='win32'){
  const canonicalProject=await realpath(project),mixed=path.join(canonicalProject,'MiXeD.txt'),spelling=mixed.toLowerCase();await writeFile(mixed,'original-case');const caseInput={...input,requestId:'case-key',args:{path:spelling}};const beforeCase=await checkpointBefore(caseInput);await writeFile(mixed,'changed-case');await checkpointAfter(caseInput,beforeCase);assert.equal((await checkpointAction({...caseInput,action:'changes_list'})).files[0].path,spelling);await checkpointAction({...caseInput,action:'changes_restore',path:spelling});assert.equal(await readFile(mixed,'utf8'),'original-case');
 }
 const staging=path.join(tmpdir(),'CosmoCode-document-imports');await mkdir(staging,{recursive:true});const id=process.pid+'-'+Date.now(),file=path.join(staging,id+'.csv');await writeFile(file,'Name,Value\nfixture,17\n');
 const attached=await readAttachment({id,format:'csv',documentDir:path.join(work,'artifacts')});assert.equal(attached.format,'csv');assert(attached.xlsxSource);assert.equal(attached.xlsxSource.sheets[0].cells.find(c=>c.cell==='B2')?.value,'17');await unlink(file);
 // The TEMP parent alias is trusted, but the app-owned staging child may not redirect.
 const retained=staging+'-retained-'+process.pid;await rename(staging,retained);await writeFile(path.join(outside,id+'.csv'),'Name,Value\nwrong,99\n');await symlink(outside,staging,process.platform==='win32'?'junction':'dir');
 try{await assert.rejects(()=>readAttachment({id,format:'csv'}),/перенаправлен/);}finally{await rm(staging,{recursive:true});await rename(retained,staging);}
 console.log('PASS checkpoint alias diff/restore/deletion and attachment import; outside/root deletion/child-junction/staging-redirection guards remain enforced');
`;
try{
 for(const [variant,temp] of [['canonical',actual],['alias',alias]]){
  const output=execFileSync(process.execPath,['--input-type=module','-e',fixture],{cwd:process.cwd(),env:{...process.env,TEMP:temp,TMP:temp,TMPDIR:temp},encoding:'utf8',windowsHide:true,timeout:30000});
  assert(output.includes('PASS checkpoint'));console.log('PASS '+variant+' TEMP: canonical project/file behavior and negative confinement controls');
 }
}finally{
 assert.equal(path.dirname(base),parent);assert(path.basename(base).startsWith('cosmocode-temp-path-'));await rm(base,{recursive:true,force:true});
}
