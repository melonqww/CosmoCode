import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {readOfficeDocument} from '../document-reader.mjs';
const root='tests/.pdf-runtime';await mkdir(root,{recursive:true});
const content='BT /F1 12 Tf 30 100 Td (COSMO PDF RESOURCE CHECK) Tj ET';
const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 150] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
let pdf='%PDF-1.4\n';const offsets=[0];
for(let index=0;index<objects.length;index++){offsets.push(Buffer.byteLength(pdf));pdf+=`${index+1} 0 obj\n${objects[index]}\nendobj\n`;}
const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n ').join('\n')}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
const file=root+'/resource-check.pdf';await writeFile(file,pdf);
const result=await readOfficeDocument(file);
assert(JSON.stringify(result).includes('COSMO PDF RESOURCE CHECK'));
console.log('PASS PDF.js reads a generated PDF using the real Windows resource paths');
