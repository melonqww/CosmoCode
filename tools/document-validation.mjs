import { presentationStyle } from './presentation-style.mjs';
export const palettes = { ocean: { accent: '2563EB', ink: '172554', paper: 'F8FAFC', soft: 'DBEAFE' }, forest: { accent: '15803D', ink: '14332A', paper: 'F7FAF8', soft: 'DCFCE7' }, sunset: { accent: 'EA580C', ink: '431407', paper: 'FFFAF5', soft: 'FFEDD5' }, violet: { accent: '7C3AED', ink: '2E1065', paper: 'FAF8FF', soft: 'EDE9FE' }, teal: { accent: '0F766E', ink: '134E4A', paper: 'F8FAFC', soft: 'CCFBF1' }, rose: { accent: 'BE123C', ink: '4C0519', paper: 'FFF9FA', soft: 'FFE4E6' }, graphite: { accent: '475569', ink: '0F172A', paper: 'FFFFFF', soft: 'F1F5F9' }, amber: { accent: 'B45309', ink: '451A03', paper: 'FFFCF5', soft: 'FEF3C7' }, indigo: { accent: '4338CA', ink: '1E1B4B', paper: 'FAFAFF', soft: 'E0E7FF' }, olive: { accent: '4D7C0F', ink: '1A2E05', paper: 'FCFDF8', soft: 'ECFCCB' } };
export function designOptions(value = {}) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Некорректные параметры оформления.');
    const theme = value.theme ?? 'ocean';
    if (!palettes[theme])
        throw new Error('Неизвестная тема документа.');
    if (value.accent !== undefined && !/^#?[0-9a-f]{6}$/i.test(value.accent))
        throw new Error('Акцентный цвет должен быть HEX.');
    if (value.orientation !== undefined && !['portrait', 'landscape'].includes(value.orientation))
        throw new Error('Некорректная ориентация страницы.');
    presentationStyle(value);
    return { ...value, theme, palette: { ...palettes[theme], ...(value.accent ? { accent: value.accent.replace('#', '').toUpperCase() } : {}) } };
}
export function validateSlides(value) {
    if (value === undefined)
        return undefined;
    if (!Array.isArray(value) || !value.length || value.length > 80)
        throw Error('slides: provide a JSON array of 1–80 slide objects, not a quoted JSON string.');
    const text = (v, max) => typeof v === 'string' && v.length <= max;
    return value.map((input, index) => {
        const at = 'slides[' + index + ']';
        if (!input || typeof input !== 'object' || Array.isArray(input))
            throw Error(at + ': expected a slide object.');
        if (!text(input.title, 180))
            throw Error(at + '.title: required string, maximum 180 characters.');
        if (!['title', 'text', 'comparison', 'cards', 'table', 'chart', 'image', 'process', 'section', 'quote'].includes(input.layout))
            throw Error(at + '.layout: required title/text/comparison/cards/table/chart/image/process/section/quote.');
        if (!text(input.body ?? '', 1600))
            throw Error(at + '.body: expected a string, maximum 1600 characters.');
        if (['comparison', 'cards'].includes(input.layout) && (!Array.isArray(input.columns) || input.columns.length < 2 || input.columns.length > 3 || input.columns.some(c => !c || !text(c.title, 100) || !text(c.body, 700))))
            throw Error(at + '.columns: provide 2–3 objects with title and body; use layout text for a plain bullet list.');
        if (input.layout === 'table' && (!Array.isArray(input.rows) || input.rows.length < 2 || input.rows.length > 20 || !Array.isArray(input.rows[0]) || input.rows[0].length < 1 || input.rows[0].length > 8 || input.rows.some(r => !Array.isArray(r) || r.length !== input.rows[0].length || r.some(cell => !text(cell, 200)))))
            throw Error(at + '.rows: required for layout table, e.g. [["Item","Value"],["A","12"]]. Use 2–20 equal-width rows of strings. columns is only for cards/comparison.');
        if (input.notes !== undefined && !text(input.notes, 8000))
            throw Error(at + '.notes: expected speaker notes up to 8000 characters.');
        if (input.layout === 'image' && (!input.image || !text(input.image.source, 2000) || !input.image.source || !text(input.image.alt, 2000) || !input.image.alt.trim() || !text(input.image.caption ?? '', 300)))
            throw Error(at + '.image: use image:{source:"relative/path.png",alt:"Description",caption:"Optional caption"}. Put source/alt/caption INSIDE the image object, not directly on the slide.');
        if(input.image?.width!==undefined&&(!Number.isInteger(input.image.width)||input.image.width<80||input.image.width>1200))throw Error(at+'.image.width: expected 80–1200 pixels.');
        if (input.layout === 'quote' && !input.body?.trim())
            throw Error(at + '.body: put the quotation in body; title is a short heading. A quote slide needs nonempty body text.');
        if (input.layout === 'process' && (!Array.isArray(input.steps) || input.steps.length < 2 || input.steps.length > 6 || input.steps.some(step => !step || !text(step.title, 80) || !text(step.body ?? '', 240))))
            throw Error(at + '.steps: provide 2–6 steps with title and optional body.');
        if (input.layout !== 'chart')
            return input;
        const flat = input.type !== undefined || input.labels !== undefined || input.values !== undefined;
        if (input.chart !== undefined && flat)
            throw Error(at + ': use either chart object OR slide type/labels/values, not both.');
        const chart = input.chart ?? { type: input.type, labels: input.labels, values: input.values, ...(input.name !== undefined ? { name: input.name } : {}) };
        if (!chart || !['bar', 'line', 'pie'].includes(chart.type) || !Array.isArray(chart.labels) || !Array.isArray(chart.values) || !chart.labels.length || chart.labels.length > 12 || chart.labels.length !== chart.values.length || chart.labels.some(l => !text(l, 80)) || chart.values.some(v => typeof v !== 'number' || !Number.isFinite(v)) || (chart.type === 'pie' && (chart.values.some(v => v < 0) || !chart.values.some(v => v > 0))) || (chart.name !== undefined && !text(chart.name, 100)))
            throw Error(at + ': chart requires type bar/line/pie, labels array and numeric values of matching length. Use chart:{type:"bar",labels:["A"],values:[12]} or those fields directly on the slide. No quoted JSON.');
        if (!flat)
            return input;
        const { type, labels, values, name, ...slide } = input;
        return { ...slide, chart };
    });
}
