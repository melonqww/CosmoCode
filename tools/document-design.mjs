import { presentationFonts, presentationTemplates } from './presentation-style.mjs';
import { palettes } from './document-validation.mjs';
export { palettes, designOptions, validateSlides } from './document-validation.mjs';
export const designSchema = { type: 'object', description: 'Document theme. DOCX uses native styles, content-based table widths and automatic landscape for tables with 7 or more columns unless orientation is explicit.', properties: { theme: { type: 'string', enum: Object.keys(palettes) }, accent: { type: 'string', description: 'Optional hex color, e.g. #2563EB' }, cover: { type: 'boolean', description: 'PDF only: add a separate title page only when the user requests one. DOCX uses normal headings.' }, orientation: { type: 'string', description: 'PDF/DOCX page orientation; omit for automatic DOCX layout.', enum: ['portrait', 'landscape'] } }, additionalProperties: false };
export const slidesSchema = { type: 'array', maxItems: 80, description: 'PPTX: optional designed slides. When provided these replace Markdown-based slide generation. Keep each slide concise. Markdown text, native tables and charts are supported. Dense tables/text continue onto additional slides; exact requested counts are checked against the actual layout. Use actual supplied numbers for charts.', items: { type: 'object', properties: { title: { type: 'string' }, layout: { type: 'string', enum: ['title', 'text', 'comparison', 'cards', 'table', 'chart', 'image', 'process', 'section', 'quote'] }, body: { type: 'string', description: 'Markdown body text; for table/chart/cards/comparison this is a visible explanation above the exhibit.' }, columns: { type: 'array', description: 'Required for cards/comparison: 2–3 objects with title and body. Use layout text for ordinary bullet lists.', minItems: 2, maxItems: 3, items: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string' } }, required: ['title', 'body'], additionalProperties: false } }, rows: { type: 'array', description: 'Required for layout table. Array of rows including header, e.g. [[Expense,KZT],[Rent,90000]]. Every cell is a string. Do not use columns for a table.', minItems: 2, maxItems: 20, items: { type: 'array', maxItems: 8, items: { type: 'string' } } }, chart: { type: 'object', description: 'For layout chart: provide this object OR slide-level type/labels/values, never both. labels.length must equal values.length.', properties: { type: { type: 'string', enum: ['bar', 'line', 'pie'] }, labels: { type: 'array', maxItems: 12, items: { type: 'string' } }, values: { type: 'array', maxItems: 12, items: { type: 'number' } }, name: { type: 'string' } }, required: ['type', 'labels', 'values'], additionalProperties: false } }, required: ['title', 'layout'], additionalProperties: false } };
Object.assign(slidesSchema.items.properties, { type: { type: 'string', enum: ['bar', 'line', 'pie'], description: 'Chart type when labels/values are provided directly on the slide instead of in chart.' }, labels: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'string' } }, values: { type: 'array', minItems: 1, maxItems: 12, items: { type: 'number' } }, name: { type: 'string', maxLength: 100 } });
export function slidesMarkdown(slides) {
    return slides.map(slide => {
        const content = ['# ' + slide.title, slide.body ?? ''];
        if (slide.columns) content.push(...slide.columns.map(c => '## ' + c.title + '\n\n' + c.body));
        if (slide.rows) content.push([slide.rows[0], slide.rows[0].map(() => '---'), ...slide.rows.slice(1)].map(row => '| ' + row.join(' | ') + ' |').join('\n'));
        if (slide.chart) content.push(slide.chart.labels.map((label, i) => label + ': ' + slide.chart.values[i]).join('\n'));
        if (slide.steps) content.push(...slide.steps.map((step, i) => '## ' + (i + 1) + '. ' + step.title + '\n\n' + (step.body ?? '')));
        if (slide.image) content.push([slide.image.alt, slide.image.caption].filter(Boolean).join('\n\n'));
        return content.filter(Boolean).join('\n\n');
    }).join('\n\n---\n\n');
}
export { renderPresentation as presentation } from './presentation-renderer.mjs';
Object.assign(designSchema.properties, {
    template: { type: 'string', enum: presentationTemplates, description: 'PPTX: classic band, editorial cover and panels, or minimal flat design.' },
    font: { type: 'string', enum: presentationFonts, description: 'PPTX font family; must be installed in the viewer. Default Arial.' }
});
Object.assign(slidesSchema.items.properties, {
    notes: { type: 'string', maxLength: 8000, description: 'Speaker notes, preserved separately from visible slide text.' },
    image: { type: 'object', description: 'For image layout: image={source:"path.png",alt:"Description",caption:"Optional"}. Local project PNG/JPEG; no cropping.', properties: { width:{type:'integer',minimum:80,maximum:1200}, source: { type: 'string', maxLength: 2000 }, alt: { type: 'string', maxLength: 2000 }, caption: { type: 'string', maxLength: 300 } }, required: ['source', 'alt'], additionalProperties: false },
    steps: { type: 'array', minItems: 2, maxItems: 6, description: 'For process layout: ordered editable steps.', items: { type: 'object', properties: { title: { type: 'string', maxLength: 80 }, body: { type: 'string', maxLength: 240 } }, required: ['title'], additionalProperties: false } }
});
