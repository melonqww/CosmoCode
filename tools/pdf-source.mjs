import {ocrInvocation} from './platform.mjs';
import { readFile, writeFile, mkdtemp, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import { createHash } from 'node:crypto';
const here = path.dirname(fileURLToPath(import.meta.url));
const exec = promisify(execFile), require = createRequire(import.meta.url), base = path.dirname(require.resolve('pdfjs-dist/package.json'));
const resource = name => path.join(base, name).replaceAll('\\', '/') + '/';
export async function indexPdf(file, options = {}) {
    if ((await stat(file)).size > 25 * 1024 * 1024)
        throw Error('PDF exceeds 25 MiB');
    const bytes = await readFile(file);
    if (bytes.length > 25 * 1024 * 1024)
        throw Error('PDF exceeds 25 MiB');
    const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, standardFontDataUrl: resource('standard_fonts'), cMapUrl: resource('cmaps'), cMapPacked: true, wasmUrl: resource('wasm'), verbosity: 0 });
    const pages = [];
    let totalChars = 0, ocrPages = 0;
    const warnings = [];
    const started = performance.now();
    try {
        const pdf = await task.promise;
        const start = options.page ?? 1;
        if (!Number.isInteger(start) || start < 1 || start > pdf.numPages)
            throw Error('Page outside PDF');
        const last = options.page ? start : Math.min(pdf.numPages, 500);
        for (let n = start; n <= last; n++) {
            const p = await pdf.getPage(n);
            const content = await p.getTextContent();
            let text = content.items.filter(i => typeof i.str === 'string').map(i => i.str + (i.hasEOL ? '\n' : ' ')).join('');
            const annotations = await p.getAnnotations({ intent: 'display' });
            const fields = annotations.filter(a => a.subtype === 'Widget' && ['Tx', 'Ch', 'Btn'].includes(a.fieldType) && !(a.fieldFlags & 8192)).map(a => ({ name: a.fieldName || a.alternativeText || 'Field', value: (Array.isArray(a.fieldValue) ? a.fieldValue : [a.fieldValue ?? '']).map(String).join(', ') })).filter(a => a.value.trim());
            if (fields.length)
                text += '\n[Form fields]\n' + fields.map(a => a.name + ': ' + a.value).join('\n');
            const operators = await p.getOperatorList();
            const images = operators.fnArray.filter(v => [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].includes(v)).length;
            let ocr = false, image;
            const deferredOcr = images > 0 && !options.page && ocrPages >= 32;
            if ((images && !deferredOcr) || options.view) {
                const { createCanvas } = await import('@napi-rs/canvas');
                const viewport = p.getViewport({ scale: Math.min(2, 1280 / Math.max(p.view[2] - p.view[0], p.view[3] - p.view[1])) }), canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
                await p.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
                if (options.view)
                    image = canvas.toBuffer('image/jpeg').toString('base64');
                if (images && !deferredOcr && options.ocr !== false) {
                    const temp = await mkdtemp(path.join(os.tmpdir(), 'CosmoCode-pdf-ocr-')), png = path.join(temp, 'page.png');
                    try {
                        await writeFile(png, canvas.toBuffer('image/png'));
                        const invocation = ocrInvocation(png, here);
                        const { stdout } = await exec(invocation.file, invocation.args, { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
                        const result = JSON.parse(stdout), candidates = Array.isArray(result) ? result : [result];
                        const chosen = candidates.sort((a, b) => (b.text.match(/[А-Яа-яЁё]/g)?.length ?? 0) - (a.text.match(/[А-Яа-яЁё]/g)?.length ?? 0))[0];
                        if (chosen?.text.trim()) {
                            text += '\n[OCR; possible recognition errors]\n' + chosen.text;
                            ocr = true;
                        }
                        else
                            warnings.push('No OCR text on page ' + n + '. Use visual page inspection.');
                    }
                    catch {
                        warnings.push('OCR unavailable on page ' + n + '. Check installed Windows OCR languages or inspect the page image.');
                    }
                    finally {
                        await rm(png, { force: true });
                        await rmdir(temp);
                    }
                    ocrPages++;
                }
            }
            if(!text.trim()&&!images)warnings.push('No readable text on page '+n+'. The page may be blank or need visual inspection.');
            const pagePartial = text.length > Math.max(0, 2000000 - totalChars);
            text = text.slice(0, Math.max(0, 2000000 - totalChars));
            totalChars += text.length;
            pages.push({ page: n, text, images, ocr, deferredOcr, partial: pagePartial, ...(image ? { image } : {}), readable: !!text.trim() });
            p.cleanup();
            if (totalChars >= 2000000) {
                warnings.push('Text index limited to 2000000 characters. Request a specific page for more.');
                break;
            }
        }
        if (last < pdf.numPages && !options.page)
            warnings.push('Only the first 500 pages are indexed. Request a specific page for more.');
        if (pages.some(p => p.deferredOcr))
            warnings.push('OCR is deferred after 32 image pages; request a specific page to recognize it.');
        return { version: 1, id: 'pdf-' + createHash('sha256').update(bytes).digest('hex').slice(0, 16), name: path.basename(file), pages, totalPages: pdf.numPages, indexedPages: pages.length, partial: pages.length < pdf.numPages || pages.some(p => p.partial || p.deferredOcr), warnings, milliseconds: Math.round(performance.now() - started), totalChars };
    }
    catch (error) {
        if (error.name === 'PasswordException')
            throw Error('Password-protected PDF. Attach an unprotected copy.');
        if (error.name === 'InvalidPDFException')
            throw Error('Invalid or damaged PDF.');
        throw error;
    }
    finally {
        await task.destroy();
    }
}
