import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import ts from 'typescript';
import {build} from 'esbuild';
import {pathToFileURL} from 'node:url';
const root=process.cwd(),lib=path.resolve('src/lib'),ui=path.resolve('src/components');
const sources=new Map();
async function files(directory){const result=[];for(const item of await fs.readdir(directory,{withFileTypes:true})){const file=path.join(directory,item.name);if(item.isDirectory())result.push(...await files(file));else if(/\.[cm]?[jt]sx?$/.test(item.name)&&!item.name.endsWith('.d.ts'))result.push(file);}return result;}
function parse(file,text){return ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,file.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);}
function hasRuntimeBindings(clause){if(!clause)return true;if(clause.isTypeOnly)return false;if(clause.name)return true;const bindings=clause.namedBindings??clause.exportClause;if(bindings&&ts.isNamedImports(bindings)||bindings&&ts.isNamedExports(bindings))return bindings.elements.some(e=>!e.isTypeOnly);return true;}
function imports(file,source){const result=[];function visit(node){if(ts.isImportDeclaration(node)&&ts.isStringLiteral(node.moduleSpecifier)&&hasRuntimeBindings(node.importClause))result.push({specifier:node.moduleSpecifier.text,node});if(ts.isExportDeclaration(node)&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier)&&!node.isTypeOnly&&hasRuntimeBindings({exportClause:node.exportClause}))result.push({specifier:node.moduleSpecifier.text,node});if(ts.isCallExpression(node)&&(node.expression.kind===ts.SyntaxKind.ImportKeyword||ts.isIdentifier(node.expression)&&node.expression.text==='require')&&node.arguments.length&&ts.isStringLiteral(node.arguments[0]))result.push({specifier:node.arguments[0].text,node});ts.forEachChild(node,visit);}visit(source);return result;}
function localImport(from,specifier){if(!specifier.startsWith('.'))return null;return path.resolve(path.dirname(from),specifier);}
const all=await files(lib);for(const file of all)sources.set(file,parse(file,await fs.readFile(file,'utf8')));
const issues=[];for(const [file,source]of sources){for(const edge of imports(file,source)){const target=localImport(file,edge.specifier);if(target&&(target===ui||target.startsWith(ui+path.sep))){const {line}=source.getLineAndCharacterOfPosition(edge.node.getStart());issues.push(path.relative(root,file)+':'+(line+1)+' -> '+edge.specifier);}}}
assert.deepEqual(issues,[],'Runtime libraries must not depend on component implementation; use shared contracts or type-only UI imports');
// Prove the guard distinguishes erased references from executable imports.
const examples=parse('guard.ts','import type {X} from "../components/X"; import {type Y} from "../components/Y"; export type {Z} from "../components/Z"; import {type A,B} from "../components/B"; import("../components/C");');
assert.deepEqual(imports('guard.ts',examples).map(x=>x.specifier),['../components/B','../components/C']);
console.log('PASS runtime library dependency graph excludes component implementation, including dynamic imports');
const pure=all.filter(file=>/[/\\]inference[/\\](?:budget|messages)\.ts$/.test(file)||/[/\\](?:agent|inference|subagents|contextMemory)[/\\](?:types|contracts|catalog|summary|instructions)\.ts$/.test(file)||/[/\\](?:apiPresets|modelPreferences)\.ts$/.test(file));
const io=/^(?:@tauri-apps\/|node:|fs$|child_process$|net$|https?$|electron$)/;
async function resolveLocal(from,specifier){const base=localImport(from,specifier);if(!base)return null;for(const file of [base,base+'.ts',base+'.tsx',base+'.mjs',base+'.js',path.join(base,'index.ts')]){try{if((await fs.stat(file)).isFile())return file;}catch{}}return null;}
for(const entry of pure){const visited=new Set();async function walk(file,chain){if(visited.has(file))return;visited.add(file);let source=sources.get(file);if(!source){source=parse(file,await fs.readFile(file,'utf8'));sources.set(file,source);}for(const edge of imports(file,source)){assert(!io.test(edge.specifier),'Pure metadata/contract layer reaches native IO: '+[...chain,path.relative(root,file),edge.specifier].join(' -> '));const next=await resolveLocal(file,edge.specifier);if(next)await walk(next,[...chain,path.relative(root,file)]);}}await walk(entry,[]);}
assert(pure.length>=8,'Expected shared contract/metadata layers must remain present');
console.log('PASS shared metadata, summaries, catalogs and contract layers have no transitive native IO dependency');
function exportedNames(source){const names=new Set();for(const statement of source.statements){if(ts.isExportDeclaration(statement)&&statement.exportClause&&ts.isNamedExports(statement.exportClause)){for(const entry of statement.exportClause.elements)names.add(entry.name.text);}else if(statement.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)){if(statement.name&&ts.isIdentifier(statement.name))names.add(statement.name.text);if(ts.isVariableStatement(statement))for(const declaration of statement.declarationList.declarations)if(ts.isIdentifier(declaration.name))names.add(declaration.name.text);}}return [...names].sort();}
for(const facade of ['src/lib/agentTools.ts','src/lib/localInference.ts','src/lib/subagentRuntime.ts','src/lib/contextMemory.ts']){const baseline=parse(facade,execFileSync('git',['show','HEAD:'+facade],{encoding:'utf8',windowsHide:true}));const expected=exportedNames(baseline),actual=exportedNames(sources.get(path.resolve(facade)));assert(expected.length);for(const name of expected)assert(actual.includes(name),facade+' removed public export '+name);}
console.log('PASS pre-refactor agent, inference, subagent and memory facade APIs remain exposed');
function nativeCommands(source){const body=source.match(/tauri::generate_handler!\s*\[([\s\S]*?)\]/)?.[1];assert(body,'Native command registry not found');return body.replace(/\/\/[^\n]*/g,'').split(',').map(s=>s.trim()).filter(Boolean).map(s=>s.split('::').at(-1));}
const nativeBaseline=nativeCommands(execFileSync('git',['show','HEAD:src-tauri/src/lib.rs'],{encoding:'utf8',windowsHide:true}));
const nativeCurrent=nativeCommands(await fs.readFile('src-tauri/src/lib.rs','utf8'));
assert.equal(new Set(nativeCurrent).size,nativeCurrent.length,'Native commands must not collide after moving modules');
for(const name of nativeBaseline)assert(nativeCurrent.includes(name),'Removed public native command: '+name);
console.log('PASS all existing native IPC command names survive module extraction without collisions');
const directory=path.resolve('Architecture/validation/module-boundaries');await fs.mkdir(directory,{recursive:true});
const output=path.join(directory,'pure-helpers.mjs');await build({stdin:{contents:'export * from "./src/lib/apiPresets"; export * from "./src/lib/modelPreferences";',resolveDir:root},outfile:output,bundle:true,platform:'node',format:'esm'});
const api=await import(pathToFileURL(output).href);
assert.equal(api.parseApiModelRef('local:model'),null);
assert.deepEqual(api.parseApiModelRef('api:custom-lab:org/model:tag'),{preset:'custom-lab',modelId:'org/model:tag'});
assert.deepEqual(api.parseApiModelRef('api:org/model:tag'),{modelId:'org/model:tag'});
assert.deepEqual(api.parseApiModelRef('api:openai:gpt-fixture'),{preset:'openai',modelId:'gpt-fixture'});
const config={enabled:true,preset:'openai',baseUrl:'https://api.openai.com/v1',hasCredential: true,model:'old-model',models:['old-model'],modelContexts:{'old-model':8192},providers:{'custom-lab':{baseUrl:'http://localhost:9999/v1',hasCredential: false,model:'allowed',models:['allowed','disabled'],disabledModels:['disabled'],modelOverrides:{allowed:{contextWindow:4096}}}}};
const enabled=api.getEnabledApiModels(config);assert(enabled.some(m=>m.apiId==='api:openai:old-model'));assert(enabled.some(m=>m.apiId==='api:custom-lab:allowed'));assert(!enabled.some(m=>m.modelId==='disabled'));assert.equal(new Set(enabled.map(m=>m.apiId)).size,enabled.length);assert(!JSON.stringify(enabled).includes('synthetic-openai-key'));assert.equal(api.getApiModelContextWindow(config,'api:old-model'),8192);assert.equal(api.getApiModelContextWindow(config,'api:google:old-model'),undefined);assert.equal(api.getApiModelContextWindow(config,'api:custom-lab:allowed'),4096);assert.equal(api.getEntry(config,'google').hasCredential,false);
assert.equal(api.formatResponseStylePrompt(), '');assert.equal(api.formatResponseStylePrompt({tone:'neutral',emoji:'default'}),'');for(const tone of ['friendly','concise','detailed']){const prompt=api.formatResponseStylePrompt({tone,emoji:'none'});assert(prompt.startsWith('REQUIRED RESPONSE STYLE'));assert(prompt.includes('STRICTLY FORBIDDEN'));assert(!/[А-Яа-яЁё]/.test(prompt));}
console.log('PASS pure helpers preserve legacy/custom provider refs, disabled model filtering, provider-isolated metadata and English style instructions');
