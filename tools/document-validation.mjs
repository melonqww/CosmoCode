export const palettes = { ocean: { accent: '2563EB', ink: '172554', paper: 'F8FAFC', soft: 'DBEAFE' }, forest: { accent: '15803D', ink: '14332A', paper: 'F7FAF8', soft: 'DCFCE7' }, sunset: { accent: 'EA580C', ink: '431407', paper: 'FFFAF5', soft: 'FFEDD5' }, violet: { accent: '7C3AED', ink: '2E1065', paper: 'FAF8FF', soft: 'EDE9FE' } };
export function designOptions(value = {}) { if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Некорректные параметры оформления.'); const theme = value.theme ?? 'ocean'; if (!palettes[theme])
    throw new Error('Неизвестная тема документа.'); if (value.accent !== undefined && !/^#?[0-9a-f]{6}$/i.test(value.accent))
    throw new Error('Акцентный цвет должен быть HEX.'); if (value.orientation !== undefined && !['portrait', 'landscape'].includes(value.orientation))
    throw new Error('Некорректная ориентация страницы.'); return { ...value, theme, palette: { ...palettes[theme], ...(value.accent ? { accent: value.accent.replace('#', '').toUpperCase() } : {}) } }; }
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
        if (!['title', 'text', 'comparison', 'cards', 'table', 'chart'].includes(input.layout))
            throw Error(at + '.layout: required title/text/comparison/cards/table/chart.');
        if (!text(input.body ?? '', 1600))
            throw Error(at + '.body: expected a string, maximum 1600 characters.');
        if (['comparison', 'cards'].includes(input.layout) && (!Array.isArray(input.columns) || input.columns.length < 2 || input.columns.length > 3 || input.columns.some(c => !c || !text(c.title, 100) || !text(c.body, 700))))
            throw Error(at + '.columns: provide 2–3 objects with title and body; use layout text for a plain bullet list.');
        if (input.layout === 'table' && (!Array.isArray(input.rows) || input.rows.length < 2 || input.rows.length > 20 || !Array.isArray(input.rows[0]) || input.rows[0].length < 1 || input.rows[0].length > 8 || input.rows.some(r => !Array.isArray(r) || r.length !== input.rows[0].length || r.some(cell => !text(cell, 200)))))
            throw Error(at + '.rows: required for layout table, e.g. [["Item","Value"],["A","12"]]. Use 2–20 equal-width rows of strings. columns is only for cards/comparison.');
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
