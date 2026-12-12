import assert from 'node:assert/strict';
import {mkdir, writeFile, copyFile, rm} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {readOfficeDocument} from '../document-reader.mjs';
import {indexPdf} from '../pdf-source.mjs';
import {pdfOverview, pdfTool, readPdfSource} from '../pdf-contract.mjs';
const root = path.resolve('Architecture/validation/pdf-read');
await mkdir(root, {recursive: true});
const literal = s => '(' + s.replace(/[\\()]/g, '\\$&') + ')';
const unicode = s => '<FEFF' + [...s].map(c => c.charCodeAt(0).toString(16).padStart(4, '0')).join('') + '>';
async function fixture(name, pages) {
    const objects = ['', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    const pageIds = [], fields = [];
    for (const page of pages) {
        const pageId = objects.length + 1; pageIds.push(pageId); objects.push('');
        const contentId = objects.length + 1;
        const content = page.lines ? page.lines.map((line,index)=>'BT /F1 10 Tf 30 '+(800-index*12)+' Td '+literal(line)+' Tj ET').join('\n') : page.text ? 'BT /F1 12 Tf 30 100 Td ' + literal(page.text) + ' Tj ET' : '';
        objects.push(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
        const annotations = [];
        for (const field of page.fields ?? []) {
            const id = objects.length + 1; fields.push(id); annotations.push(id);
            objects.push(`<< /Type /Annot /Subtype /Widget /FT /Tx /T ${literal(field.name)} /V ${unicode(field.value)} /Ff ${field.password ? 8192 : 0} /Rect [30 40 200 65] /P ${pageId} 0 R /DA (/F1 12 Tf 0 g) >>`);
        }
        objects[pageId - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.lines?'600 840':'300 150'}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R /Annots [${annotations.map(id => id + ' 0 R').join(' ')}] >>`;
    }
    objects[0] = `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fields.map(id => id + ' 0 R').join(' ')}] /DR << /Font << /F1 3 0 R >> >> >> >>`;
    objects[1] = `<< /Type /Pages /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] /Count ${pages.length} >>`;
    let pdf = '%PDF-1.4\n'; const offsets = [0];
    for (const [index, object] of objects.entries()) {offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;}
    const xref = Buffer.byteLength(pdf);
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n ').join('\n')}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const file = path.join(root, name); await writeFile(file, pdf); return file;
}
const file = await fixture('mixed.pdf', [
    {text: 'COSMO PDF RESOURCE CHECK'}, {},
    {fields: [{name: 'Customer', value: 'Иван Петров'}, {name: 'Secret', value: 'DO_NOT_EXPOSE', password: true}]},
]);
const result = await readOfficeDocument(file);
assert(result.text.includes('COSMO PDF RESOURCE CHECK'));
assert(result.text.includes('Customer: Иван Петров'));
assert(!result.text.includes('DO_NOT_EXPOSE'));
assert.equal(result.totalUnits, 3); assert.equal(result.readUnits, 3); assert.equal(result.truncated, false);
assert(result.warnings.some(w => w.includes('страницах: 2.') && w.includes('OCR')));
console.log('PASS PDF text and Cyrillic form values; password exclusion; page-specific unread-text warnings');
const ranged = await readOfficeDocument(file, {start: 3, count: 1});
assert(ranged.text.includes('Иван Петров')); assert(!ranged.text.includes('COSMO PDF'));
assert(!ranged.warnings.some(w => w.includes('OCR')));
const first = await readOfficeDocument(file, {count: 1});
assert.equal(first.truncated, true); assert.equal(first.readUnits, 1);
assert(first.warnings.some(w => w.includes('start=2')));
await assert.rejects(() => readOfficeDocument(file, {start: 4}), /Страница вне PDF/);
await assert.rejects(() => readOfficeDocument(file, {count: 101}), /Некорректный диапазон/);
const broken = path.join(root, 'broken.pdf'); await writeFile(broken, 'not a PDF');
await assert.rejects(() => readOfficeDocument(broken), /PDF повреждён/);
console.log('PASS PDF ranges, continuation warnings, and invalid-file diagnostics');
const largeFile = await fixture('large.pdf', Array.from({length:120}, (_,index)=>({lines:Array.from({length:58},(_,line)=>index===112&&line===37?'NEBULA shutdown code VIOLET-9362 revision C.':'Routine inventory record: inspect equipment and record the weekly status.')})));
const indexed = await indexPdf(largeFile);
assert(indexed.totalChars>60000);
assert.equal(indexed.totalPages,120);
const search = readPdfSource(indexed,{query:'NEBULA shutdown'});
assert(search.matches.some(match=>match.page===113 && match.text.includes('VIOLET-9362')));
assert(JSON.stringify(search).length<2400);
assert(readPdfSource(indexed,{page:113},true).text.length<=1600);
assert(readPdfSource(indexed,{page:113},false).text.length<=3200);
assert(readPdfSource(indexed,{page:113,query:'NEBULA'}).text.includes('VIOLET-9362'));
assert(JSON.stringify(pdfOverview(indexed)).length<1400);
assert(!JSON.stringify(pdfOverview(indexed)).includes('VIOLET-9362'));
assert.throws(()=>readPdfSource(indexed,{page:121}),/Page outside PDF/);
assert.throws(()=>readPdfSource(indexed,{page:1,offset:-1}),/Offset/);
assert.throws(()=>readPdfSource(indexed,{view:true}),/Specify page/);
assert(!/[А-Яа-яЁё]/.test(pdfTool([indexed]).function.description));
assert(!/[А-Яа-яЁё]/.test(pdfOverview(indexed).instructions));
const noisy={...indexed,warnings:Array.from({length:500},(_,i)=>'Unread page '+i)};
assert(pdfOverview(noisy).warnings.length<=7);
assert(readPdfSource(noisy,{query:'NEBULA'}).warnings.length<=7);
const fields = await indexPdf(file);
assert(fields.pages[2].text.includes('Иван Петров'));
assert(!JSON.stringify(fields).includes('DO_NOT_EXPOSE'));
console.log('PASS 120-page PDF uses bounded search and model-specific chunks, English instructions, and capped warnings');
// Use the adapter staging action before converting its output to actual model messages.
const staging = path.join(os.tmpdir(), 'CosmoCode-document-imports'); await mkdir(staging, {recursive: true});
const id = process.pid + '-' + Date.now(), staged = path.join(staging, id + '.pdf');
await copyFile(file, staged); let extracted;
try {
    const adapter = path.resolve(process.env.COSMOCODE_PDF_TEST_ADAPTER || 'tools/adapter.mjs');
    const node = process.env.COSMOCODE_PDF_TEST_NODE || process.execPath;
    const response = JSON.parse(execFileSync(node, [adapter], {input: JSON.stringify({action: 'extract_attachment', id, format: 'pdf'}), encoding: 'utf8', windowsHide: true}));
    assert.equal(response.ok, true); extracted = response.result; assert(extracted.text.includes('Иван Петров'));
} finally {await rm(staged, {force: true});}
const bundle = path.join(root, 'context.mjs');
await build({stdin: {contents: "export {toInferenceMessages} from './src/lib/localInference';", resolveDir: process.cwd()}, outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external', plugins: [{name: 'labels', setup(b) {
    b.onResolve({filter: /(^|\/)i18n$/}, () => ({path: 'labels', namespace: 'fixture'}));
    b.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({loader: 'js', contents: 'export const t=s=>s;'}));
}}]});
const {toInferenceMessages} = await import(pathToFileURL(bundle).href);
const messages = toInferenceMessages([{role: 'user', text: 'Read this document', attachments: [{name: 'mixed.pdf', type: 'application/pdf', dataUrl: 'data:application/pdf;base64,JVBERg==', extractedText: extracted.text, documentInfo: extracted}]}]);
const context = JSON.stringify(messages);
assert(context.includes('Иван Петров')); assert(context.includes('COSMO PDF RESOURCE CHECK'));
assert(context.includes('No readable text on page 2')); assert(!context.includes('DO_NOT_EXPOSE'));
console.log('PASS staged PDF text reaches real model context with unread-page warnings');
