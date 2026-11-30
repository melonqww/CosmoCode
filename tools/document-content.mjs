import {marked} from 'marked';
export function textOf(tokens=[]) {return tokens.map(t=>t.tokens?textOf(t.tokens):t.type==='br'?'\n':t.text??'').join('');}
export function inline(tokens=[],style={}) {
 return tokens.flatMap(t=>t.type==='strong'?inline(t.tokens,{...style,bold:true}):t.type==='em'?inline(t.tokens,{...style,italics:true}):t.type==='link'?inline(t.tokens,style):[{text:t.tokens?textOf(t.tokens):t.type==='br'?'\n':t.text??'',...style}]);
}
export function blocks(content) {
 const tokens=marked.lexer(content,{gfm:true});let count=0;
 function visit(items,depth=0){if(depth>12)throw new Error('Слишком глубокая вложенность документа.');return items.flatMap(t=>{
  if(++count>3000)throw new Error('Слишком много элементов документа.');
  if(t.type==='space')return [];
  if(t.type==='heading')return [{kind:'heading',level:t.depth,runs:inline(t.tokens)}];
  if(t.type==='paragraph'||t.type==='text')return [{kind:'paragraph',runs:inline(t.tokens??marked.Lexer.lexInline(t.text))}];
  if(t.type==='code')return [{kind:'code',runs:[{text:t.text}]}];
  if(t.type==='list')return t.items.flatMap((item,index)=>[{kind:'paragraph',runs:[{text:t.ordered?`${(t.start||1)+index}. `:'• '},...inline(marked.Lexer.lexInline(item.text))]}]);
  if(t.type==='blockquote')return visit(t.tokens,depth+1);
  if(t.type==='table')return [{kind:'table',rows:[t.header,...t.rows].map(row=>row.map(cell=>inline(cell.tokens)))}];
  if(t.type==='hr')return [{kind:'paragraph',runs:[{text:'—'}]}];
  if(t.type==='html')throw new Error('Используйте Markdown вместо HTML.');
  return [{kind:'paragraph',runs:[{text:t.raw??''}]}];
 });}return visit(tokens);
}

export function planMarkdownSlides(title,items){
 let heading=title,body=[],explicitHeading=false;const result=[];
 const emit=()=>{if(!body.length&&!explicitHeading)return;if(result.length>=120)throw Error('Презентация превышает 120 слайдов. Сократите содержимое.');result.push({title:heading,body:body.join('\n\n')});body=[];explicitHeading=false;};
 for(const item of items){if(item.kind==='heading'){emit();heading=textOf(item.runs);explicitHeading=true;}else{const text=item.kind==='table'?item.rows.map(row=>row.map(runs=>textOf(runs)).join(' | ')).join('\n'):textOf(item.runs);for(let offset=0;offset<text.length;offset+=950){const part=text.slice(offset,offset+950);if(body.join('\n\n').length+part.length>1050)emit();body.push(part);}}}
 emit();if(!result.length)result.push({title,body:title});return result;
}
export function presentationSlideCount(args){if(Array.isArray(args.slides))return args.slides.length;if(typeof args.content==='string')return planMarkdownSlides(args.title??'Документ',blocks(args.content)).length;return 0;}
