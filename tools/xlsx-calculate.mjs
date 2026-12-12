import FormulaParser from 'fast-formula-parser';
import {columnName,cellPosition} from './xlsx-contract.mjs';
export const XLSX_FUNCTIONS = ['SUM','AVERAGE','MIN','MAX','COUNT','COUNTA','IF','IFERROR','IFNA','ROUND','ROUNDUP','ROUNDDOWN','ABS','AND','OR','NOT','SUMIF','COUNTIF','SUMPRODUCT','INDEX','MATCH','VLOOKUP','HLOOKUP','DATE','YEAR','MONTH','DAY','CONCAT','CONCATENATE','LEN','LEFT','RIGHT','MID','TRIM','LOWER','UPPER','ISBLANK','ISNUMBER','ISTEXT','TRUE','FALSE'];
export function calculateWorkbook(book,{strict=false}={}) {
    const {FormulaError}=FormulaParser,allowed=new Set(XLSX_FUNCTIONS),cache=new Map(),visiting=new Set(),cyclic=new Set(),errors=[],parsers=new Map();
    let steps=0,count=0;const start=Date.now();
    const tick=()=>{if(++steps>2000000||Date.now()-start>5000)throw Error('Workbook calculation budget exceeded.');};
    const sheetByName=name=>book.worksheets.find(s=>s.name.toLowerCase()===name?.toLowerCase());
    const value=(name,row,col)=>{
        tick();if(row<1||col<1||row>1048576||col>16384)return FormulaError.REF;
        const sheet=sheetByName(name);if(!sheet)return FormulaError.REF;
        const key=sheet.id+':'+row+':'+col;if(cache.has(key))return cache.get(key);
        if(visiting.has(key)||visiting.size>256){for(const item of visiting)cyclic.add(item);return new FormulaError('#REF!','Circular or excessive formula dependency.');}
        const cell=sheet.findCell(row,col);if(!cell)return null;
        const formula=cell.type===6?cell.formula:undefined;
        if(!formula){const v=cell.value;return v instanceof Date?(v.getTime()-Date.UTC(1899,11,30))/86400000-(book.properties.date1904?1462:v.getTime()<Date.UTC(1900,2,1)?1:0):v?.error?new FormulaError(v.error):v?.richText?v.richText.map(r=>r.text).join(''):v?.text??v??null;}
        visiting.add(key);let result;
        try {
            if(++count>20000||formula.length>2048||/[\[\]{}]/.test(formula))throw new FormulaError('#NAME?','Unsupported or oversized formula syntax.');
            const cleaned=formula.replace(/"(?:[^"]|"")*"|'(?:[^']|'')*'/g,'');
            for(const m of cleaned.matchAll(/([A-Z_][A-Z0-9_.]*)\s*\(/gi))if(!allowed.has(m[1].toUpperCase()))throw new FormulaError('#NAME?','Unsupported function: '+m[1]);
            if((cleaned.match(/\(/g)??[]).length>64)throw new FormulaError('#VALUE!','Formula nesting exceeds limits.');
            // Pool by sheet/depth: nested callbacks never reuse an active parser.
            const parserKey=sheet.id+':'+visiting.size;
            let parser=parsers.get(parserKey);
            if(!parser){parser=new FormulaParser({
                onCell:ref=>value(ref.sheet??sheet.name,ref.row,ref.col),
                onRange:ref=>{const target=sheetByName(ref.sheet??sheet.name);if(!target)throw FormulaError.REF;const endRow=Math.min(ref.to.row,target.rowCount||1),endCol=Math.min(ref.to.col,target.columnCount||1);if((endRow-ref.from.row+1)*(endCol-ref.from.col+1)>200000)throw new FormulaError('#VALUE!','Referenced range exceeds limits.');const rows=[];for(let r=ref.from.row;r<=endRow;r++){const row=[];for(let c=ref.from.col;c<=endCol;c++)row.push(value(target.name,r,c));rows.push(row);}return rows.length?rows:[[null]];},
                onVariable:()=>{throw new FormulaError('#NAME?','Named ranges are not calculated in this version.');}
            });
            const countNonempty=v=>Array.isArray(v)?v.reduce((n,x)=>n+countNonempty(x),0):v&&typeof v==='object'&&'value'in v?v.omitted?0:countNonempty(v.value):v===null||v===undefined?0:1;
            parser.functions.COUNTA=(...args)=>countNonempty(args);
            parser.functions.UPPER=arg=>FormulaParser.FormulaHelpers.accept(arg,FormulaParser.Types.STRING).toUpperCase();
            parser.functions.TRIM=arg=>FormulaParser.FormulaHelpers.accept(arg,FormulaParser.Types.STRING).replace(/^ +| +$/g,'').replace(/ +/g,' ');
            for(const name of ['MIN','MAX'])parser.functions[name]=(...args)=>{
                const numbers=[];FormulaParser.FormulaHelpers.flattenParams(args,FormulaParser.Types.NUMBER,true,(item,info)=>{if(info.isLiteral||typeof item==='number')numbers.push(item);});
                return numbers.length?numbers.reduce((a,b)=>name==='MIN'?Math.min(a,b):Math.max(a,b)):0;
            };
            parser.functions.MATCH=(lookup,array,mode)=>{
                const h=FormulaParser.FormulaHelpers,target=h.accept(lookup),kind=mode?h.accept(mode,FormulaParser.Types.NUMBER):1;
                if(kind!==0||typeof target==='string'&&/[?*~]/.test(target))throw new FormulaError('#VALUE!','MATCH supports exact literal lookup with match_type 0 in this version.');
                const rows=array?.value;if(!Array.isArray(rows))throw FormulaError.NA;
                if(rows.length>1&&rows[0]?.length>1)throw FormulaError.NA;
                const values=rows.flat();const at=values.findIndex(v=>typeof target==='string'&&typeof v==='string'?v.toLowerCase()===target.toLowerCase():v===target);
                return at<0?FormulaError.NA:at+1;
            };
            parser.functions=Object.fromEntries(Object.entries(parser.functions).filter(([name])=>allowed.has(name)));
            // The upstream numeric aggregators skip nonnumeric range values,
            // including FormulaError objects. Excel propagates these errors.
            const firstError=v=>v instanceof FormulaError?v:Array.isArray(v)?v.map(firstError).find(Boolean):v&&typeof v==='object'&&'value'in v?firstError(v.value):undefined;
            for(const name of ['SUM','AVERAGE','MIN','MAX','SUMPRODUCT','AND','OR']){
                const original=parser.functions[name];if(original)parser.functions[name]=(...args)=>firstError(args)??original(...args);
            }
            if(book.properties.date1904){
                const date=parser.functions.DATE;parser.functions.DATE=(...args)=>{const result=date(...args);return typeof result==='number'?result-1462:result;};
                for(const name of ['YEAR','MONTH','DAY']){const original=parser.functions[name];parser.functions[name]=(arg,...rest)=>original(typeof arg?.value==='number'?{...arg,value:arg.value+1462}:arg,...rest);}
            }
            parsers.set(parserKey,parser);}
            result=parser.parse(formula,{sheet:sheet.name,row,col});
            if(cyclic.has(key))result=new FormulaError('#REF!','Circular formula dependency.');
            if(typeof result==='number'&&!Number.isFinite(result))result=FormulaError.NUM;
            if(Array.isArray(result)||result&&typeof result==='object'&&!(result instanceof FormulaError))result=FormulaError.VALUE;
        } catch(error){if(!(error instanceof FormulaError)&&/budget/.test(error.message))throw error;result=error instanceof FormulaError?error:new FormulaError('#VALUE!',String(error.message));}
        visiting.delete(key);cache.set(key,result);
        if(result instanceof FormulaError)errors.push({sheet:sheet.name,cell:columnName(col)+row,error:result.error,reason:result.message||result.error});
        return result;
    };
    const calculated=[];
    for(const sheet of book.worksheets)sheet.eachRow(row=>row.eachCell(cell=>{if(cell.type===6){const pos=cellPosition(cell.address),cached=cell.result,result=value(sheet.name,pos.row,pos.col);calculated.push({sheet:sheet.name,cell:cell.address,cached,result:result instanceof FormulaError?{error:result.error}:result});}}));
    if(strict&&errors.length)throw Error('Formula calculation failed: '+JSON.stringify(errors.slice(0,8)));
    for(const item of calculated){const cell=book.getWorksheet(item.sheet).getCell(item.cell);cell.value={formula:cell.formula,result:item.result??0};}
    return {engine:'fast-formula-parser 1.0.19; bounded supported subset',formulas:calculated.length,errors,calculated,complete:errors.length===0};
}
