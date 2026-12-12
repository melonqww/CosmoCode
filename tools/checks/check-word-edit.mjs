import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, Header, Footer, ExternalHyperlink, SimpleField, ImageRun } from 'docx';
import { executeDocument, documentTools } from '../documents.mjs';
import { validateToolInput } from '../tool-contracts.mjs';
import { readWordDocument } from '../word-edit.mjs';
const root=path.resolve('Architecture/validation/word-edit-regression'), project=path.join(root,'project'), storage=path.join(root,'artifacts');
await mkdir(project,{recursive:true}); await mkdir(storage,{recursive:true});
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const source=await Packer.toBuffer(new Document({styles:{default:{document:{run:{font:'Georgia',size:24}}}},sections:[{headers:{default:new Header({children:[new Paragraph('UNCHANGED_HEADER')]})},footers:{default:new Footer({children:[new Paragraph('UNCHANGED_FOOTER')]})},children:[new Paragraph({heading:'Heading1',text:'Native source'}),new Paragraph({children:[new TextRun({text:'Delivery ',bold:true}),new TextRun({text:'18 December',bold:true}),new TextRun({text:' 2026',bold:true})]}),new Paragraph({children:[new TextRun('Keep '),new TextRun({text:'mixed bold',bold:true}),new TextRun(' intact.')]}),new Table({rows:[new TableRow({children:[new TableCell({children:[new Paragraph('ITEM_01')]}),new TableCell({children:[new Paragraph('4200 KZT')]})]})]}),new Paragraph('Duplicate text'),new Paragraph('Duplicate text'),new Paragraph({children:[new ImageRun({type:'png',data:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNUTX7NwMAAAAaHAXVGQY2IAAAAAElFTkSuQmCC','base64'),transformation:{width:120,height:60},altText:{name:'Preserved diagram',description:'Unchanged original image'}})]}),new Paragraph({children:[new ExternalHyperlink({link:'https://example.invalid',children:[new TextRun('Linked text')]})]}),new Paragraph({children:[new SimpleField('PAGE','1')]}),new Paragraph('Entities & < > " retained'),new Paragraph('A'.repeat(3500)+'TAIL_MARKER')]}]}));
const file=path.join(project,'source.docx');await writeFile(file,source);
const input={name:'edit_document',documentDir:storage,roots:[project],config:{docx:true,files:true}};
const originalZip=await JSZip.loadAsync(source), originalXml=await originalZip.file('word/document.xml').async('string');
const schemas=documentTools(input.config),schema=schemas.find(t=>t.function.name==='edit_document').function.parameters;
const checks=[];async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
async function edit(edits,extra={}){const result=await executeDocument({...input,args:{path:'source.docx',sourceHash:hash(source),edits,...extra}});const bytes=await readFile(path.join(storage,result.artifact.id,'document.docx'));return {result,bytes,zip:await JSZip.loadAsync(bytes)};}
await check('Exact replacement crosses equal-style runs, preserves every other ZIP part and the source bytes',async()=>{
 const changed=await edit([{find:'Delivery 18 December 2026',replace:'Delivery 22 December 2026'},{find:'4200 KZT',replace:'4800 KZT'}]);
 const xml=await changed.zip.file('word/document.xml').async('string');assert(xml.includes('Delivery 22 December 2026'));assert(!xml.includes('18 December'));assert(xml.includes('4800 KZT'));assert(xml.includes('Georgia')===originalXml.includes('Georgia'));
 assert.equal((xml.match(/<w:b\/>/g)??[]).length,(originalXml.match(/<w:b\/>/g)??[]).length);
 assert.deepEqual(Object.keys(changed.zip.files).sort(),Object.keys(originalZip.files).sort()); assert(Object.keys(changed.zip.files).some(name=>name.startsWith('word/media/')&&name.endsWith('.png')));
 for(const name of Object.keys(originalZip.files).filter(name=>!originalZip.files[name].dir&&name!=='word/document.xml'))assert((await changed.zip.file(name).async('nodebuffer')).equals(await originalZip.file(name).async('nodebuffer')),name);
 assert((await readFile(file)).equals(source));assert.equal(changed.result.changes.length,2);assert.equal(changed.result.sourceHash,hash(source));assert.equal(changed.result.resultHash,hash(changed.bytes));
 const oldParagraphs=originalXml.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g),newParagraphs=xml.match(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g);assert.equal(oldParagraphs.length,newParagraphs.length);for(let i=0;i<oldParagraphs.length;i++)if(!oldParagraphs[i].includes('Delivery ')&&!oldParagraphs[i].includes('4200 KZT'))assert.equal(newParagraphs[i],oldParagraphs[i]);
});
await check('Reading is bounded, searches the whole body and continues long paragraphs',async()=>{
 const found=await readWordDocument({...input,args:{path:'source.docx',query:'TAIL_MARKER'}});assert.equal(found.matches,1);assert.equal(found.sourceHash,hash(source));assert(found.paragraphs[0].text.includes('TAIL_MARKER'));assert(found.paragraphs[0].offset>0);
 const first=await readWordDocument({...input,args:{path:'source.docx',paragraph:found.paragraphs[0].paragraph}});assert.equal(first.paragraphs[0].text.length,1600);assert.equal(first.paragraphs[0].nextOffset,1600);
 const next=await readWordDocument({...input,args:{path:'source.docx',paragraph:found.paragraphs[0].paragraph,offset:3200}});assert(next.paragraphs[0].text.includes('TAIL_MARKER'));assert(first.paragraphs.reduce((n,p)=>n+p.text.length,0)<=1600);
});
await check('Duplicate matches require a paragraph selector and never silently replace all',async()=>{
 await assert.rejects(()=>edit([{find:'Duplicate text',replace:'Changed'}]),/found 2/);
 const found=await readWordDocument({...input,args:{path:'source.docx',query:'Duplicate text'}});const changed=await edit([{find:'Duplicate text',replace:'Selected only',paragraph:found.paragraphs[1].paragraph}]);const xml=await changed.zip.file('word/document.xml').async('string');assert.equal((xml.match(/Duplicate text/g)??[]).length,1);assert(xml.includes('Selected only'));
});
await check('Different styles, hyperlinks, stale hashes and batch failures are rejected before artifact creation',async()=>{
 const before=(await readdir(storage)).length;
 for(const edits of [[{find:'Keep mixed bold',replace:'Flattened'}],[{find:'Linked text',replace:'Other'}],[{find:'ITEM_01',replace:'NEW'},{find:'MISSING',replace:'Text'}],[{find:'ITEM_01',replace:'NEW'},{find:'ITEM',replace:'OTHER'}]])await assert.rejects(()=>edit(edits));
 await assert.rejects(()=>edit([{find:'ITEM_01',replace:'NEW'}],{sourceHash:'0'.repeat(64)}),/changed since/);assert.equal((await readdir(storage)).length,before);
});
await check('Native artifact edits chain correctly and reject accidental full Markdown rebuilds',async()=>{
 const first=await edit([{find:'ITEM_01',replace:'ITEM_02'}]);const read=await readWordDocument({...input,roots:[],config:{docx:true,files:false},args:{documentId:first.result.artifact.id,query:'ITEM_02'}});assert.equal(read.matches,1);
 const second=await executeDocument({...input,roots:[],config:{docx:true,files:false},args:{documentId:first.result.artifact.id,sourceHash:read.sourceHash,edits:[{find:'ITEM_02',replace:'ITEM_03'}]}});assert.equal(second.artifact.sourceId,first.result.artifact.id);
 await assert.rejects(()=>executeDocument({...input,args:{documentId:second.artifact.id,content:'# Rebuild'}}),/native layout/);
});
await check('XML entities, leading spaces and multiple nonoverlapping edits remain valid',async()=>{
 const changed=await edit([{find:'Entities & < > " retained',replace:'  Updated & < > " content  '},{find:'ITEM',replace:'CODE'},{find:'01',replace:'99'}]);const xml=await changed.zip.file('word/document.xml').async('string');assert(xml.includes('  Updated &amp; &lt; &gt; " content  '));assert(xml.includes('CODE_99'));assert(xml.includes('xml:space="preserve"'));
});
await check('Schemas and shared validation accept exact edits and reject conflicting sources or modes',async()=>{
 const args={path:'source.docx',edits:[{find:'ITEM_01',replace:'ITEM_02'}]};assert.equal(validateToolInput('edit_document',args,schema),null);
 for(const bad of [{...args,documentId:'a'.repeat(36)},{...args,content:'# Wrong'},{...args,edits:[{find:'X',replace:'X'}]},{...args,edits:[{find:'X',replace:'A\nB'}]}])assert(validateToolInput('edit_document',bad,schema));
 assert(!/[А-Яа-яЁё]/.test(schemas.find(t=>t.function.name==='read_word_document').function.description));
});
await check('Project source confinement and file settings cannot be bypassed',async()=>{
 await assert.rejects(()=>executeDocument({...input,config:{docx:true,files:false},args:{path:'source.docx',edits:[{find:'ITEM_01',replace:'X'}]}}),/file access/);
 await writeFile(path.join(root,'outside.docx'),source);await assert.rejects(()=>edit([{find:'ITEM_01',replace:'X'}],{path:'../outside.docx'}),/outside/);
});
await check('Fields spanning paragraphs, content controls and tracked paragraph wrappers are never edited as plain text',async()=>{
 const paragraph='<w:p><w:r><w:t>GUARDED_TEXT</w:t></w:r></w:p>';
 const bodies=[`<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>${paragraph}<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`,`<w:sdt><w:sdtContent>${paragraph}</w:sdtContent></w:sdt>`,`<w:ins w:id="1" w:author="Fixture">${paragraph}</w:ins>`];
 for(const [index,body] of bodies.entries()){const zip=await JSZip.loadAsync(source);zip.file('word/document.xml',originalXml.replace(/<w:body>[\s\S]*?<\/w:body>/,`<w:body>${body}</w:body>`));const name=`protected-${index}.docx`;await writeFile(path.join(project,name),await zip.generateAsync({type:'nodebuffer'}));const read=await readWordDocument({...input,args:{path:name,query:'GUARDED_TEXT'}});assert(read.paragraphs.every(p=>!p.editable));await assert.rejects(()=>executeDocument({...input,args:{path:name,edits:[{find:'GUARDED_TEXT',replace:'No'}]}}),/structured content/);}
});
await check('Cyrillic, symbols and emoji survive exact replacement without XML damage',async()=>{
 const first=await edit([{find:'ITEM_01',replace:'Узел № 2 — готово ✅'}]);
 const read=await readWordDocument({...input,args:{documentId:first.result.artifact.id,query:'Узел № 2'}});assert.equal(read.matches,1);assert(read.paragraphs[0].text.includes('готово ✅'));
 await assert.rejects(()=>edit([{find:'\uD800',replace:'\uDC00'}]),/valid single-line XML/);
});
await writeFile(path.join(root,'results.json'),JSON.stringify({passed:checks.length,checks},null,2));
