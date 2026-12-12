import {XMLParser} from 'fast-xml-parser';
import JSZip from 'jszip';
import path from 'node:path';
import {buildPivotSheets,addWorkbookObjects,xmlEscape} from './xlsx-objects.mjs';
import {cellRange,columnName} from './xlsx-contract.mjs';
const parse=new XMLParser({ignoreAttributes:false,removeNSPrefix:true}),list=v=>v===undefined?[]:Array.isArray(v)?v:[v];
export async function refreshWorkbookObjects(zip,book,sheetFiles){
 const specs=[],changed=[],unsupported=[];
 for(const part of Object.values(zip.files).filter(f=>/^xl\/pivotTables\/pivotTable\d+\.xml$/.test(f.name))){
  const pivot=parse.parse(await part.async('string')).pivotTableDefinition,id=Number(/(\d+)\.xml$/.exec(part.name)[1]);
  if(!/^CosmoPivot\d+$/.test(pivot['@_name'])||list(pivot.rowFields?.field).length!==1||list(pivot.dataFields?.dataField).length!==1||pivot.colFields||pivot.pageFields){unsupported.push(part.name);continue;}
  const cacheFile=`xl/pivotCache/pivotCacheDefinition${id}.xml`;if(!zip.file(cacheFile)){unsupported.push(part.name);continue;}
  const cache=parse.parse(await zip.file(cacheFile).async('string')).pivotCacheDefinition,source=cache.cacheSource?.worksheetSource,range=cellRange(source['@_ref']),metric=list(pivot.dataFields.dataField)[0];let targetSheet;
  for(const [name,file] of sheetFiles){const relFile=path.posix.dirname(file)+'/_rels/'+path.posix.basename(file)+'.rels',rels=zip.file(relFile);if(rels&&list(parse.parse(await rels.async('string')).Relationships.Relationship).some(r=>path.posix.normalize(path.posix.dirname(file)+'/'+r['@_Target'])===part.name))targetSheet=name;}
  if(!targetSheet){unsupported.push(part.name);continue;}
  specs.push({_id:id,_previousRows:cellRange(pivot.location['@_ref']).to.row,sourceSheet:source['@_sheet'],range:source['@_ref'],rowColumn:columnName(range.from.col+Number(list(pivot.rowFields.field)[0]['@_x'])),valueColumn:columnName(range.from.col+Number(metric['@_fld'])),aggregate:metric['@_subtotal']??'sum',targetSheet});
 }
 if(specs.length){buildPivotSheets(book,specs,true);const refreshed=await JSZip.loadAsync(await addWorkbookObjects(Buffer.from(await book.xlsx.writeBuffer()),book,{pivots:specs}));for(const spec of specs){changed.push(...spec._changed);for(const name of [`xl/pivotCache/pivotCacheDefinition${spec._id}.xml`,`xl/pivotCache/pivotCacheRecords${spec._id}.xml`,`xl/pivotTables/pivotTable${spec._id}.xml`])zip.file(name,await refreshed.file(name).async('nodebuffer'));}}
 // Refresh only cache content of ordinary linked series; retain native chart markup.
 for(const part of Object.values(zip.files).filter(f=>/^xl\/charts\/[^/]+\.xml$/.test(f.name))){let xml=await part.async('string');for(const kind of ['num','str']){const regex=new RegExp(`<((?:[\\w.-]+:)?)${kind}Ref\\b[^>]*>[\\s\\S]*?<\\/\\1${kind}Ref>`,'g');xml=xml.replace(regex,(block,prefix)=>{const f=new RegExp(`<${prefix}f[^>]*>([\\s\\S]*?)<\\/${prefix}f>`).exec(block);if(!f)return block;const formula=parse.parse('<v>'+f[1]+'</v>').v,m=/^(?:'((?:[^']|'')+)'|([^!]+))!(\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?)$/.exec(formula);if(!m){unsupported.push(part.name);return block;}const sheet=book.getWorksheet((m[1]??m[2]).replaceAll("''","'"));if(!sheet){unsupported.push(part.name);return block;}let range=cellRange(m[3]);const owned=specs.find(p=>p.targetSheet===sheet.name);if(owned&&range.from.row===2&&range.to.row===owned._previousRows&&range.from.col===range.to.col&&range.from.col<=2){const nextRange=columnName(range.from.col)+'2:'+columnName(range.to.col)+(owned._groups.length+1),nextFormula=formula.replace(m[3],nextRange);block=block.replace(f[1],xmlEscape(nextFormula));range=cellRange(nextRange);}
if(range.from.col!==range.to.col||range.to.row-range.from.row>999){unsupported.push(part.name);return block;}const values=[];for(let r=range.from.row;r<=range.to.row;r++){const c=sheet.getCell(r,range.from.col),v=c.type===6?c.result:c.value?.text??c.value;values.push(kind==='num'?typeof v==='number'?v:0:v??'');}const cache=`<${prefix}${kind}Cache>${kind==='num'?`<${prefix}formatCode>General</${prefix}formatCode>`:''}<${prefix}ptCount val="${values.length}"/>${values.map((v,i)=>`<${prefix}pt idx="${i}"><${prefix}v>${xmlEscape(v)}</${prefix}v></${prefix}pt>`).join('')}</${prefix}${kind}Cache>`;const cacheRegex=new RegExp(`<${prefix}${kind}Cache\\b[^>]*>[\\s\\S]*?<\\/${prefix}${kind}Cache>`);return cacheRegex.test(block)?block.replace(cacheRegex,cache):block.replace(`</${prefix}${kind}Ref>`,cache+`</${prefix}${kind}Ref>`);});}zip.file(part.name,xml);}
 return {changed,unsupported:[...new Set(unsupported)]};
}
