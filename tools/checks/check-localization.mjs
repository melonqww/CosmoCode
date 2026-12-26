import assert from 'node:assert/strict';
import ts from 'typescript';
import {readFile,readdir,mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
import path from 'node:path';

async function dictionary(file) {
  const source=await readFile(file,'utf8');
  const ast=ts.parseJsonText(file,source);
  const seen=new Set();
  function visit(node) {
    if(ts.isPropertyAssignment(node)&&ts.isStringLiteral(node.name)) {
      assert(!seen.has(node.name.text),`${file}: duplicate key ${node.name.text}`);
      seen.add(node.name.text);
    }
    ts.forEachChild(node,visit);
  }
  visit(ast);
  return JSON.parse(source);
}
const en=await dictionary('src/i18n/en.json'),ru=await dictionary('src/i18n/ru.json');
assert.deepEqual(Object.keys(en).sort(),Object.keys(ru).sort(),'English and Russian keys must match');
const slots=value=>[...value.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map(match=>match[1]).sort();
for(const [key,english] of Object.entries(en)) {
  for(const [language,value] of [['en',english],['ru',ru[key]]]) {
    assert.equal(typeof value,'string',`${language}: ${key}`);
    assert(value.trim(),`${language}: empty ${key}`);
    assert.deepEqual(slots(value),slots(key),`${language}: interpolation mismatch for ${key}`);
  }
  assert(!/[А-Яа-яЁё]/.test(english),`English text still contains Russian: ${key}`);
}
// These UI maps pass their values to t() dynamically rather than as literal calls.
const labelMaps=new Set([
  'src/components/models/ThinkingControls.tsx','src/components/models/ModelTuning.tsx',
  'src/lib/thinkingBadge.ts','src/lib/agent/catalog.ts',
  'src/lib/integrationActivity.ts','src/components/obsidian/ObsidianPreview.tsx','src/lib/voiceInput.ts',
]);
let files=0,calls=0;
const missing=new Set();
function literalKeys(node) {
  if(ts.isStringLiteral(node)||ts.isNoSubstitutionTemplateLiteral(node))return [node.text];
  if(ts.isConditionalExpression(node))return [...literalKeys(node.whenTrue),...literalKeys(node.whenFalse)];
  if(ts.isParenthesizedExpression(node))return literalKeys(node.expression);
  return [];
}
async function walk(directory) {
  for(const item of await readdir(directory,{withFileTypes:true})) {
    const file=path.posix.join(directory,item.name);
    if(item.isDirectory()) {if(file!=='src/i18n')await walk(file);continue;}
    if(!/\.tsx?$/.test(file))continue;
    files++;
    const source=await readFile(file,'utf8');
    const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,file.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
    const check=(_node,key)=>{if(!(key in en&&key in ru))missing.add(key);};
    function visit(node) {
      if(ts.isCallExpression(node)&&((ts.isIdentifier(node.expression)&&node.expression.text==='t')||(ts.isPropertyAccessExpression(node.expression)&&node.expression.name.text==='t'))&&node.arguments[0]) {
        calls++;
        for(const key of literalKeys(node.arguments[0]))check(node,key);
      }
      if(labelMaps.has(file)&&ts.isStringLiteral(node)&&/[А-Яа-яЁё]/.test(node.text))check(node,node.text);
      if(ts.isJsxText(node))assert(!/[А-Яа-яЁё]/.test(node.text),`${file}: untranslated JSX text`);
      if(ts.isJsxAttribute(node)&&node.initializer&&ts.isStringLiteral(node.initializer)&&/^(title|placeholder|aria-label|aria-description|data-tooltip|alt)$/.test(node.name.text))assert(!/[А-Яа-яЁё]/.test(node.initializer.text),`${file}: untranslated ${node.name.text}`);
      ts.forEachChild(node,visit);
    }
    visit(ast);
  }
}
await walk('src');
// Native audio/speech errors travel via IPC and dynamic error rendering.
const nativeAudioFiles=(await readdir('src-tauri/src/audio_inference')).filter(name=>name.endsWith('.rs')).map(name=>'src-tauri/src/audio_inference/'+name);
for(const file of [...nativeAudioFiles,'src-tauri/src/speech.rs','src/lib/audio/attachments.ts']){
 const source=await readFile(file,'utf8');
 for(const match of source.matchAll(/["']((?:audio|speech)_[a-z_]+)["']/g)){
  // IPC method names, not error labels, are intentionally excluded.
  if(/^(?:speech_status|speech_settings|audio_model_capabilities|audio_export_formats)$/.test(match[1])&&!(match[1] in en))continue;
  assert(match[1] in en&&match[1] in ru,'Missing native audio translation: '+match[1]);
 }
}

assert.equal(missing.size,0,'Missing translations:\n'+[...missing].join('\n'));
await mkdir('tests/.localization-runtime',{recursive:true});
await build({stdin:{contents:"export * from './src/i18n';export * from './src/lib/projectEmojis';",resolveDir:process.cwd()},outfile:'tests/.localization-runtime/i18n.mjs',bundle:true,platform:'node',format:'esm',packages:'external',plugins:[{
  name:'isolated-preferences',setup(builder) {
    builder.onResolve({filter:/workspaceStorage$/},()=>({path:'preferences',namespace:'fixture'}));
    builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const readPreference=(_key,fallback)=>fallback;export async function writePreference(key,value){globalThis.localizationSaved={key,value};}',loader:'js'}));
  },
}]});
const previousDocument=globalThis.document;
globalThis.document={documentElement:{lang:''}};
try {
  const {t,setLanguage,projectEmojis,emojiCategories,findProjectEmojis,normalizeRecentEmojis}=await import('../../tests/.localization-runtime/i18n.mjs');
  for(const item of projectEmojis)assert('Эмодзи: '+item.name in en,'Missing emoji translation: '+item.name);
  for(const item of emojiCategories)assert(item.label in en,'Missing category translation: '+item.label);
  assert(findProjectEmojis('rocket','popular').some(item=>item.emoji==='🚀'));
  assert(findProjectEmojis('ракета','faces').some(item=>item.emoji==='🚀'));
  assert.deepEqual(normalizeRecentEmojis(['🚀','🚀','not-an-emoji','❤️']),['🚀','❤️']);
  assert.equal(new Set(projectEmojis.map(item=>item.emoji)).size,projectEmojis.length);
  for(const [language,values] of [['en',en],['ru',ru]]) {
    await setLanguage(language);
    assert.equal(document.documentElement.lang,language);
    assert.deepEqual(globalThis.localizationSaved,{key:'cosmocode-language-v1',value:language});
    for(const [key,value] of Object.entries(values)) {
      const options=Object.fromEntries(slots(key).map(slot=>[slot,'example']));
      assert.equal(t(key,options),value.replace(/\{\{\s*([^{}]+?)\s*\}\}/g,()=> 'example'),`${language}: runtime translation ${key}`);
    }
  }
} finally {
  if(previousDocument===undefined)delete globalThis.document;else globalThis.document=previousDocument;
  delete globalThis.localizationSaved;
}
console.log(`PASS ${Object.keys(en).length} matching EN/RU keys, interpolation, duplicate/empty checks, ${calls} translation calls in ${files} files, dynamic label maps and Russian JSX literals`);
console.log('PASS actual i18next resources render both languages and interpolations; language switch updates the document and saves the preference');
