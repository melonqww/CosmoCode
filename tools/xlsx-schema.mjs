import {designProperties,sheetDesignProperties,editTool,validateAdvanced} from './xlsx-advanced-contract.mjs';
import {XLSX_LIMITS} from './xlsx-contract.mjs';
const cellSchema={anyOf:[{type:['string','number','boolean','null']},{type:'object',properties:{value:{type:['string','number','boolean','null']},formula:{type:'string',maxLength:2048},date:{type:'string',description:'ISO date, e.g. 2026-12-11.'},numFmt:{type:'string',maxLength:100},hyperlink:{type:'string',maxLength:2000}},oneOf:[{required:['value']},{required:['formula']},{required:['date']}],additionalProperties:false}]};
const tool=(name,description,properties,required=[])=>({type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false}}});
export function spreadsheetTools(config){
    if(config.xlsx!==true)return [];
    return [tool('create_spreadsheet','Create XLSX. Custom data: pass sheets as a real JSON array (never a string), e.g. [{"name":"Data","rows":[["Item","Total"],["A",{"formula":"SUM(B2:B4)"}]]}]. Formulas MUST be {"formula":"..."} objects, NEVER "=..." strings. For ready budget/inventory/project templates use template + language (en/ru) and OMIT sheets. Formulas use English Excel names and recalculate before saving.',{
        ...designProperties,title:{type:'string',maxLength:180},name:{type:'string',maxLength:100},sheets:{type:'array',minItems:1,maxItems:32,items:{type:'object',properties:{...sheetDesignProperties,name:{type:'string',maxLength:31},rows:{type:'array',description:'Real JSON array of row arrays, including header row. Example: [["Code","Total"],["0012",{"formula":"2*1200"}]].',minItems:1,maxItems:20000,items:{type:'array',maxItems:200,items:cellSchema}},columns:{type:'array',maxItems:200,items:{type:'object',properties:{width:{type:'number',minimum:4,maximum:80},numFmt:{type:'string',maxLength:100}},additionalProperties:false}},freezeHeader:{type:'boolean'},filter:{type:'boolean'}},required:['name','rows'],additionalProperties:false}}
    },[]),tool('read_spreadsheet','Read a project XLSX path (requires files access) OR a generated documentId UUID. An xlsx-hash attachment ID is not a documentId. Omit sheet for overview, then request exact sheet plus range (A1:D20) or query. offset/textOffset continue bounded cell results. Formula and cached value are distinct; supported formulas recalculate in memory without changing the source.',{
        path:{type:'string'},documentId:{type:'string'},history:{type:'boolean',description:'Read generated version history; offset continues change records.'},sheet:{type:'string'},range:{type:'string'},aggregate:{type:'string',enum:['sum','average','min','max','count','counta']},field:{type:'string',enum:['value','formula','cachedValue']},query:{type:'string',maxLength:180},offset:{type:'integer',minimum:0},textOffset:{type:'integer',minimum:0}
    }),editTool].map(t=>{if(t.function.name==='create_spreadsheet')t.function.parameters.oneOf=[{required:['sheets']},{required:['template']}];if(t.function.name==='read_spreadsheet')t.function.parameters.oneOf=[{required:['path']},{required:['documentId']}];return t;});
}
export function validateWorkbookArgs(args){
    validateAdvanced(args);
    if(args.template){if(!designProperties.template.enum.includes(args.template)||args.sheets)throw Error('Choose a valid template OR sheets.');return args;}
    if(!Array.isArray(args.sheets)||!args.sheets.length||args.sheets.length>XLSX_LIMITS.sheets)throw Error(typeof args.sheets==='string'?'sheets must be a real JSON array of 1–32 worksheets, not a string (check that all strings/quotes inside rows are valid JSON).':'sheets must be an array of 1–32 worksheets.');
    const names=new Set();let cells=0,textCharacters=0;
    for(const [i,s] of args.sheets.entries()){
        if(!s||typeof s.name!=='string'||!s.name.trim()||s.name.length>31||/[\\/*?:\[\]\x00-\x1f]/.test(s.name)||/^'|'$/.test(s.name)||names.has(s.name.toLowerCase()))throw Error('Worksheet names must be unique, nonempty Excel names up to 31 characters.');
        names.add(s.name.toLowerCase());
        if(!Array.isArray(s.rows)||!s.rows.length||s.rows.length>20000||s.rows.some(r=>!Array.isArray(r)||r.length>200))throw Error('rows must be an array of row arrays, including headers. Example: [["Code","Total"],["0012",{formula:"2*1200"}]]. Up to 20000 rows and 200 columns.');
        for(const row of s.rows)for(const cell of row){
            if(++cells>XLSX_LIMITS.cells)throw Error('Workbook exceeds 200000 input cells.');
            textCharacters+=typeof cell==='string'?cell.length:cell&&typeof cell==='object'?String(cell.formula??cell.value??cell.date??'').length:0;
            if(textCharacters>4000000)throw Error('Workbook input text exceeds 4 million characters.');
            if(cell===null||typeof cell==='boolean'||typeof cell==='number'&&Number.isFinite(cell))continue;
            if(typeof cell==='string'){if(cell.length>32767)throw Error('Cell text exceeds Excel limits.');if(cell.startsWith('='))throw Error('Formula cells must be JSON objects: {"formula":"SUM(A2:A5)"} (never "=..." strings; keep valid JSON quotes in rows). For literal text starting with = use {"value":"=text"}.');continue;}
            if(!cell||typeof cell!=='object'||Array.isArray(cell)||['value','formula','date'].filter(k=>Object.hasOwn(cell,k)).length!==1)throw Error('Use a typed value, {value}, {formula}, or {date} cell.');
            if(cell.formula!==undefined&&(typeof cell.formula!=='string'||!cell.formula.trim()||cell.formula.length>2048))throw Error('formula must be a nonempty string up to 2048 characters.');
            if(cell.date!==undefined&&(typeof cell.date!=='string'||!/^\d{4}-\d{2}-\d{2}(?:T.*Z)?$/.test(cell.date)||!Number.isFinite(Date.parse(cell.date))||new Date(cell.date).toISOString().slice(0,10)!==cell.date.slice(0,10)))throw Error('date must be a valid ISO date.');
            if(Object.hasOwn(cell,'value')&&!(cell.value===null||typeof cell.value==='string'&&cell.value.length<=32767||typeof cell.value==='boolean'||typeof cell.value==='number'&&Number.isFinite(cell.value)))throw Error('Invalid cell value.');
            if(cell.hyperlink!==undefined&&(typeof cell.value!=='string'||typeof cell.hyperlink!=='string'||! /^(https?:\/\/|mailto:|#)/i.test(cell.hyperlink)||cell.hyperlink.length>2000))throw Error('Hyperlinks require a text value and HTTP/HTTPS/mailto or workbook # target.');
            if(cell.numFmt!==undefined&&(typeof cell.numFmt!=='string'||cell.numFmt.length>100))throw Error('numFmt must be a format string up to 100 characters.');
        }
        if(s.columns!==undefined&&(!Array.isArray(s.columns)||s.columns.length>200||s.columns.some(c=>!c||c.width!==undefined&&(!Number.isFinite(c.width)||c.width<4||c.width>80)||c.numFmt!==undefined&&(typeof c.numFmt!=='string'||c.numFmt.length>100))))throw Error('Invalid column width or number format.');
    }
    return args;
}
