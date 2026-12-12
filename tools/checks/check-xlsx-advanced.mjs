import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import JSZip from 'jszip';
import {XMLValidator} from 'fast-xml-parser';
import {executeSpreadsheet,openWorkbook,spreadsheetTools} from '../spreadsheets.mjs';
import {validateToolInput,outcome} from '../tool-contracts.mjs';
process.argv[2]='--library';const {runAdapter}=await import('../adapter.mjs');
const root=path.resolve('Architecture/validation/xlsx-advanced-regression');await mkdir(root+'/project',{recursive:true});
const input={action:'execute',config:{xlsx:true,files:true,web:false,docx:false,pptx:false,pdf:false},roots:[root+'/project'],documentDir:root+'/artifacts'},schemas=new Map(spreadsheetTools(input.config).map(t=>[t.function.name,t.function.parameters]));
const sha=b=>createHash('sha256').update(b).digest('hex'),checks=[];async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
async function run(name,args){assert.equal(validateToolInput(name,args,schemas.get(name)),null);const result=await runAdapter({...input,name,args,toolSchema:schemas.get(name)});assert(!result.error,JSON.stringify(result));if(result.artifact){assert.equal(result.verification.status,'verified');const bytes=await readFile(`${input.documentDir}/${result.artifact.id}/document.xlsx`);return {result,bytes,zip:await JSZip.loadAsync(bytes),book:await openWorkbook(bytes)};}return result;}
let fixture,edited;
await check('All five themes and three native templates create verified workbooks without invented amounts',async()=>{
 for(const theme of ['ocean','forest','plum','slate','amber'])for(const template of ['budget','inventory','project']){const r=await run('create_spreadsheet',{template,theme,language:'ru',title:template});assert.equal(r.book.worksheets.length,2);assert.equal(r.book.getWorksheet('Дашборд').getCell('B2').result,0);assert(r.zip.file('xl/charts/chart1.xml'));assert(r.zip.file('xl/tables/table1.xml'));assert((await r.zip.file('xl/styles.xml').async('string')).includes('<dxf>'));}
});
await check('Smart tables, conditional formatting and dropdown/numeric constraints survive roundtrip',async()=>{
 fixture=await run('create_spreadsheet',{title:'Sales',theme:'forest',sheets:[{name:'Sales',rows:[['Region','Revenue','Status'],['East',10,'Open'],['West',20,'Closed'],['East',30,'Open']],table:true,validations:[{range:'C2:C4',type:'list',values:['Open','Closed']},{range:'B2:B4',type:'decimal',operator:'greaterThanOrEqual',minimum:0}],conditionalRules:[{range:'B2:B4',operator:'greaterThan',value:15}]},{name:'Totals',rows:[['Total','Value'],['Revenue',{formula:'SUM(Sales!B2:B4)'}]],filter:false}],pivots:[{sourceSheet:'Sales',range:'A1:C4',rowColumn:'A',valueColumn:'B',aggregate:'sum',targetSheet:'Summary'}],charts:[{sheet:'Totals',sourceSheet:'Summary',categories:'A2:A3',values:'B2:B3',title:'Revenue',type:'column',anchor:'D2'}]});
 const sheet=fixture.book.getWorksheet('Sales');assert.deepEqual(sheet.getCell('C2').dataValidation.formulae,['"Open,Closed"']);assert.equal(sheet.getCell('B2').dataValidation.type,'decimal');assert.equal(sheet.conditionalFormattings.length,1);assert.equal(sheet.getTables().length,1);assert.equal(fixture.book.getWorksheet('Summary').getCell('B2').value,40);assert.equal(fixture.book.getWorksheet('Summary').getCell('B3').value,20);
});
await check('Editable chart and PivotTable have connected native parts, caches, source references and well-formed XML',async()=>{
 for(const part of Object.values(fixture.zip.files).filter(f=>f.name.endsWith('.xml')||f.name.endsWith('.rels')))assert.equal(XMLValidator.validate(await part.async('string')),true,part.name);
 const chart=await fixture.zip.file('xl/charts/chart1.xml').async('string');assert(chart.includes('barChart'));assert(chart.includes('Summary'));assert(chart.includes('<c:v>40</c:v>'));
 const pivot=await fixture.zip.file('xl/pivotTables/pivotTable1.xml').async('string');assert(pivot.includes('cacheId="1"'));assert(pivot.includes('subtotal="sum"'));assert((await fixture.zip.file('xl/pivotCache/pivotCacheRecords1.xml').async('string')).includes('count="3"'));assert((await fixture.zip.file('xl/_rels/workbook.xml.rels').async('string')).includes('pivotCacheDefinition1.xml'));
 await writeFile(root+'/advanced.xlsx',fixture.bytes);
});
await check('All chart types and pivot aggregates calculate the expected summaries',async()=>{
 for(const [aggregate,expected] of [['sum',40],['count',2],['average',20],['min',10],['max',30]]){const r=await run('create_spreadsheet',{sheets:[{name:'Data',rows:[['Group','Value'],['A',10],['A',30]]}],pivots:[{sourceSheet:'Data',range:'A1:B3',rowColumn:'A',valueColumn:'B',aggregate,targetSheet:'Summary'}],charts:['column','bar','line','pie'].map((type,i)=>({sheet:'Summary',type,categories:'A2:A2',values:'B2:B2',anchor:'D'+(i*17+2)}))});assert.equal(r.book.getWorksheet('Summary').getCell('B2').value,expected);assert(r.zip.file('xl/charts/chart4.xml'));}
});
await check('Targeted edits preserve chart/pivot/style/table/validation parts and source; formulas recalculate with history',async()=>{
 edited=await run('edit_spreadsheet',{documentId:fixture.result.artifact.id,expectedSha256:sha(fixture.bytes),edits:[{sheet:'Sales',cell:'B2',value:50,expected:10},{sheet:'Totals',cell:'C9',formula:'B2*2'}]});assert.equal(edited.book.getWorksheet('Totals').getCell('B2').result,100);assert.equal(edited.book.getWorksheet('Totals').getCell('C9').result,200);assert.equal(edited.result.history.sourceSha256,sha(fixture.bytes));assert.equal(edited.result.history.refreshRequired,false);assert.equal(edited.book.getWorksheet('Summary').getCell('B2').value,80);assert((await edited.zip.file('xl/charts/chart1.xml').async('string')).includes('<c:v>80</c:v>'));
 for(const name of ['xl/styles.xml','xl/drawings/drawing2.xml','xl/pivotTables/pivotTable1.xml','xl/tables/table1.xml'])assert.deepEqual(await edited.zip.file(name).async('nodebuffer'),await fixture.zip.file(name).async('nodebuffer'),name);
 assert.deepEqual(await readFile(`${input.documentDir}/${fixture.result.artifact.id}/document.xlsx`),fixture.bytes);const overview=await run('read_spreadsheet',{documentId:edited.result.artifact.id});assert.equal(overview.history.changes.length,2);assert.equal(overview.sha256,sha(edited.bytes));
});
await check('History chains immutable versions and allows reopening any prior artifact',async()=>{
 const r=await run('edit_spreadsheet',{documentId:edited.result.artifact.id,expectedSha256:sha(edited.bytes),edits:[{sheet:'Sales',cell:'C2',value:'Closed',expected:'Open'}]});assert.equal(r.result.history.parentDocumentId,edited.result.artifact.id);assert.equal(r.result.history.previous.parentDocumentId,fixture.result.artifact.id);const old=await run('read_spreadsheet',{documentId:fixture.result.artifact.id,sheet:'Sales',range:'B2'});assert.equal(old.cells[0].value,10);
});
await check('Stale sources, failed preconditions, dropdown violations and bad references fail before publication',async()=>{
 for(const args of [{expectedSha256:'0'.repeat(64),edits:[{sheet:'Sales',cell:'B2',value:9}]},{edits:[{sheet:'Sales',cell:'B2',value:9,expected:999}]},{edits:[{sheet:'Sales',cell:'B2',value:-1}]},{edits:[{sheet:'Sales',cell:'C2',value:'Bad'}]},{edits:[{sheet:'Totals',cell:'B2',formula:'Missing!A1'}]}])await assert.rejects(()=>executeSpreadsheet({...input,name:'edit_spreadsheet',args:{documentId:fixture.result.artifact.id,expectedSha256:sha(fixture.bytes),...args}}));
 assert.equal(outcome('edit_spreadsheet',{artifact:{}}).status,'unverified');
});
await check('Bad templates, validation areas, range shapes and missing pivot/chart sources are rejected',async()=>{
 for(const args of [{template:'bad'},{template:'budget',sheets:[]},{sheets:[{name:'A',rows:[['x']],validations:[{range:'A1:A30000',type:'list',values:['a']}]}]},{sheets:[{name:'A',rows:[['x'],[1]]}],charts:[{sheet:'A',type:'column',categories:'A1:B3',values:'A1:A3'}]}])assert.notEqual(validateToolInput('create_spreadsheet',args,schemas.get('create_spreadsheet')),null);
 await assert.rejects(()=>executeSpreadsheet({...input,name:'create_spreadsheet',args:{sheets:[{name:'A',rows:[['x'],[1]]}],pivots:[{sourceSheet:'Absent',range:'A1:B2',rowColumn:'A',valueColumn:'B',targetSheet:'Summary'}]}}));
});
await check('Undo restores the complete source bytes and supports undoing the restoration',async()=>{
 const restored=await run('edit_spreadsheet',{documentId:edited.result.artifact.id,expectedSha256:sha(edited.bytes),undo:true});assert.deepEqual(restored.bytes,fixture.bytes);const redone=await run('edit_spreadsheet',{documentId:restored.result.artifact.id,expectedSha256:sha(restored.bytes),undo:true});assert.deepEqual(redone.bytes,edited.bytes);
});
await check('Boolean formula caches and insertion into an empty sheet remain valid Excel cells',async()=>{
 const source=await run('create_spreadsheet',{sheets:[{name:'Blank',rows:[[]]}]});const r=await run('edit_spreadsheet',{documentId:source.result.artifact.id,expectedSha256:sha(source.bytes),edits:[{sheet:'Blank',cell:'B5',formula:'TRUE()'},{sheet:'Blank',cell:'A4',value:'hello & <world>'}]});assert.equal(r.book.getWorksheet('Blank').getCell('B5').result,true);assert.equal(r.book.getWorksheet('Blank').getCell('A4').value,'hello & <world>');
});
await check('Uploaded workbook snapshots expose an edit handle without putting binary data in the prompt',async()=>{
 const {readAttachment}=await import('../document-reader.mjs'),os=await import('node:os'),{unlink}=await import('node:fs/promises');const temp=path.join(os.tmpdir(),'CosmoCode-document-imports');await mkdir(temp,{recursive:true});const id=process.pid+'-'+Date.now(),file=path.join(temp,id+'.xlsx');await writeFile(file,fixture.bytes);try{const attached=await readAttachment({id,format:'xlsx',documentDir:input.documentDir});assert(attached.xlsxSource.documentId);assert(JSON.parse(attached.text).editDocumentId);const r=await run('edit_spreadsheet',{documentId:attached.xlsxSource.documentId,expectedSha256:sha(fixture.bytes),edits:[{sheet:'Sales',cell:'B2',value:42}]});assert.equal(r.book.getWorksheet('Sales').getCell('B2').value,42);}finally{await unlink(file);}
});
await check('Project-file edits preserve source bytes and foreign ZIP parts while rejecting escaped paths',async()=>{
 const z=await JSZip.loadAsync(fixture.bytes);z.file('customXml/item1.xml','<metadata>Keep &amp; preserve</metadata>');const bytes=await z.generateAsync({type:'nodebuffer'}),file=root+'/project/source.xlsx';await writeFile(file,bytes);const r=await run('edit_spreadsheet',{path:'source.xlsx',expectedSha256:sha(bytes),edits:[{sheet:'Sales',cell:'B3',value:90}]});assert.equal(r.book.getWorksheet('Totals').getCell('B2').result,130);assert.equal(await r.zip.file('customXml/item1.xml').async('string'),'<metadata>Keep &amp; preserve</metadata>');assert.deepEqual(await readFile(file),bytes);await writeFile(root+'/outside.xlsx',bytes);await assert.rejects(()=>executeSpreadsheet({...input,name:'edit_spreadsheet',args:{path:'../outside.xlsx',expectedSha256:sha(bytes),edits:[{sheet:'Sales',cell:'B2',value:1}]}}));
});
await check('Pivot category changes refresh native records, summary cells and linked chart ranges',async()=>{
 const r=await run('edit_spreadsheet',{documentId:fixture.result.artifact.id,expectedSha256:sha(fixture.bytes),edits:[{sheet:'Sales',cell:'A4',value:'North'}]});const summary=r.book.getWorksheet('Summary');assert.equal(summary.getCell('A4').value,'North');assert.equal(summary.getCell('B4').value,30);const chart=await r.zip.file('xl/charts/chart1.xml').async('string');assert(chart.includes('A2:A4'));assert(chart.includes('B2:B4'));assert(chart.includes('<c:ptCount val="3"/>'));
});
console.log(JSON.stringify({passed:checks.length}));
