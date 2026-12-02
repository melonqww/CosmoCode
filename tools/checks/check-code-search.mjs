import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {searchProjectCode,readCodeSection} from '../code-search.mjs';
const parent=path.resolve('tests');const root=await mkdtemp(path.join(parent,'code-search-'));const binary=path.resolve('src-tauri/resources/adapters/rg.exe');
let count=0;async function check(name,fn){await fn();count++;console.log('PASS '+name);}
try{
 await mkdir(path.join(root,'src'));await mkdir(path.join(root,'node_modules'));
 await writeFile(path.join(root,'src/alpha.ts'),'// before\nexport function recoverTask() {\n  return 1;\n}\n');
 await writeFile(path.join(root,'src/beta.ts'),'import {recoverTask} from "../alpha";\nconst value = recoverTask();\nconst recoverTaskExtra = 1;\n');
 await writeFile(path.join(root,'src/other.py'),'def recoverTask():\n    return 2\n');
 await writeFile(path.join(root,'node_modules/generated.ts'),'function recoverTask() {}');
 await check('Definitions return declaration candidates and exclude call sites/generated folders',async()=>{const result=await searchProjectCode(binary,root,{query:'recoverTask',mode:'definitions'});assert.equal(result.count,2);assert(result.matches.every(match=>!match.path.includes('node_modules')&&!match.path.includes('beta.ts')));assert(result.matches.some(match=>match.before.some(line=>line.text.includes('before'))));assert(result.matches.some(match=>match.after.some(line=>line.text.includes('return 1'))));});
 await check('References are literal whole-symbol matches with file/glob scopes',async()=>{const result=await searchProjectCode(binary,root,{query:'recoverTask',mode:'references',glob:'*.ts',context:0});assert.equal(result.count,3);assert(!JSON.stringify(result).includes('recoverTaskExtra'));assert(result.matches.every(match=>!match.before.length&&!match.after.length));});
 await check('Global result limits are explicit and file search deduplicates matches',async()=>{const limited=await searchProjectCode(binary,root,{query:'recoverTask',limit:1});assert.equal(limited.count,1);assert(limited.truncated);const files=await searchProjectCode(binary,root,{query:'recoverTask',mode:'files',glob:'*.ts'});assert.equal(files.count,2);});
 await check('No match, literal punctuation and invalid bounds are handled honestly',async()=>{assert.equal((await searchProjectCode(binary,root,{query:'missing symbol'})).count,0);assert.equal((await searchProjectCode(binary,root,{query:'recoverTask()'})).count,3);await assert.rejects(()=>searchProjectCode(binary,root,{query:'x',limit:100000}));await assert.rejects(()=>searchProjectCode(binary,root,{query:'x',mode:'shell'}));});
 await check('Line ranges read actual middle lines without loading unrelated text',async()=>{const section=await readCodeSection(path.join(root,'src/alpha.ts'),{startLine:3,lineCount:1});assert.equal(section.text,'  return 1;');assert.equal(section.startLine,3);assert.equal(section.endLine,3);assert(section.partial);const beyond=await readCodeSection(path.join(root,'src/alpha.ts'),{startLine:999,lineCount:10});assert.equal(beyond.text,'');assert.equal(beyond.endLine,null);await assert.rejects(()=>readCodeSection(path.join(root,'src/alpha.ts'),{startLine:2,head:10}));});
 await check('Bundled adapter advertises and executes ranges within the normal project policy',async()=>{
  process.argv[2]='--library';const {runAdapter}=await import('../../src-tauri/resources/adapters/adapter.mjs');
  const input={config:{files:true,code:true},roots:[root],projectRoots:[root],mode:'auto'};
  const catalog=await runAdapter({...input,action:'catalog'});assert(catalog.tools.find(tool=>tool.function.name==='read_text_file').function.parameters.properties.startLine);assert(catalog.tools.find(tool=>tool.function.name==='code_search').function.parameters.properties.mode);
  const section=await runAdapter({...input,action:'execute',name:'read_text_file',args:{path:'src/alpha.ts',startLine:3,lineCount:1}});assert.equal(section.text,'  return 1;');
  const large=Array.from({length:5400},(_,i)=>`строка ${i+1}`);large[2700]='MIDDLE';large[5399]='END';await writeFile(path.join(root,'large.txt'),large.join('\r\n'));
  const first=await runAdapter({...input,action:'execute',name:'read_text_file',args:{path:'large.txt'}});
  assert.equal(first.startLine,1);assert.equal(first.endLine,200);assert.equal(first.partial,true);assert.equal(first.truncated,true);assert.equal(first.nextStartLine,201);assert(!first.text.includes('MIDDLE'));
  const middle=await runAdapter({...input,action:'execute',name:'read_text_file',args:{path:'large.txt',startLine:2701,lineCount:1}});assert.equal(middle.text,'MIDDLE');assert.equal(middle.nextStartLine,2702);
  const end=await runAdapter({...input,action:'execute',name:'read_text_file',args:{path:'large.txt',startLine:5400,lineCount:1}});assert.equal(end.text,'END');assert.equal(end.truncated,false);assert.equal(end.nextStartLine,null);assert.equal(end.partial,true);
  const small=await runAdapter({...input,action:'execute',name:'read_text_file',args:{path:'src/alpha.ts'}});assert.equal(small.partial,false);assert.equal(small.nextStartLine,null);
  await writeFile(path.join(root,'long-line.txt'),'x'.repeat(25000));const long=await readCodeSection(path.join(root,'long-line.txt'),{lineCount:1});assert(long.truncated);assert.equal(long.nextStartLine,null);assert(long.note.includes('will not progress'));
  await assert.rejects(()=>runAdapter({...input,action:'execute',name:'read_text_file',args:{path:path.resolve('README.md'),startLine:1,lineCount:1}}));
 });
 console.log(`${count} real ripgrep checks passed`);
}finally{if(!root.startsWith(parent+path.sep))throw Error('Unsafe fixture cleanup path');await rm(root,{recursive:true,force:true});}
