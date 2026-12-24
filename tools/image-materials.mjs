// Narrow saved-image operation. Reuses the existing document snapshot/render pipeline.
import {executeDocument} from './documents.mjs';
import {loadDocument} from './document-storage.mjs';
import {imageReference,savedImagePath} from './saved-images.mjs';
import {blocks} from './markdown-content.mjs';
export async function placeSavedImage(input){
 let dispatched=false;
 try {
 const a=input.args??{};
 if(Object.keys(a).some(k=>!['imageId','targetId','targetKind','operation','index','caption','width'].includes(k))||!['insert','replace'].includes(a.operation)||typeof a.imageId!=='string'||!['document','note'].includes(a.targetKind))throw Error('Invalid saved-image operation.');
 if(a.targetKind!=='document')throw Error('Personal notes require the native note-file-block handler.');
 if(a.caption!==undefined&&(typeof a.caption!=='string'||a.caption.length>300||/[\r\n\x00-\x1f]/.test(a.caption)))throw Error('Caption must be one line up to 300 characters.');
 if(a.width!==undefined&&(!Number.isInteger(a.width)||a.width<80||a.width>1200))throw Error('Image width must be 80–1200 pixels.');
 const original=await loadDocument(input.documentDir,a.targetId);if(!['docx','pptx'].includes(original.format)||original.nativeEdits)throw Error('Only generated DOCX/PPTX with editable source are supported. Native-layout DOCX and PDF cannot be safely rebuilt.');
 const source=imageReference(a.imageId);await savedImagePath(input,source); // fail before creating anything
 const args={documentId:a.targetId};
 if(original.format==='docx'){
   const tokens=original.content.match(/^!\[[^\]\n]*\]\([^\n]*\)[ \t]*$/gm)??[],count=blocks(original.content,{images:true}).filter(b=>b.kind==='image').length;
   if(tokens.length!==count)throw Error('This DOCX image arrangement cannot be safely edited with the narrow tool.');
   const index=a.index===undefined?count+1:a.index;if(!Number.isInteger(index)||index<1||index>(a.operation==='replace'?count:count+1))throw Error('Image index does not exist in this artifact ('+count+' images). Use the latest returned artifact ID to retain earlier insertions; omit index to append.');
   const old=tokens[index-1],caption=a.caption===undefined&&a.operation==='replace'?(blocks(old,{images:true})[0]?.caption??''):a.caption??'',alt=caption||'Image';
   const escaped=s=>s.replace(/[\\"\[\]]/g,' ');const markup='!['+escaped(alt)+']('+source+' "'+escaped(caption)+'")';
   if(a.operation==='replace'){let seen=0;args.content=original.content.replace(/^!\[[^\]\n]*\]\([^\n]*\)[ \t]*$/gm,raw=>++seen===index?markup:raw);}
   else if(index<=count){let seen=0;args.content=original.content.replace(/^!\[[^\]\n]*\]\([^\n]*\)[ \t]*$/gm,raw=>++seen===index?markup+'\n\n'+raw:raw);}
   else args.content=original.content+'\n\n'+markup;
   const widths=[...(original.word?.imageWidths??Array(count).fill(0))];while(widths.length<count)widths.push(0);if(a.operation==='insert')widths.splice(index-1,0,a.width??0);else if(a.width!==undefined)widths[index-1]=a.width;args.word={...original.word,imageWidths:widths};
 } else {
   if(!Array.isArray(original.slides))throw Error('This presentation has no structured slide source. Use the existing full-slide editor rather than inventing a layout.');
   const slides=structuredClone(original.slides),index=a.index===undefined?slides.length+1:a.index;
   if(!Number.isInteger(index)||index<1||index>(a.operation==='replace'?slides.length:slides.length+1))throw Error('Slide index does not exist.');
   if(a.operation==='replace'){if(slides[index-1].layout!=='image')throw Error('The selected slide is not an image slide; its text will not be discarded.');slides[index-1].image={...slides[index-1].image,source,...(a.caption!==undefined?{caption:a.caption,alt:a.caption||'Image'}:{}),...(a.width!==undefined?{width:a.width}: {})};}
   else slides.splice(index-1,0,{title:a.caption??'Image',layout:'image',image:{source,alt:a.caption||'Image',caption:a.caption??'',...(a.width!==undefined?{width:a.width}:{})}});args.slides=slides;
 }
 dispatched=true;
 const result=await executeDocument({...input,name:'edit_document',args});return {...result,message:'Image placed in a new document version. The original artifact and other uses are unchanged.'};
 }catch(error){if(!dispatched)error.documentPreflight=true;throw error;}
}
