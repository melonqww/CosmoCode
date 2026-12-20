import {ocrInvocation,runtimePlatform} from './platform.mjs';
import { readFile, stat, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { XMLValidator } from 'fast-xml-parser';
import { DOMParser } from 'linkedom';
const exec = promisify(execFile), here = path.dirname(fileURLToPath(import.meta.url));
export async function openDocx(bytes) {
    const zip = await JSZip.loadAsync(bytes), entries = Object.values(zip.files);
    if (entries.length > 5000 || entries.reduce((sum, e) => sum + (e._data?.uncompressedSize ?? 0), 0) > 64 * 1024 * 1024)
        throw Error('Expanded DOCX exceeds limits.');
    const xml = async (name) => { const entry = zip.file(name); if (!entry)
        throw Error('Missing DOCX part: ' + name); if ((entry._data?.uncompressedSize ?? 0) > 8 * 1024 * 1024)
        throw Error('DOCX XML exceeds limits.'); const raw = await entry.async('string'); if (raw.length > 8 * 1024 * 1024 || /<!DOCTYPE|<!ENTITY/i.test(raw) || XMLValidator.validate(raw) !== true)
        throw Error('Invalid DOCX XML: ' + name); return raw; };
    const types = await xml('[Content_Types].xml'), main = await xml('word/document.xml');
    if (!types.includes('application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml') || !/<(?:\w+:)?document\b/.test(main) || !main.includes('http://schemas.openxmlformats.org/wordprocessingml/2006/main'))
        throw Error('Invalid DOCX document package.');
    // Mammoth also reads relationships, styles and notes. Validate every XML part before passing it on.
    for (const entry of entries)
        if (/\.(xml|rels)$/i.test(entry.name))
            await xml(entry.name);
    return { zip, xml };
}
export async function indexDocx(file, { images = true } = {}) {
    if ((await stat(file)).size > 25 * 1024 * 1024)
        throw Error('DOCX exceeds 25 MiB.');
    const bytes = await readFile(file);
    if (bytes.length > 25 * 1024 * 1024)
        throw Error('DOCX exceeds 25 MiB.');
    const { zip, xml } = await openDocx(bytes), mammoth = await import('mammoth');
    const pictures = [], warnings = ['DOCX blocks are not viewer page numbers. Deleted tracked text is excluded; inserted text is included.'];
    let imageCount = 0;
    const result = await mammoth.convertToHtml({ buffer: bytes }, { externalFileAccess: false, styleMap: ["p[style-name='Caption'] => p:fresh", "p[style-name='Contents title'] => p:fresh", "p[style-name='toc 1'] => p:fresh", "p[style-name='toc 2'] => p:fresh", "p[style-name='toc 3'] => p:fresh", 'comment-reference => sup', "p[style-name='Table text'] => p:fresh", "p[style-name='Table header'] => p:fresh", "p[style-name='Code block'] => pre:fresh", "p[style-name='Section separator'] => p:fresh", "r[style-name='Inline code'] => code"], convertImage: mammoth.images.imgElement(async (image) => {
            const id = ++imageCount, picture = { image: id, alt: image.altText ?? '', available: false };
            pictures.push(picture);
            if (!images || id > 8)
                return { src: 'docx-image:' + id };
            try {
                const data = await image.read();
                if (data.length > 8 * 1024 * 1024)
                    throw Error('Image too large');
                const { loadImage, createCanvas } = await import('@napi-rs/canvas');
                const decoded = await loadImage(data);
                if (decoded.width * decoded.height > 40000000)
                    throw Error('Image dimensions exceed limits');
                const scale = Math.min(1, 1280 / Math.max(decoded.width, decoded.height)), canvas = createCanvas(Math.max(1, Math.round(decoded.width * scale)), Math.max(1, Math.round(decoded.height * scale))), ctx = canvas.getContext('2d');
                ctx.fillStyle = 'white';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(decoded, 0, 0, canvas.width, canvas.height);
                const jpeg = canvas.toBuffer('image/jpeg', { quality: 80 });
                if (jpeg.length <= 512000) {
                    picture.dataUrl = 'data:image/jpeg;base64,' + jpeg.toString('base64');
                    picture.available = true;
                }
                if (runtimePlatform().nativeOcr) {
                    const temp = await mkdtemp(path.join(os.tmpdir(), 'CosmoCode-docx-ocr-'));
                    try {
                        const png = path.join(temp, 'image.png');
                        await writeFile(png, canvas.toBuffer('image/png'));
                        const invocation = ocrInvocation(png, here);
                        const { stdout } = await exec(invocation.file, invocation.args, { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
                        const parsed = JSON.parse(stdout), candidates = Array.isArray(parsed) ? parsed : [parsed];
                        picture.ocr = candidates.sort((a, b) => (b.text.match(/[А-Яа-яЁё]/g)?.length ?? 0) - (a.text.match(/[А-Яа-яЁё]/g)?.length ?? 0))[0]?.text?.slice(0, 16000) ?? '';
                    }
                    finally {
                        await rm(temp, { recursive: true, force: true });
                    }
                }
            }
            catch {
                warnings.push('Image ' + id + ' could not be fully prepared; its visual content is not certified as read.');
            }
            return { src: 'docx-image:' + id };
        }) });
    warnings.push(...result.messages.map(m => m.message));
    const blocks = [];
    let section = '', chars = 0;
    const add = (kind, text) => { text = text.trim(); if (!text)
        return; if (chars + text.length > 8 * 1024 * 1024)
        throw Error('DOCX text exceeds the 8 MiB index limit. Split the document.'); for (let offset = 0; offset < text.length; offset += 2400) {
        const part = text.slice(offset, offset + 2400);
        blocks.push({ block: blocks.length + 1, kind, section: section.slice(0, 180), text: part });
        chars += part.length;
        if (blocks.length > 20000)
            throw Error('DOCX exceeds 20000 text blocks. Split the document.');
    } };
    const dom = new DOMParser().parseFromString('<html><body>' + result.value + '</body></html>', 'text/html');
    function text(node) { if (node.nodeType === 3)
        return node.textContent; const tag = node.localName; if (tag === 'img') {
        const id = Number(node.getAttribute('src')?.split(':')[1]);
        const pic = pictures.find(p => p.image === id);
        return '[Image ' + id + (pic?.alt ? '; alt: ' + pic.alt : '') + ']' + (pic?.ocr ? '\n[OCR; possible errors] ' + pic.ocr : '');
    } if (tag === 'br')
        return '\n'; const value = [...node.childNodes].map(text).join(''); if (tag === 'p')
        return value + '\n'; if (tag === 'a') {
        const href = node.getAttribute('href') ?? '';
        return /^(https?:|mailto:)/i.test(href) ? value + ' (' + href + ')' : value;
    } return value; }
    function visit(node, depth = 0, listLevel = 0) { if (depth > 30)
        throw Error('DOCX structure is too deeply nested.'); const tag = node.localName; if (/^h[1-6]$/.test(tag)) {
        section = text(node);
        add('heading', '#'.repeat(Number(tag[1])) + ' ' + section);
        return;
    } if (tag === 'table') {
        let row = 0;
        const occupied = [], labels = [];
        for (const tr of node.querySelectorAll('tr')) {
            if (tr.closest('table') !== node)
                continue;
            const cells = [...tr.children].filter(c => ['td', 'th'].includes(c.localName));
            let column = 0;
            const values = cells.map(c => { while ((occupied[column] ?? 0) > row)
                column++; const index = column, span = Math.max(1, Number(c.getAttribute('colspan') ?? 1)), rows = Math.max(1, Number(c.getAttribute('rowspan') ?? 1)); if (span > 1000 || rows > 20000)
                throw Error('Invalid table span.'); for (let n = 0; n < span; n++)
                occupied[column + n] = row + rows; column += span; const value = text(c).replace(/\n/g, ' / ').replace(/ \/ $/, ''); if (row === 0)
                for (let n = 0; n < span; n++)
                    labels[index + n] = value.slice(0, 100); return '[' + (index + 1) + (row > 0 && labels[index] ? ' ' + labels[index] : '') + (span > 1 ? ' span=' + span : '') + (rows > 1 ? ' rows=' + rows : '') + '] ' + value; });
            add('table-row', '[Table row ' + (++row) + '] ' + values.join(' | '));
        }
        return;
    } if (tag === 'ol' || tag === 'ul') {
        let index = Number(node.getAttribute('start') ?? 1);
        for (const li of node.children) {
            const own = [...li.childNodes].filter(n => !['ul', 'ol'].includes(n.localName)).map(text).join('');
            add('list', '[List level ' + (listLevel + 1) + '] ' + (tag === 'ol' ? index++ + '. ' : '- ') + own);
            for (const child of li.children)
                if (['ul', 'ol'].includes(child.localName))
                    visit(child, depth + 1, listLevel + 1);
        }
        return;
    } if (['p', 'pre'].includes(tag)) {
        add('paragraph', text(node));
        return;
    } if (node.nodeType === 3) {
        add('paragraph', node.textContent);
        return;
    } for (const child of node.childNodes)
        visit(child, depth + 1); }
    visit(dom.body);
    // Header/footer text is intentionally separate from the main reading order.
    for (const name of Object.keys(zip.files).filter(n => /^word\/(header|footer)\d+\.xml$/.test(n))) {
        const raw = await xml(name), part = new DOMParser().parseFromString(raw, 'text/xml');
        const paragraphs = [...part.querySelectorAll('*')].filter(n => n.localName.split(':').pop() === 'p');
        section = '';
        for (const p of paragraphs)
            add(name.includes('/header') ? 'header' : 'footer', '[' + path.posix.basename(name) + '] ' + [...p.querySelectorAll('*')].filter(n => n.localName.split(':').pop() === 't').map(n => n.textContent).join(''));
    }
    if (pictures.length)
        warnings.push('Images: OCR can be inaccurate. Only the first 8 embedded images up to size limits are prepared for visual inspection; other images remain metadata only.');
    const source = { version: 1, id: 'docx-' + createHash('sha256').update(bytes).digest('hex').slice(0, 16), name: path.basename(file), blocks, totalChars: chars, images: pictures, warnings: [...new Set(warnings)].slice(0, 20) };
    if (Buffer.byteLength(JSON.stringify(source), 'utf8') > 7 * 1024 * 1024)
        throw Error('Prepared DOCX exceeds the 7 MiB transport limit. Split the document.');
    return source;
}
