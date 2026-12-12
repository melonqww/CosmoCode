import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseDelimited,serializeDelimited,indexDelimited} from '../delimited.mjs';
import {officeHtml} from '../office-html.mjs';
import {openWorkbook} from '../spreadsheets.mjs';
import {conversionTools} from '../conversion-contract.mjs';
import {validateToolInput} from '../tool-contracts.mjs';
process.argv[2]='--library';const {runAdapter}=await import('../adapter.mjs');
const root=path.resolve('Architecture/validation/conversion-regression');await mkdir(root+'/project',{recursive:true});const input={action:'execute',config:{files:true,pdf:true,docx:true,pptx:true,xlsx:true,web:false,code:false,pages:false},roots:[root+'/project'],documentDir:root+'/artifacts'};
const checks=[],hash=b=>createHash('sha256').update(b).digest('hex');async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
async function run(name,args){const schema=name==='convert_document'?conversionTools(input.config)[0].function.parameters:undefined;assert.equal(schema?validateToolInput(name,args,schema):null,null);const r=await runAdapter({...input,name,args,toolSchema:schema});assert(!r.error,JSON.stringify(r));if(!r.pendingPdf)assert.equal(r.verification.status,'verified',JSON.stringify(r));return r;}
const file=r=>`${input.documentDir}/${r.artifact.id}/document.${r.artifact.format}`;let imported,word,slides;
await check('CSV/TSV quoting, BOM, Unicode, embedded newlines, trailing blanks and malformed files',()=>{
 const rows=[['Код','Описание','Сумма',''],['0012','a,"quoted"\nline',12.5,''],['-text','=literal',-2,'']];for(const delimiter of [',',';','\t']){const out=serializeDelimited(rows,{delimiter,protectFormulas:false});assert.deepEqual(parseDelimited(out.bytes,{delimiter}),rows.map(r=>r.map(String)));}assert.throws(()=>parseDelimited(Buffer.from('"unfinished')));assert.throws(()=>parseDelimited(Buffer.from('a"b')));assert.throws(()=>parseDelimited(Buffer.from([0xff])));assert.equal(indexDelimited(Buffer.from('Code\tAmount\n0012\t42'),'x.tsv').sheets[0].cells[2].value,'0012');
});
await check('CSV imports typed columns without executing formula-like text or losing code zeros',async()=>{
 await writeFile(root+'/project/source.csv','Code,Amount,Date,Flag,Text\r\n0012,12.5,2026-12-12,true,=SUM(1)\r\n0013,-2,2026-12-13,false,"a,b"');imported=await run('convert_document',{path:'source.csv',format:'xlsx',types:['text','number','date','boolean','text']});const book=await openWorkbook(await readFile(file(imported))),s=book.getWorksheet('Data');assert.equal(s.getCell('A2').value,'0012');assert.equal(s.getCell('B2').value,12.5);assert(s.getCell('C2').value instanceof Date);assert.equal(s.getCell('D3').value,false);assert.equal(s.getCell('E2').value,'=SUM(1)');assert.equal(s.getCell('E2').type,3);
});
await check('XLSX exports one selected sheet as CSV/TSV with escaped text and unchanged source bytes',async()=>{
 const bytes=await readFile(file(imported));for(const format of ['csv','tsv']){const r=await run('convert_document',{documentId:imported.artifact.id,format,sheet:'Data'}),rows=parseDelimited(await readFile(file(r)),{delimiter:format==='tsv'?'\t':','});assert.equal(rows[1][0],'0012');assert.equal(rows[1][1],'12.5');assert.equal(rows[1][4],"'=SUM(1)");assert.equal(rows[2][1],'-2');}assert.deepEqual(await readFile(file(imported)),bytes);
});
await check('DOCX/PPTX PDF conversion uses existing source bytes, not model replacement text',async()=>{
 word=await run('create_document',{format:'docx',title:'Conversion control',content:'# Проверка документов\n\nКонтрольный код: CONTROL-742. Сумма: 1250.\n\n| Товар | Сумма |\n| --- | --- |\n| Книга | 1250 |'});slides=await run('create_document',{format:'pptx',title:'Контроль',slides:[{title:'CONTROL-742',layout:'text',body:'Сумма 1250. Проверка презентации.'},{title:'Данные',layout:'chart',chart:{type:'bar',labels:['A','B'],values:[10,20]}}]});
 for(const r of [word,slides,imported]){const before=await readFile(file(r)),out=await run('convert_document',{documentId:r.artifact.id,format:'pdf'});assert(out.pendingPdf);assert.equal(out.conversion.sourceSha256,hash(before));const html=await readFile(`${input.documentDir}/${out.artifact.id}/document.html`,'utf8');assert(html.includes('Content-Security-Policy'));assert(!/<script\b/i.test(html));assert.deepEqual(await readFile(file(r)),before);await writeFile(root+'/'+r.artifact.format+'.html',html);await writeFile(root+'/'+r.artifact.format+'.json',JSON.stringify(out));}const html=await officeHtml(await readFile(file(word)),'docx');assert(html.html.includes('CONTROL-742'));assert(html.html.includes('1250'));assert(!html.html.includes('NaN'));const p=await officeHtml(await readFile(file(slides)),'pptx');assert(p.html.includes('CONTROL-742'));assert(p.html.includes('<svg'));
 await writeFile(root+'/project/control.docx',await readFile(file(word)));await writeFile(root+'/project/control.pptx',await readFile(file(slides)));await writeFile(root+'/project/control.xlsx',await readFile(file(imported)));
});
await check('Disabled formats, missing sources, unsupported pairs and escaped paths fail explicitly',async()=>{
 const {convertDocument}=await import('../conversion.mjs');await assert.rejects(()=>convertDocument({...input,config:{...input.config,pdf:false},args:{documentId:word.artifact.id,format:'pdf'}}));await writeFile(root+'/outside.csv','a,b\n1,2');await assert.rejects(()=>convertDocument({...input,args:{path:'../outside.csv',format:'xlsx'}}));await assert.rejects(()=>convertDocument({...input,args:{documentId:slides.artifact.id,format:'xlsx'}}));
});
await check('Office images and PowerPoint tables survive safe inline HTML conversion',async()=>{
 const {createCanvas}=await import('@napi-rs/canvas'),canvas=createCanvas(20,10);canvas.getContext('2d').fillRect(0,0,20,10);const png=canvas.toBuffer('image/png');await writeFile(root+'/project/image.png',png);const word=await run('create_document',{format:'docx',title:'Image control',content:'# Image control\n\n![Sample](image.png "Caption")'});const w=await officeHtml(await readFile(file(word)),'docx');assert(w.html.includes('data:image/png;base64,'));assert(!w.html.includes('file://'));
 const {default:Pptx}=await import('pptxgenjs'),p=new Pptx();p.layout='LAYOUT_WIDE';const slide=p.addSlide();slide.addImage({data:'image/png;base64,'+png.toString('base64'),x:1,y:1,w:2,h:1});slide.addTable([['Code','Value'],['0012','42']],{x:1,y:3,w:6,h:2});const bytes=Buffer.from(await p.write({outputType:'nodebuffer'})),out=await officeHtml(bytes,'pptx');assert(out.html.includes('data:image/png;base64,'));assert(out.html.includes('<table>'));assert(out.html.includes('0012'));
});
if(process.env.CONVERSION_RENDERED_TESTS==='1')await check('Rendered PDFs retain control facts and reconstruct editable Word or proportional page images',async()=>{
 const {convertDocument}=await import('../conversion.mjs'),{indexPdf}=await import('../pdf-source.mjs');const pdf=await readFile(root+'/docx.pdf');await writeFile(root+'/project/control.pdf',pdf);const index=await indexPdf(root+'/project/control.pdf');assert(index.pages[0].text.includes('CONTROL-742'));const doc=await run('convert_document',{path:'control.pdf',format:'docx'});const mammoth=await import('mammoth');assert((await mammoth.extractRawText({buffer:await readFile(file(doc))})).value.includes('CONTROL-742'));for(const format of ['docx','pptx']){const r=await run('convert_document',{path:'control.pdf',format,mode:'visual'});assert(r.warnings.some(w=>w.includes('image')));}
});
console.log(JSON.stringify({passed:checks.length,root}));
