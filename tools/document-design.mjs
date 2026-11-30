import { palettes } from './document-validation.mjs';
export { palettes, designOptions, validateSlides } from './document-validation.mjs';
export const designSchema = { type: 'object', description: 'Visual theme for PDF/PPTX. Choose a theme matching the task.', properties: { theme: { type: 'string', enum: Object.keys(palettes) }, accent: { type: 'string', description: 'Optional hex color, e.g. #2563EB' }, cover: { type: 'boolean', description: 'PDF: add a separate title page' }, orientation: { type: 'string', enum: ['portrait', 'landscape'] } }, additionalProperties: false };
export const slidesSchema = { type: 'array', maxItems: 80, description: 'PPTX: optional designed slides. When provided these replace Markdown-based slide generation. Keep each slide concise. Use actual supplied numbers for charts.', items: { type: 'object', properties: { title: { type: 'string' }, layout: { type: 'string', enum: ['title', 'text', 'comparison', 'cards', 'table', 'chart'] }, body: { type: 'string' }, columns: { type: 'array', description: 'Required for cards/comparison: 2–3 objects with title and body. Use layout text for ordinary bullet lists.', minItems: 2, maxItems: 3, items: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } }, required: ['title', 'body'], additionalProperties: false } }, rows: { type: 'array', description: 'Required for layout table. Array of rows including header, e.g. [[Expense,KZT],[Rent,90000]]. Every cell is a string. Do not use columns for a table.', minItems: 2, maxItems: 20, items: { type: 'array', maxItems: 8, items: { type: 'string' } } }, chart: { type: 'object', description: 'For layout chart: provide this object OR slide-level type/labels/values, never both. labels.length must equal values.length.', properties: { type: { type: 'string', enum: ['bar', 'line', 'pie'] }, labels: { type: 'array', maxItems: 12, items: { type: 'string' } }, values: { type: 'array', maxItems: 12, items: { type: 'number' } }, name: { type: 'string' } }, required: ['type', 'labels', 'values'], additionalProperties: false } }, required: ['title', 'layout'], additionalProperties: false } };
Object.assign(slidesSchema.items.properties, { type: { type: 'string', enum: ['bar', 'line', 'pie'], description: 'Chart type when labels/values are provided directly on the slide instead of in chart.' }, labels: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string' } }, values: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'number' } }, name: { type: 'string', maxLength: 100 } });
export function slidesMarkdown(slides) { return slides.map(slide => `# ${slide.title}\n\n${slide.body ?? ''}` + (slide.columns ? '\n\n' + slide.columns.map(c => `## ${c.title}\n\n${c.body}`).join('\n\n') : '') + (slide.rows ? '\n\n' + [slide.rows[0], slide.rows[0].map(() => '---'), ...slide.rows.slice(1)].map(r => '| ' + r.join(' | ') + ' |').join('\n') : '') + (slide.chart ? '\n\n' + slide.chart.labels.map((label, i) => `${label}: ${slide.chart.values[i]}`).join('\n') : '')).join('\n\n---\n\n'); }
export async function presentation(title, slides, design) { const { default: PptxGenJS } = await import('pptxgenjs'); const deck = new PptxGenJS(); deck.layout = 'LAYOUT_WIDE'; deck.title = title; deck.author = 'CosmoCode'; deck.lang = 'ru-RU'; deck.theme = { headFontFace: 'Arial', bodyFontFace: 'Arial', lang: 'ru-RU' }; const p = design.palette; for (const [index, item] of slides.entries()) {
    const slide = deck.addSlide();
    slide.background = { color: p.paper };
    slide.addShape(deck.ShapeType.rect, { x: 0, y: 0, w: .18, h: 7.5, line: { color: p.accent }, fill: { color: p.accent } });
    slide.addText(String(index + 1).padStart(2, '0'), { x: 12.1, y: 6.98, w: .6, h: .2, fontSize: 10, color: p.accent, align: 'right' });
    const text = (value, x, y, w, h, size = 20, extra = {}) => slide.addText(value, { x, y, w, h, fontSize: size, color: p.ink, margin: 0, breakLine: false, fit: 'shrink', valign: 'top', ...extra });
    if (item.layout === 'title') {
        slide.addShape(deck.ShapeType.rect, { x: .18, y: 0, w: 13.15, h: 7.5, line: { color: p.ink }, fill: { color: p.ink } });
        text(item.title, .8, 1.6, 11.6, 2, 38, { bold: true, color: 'FFFFFF' });
        text(item.body ?? '', .85, 4, 10.8, 1.7, 22, { color: p.soft });
        continue;
    }
    text(item.title, .65, .45, 12, .9, 28, { bold: true });
    if (item.layout === 'comparison' || item.layout === 'cards') {
        const columns = item.columns;
        const width = 11.9 / columns.length;
        columns.forEach((column, i) => { const x = .65 + i * (width + .08); slide.addShape(deck.ShapeType.roundRect, { x, y: 1.6, w: width - .12, h: 4.8, radius: .15, line: { color: p.soft }, fill: { color: p.soft } }); text(column.title, x + .22, 1.85, width - .55, .8, 22, { bold: true, color: p.accent }); text(column.body, x + .22, 2.9, width - .55, 3.1, 18); });
    }
    else if (item.layout === 'table') {
        slide.addTable(item.rows.map((row, i) => row.map(cell => ({ text: cell, options: { bold: i === 0, color: i === 0 ? 'FFFFFF' : p.ink, fill: i === 0 ? p.accent : i % 2 ? p.soft : p.paper } }))), { x: .65, y: 1.6, w: 12, h: 4.9, fontFace: 'Arial', fontSize: 14, border: { type: 'solid', pt: .5, color: p.soft }, margin: 3, autoPage: false });
    }
    else if (item.layout === 'chart') {
        const c = item.chart;
        slide.addChart(deck.ChartType[c.type], [{ name: c.name ?? item.title, labels: c.labels, values: c.values }], { x: .7, y: 1.65, w: 11.9, h: 4.65, showLegend: false, showValue: true, chartColors: [p.accent, '22C55E', 'F59E0B', '8B5CF6', '06B6D4'], showTitle: false, catAxisLabelFontSize: 12, valAxisLabelFontSize: 12, showCatName: c.type === 'pie', showPercent: c.type === 'pie' });
    }
    else {
        text(item.body ?? '', .8, 1.7, 11.65, 4.9, 22);
    }
} if (deck._slides.length > 120)
    throw new Error('Презентация превышает 120 страниц после переноса таблиц.'); return Buffer.from(await deck.write({ outputType: 'nodebuffer' })); }
