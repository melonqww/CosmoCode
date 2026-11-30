import { readFile, stat, realpath } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
const list = v => v === undefined ? [] : Array.isArray(v) ? v : [v];
export async function readAttachment(input) {
    if (typeof input.id !== 'string' || !/^\d+-\d+$/.test(input.id) || !['pdf', 'docx', 'pptx'].includes(input.format))
        throw new Error('Некорректное вложение.');
    // Root is derived internally, never accepted from the model or IPC arguments.
    const expected = path.join(os.tmpdir(), 'CosmoCode-document-imports');
    const root = await realpath(expected);
    if (root.toLowerCase() !== path.resolve(expected).toLowerCase())
        throw new Error('Каталог вложений перенаправлен.');
    const file = await realpath(path.join(root, input.id + '.' + input.format));
    if (path.dirname(file).toLowerCase() !== root.toLowerCase())
        throw new Error('Вложение вне хранилища.');
    return readOfficeDocument(file, { count: 100 });
}
export async function readOfficeDocument(file, options = {}) {
    const format = path.extname(file).slice(1).toLowerCase();
    if (!['pdf', 'docx', 'pptx'].includes(format))
        throw new Error('Поддерживаются PDF, DOCX и PPTX.');
    if ((await stat(file)).size > 25 * 1024 * 1024)
        throw new Error('Документ превышает 25 МБ.');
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
        try {
            const pdf = await task.promise;
            total = pdf.numPages;
            if (start > total)
                throw new Error('Страница вне PDF.');
            for (let n = start; n <= Math.min(total, start + count - 1); n++) {
                const page = await pdf.getPage(n);
                const content = await page.getTextContent();
                append('\n\n[Страница ' + n + ']\n' + content.items.filter(i => typeof i.str === 'string').map(i => i.str + (i.hasEOL ? '\n' : ' ')).join(''));
                read++;
                page.cleanup();
                if (truncated)
                    break;
            }
            if (!text.replace(/\[Страница \d+\]/g, '').trim())
                warnings.push('Текстовый слой отсутствует; для сканов нужен OCR, пока не подключённый.');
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
        if (format === 'docx') {
            await xml('word/document.xml');
            const mammoth = await import('mammoth');
            const result = await mammoth.extractRawText({ buffer: bytes }, { externalFileAccess: false });
            append(result.value);
            read = 1;
            if (start !== 1)
                throw new Error('DOCX читается целиком; start=1.');
            warnings.push('Нумерация страниц DOCX зависит от программы просмотра.');
        }
        else {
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
