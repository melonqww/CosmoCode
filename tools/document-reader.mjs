import {indexDelimited} from './delimited.mjs';
import {createHash} from 'node:crypto';
import {indexWorkbook} from './spreadsheets.mjs';
import {xlsxOverview,readXlsxSource} from './xlsx-contract.mjs';
import { readFile, stat, realpath, lstat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { indexPdf } from './pdf-source.mjs';
import { pdfOverview } from './pdf-contract.mjs';
import { indexDocx } from './docx-source.mjs';
import { docxOverview, readDocxSource } from './docx-contract.mjs';
const list = v => v === undefined ? [] : Array.isArray(v) ? v : [v];
export async function readAttachment(input) {
    if (typeof input.id !== 'string' || !/^\d+-\d+$/.test(input.id) || !['pdf', 'docx', 'pptx', 'xlsx', 'csv', 'tsv'].includes(input.format))
        throw new Error('Некорректное вложение.');
    // Root is derived internally, never accepted from the model or IPC arguments.
    // Windows TEMP may use an 8.3 alias. Canonicalize the trusted parent first,
    // then independently forbid redirection of our staging directory or file.
    const parent = await realpath(os.tmpdir());
    const expected = path.join(parent, 'CosmoCode-document-imports');
    const root = await realpath(expected);
    const samePath = (a, b) => process.platform === 'win32'
        ? path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase()
        : path.normalize(a) === path.normalize(b);
    if (!samePath(root, expected) || (await lstat(expected)).isSymbolicLink())
        throw new Error('Каталог вложений перенаправлен.');
    const requested = path.join(root, input.id + '.' + input.format);
    const file = await realpath(requested);
    if (!samePath(path.dirname(file), root) || (await lstat(requested)).isSymbolicLink())
        throw new Error('Вложение вне хранилища.');
    if(input.format==='csv'||input.format==='tsv'){const bytes=await readFile(file),xlsxSource=indexDelimited(bytes,'Data.'+input.format);xlsxSource.conversionDocumentId=await cacheSource(input,bytes);return {format:input.format,text:JSON.stringify(xlsxOverview(xlsxSource)),totalUnits:1,readUnits:1,truncated:false,warnings:xlsxSource.warnings,xlsxSource};}
    if(input.format==='xlsx'){const bytes=await readFile(file),xlsxSource=await indexWorkbook(bytes);if(input.documentDir){await mkdir(input.documentDir,{recursive:true});const storage=await realpath(input.documentDir),id=xlsxSource.sha256.slice(0,8)+'-'+xlsxSource.sha256.slice(8,12)+'-'+xlsxSource.sha256.slice(12,16)+'-'+xlsxSource.sha256.slice(16,20)+'-'+xlsxSource.sha256.slice(20,32),folder=path.join(storage,id);await mkdir(folder,{recursive:true});if(path.dirname(await realpath(folder))!==storage)throw Error('Attachment snapshot outside document storage.');const target=path.join(folder,'document.xlsx');try{await writeFile(target,bytes,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;const existing=await realpath(target);if(path.dirname(existing)!==await realpath(folder)||!bytes.equals(await readFile(existing)))throw error;}xlsxSource.documentId=id;}return {name:path.basename(file),format:'xlsx',text:JSON.stringify(xlsxOverview(xlsxSource)),totalUnits:xlsxSource.sheets.length,readUnits:xlsxSource.sheets.length,truncated:false,warnings:xlsxSource.warnings,xlsxSource};}
    if (input.format === 'pdf') {
        const source = await indexPdf(file, { page: input.page, view: input.view === true });source.conversionDocumentId=await cacheSource(input,await readFile(file));
        return { name: path.basename(file), format: 'pdf', text: JSON.stringify(pdfOverview(source)), totalUnits: source.totalPages, start: input.page ?? 1, readUnits: source.indexedPages, truncated: source.partial, warnings: pdfOverview(source).warnings, pdfSource: source };
    }
    if (input.format === 'docx') {
        const source = await indexDocx(file);source.conversionDocumentId=await cacheSource(input,await readFile(file));
        return { name: path.basename(file), format: 'docx', text: JSON.stringify(docxOverview(source)), totalUnits: source.blocks.length, start: 1, readUnits: source.blocks.length, truncated: false, warnings: source.warnings, docxSource: source };
    }
    const result=await readOfficeDocument(file,{count:100});const conversionDocumentId=await cacheSource(input,await readFile(file));return {...result,text:(conversionDocumentId?'Conversion documentId: '+conversionDocumentId+'\n':'')+result.text};
}
export async function readOfficeDocument(file, options = {}) {
    const format = path.extname(file).slice(1).toLowerCase();
    if (!['pdf', 'docx', 'pptx', 'xlsx', 'csv', 'tsv'].includes(format))
        throw new Error('Поддерживаются PDF, DOCX, PPTX и XLSX.');
    if ((await stat(file)).size > 25 * 1024 * 1024)
        throw new Error('Документ превышает 25 МБ.');
    if(format==='csv'||format==='tsv')return readXlsxSource(indexDelimited(await readFile(file),path.basename(file)),options);
    if(format==='xlsx')return readXlsxSource(await indexWorkbook(await readFile(file),path.basename(file)),options);
    if (format === 'docx') {
        const source = await indexDocx(file, { images: false });
        if (options.query !== undefined || options.block !== undefined || options.offset !== undefined)
            return { format, ...readDocxSource(source, options, false) };
        const start = options.start ?? 1, count = options.count ?? 20;
        if (!Number.isInteger(start) || start < 1 || !Number.isInteger(count) || count < 1 || count > 100 || start > Math.max(1, source.blocks.length))
            throw Error('Invalid DOCX block range.');
        const selected = source.blocks.slice(start - 1, start - 1 + count);
        const next = start + selected.length;
        return { name: source.name, format, text: selected.map(b => '[Block ' + b.block + '] ' + b.text).join('\n\n'), totalUnits: source.blocks.length, start, readUnits: selected.length, truncated: next <= source.blocks.length, ...(next <= source.blocks.length ? { nextStart: next } : {}), warnings: source.warnings };
    }
    const bytes = await readFile(file);
    const start = Number(options.start ?? 1), count = Number(options.count ?? 20);
    if (!Number.isInteger(start) || start < 1 || !Number.isInteger(count) || count < 1 || count > 100)
        throw new Error('Некорректный диапазон страниц/слайдов.');
    let text = '', total = 1, read = 0, truncated = false;
    const warnings = [];
    const append = value => { const room = 60000 - text.length; text += value.slice(0, room); if (value.length > room)
        truncated = true; };
    if (format === 'pdf') {
        const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const base = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
        const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, standardFontDataUrl: path.join(base, 'standard_fonts').replaceAll('\\', '/') + '/', cMapUrl: path.join(base, 'cmaps').replaceAll('\\', '/') + '/', cMapPacked: true, wasmUrl: path.join(base, 'wasm').replaceAll('\\', '/') + '/', verbosity: 0 });
        const emptyPages = [];
        try {
            const pdf = await task.promise;
            total = pdf.numPages;
            if (start > total)
                throw new Error('Страница вне PDF.');
            for (let n = start; n <= Math.min(total, start + count - 1); n++) {
                const page = await pdf.getPage(n);
                const content = await page.getTextContent();
                const pageText = content.items.filter(i => typeof i.str === 'string').map(i => i.str + (i.hasEOL ? '\n' : ' ')).join('');
                // Filled AcroForm values are often absent from the page text layer.
                // Read data only: never execute actions or expose password fields.
                const annotations = await page.getAnnotations({ intent: 'display' });
                const fields = annotations.filter(a => a.subtype === 'Widget' && ['Tx', 'Ch', 'Btn'].includes(a.fieldType) && !(a.fieldFlags & 8192))
                    .map(a => ({ name: a.fieldName || a.alternativeText || 'Поле', value: list(a.fieldValue).map(String).join(', ') }))
                    .filter(a => a.value.trim());
                if (!pageText.trim() && !fields.length) emptyPages.push(n);
                append('\n\n[Страница ' + n + ']\n' + pageText + (fields.length ? '\n[Поля формы]\n' + fields.map(a => a.name + ': ' + a.value).join('\n') : ''));
                read++;
                page.cleanup();
                if (truncated)
                    break;
            }
            if (emptyPages.length)
                warnings.push('Не найден текст на страницах: ' + emptyPages.join(', ') + '. Они могут быть пустыми или содержать сканы/изображения; OCR пока не подключён. Не считайте их содержимое прочитанным.');
        }
        catch (error) {
            if (error.name === 'PasswordException')
                throw new Error('PDF защищён паролем. Прикрепите копию без пароля.');
            if (error.name === 'InvalidPDFException')
                throw new Error('PDF повреждён или не является корректным PDF-документом.');
            throw error;
        }
        finally {
            await task.destroy();
        }
    }
    else {
        const [{ default: JSZip }, { XMLParser }] = await Promise.all([import('jszip'), import('fast-xml-parser')]);
        const zip = await JSZip.loadAsync(bytes);
        const entries = Object.values(zip.files);
        if (entries.length > 5000 || entries.reduce((sum, e) => sum + (e._data?.uncompressedSize ?? 0), 0) > 64 * 1024 * 1024)
            throw new Error('Распакованный документ слишком большой.');
        const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, processEntities: true });
        async function xml(name) { const e = zip.file(name); if (!e)
            throw new Error('Отсутствует ' + name); if ((e._data?.uncompressedSize ?? 0) > 8 * 1024 * 1024)
            throw new Error('Слишком большой XML.'); const raw = await e.async('string'); if (raw.length > 8 * 1024 * 1024 || /<!DOCTYPE|<!ENTITY/i.test(raw))
            throw new Error('Неподдерживаемый XML.'); return parser.parse(raw); }
        function nodes(value, key) { if (!value || typeof value !== 'object')
            return []; return Object.entries(value).flatMap(([name, child]) => list(child).flatMap(v => name === key ? [typeof v === 'object' ? String(v['#text'] ?? '') : String(v)] : nodes(v, key))); }
        function paragraphs(value) { if (!value || typeof value !== 'object')
            return []; return Object.entries(value).flatMap(([key, child]) => list(child).flatMap(v => key === 'a:p' ? [nodes(v, 'a:t').join('')] : paragraphs(v))).filter(Boolean); }
            const doc = await xml('ppt/presentation.xml'), rels = list((await xml('ppt/_rels/presentation.xml.rels')).Relationships?.Relationship), ids = list(doc['p:presentation']?.['p:sldIdLst']?.['p:sldId']);
            total = ids.length;
            if (!total || start > total)
                throw new Error('Неверный диапазон слайдов.');
            for (let i = start - 1; i < Math.min(total, start + count - 1); i++) {
                const rel = rels.find(r => r['@_Id'] === ids[i]['@_r:id']);
                if (!rel || rel['@_TargetMode'] === 'External')
                    throw new Error('Некорректная ссылка на слайд.');
                const target = String(rel['@_Target']), name = target.startsWith('/') ? target.slice(1) : path.posix.normalize(path.posix.join('ppt', target));
                if (!/^ppt\/slides\/slide\d+\.xml$/.test(name))
                    throw new Error('Некорректный путь слайда.');
                append('\n\n[Слайд ' + (i + 1) + ']\n' + paragraphs(await xml(name)).join('\n'));
                const relationships = path.posix.join('ppt/slides/_rels', path.posix.basename(name) + '.rels');
                if (zip.file(relationships))
                    for (const r of list((await xml(relationships)).Relationships?.Relationship)) {
                        const kind = String(r['@_Type']);
                        if (r['@_TargetMode'] === 'External' || (!kind.endsWith('/notesSlide') && !kind.endsWith('/chart')))
                            continue;
                        const resource = path.posix.normalize(path.posix.join('ppt/slides', String(r['@_Target'])));
                        if (!/^ppt\/(notesSlides\/notesSlide\d+|charts\/chart\d+)\.xml$/.test(resource) || !zip.file(resource))
                            continue;
                        const data = await xml(resource);
                        append(kind.endsWith('/chart') ? '\n[Данные диаграммы]\n' + nodes(data, 'c:v').join(' | ') : '\n[Заметки]\n' + paragraphs(data).join('\n'));
                    }
                read++;
                if (truncated)
                    break;
            }
    }
    if (format !== 'docx' && start + read - 1 < total) {
        truncated = true;
        warnings.push('Прочитан диапазон ' + start + '–' + (start + read - 1) + ' из ' + total + '. Продолжение: start=' + (start + read));
    }
    if (text.length >= 60000)
        warnings.push('Текст ограничен 60 000 символами.');
    warnings.push('Изображения и сканы не распознаны. Макросы и внешние ссылки не выполнялись.');
    return { name: path.basename(file), format, text, totalUnits: total, start, readUnits: read, truncated, warnings };
}

async function cacheSource(input,bytes){if(!input.documentDir)return undefined;const hash=createHash('sha256').update(input.format).update(bytes).digest('hex'),id=hash.slice(0,8)+'-'+hash.slice(8,12)+'-'+hash.slice(12,16)+'-'+hash.slice(16,20)+'-'+hash.slice(20,32);await mkdir(input.documentDir,{recursive:true});const root=await realpath(input.documentDir),folder=path.join(root,id);await mkdir(folder,{recursive:true});if(path.dirname(await realpath(folder))!==root)throw Error('Attachment source outside storage.');const target=path.join(folder,'document.'+input.format);try{await writeFile(target,bytes,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;const existing=await realpath(target);if(path.dirname(existing)!==folder||!bytes.equals(await readFile(existing)))throw error;}return id;}
