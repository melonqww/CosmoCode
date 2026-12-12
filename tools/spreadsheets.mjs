import {expandTemplate,applySheetDesign} from './xlsx-design.mjs';
import {buildPivotSheets,addWorkbookObjects} from './xlsx-objects.mjs';
import {editWorkbook} from './xlsx-edit.mjs';
// Load ExcelJS from the prepared runtime package only when XLSX is used.
// Its optional S3 reader is not part of CosmoCode's local workbook capability.
const excelPackage = 'exceljs';
const loadExcel = async () => (await import(excelPackage)).default;
import JSZip from 'jszip';
import {XMLValidator} from 'fast-xml-parser';
import {readFile,writeFile,mkdir,rename,realpath,stat} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {calculateWorkbook,XLSX_FUNCTIONS} from './xlsx-calculate.mjs';
import {XLSX_LIMITS,columnName,cellRange,xlsxOverview,readXlsxSource} from './xlsx-contract.mjs';
import {validateWorkbookArgs} from './xlsx-schema.mjs';
export {spreadsheetTools,validateWorkbookArgs} from './xlsx-schema.mjs';
export async function openWorkbook(bytes){
    if(bytes.length>25*1024*1024)throw Error('XLSX exceeds 25 MiB.');
    const zip=await JSZip.loadAsync(bytes),entries=Object.values(zip.files);
    if(entries.length>5000||entries.reduce((n,e)=>n+(e._data?.uncompressedSize??0),0)>64*1024*1024)throw Error('Expanded XLSX exceeds limits.');
    if(!zip.file('xl/workbook.xml')||!zip.file('[Content_Types].xml'))throw Error('Invalid XLSX workbook container.');
    for(const entry of entries.filter(e=>/\.xml$/.test(e.name))){
        if((entry._data?.uncompressedSize??0)>32*1024*1024)throw Error('XLSX XML part exceeds limits.');
        const xml=await entry.async('string');if(/<!DOCTYPE|<!ENTITY/i.test(xml)||XMLValidator.validate(xml)!==true)throw Error('Invalid XLSX XML.');
        let mergeCells=0;
        for(const m of xml.matchAll(/<(?:[\w.-]+:)?mergeCell\b([^>]*)>/g)){const ref=/\bref\s*=\s*["']([^"']+)["']/.exec(m[1]);if(!ref)throw Error('Invalid merged cell reference.');const range=cellRange(ref[1]),area=(range.to.row-range.from.row+1)*(range.to.col-range.from.col+1);if(area>10000||(mergeCells+=area)>100000)throw Error('Merged cell area exceeds limits.');}
        if(entry.name.startsWith('xl/worksheets/')&&(xml.match(/<(?:[\w.-]+:)?c\b/g)??[]).length>200000)throw Error('XLSX worksheet exceeds cell limits.');
    }
    const Excel=await loadExcel(),book=new Excel.Workbook();await book.xlsx.load(bytes);
    if(!book.worksheets.length||book.worksheets.length>XLSX_LIMITS.sheets)throw Error('XLSX must contain 1–32 worksheets.');
    let count=0;for(const sheet of book.worksheets)sheet.eachRow(r=>r.eachCell(()=>{if(++count>XLSX_LIMITS.cells)throw Error('XLSX exceeds 200000 populated cells.');}));
    return book;
}
function normalizedValue(value){return value instanceof Date?value.toISOString():value?.richText?value.richText.map(r=>r.text).join(''):value?.text??value?.error??value??null;}
export async function indexWorkbook(bytes,name='Workbook.xlsx'){
    const book=await openWorkbook(bytes);let calculation,calculationFailed=false;
    try{calculation=calculateWorkbook(book);}catch(error){calculationFailed=true;calculation={engine:'bounded formula engine',formulas:0,complete:false,errors:[{reason:String(error.message)}],calculated:[]};}
    const sha256=createHash('sha256').update(bytes).digest('hex'),cached=new Map(calculation.calculated.map(c=>[c.sheet+'!'+c.cell,c.cached]));
    const source={version:1,id:'xlsx-'+sha256,name,sha256,sheets:[],calculation:{engine:calculation.engine,date1904:!!book.properties.date1904,formulas:calculation.formulas,complete:calculation.complete,errorCount:calculation.errors.length,errors:calculation.errors.slice(0,3).map(e=>({...e,reason:e.reason.slice(0,120)}))},warnings:[]};
    for(const sheet of book.worksheets){
        const cells=[];let rows=0,columns=0,formulaCount=0;
        sheet.eachRow(row=>row.eachCell(cell=>{
            if(cell.isMerged&&cell.master.address!==cell.address)return;
            const formula=cell.type===6?cell.formula:undefined,value=normalizedValue(formula?cell.result:cell.value),error=cell.value?.result?.error??cell.value?.error;
            rows=Math.max(rows,cell.row);columns=Math.max(columns,cell.col);
            cells.push({cell:cell.address,row:cell.row,col:cell.col,type:formula?'formula':error?'error':cell.value instanceof Date?'date':typeof value,value,...(formula?{formula:'='+formula,cachedValue:normalizedValue(calculationFailed?cell.result:cached.get(sheet.name+'!'+cell.address)),calculated:!error&&!calculationFailed,...(calculationFailed?{error:'Calculation was not completed; value is an unverified cache.'}:{})}:{}),...(error?{error}:{}),...(cell.numFmt?{numFmt:cell.numFmt}:{})});if(formula)formulaCount++;
        }));
        source.sheets.push({name:sheet.name,rows,columns,hidden:sheet.state!=='visible',formulaCount,cells});
    }
    if(!calculation.complete)source.warnings.push('Some formulas could not be recalculated. Their error and original cached value are reported; cached values are not verified results.');
    if(Buffer.byteLength(JSON.stringify(source))>16*1024*1024)throw Error('XLSX cell index exceeds 16 MiB.');
    return source;
}
export async function verifyWorkbook(bytes){
    const book=await openWorkbook(bytes),calc=calculateWorkbook(book,{strict:true});
    for(const c of calc.calculated){const old=c.cached instanceof Date?(c.cached.getTime()-Date.UTC(1899,11,30))/86400000-(book.properties.date1904?1462:0):c.cached;if(typeof old==='number'&&typeof c.result==='number'?Math.abs(old-c.result)>1e-9*Math.max(1,Math.abs(c.result)):old!==c.result)throw Error('Saved formula result does not match recalculation: '+c.sheet+'!'+c.cell);}
    return {sheets:book.worksheets.length,formulas:calc.formulas,calculated:true};
}
const within=(root,file)=>{const r=path.relative(root,file);return r===''||!r.startsWith('..'+path.sep)&&r!=='..'&&!path.isAbsolute(r);};
export async function executeSpreadsheet(input){
    if(input.config.xlsx!==true)throw Error('XLSX support is disabled.');
    let args=input.args??{};
    if(input.name==='read_spreadsheet'||input.name==='edit_spreadsheet'){
        let file;
        if(args.documentId!==undefined){
            if(typeof args.documentId!=='string'||!/^[0-9a-f-]{36}$/i.test(args.documentId)||args.path!==undefined)throw Error('Provide a generated documentId OR a project path.');
            const root=await realpath(input.documentDir),folder=await realpath(path.join(root,args.documentId));if(path.dirname(folder)!==root)throw Error('Workbook is outside artifact storage.');
            file=await realpath(path.join(folder,'document.xlsx'));if(path.dirname(file)!==folder)throw Error('Workbook is outside artifact storage.');
        }else{
            if(!input.config.files||typeof args.path!=='string'||!args.path.trim())throw Error('A project XLSX path requires files access and a connected folder.');
            const roots=await Promise.all((input.roots??[]).map(r=>realpath(r)));if(!roots.length)throw Error('Connect the project folder containing this XLSX.');
            file=await realpath(path.resolve(roots[0],args.path));if(!roots.some(r=>within(r,file)))throw Error('XLSX is outside connected project folders.');
        }
        if(path.extname(file).toLowerCase()!=='.xlsx')throw Error('This tool supports .xlsx, not legacy .xls or macro-enabled files.');
        const info=await stat(file);if(!info.isFile()||info.size>25*1024*1024)throw Error('Invalid XLSX file size.');
        const bytes=await readFile(file);
        let parent;try{if(args.documentId)parent=JSON.parse(await readFile(path.join(path.dirname(file),'manifest.json'),'utf8'));}catch{}
        if(input.name==='edit_spreadsheet'){if(args.undo){if(!args.documentId||!parent?.history||args.edits)throw Error('Undo requires a generated edited documentId, without edits.');if(createHash('sha256').update(bytes).digest('hex')!==args.expectedSha256)throw Error('Source changed; read the current hash.');const snapshotFile=await realpath(path.join(path.dirname(file),'source.xlsx'));if(path.dirname(snapshotFile)!==path.dirname(file))throw Error('Snapshot outside artifact storage.');if((await stat(snapshotFile)).size>25*1024*1024)throw Error('Snapshot exceeds size limit.');const snapshot=await readFile(snapshotFile);if(createHash('sha256').update(snapshot).digest('hex')!==parent.history.sourceSha256)throw Error('Saved snapshot hash mismatch.');return saveWorkbook(input,args,snapshot,await verifyWorkbook(snapshot),{history:{parentDocumentId:args.documentId,sourceSha256:args.expectedSha256,restoredFromSha256:parent.history.sourceSha256,changes:[],undo:true}},bytes);}
        const edited=await editWorkbook(bytes,args);const verified=await verifyWorkbook(edited.bytes);return saveWorkbook(input,args,edited.bytes,verified,{history:{parentDocumentId:args.documentId??null,sourceSha256:edited.sourceSha256,changes:edited.changes,changedParts:edited.changedParts,refreshRequired:edited.refreshRequired,unrefreshedObjects:edited.unrefreshedObjects,previous:parent?.history?{parentDocumentId:parent.history.parentDocumentId,sourceSha256:parent.history.sourceSha256}:null}},bytes);}
        if(args.history){if(!parent?.history) return {sha256:createHash('sha256').update(bytes).digest('hex'),history:null};return {documentId:args.documentId,sha256:createHash('sha256').update(bytes).digest('hex'),history:historySummary(parent.history,args.offset??0)};}
        const source=await indexWorkbook(bytes,path.basename(args.path??'Workbook.xlsx'));const result=readXlsxSource(source,args,!!input.compact);delete result.document;return {...result,...(args.documentId?{documentId:args.documentId}:{path:args.path}),sha256:source.sha256,...(parent?.history&&!args.sheet?{history:historySummary(parent.history)}:{})};
    }
    if(!input.documentDir)throw Error('Document storage is unavailable.');
    validateWorkbookArgs(args);args=expandTemplate(args);delete args.template;validateWorkbookArgs(args);const Excel=await loadExcel(),book=new Excel.Workbook();book.creator='CosmoCode';book.title=args.title??'Workbook';
    for(const spec of args.sheets){
        const sheet=book.addWorksheet(spec.name,{views:spec.freezeHeader===false?[]:[{state:'frozen',ySplit:1}]});
        spec.rows.forEach((row,r)=>row.forEach((data,c)=>{
            const cell=sheet.getCell(r+1,c+1);
            if(data&&typeof data==='object'){
                cell.value=data.formula!==undefined?{formula:data.formula.replace(/^=/,'')}:data.date!==undefined?new Date(data.date):data.hyperlink?{text:data.value,hyperlink:data.hyperlink}:data.value;
                if(data.numFmt)cell.numFmt=data.numFmt;else if(data.date)cell.numFmt='yyyy-mm-dd';
            }else cell.value=data;
            cell.font={name:'Calibri',size:11};cell.alignment={vertical:'top',wrapText:true};
            if(r===0){cell.font={name:'Calibri',size:11,bold:true,color:{argb:'FFFFFFFF'}};cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF172554'}};}
        }));
        for(let c=1;c<=sheet.columnCount;c++){const column=sheet.getColumn(c),option=spec.columns?.[c-1];column.width=option?.width??Math.min(48,Math.max(12,...spec.rows.slice(0,200).map(row=>String(row[c-1]?.value??row[c-1]??'').length+2)));if(option?.numFmt)column.numFmt=option.numFmt;}
        if(spec.filter!==false&&sheet.rowCount>1&&sheet.columnCount)sheet.autoFilter={from:{row:1,column:1},to:{row:sheet.rowCount,column:sheet.columnCount}};
    }
    calculateWorkbook(book,{strict:true});buildPivotSheets(book,args.pivots);if(book.worksheets.length>32)throw Error('Workbook exceeds sheet limit.');applySheetDesign(book,[...args.sheets,...(args.pivots??[]).map(p=>({name:p.targetSheet,rows:[]}))],args.theme,args.charts);
    const calculation=calculateWorkbook(book,{strict:true});book.calcProperties.fullCalcOnLoad=true;
    const bytes=Buffer.from(await addWorkbookObjects(Buffer.from(await book.xlsx.writeBuffer()),book,args));if(bytes.length>25*1024*1024)throw Error('Generated XLSX exceeds 25 MiB.');
    const verified=await verifyWorkbook(bytes);return saveWorkbook(input,args,bytes,verified,{objects:{charts:args.charts?.length??0,pivots:args.pivots?.length??0},functions:XLSX_FUNCTIONS,errors:calculation.errors.length});
}
async function saveWorkbook(input,args,bytes,verified,extra={},snapshot){
    if(!input.documentDir)throw Error('Document storage is unavailable.');
    const id=randomUUID(),folder=path.join(input.documentDir,id),title=String(args.title??'Workbook').slice(0,180),name=(String(args.name??title).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/\.xlsx$/i,'').slice(0,100).replace(/[ .]+$/,'')||'Workbook')+'.xlsx';
    const artifact={id,name,format:'xlsx',size:bytes.length,createdAt:Date.now(),requestId:input.requestId};
    if(extra.history)extra.history.changes=extra.history.changes.map(change=>({...change,...Object.fromEntries(['before','after'].filter(k=>JSON.stringify(change[k]??null).length>600).map(k=>[k,{preview:JSON.stringify(change[k]).slice(0,600),truncated:true}]))}));
    const manifest={...artifact,title,content:(args.sheets??[]).map(s=>'# '+s.name+'\n'+s.rows.length+' rows').join('\n\n'),spreadsheet:{...verified,...extra.objects},...extra};
    await mkdir(folder,{recursive:true});if(snapshot)await writeFile(path.join(folder,'source.xlsx'),snapshot,{flag:'wx'});await writeFile(path.join(folder,'document.tmp'),bytes,{flag:'wx'});await rename(path.join(folder,'document.tmp'),path.join(folder,'document.xlsx'));await writeFile(path.join(folder,'manifest.json'),JSON.stringify(manifest),{flag:'wx'});
    return {artifact,spreadsheet:verified,...extra,...(extra.history?{history:historySummary(extra.history)}:{}),message:'XLSX created and verified. Source unchanged. The application displays its artifact card. Do not invent a path or link.'};
}

function historySummary(history,offset=0){const preview=v=>JSON.stringify(v??null).length<=120?v:{preview:JSON.stringify(v).slice(0,120),truncated:true};return {...history,changes:history.changes.slice(offset,offset+3).map(c=>({...c,before:preview(c.before),after:preview(c.after)})),changeCount:history.changes.length,offset,...(offset+3<history.changes.length?{nextOffset:offset+3}:{}),changesTruncated:offset+3<history.changes.length,changedParts:history.changedParts?.slice(0,8)};}
