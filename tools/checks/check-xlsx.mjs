import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import Excel from 'exceljs';
import JSZip from 'jszip';
import {executeSpreadsheet,indexWorkbook,openWorkbook,verifyWorkbook,spreadsheetTools,validateWorkbookArgs} from '../spreadsheets.mjs';
import {calculateWorkbook,XLSX_FUNCTIONS} from '../xlsx-calculate.mjs';
import {readXlsxSource,xlsxOverview} from '../xlsx-contract.mjs';
import {validateToolInput} from '../tool-contracts.mjs';
import {verifyToolResult} from '../verify-tool-result.mjs';
const root=path.resolve('Architecture/validation/xlsx-regression'),project=root+'/project';await mkdir(project,{recursive:true});
const input={name:'create_spreadsheet',action:'execute',config:{xlsx:true,files:true},roots:[project],documentDir:root+'/artifacts'};
const schema=spreadsheetTools(input.config).find(t=>t.function.name==='create_spreadsheet').function.parameters;
const checks=[];const check=async(name,fn)=>{await fn();checks.push(name);console.log('PASS '+name);};
async function create(args){assert.equal(validateToolInput(input.name,args,schema),null);const result=await executeSpreadsheet({...input,args});const file=path.join(input.documentDir,result.artifact.id,'document.xlsx'),bytes=await readFile(file);return {result,file,bytes,book:await openWorkbook(bytes),source:await indexWorkbook(bytes)};}
const sheets=[{name:'Заказы 2026',rows:[['Код','Количество','Цена','Сумма','Дата','Выполнено'],['0012',2,1200,{formula:'B2*C2'},{date:'2026-12-11'},true],['0013',3,1200,{formula:'B3*C3'},null,false]],columns:[{width:16},{},{numFmt:'#,##0.00 "KZT"'},{numFmt:'#,##0.00 "KZT"'}]},{name:'Итог',rows:[['Показатель','Значение'],['Всего',{formula:"SUM('Заказы 2026'!D2:D3)"}],['Проверка',{formula:'IF(B2>5000,"Да","Нет")'}],['Округление',{formula:'ROUND(B2/7,2)'}]]}];let fixture;
await check('Real XLSX round-trip preserves types, leading zeros, dates, sheet links and calculated sums',async()=>{
 fixture=await create({title:'Тестовая книга',sheets});assert.equal(fixture.result.spreadsheet.sheets,2);assert.equal(fixture.book.getWorksheet('Итог').getCell('B2').result,6000);assert.equal(fixture.book.getWorksheet('Итог').getCell('B3').result,'Да');assert.equal(fixture.book.getWorksheet('Итог').getCell('B4').result,857.14);
 const data=fixture.book.getWorksheet('Заказы 2026');assert.equal(data.getCell('A2').value,'0012');assert.equal(data.getCell('B2').value,2);assert.equal(data.getCell('F3').value,false);assert(data.getCell('E2').value instanceof Date);assert(data.getCell('C2').numFmt.includes('KZT'));assert.equal(data.views[0].ySplit,1);assert(data.autoFilter);
 const verified=await verifyToolResult({...input,args:{title:'Тестовая книга',sheets}},fixture.result);assert.equal(verified.verification.status,'verified');
});
await check('Changing an input recalculates dependent formulas across sheets, without using old caches',async()=>{
 const book=await openWorkbook(fixture.bytes);book.getWorksheet('Заказы 2026').getCell('B2').value=4;calculateWorkbook(book,{strict:true});assert.equal(book.getWorksheet('Итог').getCell('B2').result,8400);assert.equal(book.getWorksheet('Итог').getCell('B4').result,1200);assert.equal(fixture.book.getWorksheet('Итог').getCell('B2').result,6000);
});
await check('Every advertised function produces an independent expected result in both Excel date systems',()=>{
 const cases=[['SUM','SUM(A1:A3)',60],['AVERAGE','AVERAGE(A1:A3)',20],['MIN','MIN(A1:A3)',10],['MAX','MAX(A1:A3)',30],['COUNT','COUNT(A1:A3)',3],['COUNTA','COUNTA(B1:B3)',3],['IF','IF(A1>5,"ok","bad")','ok'],['IFERROR','IFERROR(1/0,7)',7],['IFNA','IFNA(VLOOKUP("X",B1:C3,2,FALSE),7)',7],['ROUND','ROUND(1.235,2)',1.24],['ROUNDUP','ROUNDUP(1.231,2)',1.24],['ROUNDDOWN','ROUNDDOWN(1.239,2)',1.23],['ABS','ABS(-2)',2],['AND','AND(TRUE,FALSE)',false],['OR','OR(TRUE,FALSE)',true],['NOT','NOT(TRUE)',false],['SUMIF','SUMIF(B1:B3,"A",A1:A3)',40],['COUNTIF','COUNTIF(B1:B3,"A")',2],['SUMPRODUCT','SUMPRODUCT(A1:A3,C1:C3)',14000],['INDEX','INDEX(C1:C3,2)',200],['MATCH','MATCH("B",B1:B3,0)',2],['VLOOKUP','VLOOKUP("B",B1:C3,2,FALSE)',200],['HLOOKUP','HLOOKUP(10,A1:C3,2,FALSE)',20],['DATE','DATE(2026,12,11)',Math.round((Date.UTC(2026,11,11)-Date.UTC(1899,11,30))/86400000)],['YEAR','YEAR(DATE(2026,12,11))',2026],['MONTH','MONTH(DATE(2026,12,11))',12],['DAY','DAY(DATE(2026,12,11))',11],['CONCAT','CONCAT(B1,B2)','AB'],['CONCATENATE','CONCATENATE(B1,B2)','AB'],['LEN','LEN("abc")',3],['LEFT','LEFT("abcdef",2)','ab'],['RIGHT','RIGHT("abcdef",2)','ef'],['MID','MID("abcdef",2,3)','bcd'],['TRIM','TRIM(" a  b ")','a b'],['LOWER','LOWER("ПрИвЕт")','привет'],['UPPER','UPPER("ПрИвЕт")','ПРИВЕТ'],['ISBLANK','ISBLANK(A4)',true],['ISNUMBER','ISNUMBER(A1)',true],['ISTEXT','ISTEXT(B1)',true],['TRUE','TRUE()',true],['FALSE','FALSE()',false]];
 assert.deepEqual(cases.map(c=>c[0]).sort(),[...XLSX_FUNCTIONS].sort());
 for(const date1904 of [false,true]){
  const book=new Excel.Workbook();book.properties.date1904=date1904;const sheet=book.addWorksheet('Data');sheet.addRows([[10,'A',100],[20,'B',200],[30,'A',300]]);
  cases.forEach((c,i)=>sheet.getCell(i+1,7).value={formula:c[1]});calculateWorkbook(book,{strict:true});
  cases.forEach((c,i)=>assert.equal(sheet.getCell(i+1,7).result,c[0]==='DATE'&&date1904?c[2]-1462:c[2],c[0]+' date1904='+date1904));
 }
});
await check('Stored formula cache is independently checked and tampered results are rejected',async()=>{
 const book=await openWorkbook(fixture.bytes),cell=book.getWorksheet('Итог').getCell('B2');cell.value={formula:cell.formula,result:99};const tampered=Buffer.from(await book.xlsx.writeBuffer());await assert.rejects(()=>verifyWorkbook(tampered),/Saved formula result/);
});
await check('Unsupported functions, bad references, division errors and cycles fail before artifact storage',async()=>{
 const before=(await readdir(input.documentDir)).sort();
 for(const formula of ['WEBSERVICE("https://example.com")','FOO(1)','Missing!A1','1/0','A1+1','SUM(A1:A1048576)'])await assert.rejects(()=>executeSpreadsheet({...input,args:{sheets:[{name:'Data',rows:[[{formula}]]}]}}),/Formula calculation failed|budget/);
 assert.deepEqual((await readdir(input.documentDir)).sort(),before);
 const safe=await create({sheets:[{name:'Data',rows:[['Result'],[{formula:'IFERROR(1/0,0)'}]]}]});assert.equal(safe.book.getWorksheet('Data').getCell('A2').result,0);
});
await check('Imported unsupported formulas retain explicit error status and the original unverified cached value',async()=>{
 const book=new Excel.Workbook(),sheet=book.addWorksheet('Source');sheet.getCell('A1').value={formula:'FOO(1)',result:99};const source=await indexWorkbook(Buffer.from(await book.xlsx.writeBuffer()));const cell=source.sheets[0].cells[0];assert.equal(cell.cachedValue,99);assert.equal(cell.calculated,false);assert.equal(cell.value,'#NAME?');assert.equal(source.calculation.complete,false);assert(source.warnings.length);
});
await check('Range/search/continuation retain exact cell addresses and long values fit the compact budget',async()=>{
 const source=structuredClone(fixture.source);source.sheets[0].cells.push({cell:'Z100',row:100,col:26,type:'string',value:'\t"💫'.repeat(4000)});
 let offset=0,textOffset=0,text='';do{const chunk=readXlsxSource(source,{sheet:'Заказы 2026',range:'Z100',offset,textOffset},true);assert(JSON.stringify(chunk.cells).length<1600);text+=chunk.cells[0].value;offset=chunk.nextOffset??1;textOffset=chunk.nextTextOffset??0;if(!chunk.partial)break;}while(true);
 assert.equal(text,source.sheets[0].cells.at(-1).value);
 const found=readXlsxSource(source,{sheet:'Заказы 2026',query:'0013'});assert.equal(found.cells[0].cell,'A3');assert.equal(found.cells[0].value,'0013');
 const overview=xlsxOverview(source);assert(!JSON.stringify(overview).includes(source.sheets[0].cells.at(-1).value));
});
await check('Large worksheets stay searchable beyond the initial excerpt',async()=>{
 const d=await create({sheets:[{name:'Large',rows:[['Code','Value'],...Array.from({length:10000},(_,i)=>['R'+(i+1),i+1])]}]});
 const found=readXlsxSource(d.source,{sheet:'Large',query:'R10000'},true);assert.equal(found.cells[0].cell,'A10001');assert.equal(found.cells[0].value,'R10000');
 const first=readXlsxSource(d.source,{sheet:'Large',range:'A1:B10001'},true);assert(first.partial);assert(first.nextOffset>0);assert(first.cells.length<100);
 const total=readXlsxSource(d.source,{sheet:'Large',range:'B2:B10001',aggregate:'sum'},true);assert.equal(total.value,50005000);assert.equal(total.numericCells,10000);assert(!total.cells);assert(JSON.stringify(total).length<500);
});
await check('Invalid schema, names, dates and implicit formulas are rejected before writes',()=>{
 for(const value of [{sheets:'[]'},{sheets:[{name:'Bad/Name',rows:[[1]]}]},{sheets:[{name:'A',rows:[[1]]},{name:'a',rows:[[2]]}]},{sheets:[{name:'A',rows:[['=SUM(A2:A3)']]}]},{sheets:[{name:'A',rows:[[{date:'2026-02-31'}]]}]}])assert(validateToolInput('create_spreadsheet',value,schema));
 assert.equal(spreadsheetTools({xlsx:false}).length,0);assert.throws(()=>validateWorkbookArgs({sheets:[{name:'A',rows:[[{value:'x',hyperlink:'file:///C:/private'}]]}]}),/Hyperlinks/);
});
await check('Project and artifact reads are confined and do not mutate source bytes',async()=>{
 const file=project+'/source.xlsx';await writeFile(file,fixture.bytes);const before=await readFile(file);
 const result=await executeSpreadsheet({...input,name:'read_spreadsheet',args:{path:'source.xlsx',sheet:'Итог',range:'B2'}});assert.equal(result.cells[0].value,6000);assert.deepEqual(await readFile(file),before);
 await writeFile(root+'/outside.xlsx',fixture.bytes);await assert.rejects(()=>executeSpreadsheet({...input,name:'read_spreadsheet',args:{path:'../outside.xlsx'}}),/outside/);
 await assert.rejects(()=>executeSpreadsheet({...input,config:{xlsx:true,files:false},name:'read_spreadsheet',args:{path:file}}),/files access/);
 const artifact=await executeSpreadsheet({...input,name:'read_spreadsheet',args:{documentId:fixture.result.artifact.id,sheet:'Итог',range:'B2'}});assert.equal(artifact.cells[0].value,6000);
});
await check('Malformed XML and oversized merged areas are rejected before ExcelJS loads them',async()=>{
 const zip=await JSZip.loadAsync(fixture.bytes);zip.file('xl/worksheets/sheet1.xml','<!DOCTYPE x><worksheet/>');
 const bytes=await zip.generateAsync({type:'nodebuffer'});await assert.rejects(()=>openWorkbook(bytes),/Invalid XLSX XML/);
 const large=await JSZip.loadAsync(fixture.bytes),xml=await large.file('xl/worksheets/sheet1.xml').async('string');large.file('xl/worksheets/sheet1.xml',xml.replace('</worksheet>','<mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells></worksheet>'));const oversized=await large.generateAsync({type:'nodebuffer'});await assert.rejects(()=>openWorkbook(oversized),/Merged cell area/);
});
console.log(JSON.stringify({passed:checks.length}));
