import { designSchema, slidesSchema, designOptions, validateSlides, slidesMarkdown, presentation } from './document-design.mjs';
import { blocks, textOf, inline, planMarkdownSlides } from './document-content.mjs';
import { mkdir, readFile, writeFile, rename, stat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
const formats = ['pdf', 'docx', 'pptx'];
const tool = (name, description, properties, required) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } });
export function documentTools(config) {
    const enabled = formats.filter(format => config[format]);
    if (!enabled.length)
        return [];
    const fields = { design: designSchema, slides: slidesSchema, title: { type: 'string', description: 'Document title' }, name: { type: 'string', description: 'Suggested download filename' }, content: { type: 'string', description: 'Complete Markdown content. Headings, lists, tables and code blocks are supported. For slides use a heading for each slide. Do not use HTML, images or executable code.' } };
    const tools = [tool('create_document', 'Create a downloadable PDF, DOCX or PPTX directly when requirements are clear; no intermediate outline needed. Supply Markdown content OR, for PPTX, designed slides without duplicating content. Returns artifact ID; the app shows its card.', { format: { type: 'string', enum: enabled }, ...fields }, ['format']), tool('edit_document', 'Create a new version while preserving the original. Supply exact documentId and complete replacement Markdown content OR PPTX slides; do not duplicate both.', { documentId: { type: 'string' }, ...fields }, ['documentId'])];
    for (const entry of tools) {
        entry.function.parameters.anyOf = [{ required: ['content'] }, { required: ['slides'] }];
        entry.function.parameters.properties.content.minLength = 1;
        entry.function.parameters.properties.content.maxLength = 100000;
        entry.function.parameters.properties.slides.minItems = 1;
    }
    return tools;
}
function pdf(title, items, design) {
    const escape = value => String(value).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const runs = values => values.map(r => { let text = escape(r.text).replace(/\n/g, '<br>'); if (r.bold)
        text = '<strong>' + text + '</strong>'; if (r.italics)
        text = '<em>' + text + '</em>'; return text; }).join('');
    const body = items.map(item => item.kind === 'table' ? '<table><thead><tr>' + item.rows[0].map(cell => '<th>' + runs(cell) + '</th>').join('') + '</tr></thead><tbody>' + item.rows.slice(1).map(row => '<tr>' + row.map(cell => '<td>' + runs(cell) + '</td>').join('') + '</tr>').join('') + '</tbody></table>' : item.kind === 'heading' ? '<h' + item.level + '>' + runs(item.runs) + '</h' + item.level + '>' : item.kind === 'code' ? '<pre>' + runs(item.runs) + '</pre>' : '<p>' + runs(item.runs) + '</p>').join('');
    const p = design.palette;
    const cover = design.cover ? '<section class="cover"><h1>' + escape(title) + '</h1><div class="rule"></div></section>' : '';
    return Buffer.from('<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'"><title>' + escape(title) + '</title><style>@page{size:A4 ' + design.orientation + ';margin:18mm 16mm}*{box-sizing:border-box}html{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{margin:0;background:#' + p.paper + ';color:#' + p.ink + ';font:11pt/1.5 "Segoe UI","Segoe UI Emoji",Arial,sans-serif;overflow-wrap:anywhere}h1,h2,h3,h4,h5,h6{color:#' + p.accent + ';line-height:1.2;break-after:avoid;margin:1.2em 0 .5em}h1{font-size:26pt}h2{font-size:20pt}h3{font-size:16pt}p{margin:0 0 .8em;orphans:3;widows:3}table{width:100%;border-collapse:collapse;margin:1em 0;font-size:10pt;table-layout:fixed}thead{display:table-header-group}tr{break-inside:avoid}th,td{padding:7pt;border-bottom:1px solid #' + p.soft + ';text-align:left;vertical-align:top}th{background:#' + p.accent + ';color:white}tbody tr:nth-child(even){background:#' + p.soft + '}pre{font:9pt/1.45 Consolas,monospace;white-space:pre-wrap;background:#' + p.soft + ';padding:10pt;border-radius:5pt}.cover{min-height:' + (design.orientation === 'landscape' ? '140mm' : '220mm') + ';display:flex;flex-direction:column;justify-content:center;break-after:page}.cover h1{font-size:34pt}.rule{width:60mm;height:4pt;background:#' + p.accent + '}</style></head><body>' + cover + body + '</body></html>', 'utf8');
}
async function word(title, items) {
    const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, HeadingLevel } = await import('docx');
    const paragraph = (runs, options = {}) => new Paragraph({ ...options, children: runs.flatMap(run => run.text.split('\n').map((text, index) => new TextRun({ text, break: index > 0 ? 1 : undefined, bold: run.bold, italics: run.italics, font: 'Calibri' }))) });
    const children = items.map(item => item.kind === 'table' ? new Table({ rows: item.rows.map((row, index) => new TableRow({ tableHeader: index === 0, children: row.map(runs => new TableCell({ children: [paragraph(runs)] })) })) }) : paragraph(item.runs, { heading: item.kind === 'heading' ? [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6][item.level - 1] : undefined, spacing: { after: 160 } }));
    return Packer.toBuffer(new Document({ title, creator: 'CosmoCode', styles: { default: { document: { run: { font: 'Calibri', size: 22 }, paragraph: { spacing: { line: 276 } } } } }, sections: [{ children }] }));
}
async function slides(title, items, design) {
    const { default: PptxGenJS } = await import('pptxgenjs');
    const deck = new PptxGenJS();
    deck.layout = 'LAYOUT_WIDE';
    deck.author = 'CosmoCode';
    deck.title = title;
    deck.lang = 'ru-RU';
    deck.theme = { headFontFace: 'Arial', bodyFontFace: 'Arial', lang: 'ru-RU' };
    let total = 0;
    for (const item of planMarkdownSlides(title, items)) {
        total++;
        const slide = deck.addSlide();
        slide.background = { color: design.palette.paper };
        slide.addText(item.title, { x: .65, y: .45, w: 12, h: .75, fontSize: 26, bold: true, color: design.palette.accent, breakLine: false });
        slide.addText(item.body, { x: .65, y: 1.5, w: 12, h: 5.1, fontSize: 19, color: design.palette.ink, margin: 0, fit: 'shrink', valign: 'top' });
        slide.addText(String(total), { x: 12, y: 6.95, w: .65, h: .25, fontSize: 10, color: '788392', align: 'right' });
    }
    return Buffer.from(await deck.write({ outputType: 'nodebuffer' }));
}
async function load(root, id) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))
        throw new Error('Некорректный идентификатор документа.');
    const base = await realpath(root);
    const folder = await realpath(path.join(base, id));
    if (path.dirname(folder).toLowerCase() !== base.toLowerCase())
        throw new Error('Документ находится вне хранилища.');
    const file = await realpath(path.join(folder, 'manifest.json'));
    if (path.dirname(file).toLowerCase() !== folder.toLowerCase())
        throw new Error('Некорректные данные документа.');
    if ((await stat(file)).size > 600000)
        throw new Error('Документ слишком большой.');
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    if (manifest.id !== id || !formats.includes(manifest.format))
        throw new Error('Некорректные данные документа.');
    return manifest;
}
export async function executeDocument(input) {
    const args = input.args ?? {};
    if (!input.documentDir)
        throw new Error('Хранилище документов недоступно.');
    const original = input.name === 'edit_document' ? await load(input.documentDir, args.documentId) : null;
    const format = original?.format ?? args.format;
    if (!formats.includes(format) || !input.config[format])
        throw new Error('Этот формат документов отключён.');
    if (args.content !== undefined && (typeof args.content !== 'string' || !args.content.trim() || args.content.length > 100000))
        throw new Error('Укажите содержимое Markdown: от 1 до 100 000 символов.');
    const title = String(args.title ?? original?.title ?? 'Документ').slice(0, 180);
    const design = designOptions(args.design ?? original?.design);
    const designedSlides = format === 'pptx' ? validateSlides(args.slides) : undefined;
    if (args.content === undefined && !designedSlides)
        throw new Error('Укажите содержимое Markdown или структурированные слайды PPTX.');
    const sourceContent = designedSlides ? slidesMarkdown(designedSlides) : args.content;
    if (sourceContent.length > 100000)
        throw new Error('Содержимое слайдов превышает 100 000 символов. Сократите презентацию.');
    const items = blocks(sourceContent);
    const binary = designedSlides ? await presentation(title, designedSlides, design) : await ({ pdf, docx: word, pptx: slides }[format])(title, items, design);
    if (binary.length > 25 * 1024 * 1024)
        throw new Error('Документ превышает 25 МБ.');
    const id = randomUUID();
    const folder = path.join(input.documentDir, id);
    await mkdir(folder, { recursive: true });
    let name = String(args.name ?? original?.name ?? title).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\.(pdf|docx|pptx)$/i, '').slice(0, 100).replace(/[ .]+$/, '') || 'Документ';
    name += '.' + format;
    const artifact = { id, name, format, size: format === 'pdf' ? 0 : binary.length, createdAt: Date.now(), requestId: input.requestId, sourceId: original?.id };
    await writeFile(path.join(folder, 'document.tmp'), binary, { flag: 'wx' });
    await rename(path.join(folder, 'document.tmp'), path.join(folder, format === 'pdf' ? 'document.html' : 'document.' + format));
    const manifest = JSON.stringify({ ...artifact, title, content: sourceContent, design: { theme: design.theme, accent: design.accent, cover: design.cover, orientation: design.orientation }, slides: designedSlides });
    if (Buffer.byteLength(manifest, 'utf8') > 600000)
        throw new Error('Слишком много данных оформления. Сократите презентацию.');
    await writeFile(path.join(folder, 'manifest.tmp'), manifest, { flag: 'wx' });
    await rename(path.join(folder, 'manifest.tmp'), path.join(folder, 'manifest.json'));
    return { artifact, ...(format === 'pdf' ? { pendingPdf: true } : {}), message: 'Документ создан. Пользователь может открыть, просмотреть содержимое и сохранить его из карточки в чате. Не придумывай файловый путь или ссылку для скачивания.' };
}
