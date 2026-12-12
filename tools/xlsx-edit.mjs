import {refreshWorkbookObjects} from './xlsx-refresh.mjs';
import JSZip from 'jszip';
import {XMLParser} from 'fast-xml-parser';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {openWorkbook} from './spreadsheets.mjs';
import {calculateWorkbook} from './xlsx-calculate.mjs';
import {cellPosition,columnName} from './xlsx-contract.mjs';
import {xmlEscape} from './xlsx-objects.mjs';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const list=v=>v===undefined?[]:Array.isArray(v)?v:[v];
const parser=new XMLParser({ignoreAttributes:false,removeNSPrefix:true});
export async function workbookSheetFiles(zip){const wb=parser.parse(await zip.file('xl/workbook.xml').async('string')),rels=parser.parse(await zip.file('xl/_rels/workbook.xml.rels').async('string')),map=new Map(list(rels.Relationships.Relationship).map(r=>[r['@_Id'],r['@_Target']]));return new Map(list(wb.workbook.sheets.sheet).map(s=>{const target=map.get(s['@_id']);if(!target)throw Error('Missing worksheet relationship.');const file=target.startsWith('/')?target.slice(1):path.posix.normalize('xl/'+target);if(!file.startsWith('xl/worksheets/')||!zip.file(file))throw Error('Invalid worksheet relationship.');return [s['@_name'],file];}));}
function replaceCell(xml,address,content,{cacheOnly=false}={}){
    const prefix=/<([\w.-]+:)?worksheet\b/.exec(xml)?.[1]??'',q=prefix.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const tag=new RegExp(`<${q}c\\b[^>]*\\br=["']${address}["'][^>]*(?:\\/>|>[\\s\\S]*?<\\/${q}c>)`),match=tag.exec(xml);
    const old=match?.[0],style=old? /\bs=["'](\d+)["']/.exec(old)?.[1]:undefined;
    let cell;
    if(cacheOnly){if(!old)return xml;const f=new RegExp(`<${q}f\\b[^>]*(?:\\/>|>[\\s\\S]*?<\\/${q}f>)`).exec(old)?.[0];if(!f)throw Error('Formula source markup is missing.');const attrs=old.slice(0,old.indexOf('>')).replace(/\s+t=["'][^"']*["']/g,'').replace(/\/$/,'');cell=attrs+(typeof content==='string'?' t="str"':typeof content==='boolean'?' t="b"':'')+'>'+f+`<${prefix}v>${xmlEscape(typeof content==='boolean'?(content?1:0):content??0)}</${prefix}v></${prefix}c>`;}
    else {const base=`<${prefix}c r="${address}"${style?` s="${style}"`:''}`;cell=content===null?base+'/>':content&&typeof content==='object'?base+`><${prefix}f>${xmlEscape(content.formula.replace(/^=/,''))}</${prefix}f><${prefix}v>0</${prefix}v></${prefix}c>`:typeof content==='string'?base+` t="inlineStr"><${prefix}is><${prefix}t xml:space="preserve">${xmlEscape(content)}</${prefix}t></${prefix}is></${prefix}c>`:typeof content==='boolean'?base+` t="b"><${prefix}v>${content?1:0}</${prefix}v></${prefix}c>`:base+`><${prefix}v>${content}</${prefix}v></${prefix}c>`;}
    if(old)return xml.slice(0,match.index)+cell+xml.slice(match.index+old.length);
    const {row,col}=cellPosition(address),rowRegex=new RegExp(`<${q}row\\b[^>]*\\br=["']${row}["'][^>]*(?:\\/>|>[\\s\\S]*?<\\/${q}row>)`),rowMatch=rowRegex.exec(xml);
    if(rowMatch){let markup=rowMatch[0];if(markup.endsWith('/>'))markup=markup.slice(0,-2)+'>'+cell+`</${prefix}row>`;else {const next=[...markup.matchAll(new RegExp(`<${q}c\\b[^>]*\\br=["']([A-Z]+[0-9]+)["']`,'g'))].find(m=>cellPosition(m[1]).col>col);const at=next?.index??markup.lastIndexOf(`</${prefix}row>`);markup=markup.slice(0,at)+cell+markup.slice(at);}return xml.slice(0,rowMatch.index)+markup+xml.slice(rowMatch.index+rowMatch[0].length);}
    const sheetData=new RegExp(`<${q}sheetData\\b[^>]*(?:\\/>|>[\\s\\S]*?<\\/${q}sheetData>)`).exec(xml);if(!sheetData)throw Error('Missing worksheet cell storage.');let data=sheetData[0];const newRow=`<${prefix}row r="${row}">${cell}</${prefix}row>`;
    if(data.endsWith('/>'))data=data.slice(0,-2)+'>'+newRow+`</${prefix}sheetData>`;else {const next=[...data.matchAll(new RegExp(`<${q}row\\b[^>]*\\br=["'](\\d+)["']`,'g'))].find(m=>Number(m[1])>row);const at=next?.index??data.lastIndexOf(`</${prefix}sheetData>`);data=data.slice(0,at)+newRow+data.slice(at);}return xml.slice(0,sheetData.index)+data+xml.slice(sheetData.index+sheetData[0].length);
}
export async function editWorkbook(bytes,args){
    const beforeHash=hash(bytes);if(args.expectedSha256!==beforeHash)throw Error('Source changed: expectedSha256 does not match. Read the current workbook before editing.');
    const zip=await JSZip.loadAsync(bytes);if(Object.keys(zip.files).some(n=>n.startsWith('_xmlsignatures/')))throw Error('Signed workbooks require signature-aware editing.');
    const book=await openWorkbook(bytes),files=await workbookSheetFiles(zip),seen=new Set(),changes=[];
    for(const edit of args.edits){const sheet=book.getWorksheet(edit.sheet),pos=cellPosition(edit.cell),address=columnName(pos.col)+pos.row,key=edit.sheet+'!'+address;if(!sheet)throw Error('Unknown edit worksheet.');if(seen.has(key))throw Error('Duplicate edit address.');seen.add(key);const cell=sheet.getCell(address);if(cell.isMerged&&cell.master.address!==address)throw Error('Edit the master cell of a merged range.');
        const old=cell.type===6?{formula:cell.formula}:cell.value?.text??cell.value;
        if(Object.hasOwn(edit,'expected')&&JSON.stringify(old)!==JSON.stringify(edit.expected))throw Error('Cell precondition failed: '+key);
        if(edit.expectedFormula!==undefined&&(cell.type!==6||cell.formula!==edit.expectedFormula.replace(/^=/,'')))throw Error('Formula precondition failed: '+key);
        const value=edit.formula!==undefined?{formula:edit.formula.replace(/^=/,'')}:edit.value;
        if(value===undefined||typeof value==='number'&&!Number.isFinite(value)||typeof value==='string'&&value.length>32767)throw Error('Invalid edited value.');
        const dv=cell.dataValidation;if(dv?.type==='list'&&typeof dv.formulae?.[0]==='string'&&dv.formulae[0].startsWith('"')&&value!==null&&!dv.formulae[0].slice(1,-1).split(',').includes(String(value)))throw Error('Value is outside the cell dropdown: '+key);
        if(['whole','decimal'].includes(dv?.type)&&value!==null){const [a,b]=dv.formulae??[],valid=typeof value==='number'&&(dv.type!=='whole'||Number.isInteger(value))&&(dv.operator==='between'?value>=a&&value<=b:dv.operator==='greaterThanOrEqual'?value>=a:dv.operator==='lessThanOrEqual'?value<=a:true);if(!valid)throw Error('Value violates the cell numeric validation: '+key);}
        const xml=await zip.file(files.get(edit.sheet)).async('string');if(new RegExp(`<f\\b[^>]*\\bt=["'](?:shared|array)["']`).test(xml))throw Error('Shared/array formula sheets require specialized editing.');
        cell.value=value;zip.file(files.get(edit.sheet),replaceCell(xml,address,value));changes.push({sheet:edit.sheet,cell:address,before:old,after:value});
    }
    calculateWorkbook(book,{strict:true});const refreshed=await refreshWorkbookObjects(zip,book,files);for(const change of refreshed.changed){const file=files.get(change.sheet);zip.file(file,replaceCell(await zip.file(file).async('string'),change.cell,change.value));}
    const calculation=calculateWorkbook(book,{strict:true});
    for(const sheet of book.worksheets){const file=files.get(sheet.name);let xml=await zip.file(file).async('string');for(const c of calculation.calculated.filter(c=>c.sheet===sheet.name))xml=replaceCell(xml,c.cell,c.result,{cacheOnly:true});xml=xml.replace(/(<(?:[\w.-]+:)?dimension\b[^>]*\bref=)["'][^"']*["']/,`$1"A1:${columnName(sheet.columnCount||1)}${sheet.rowCount||1}"`);zip.file(file,xml);}
    let workbook=await zip.file('xl/workbook.xml').async('string');workbook=workbook.replace(/<calcPr\b[^>]*\/>/,'<calcPr calcId="171027" fullCalcOnLoad="1" forceFullCalc="1"/>');zip.file('xl/workbook.xml',workbook);
    // Cached charts/pivots are preserved; Excel refreshes them from their linked cells.
    // Calculation-chain ordering is invalid after formula changes and is optional.
    if(zip.file('xl/calcChain.xml')){zip.remove('xl/calcChain.xml');let rels=await zip.file('xl/_rels/workbook.xml.rels').async('string');zip.file('xl/_rels/workbook.xml.rels',rels.replace(/<Relationship\b[^>]*Type=["'][^"']*\/calcChain["'][^>]*\/>/g,''));let types=await zip.file('[Content_Types].xml').async('string');zip.file('[Content_Types].xml',types.replace(/<Override\b[^>]*PartName=["']\/xl\/calcChain.xml["'][^>]*\/>/g,''));}
    const out=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}),next=await JSZip.loadAsync(out),changedParts=[];for(const file of Object.values(next.files).filter(f=>!f.dir)){const old=zip.file(file.name);if(!old||hash(await old.async('nodebuffer'))!==hash(await file.async('nodebuffer')))throw Error('ZIP serialization changed a part unexpectedly.');}
    const original=await JSZip.loadAsync(bytes);for(const file of Object.values(original.files).filter(f=>!f.dir)){const nextFile=next.file(file.name);if(!nextFile||hash(await file.async('nodebuffer'))!==hash(await nextFile.async('nodebuffer')))changedParts.push(file.name);}
    return {bytes:out,changes,sourceSha256:beforeHash,changedParts,refreshRequired:refreshed.unsupported.length>0,unrefreshedObjects:refreshed.unsupported};
}
