import {stat,realpath,readFile} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
const mutations=new Set(['write_file','edit_file','create_directory','delete_path','create_document','edit_document','create_spreadsheet','edit_spreadsheet','convert_document','place_saved_image']);
async function hashFile(file){const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');}
export async function verifyToolResult(input,result){
 if(input.action!=='execute'||!mutations.has(input.name)||result?.isError===true||result?.error!=null)return result;
 if(input.args?.dryRun===true)return {...result,verification:{status:'verified',kind:'preview',changed:false}};
 if(result?.pendingPdf===true)return result; // WebView2 verifies the finalized binary in Rust.
 try{
  if(input.name==='place_saved_image'||input.name==='create_document'||input.name==='edit_document'||input.name==='create_spreadsheet'||input.name==='edit_spreadsheet'||input.name==='convert_document'){
   const artifact=result?.artifact;if(!artifact||!/^[0-9a-f-]{36}$/i.test(artifact.id)||!['docx','pptx','xlsx','csv','tsv'].includes(artifact.format))throw Error('Document did not return a valid artifact');
   const base=await realpath(input.documentDir),folder=await realpath(path.join(base,artifact.id));if(path.dirname(folder).toLowerCase()!==base.toLowerCase())throw Error('Document is outside its storage');
   const file=await realpath(path.join(folder,'document.'+artifact.format));if(path.dirname(file).toLowerCase()!==folder.toLowerCase())throw Error('Document file is outside its storage');
   const info=await stat(file);if(!info.isFile()||info.size<=0||info.size>25*1024*1024||info.size!==artifact.size)throw Error('Document size does not match its artifact');
   if(['csv','tsv'].includes(artifact.format)){const {parseDelimited}=await import('./delimited.mjs');parseDelimited(await readFile(file),{delimiter:result.conversion?.delimiter??(artifact.format==='tsv'?'\t':',')});return {...result,verification:{status:'verified',kind:'delimited-table',format:artifact.format,size:info.size}};}
   const {default:JSZip}=await import('jszip');const zip=await JSZip.loadAsync(await readFile(file));const entry=artifact.format==='docx'?'word/document.xml':artifact.format==='xlsx'?'xl/workbook.xml':'ppt/presentation.xml';
   if(artifact.format==='docx'){
    const {openDocx}=await import('./docx-source.mjs');await openDocx(await readFile(file));
    const mammoth=await import('mammoth');await mammoth.extractRawText({buffer:await readFile(file)},{externalFileAccess:false});
   }
   const required=zip.file(entry),types=zip.file('[Content_Types].xml');if(!required||!types)throw Error('Document container is missing required parts');
   if(artifact.format==='xlsx'){const {verifyWorkbook}=await import('./spreadsheets.mjs');await verifyWorkbook(await readFile(file));}
   if(artifact.format==='pptx'){const {verifyPresentation}=await import('./presentation-verify.mjs');await verifyPresentation(zip,result.presentation);}
   if(!(await required.async('string')).includes(artifact.format==='docx'?'document':artifact.format==='xlsx'?'workbook':'presentation'))throw Error('Document main part is invalid');
   return {...result,verification:{status:'verified',kind:'document-container',format:artifact.format,size:info.size}};
  }
  const target=path.resolve(input.roots[0],input.args.path);
  if(input.name==='delete_path'){
   try{await stat(target);throw Error('Deleted path still exists');}catch(error){if(error.code!=='ENOENT')throw error;}
  }else{
   const info=await stat(target);if(input.name==='create_directory'?!info.isDirectory():!info.isFile())throw Error('Expected filesystem result does not exist');
   if(input.name==='write_file'){
    const expected=createHash('sha256').update(input.args.content,'utf8').digest('hex');if(await hashFile(target)!==expected)throw Error('Written content differs from the requested content');
   }
  }
  return {...result,verification:{status:'verified',kind:input.name==='write_file'?'file-content':input.name==='edit_file'?'file-exists':'filesystem-state',path:target}};
 }catch(error){return {...result,isError:true,error:'Result verification failed: '+String(error.message??error),resultMayHaveChanged:true,verification:{status:'failed'}};}
}
