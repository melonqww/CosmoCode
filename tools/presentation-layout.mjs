import { blocks } from './markdown-content.mjs';
export const SLIDE = { width: 13.333333, height: 7.5, x: .65, widthInside: 12.03, bottom: 6.85 };
export const runText = runs => runs.map(run => run.text).join('');
// Conservative Arial advance estimates, shared by the browser's slide-count
// guard and Node renderer. Fonts/viewers may differ; no text is discarded.
export function textAdvance(text, size = 18) { return [...text].reduce((sum, c) => sum + size * (/\s/u.test(c) ? .28 : /[ilI1.,:;!'|]/u.test(c) ? .29 : /[MWЖШЩЮФ@%]/u.test(c) ? .92 : /[A-ZА-ЯЁ]/u.test(c) ? .69 : /[\u2E80-\uFFFF]/u.test(c) ? 1 : .56), 0); }
export function wrappedLines(text, width, size) {
    const max = Math.max(12, width * 72 * .93);
    const lines = [];
    let start = 0, used = 0;
    for (const token of text.matchAll(/\n|[^\S\n]+|[^\s]+/gu)) {
        if (token[0] === '\n') {
            lines.push({ start, end: token.index + 1 });
            start = token.index + 1;
            used = 0;
            continue;
        }
        const span = textAdvance(token[0], size);
        if (used && used + span > max && !/^\s+$/u.test(token[0])) {
            lines.push({ start, end: token.index });
            start = token.index;
            used = 0;
        }
        if (span > max) {
            // A single unbreakable token still flows in Word/PowerPoint. Split
            // only at Unicode code-point boundaries for planning/continuation.
            let at = token.index;
            for (const c of token[0]) {
                const w = textAdvance(c, size);
                if (used && used + w > max) {
                    lines.push({ start, end: at });
                    start = at;
                    used = 0;
                }
                used += w;
                at += c.length;
            }
        }
        else
            used += span;
    }
    if (start < text.length || !lines.length)
        lines.push({ start, end: text.length });
    return lines;
}
const sliceRuns = (runs, start, end) => { let offset = 0; return runs.flatMap(run => { const a = Math.max(0, start - offset), b = Math.min(run.text.length, end - offset); offset += run.text.length; return b > a ? [{ ...run, text: run.text.slice(a, b) }] : []; }); };
function normalize(items) {
    return items.filter(b => !b.separator).flatMap(block => {
        if (block.kind === 'table')
            return [{ kind: 'table', rows: block.rows, align: block.align }];
        let runs = block.listPrefix ? block.runs.slice(1) : block.runs;
        const result = [];
        let offset = 0;
        for (const [index, line] of runText(runs).split('\n').entries()) {
            let selected = sliceRuns(runs, offset, offset + line.length);
            offset += line.length + 1;
            let list = index === 0 ? block.list : undefined;
            const manual = /^[ \t]*[•●]\s+/.exec(line);
            if (manual) {
                selected = sliceRuns(selected, manual[0].length, line.length);
                list = { ordered: false, level: 0 };
            }
            if (line.trim())
                result.push({ ...block, runs: selected, list, listPrefix: false });
        }
        return result;
    });
}
export function textBlocks(value) { return normalize(blocks(value ?? '')); }
function normalizedBlocks(item) {
    if (!item.blocks)
        return textBlocks(item.body ?? '');
    return normalize(item.blocks);
}
function heading(item) {
    if (typeof item.title !== 'string' || item.title.length > 180)
        throw Error('Slide title must be a string up to 180 characters.');
    let size = 30, lines;
    while (size >= 24) {
        lines = wrappedLines(item.title, SLIDE.widthInside, size);
        if (lines.length <= 2)
            break;
        size -= .5;
    }
    if (lines.length > 2)
        throw Error('Slide title is too long to display legibly. Shorten it without changing the required facts.');
    const height = Math.max(.5, lines.length * size / 72 * 1.25 + .05);
    return { size, height, y: .45, bottom: .45 + height };
}
function paragraphHeight(block, width, size) { const font = block.kind === 'code' ? Math.min(size, 17) : block.kind === 'heading' ? size + 2 : size; const left = block.list?.level ? Math.min(block.list.level, 4) * .25 : 0; return { size: font, left, height: Math.max(1, wrappedLines(runText(block.runs), width - left - (block.list ? .32 : 0), font).length) * font / 72 * 1.3 + .08 }; }
function textPages(items, width, height, { preferred = 22, minimum = 18 } = {}) {
    if (items.some(item => item.kind === 'table'))
        throw Error('A mixed table must be planned as its own exhibit.');
    let size = preferred;
    for (; size > minimum; size -= .5)
        if (items.reduce((n, b) => n + paragraphHeight(b, width, size).height, 0) <= height)
            break;
    const pages = [];
    let page = [], used = 0;
    const emit = () => {
        if (page.length)
            pages.push({ paragraphs: page, height: used, size });
        page = [];
        used = 0;
    };
    for (const block of items) {
        const measured = paragraphHeight(block, width, size);
        if (measured.height <= height) {
            if (used + measured.height > height)
                emit();
            page.push({ ...block, ...measured });
            used += measured.height;
            continue;
        }
        if (page.length)
            emit();
        const lines = wrappedLines(runText(block.runs), width - measured.left - (block.list ? .32 : 0), measured.size), count = Math.max(1, Math.floor((height - .08) / (measured.size / 72 * 1.3)));
        for (let offset = 0; offset < lines.length; offset += count) {
            const part = lines.slice(offset, offset + count), runs = sliceRuns(block.runs, part[0].start, part.at(-1).end);
            page.push({ ...block, ...measured, runs, list: offset ? undefined : block.list, height: part.length * measured.size / 72 * 1.3 + .08 });
            used = page[0].height;
            emit();
        }
    }
    emit();
    return pages.length ? pages : [{ paragraphs: [], height: 0, size }];
}
function notePlan(value, width) {
    const items = textBlocks(value);
    if (items.some(b => b.kind === 'table'))
        throw Error('Use a table slide for tabular explanations.');
    const paragraphs = items.map(b => ({ ...b, ...paragraphHeight(b, width, 16) }));
    const height = paragraphs.reduce((n, b) => n + b.height, 0);
    if (height > 2)
        throw Error('The slide explanation is too long. Move detail to a separate text slide.');
    return { paragraphs, height };
}
export function tableLayout(rows, width, height) {
    const count = rows[0]?.length;
    if (!count || count > 8 || rows.length < 2 || rows.some(r => r.length !== count))
        throw Error('Tables need a header and equally sized data rows, up to 8 columns.');
    const font = count >= 6 ? 14 : 16, pad = count <= 5 && rows.length > 10 ? 3 : 5;
    const strings = rows.map(row => row.map(cell => Array.isArray(cell) ? runText(cell) : String(cell)));
    const columns = Array.from({ length: count }, (_, i) => {
        const values = strings.map(row => row[i]), sizes = values.map(v => textAdvance(v, font) / 72).sort((a, b) => a - b);
        const typical = sizes[Math.floor((sizes.length - 1) * .8)] ?? 0;
        const longest = Math.max(...values.flatMap(value => value.split(/\s+/u)).map(word => textAdvance(word, font) / 72));
        const min = Math.max(.5, Math.min(width / count * 1.45, longest + pad * 2 / 72 + .06));
        const preferred = Math.min(4, Math.max(textAdvance(values[0], font) / 72, typical) + pad * 2 / 72);
        return { min, weight: Math.max(.05, preferred - min) };
    });
    const weights = columns.reduce((sum, c) => sum + c.weight, 0), minimum = columns.reduce((sum, c) => sum + c.min, 0), remaining = Math.max(0, width - minimum);
    const widths = columns.map(c => minimum > width ? c.min * width / minimum : c.min + remaining * c.weight / weights);
    const heights = strings.map(row => Math.max(...row.map((cell, i) => wrappedLines(cell, widths[i] - pad * 2 / 72, font).length)) * font / 72 * 1.35 + pad * 2 / 72 + .04);
    const pages = [];
    let current = [0], used = heights[0];
    for (let i = 1; i < rows.length; i++) {
        if (heights[0] + heights[i] > height)
            throw Error('A table row cannot fit at a readable font size. Shorten the cell text or divide its content across slides.');
        if (used + heights[i] > height) {
            pages.push(current);
            current = [0];
            used = heights[0];
        }
        current.push(i);
        used += heights[i];
    }
    if (current.length > 1)
        pages.push(current);
    if (pages.length > 1) {
        const base = Math.floor((rows.length - 1) / pages.length), extra = (rows.length - 1) % pages.length;
        let at = 1;
        const balanced = pages.map((_, i) => [0, ...Array.from({ length: base + (i < extra ? 1 : 0) }, () => at++)]);
        if (balanced.every(indices => indices.reduce((sum, i) => sum + heights[i], 0) <= height))
            pages.splice(0, pages.length, ...balanced);
    }
    return { widths, heights, pages, font, pad };
}
function exhibit(item, head) {
    const body = item.body ?? '', name = item.layout === 'chart' ? (item.chart?.name ?? item.name) : undefined;
    const note = notePlan(name && name !== item.title && !body.includes(name) ? name + (body ? '\n\n' + body : '') : body, SLIDE.widthInside);
    const y = head.bottom + .26 + (note.height ? note.height + .2 : 0), height = SLIDE.bottom - y;
    if (height < 1.1)
        throw Error('Not enough space for the exhibit after the title and explanation.');
    return { head, note, noteY: head.bottom + .2, y, height };
}
export function planPresentation(slides) {
    const result = [];
    for (const [index, original] of slides.entries()) {
        const item = { ...original }, head = heading(item);
        let plans = [];
        if (item.layout === 'title') {
            const titleLines = wrappedLines(item.title, 11.7, 40).length;
            if (titleLines > 3)
                throw Error('Cover title is too long.');
            const titleHeight = titleLines * 40 / 72 * 1.2 + .15, body = textPages(textBlocks(item.body ?? ''), 11.5, 6.5 - (1.4 + titleHeight + .3));
            if (body.length !== 1)
                throw Error('Cover text is too long. Use a short subtitle and put detail on a text slide.');
            plans = [{ ...item, titleHeight, bodyPlan: body[0], bodyY: 1.4 + titleHeight + .3 }];
        }
        else if (['section', 'quote'].includes(item.layout)) {
            const pages = textPages(textBlocks(item.body ?? ''), 10.7, 3.7, { preferred: 32, minimum: 24 });
            if (pages.length > 1)
                throw Error('Section/quote content is too long. Use a text slide for detail.');
            plans = [{ ...item, head, y: 2.35, bodyPlan: pages[0] }];
        }
        else if (item.layout === 'image') {
            const frame = exhibit(item, head), caption = notePlan(item.image.caption ?? '', SLIDE.widthInside);
            const imageHeight = frame.height - caption.height - (caption.height ? .18 : 0);
            if (imageHeight < 1)
                throw Error('Not enough space for the image and caption.');
            plans = [{ ...item, ...frame, imageHeight, caption }];
        }
        else if (item.layout === 'process') {
            const frame = exhibit(item, head), perRow = Math.min(3, item.steps.length), rows = Math.ceil(item.steps.length / 3);
            const width = (SLIDE.widthInside - .4 * (perRow - 1)) / perRow, height = (frame.height - .35 * (rows - 1)) / rows;
            const stepsPlan = item.steps.map((step, i) => {
                const title = notePlan('**' + step.title.replace(/\*/g, '\\*') + '**', width - .4);
                const body = textPages(textBlocks(step.body ?? ''), width - .4, height - title.height - .95);
                if (height - title.height - .95 < .4 || body.length > 1)
                    throw Error('Process step is too long. Shorten it or use cards.');
                return { title, body: body[0], x: SLIDE.x + (i % 3) * (width + .4), y: frame.y + Math.floor(i / 3) * (height + .35), width, height, number: i + 1 };
            });
            const naturalHeight = Math.max(1.8, ...stepsPlan.map(step => step.title.height + step.body.height + .95));
            for (const [i, step] of stepsPlan.entries()) {
                step.height = Math.min(height, naturalHeight);
                step.y = frame.y + Math.floor(i / 3) * (step.height + .35);
            }
            plans = [{ ...item, ...frame, stepsPlan }];
        }
        else if (['table', 'chart', 'cards', 'comparison'].includes(item.layout)) {
            const frame = exhibit(item, head);
            if (item.layout === 'table') {
                const layout = tableLayout(item.rows, SLIDE.widthInside, frame.height);
                plans = layout.pages.map(indices => ({ ...item, ...frame, rows: indices.map(i => item.rows[i]), rowHeights: indices.map(i => layout.heights[i]), widths: layout.widths, font: layout.font, pad: layout.pad }));
            }
            else if (item.layout === 'cards' || item.layout === 'comparison') {
                if (!Array.isArray(item.columns) || item.columns.length < 2 || item.columns.length > 3)
                    throw Error('Cards/comparison need 2–3 columns.');
                const width = (SLIDE.widthInside - .24 * (item.columns.length - 1)) / item.columns.length;
                const panelTitle = (value, w) => { const paragraphs = textBlocks('**' + value.replace(/\*/g, '\\*') + '**').map(b => ({ ...b, ...paragraphHeight(b, w, 20) })); return { paragraphs, height: paragraphs.reduce((n, b) => n + b.height, 0) }; };
                const columns = item.columns.map(col => { const title = panelTitle(col.title, width - .4), body = textPages(textBlocks(col.body ?? ''), width - .4, frame.height - title.height - .55); return { title, body, width, original: col }; });
                const count = Math.max(...columns.map(c => c.body.length));
                for (let part = 0; part < count; part++) {
                    const active = columns.filter(col => col.body[part]), width = (SLIDE.widthInside - .24 * (active.length - 1)) / active.length;
                    const columnsPlan = active.map(col => { const title = panelTitle(col.original.title, width - .4), body = textPages(col.body[part].paragraphs, width - .4, frame.height - title.height - .55); return { title, body, width }; });
                    const boxHeight = Math.max(1.5, ...columnsPlan.map(c => c.title.height + c.body[0].height + .55));
                    if (boxHeight > frame.height + .01)
                        throw Error('Card content does not fit. Split it across slides.');
                    plans.push({ ...item, ...frame, columnsPlan, boxHeight });
                }
            }
            else {
                const chart = item.chart ?? { type: item.type, labels: item.labels, values: item.values, name: item.name };
                const long = Math.max(...chart.labels.map(value => textAdvance(value, 12))) > 120;
                const perPage = chart.type === 'bar' && long && chart.labels.length > 8 ? 6 : 12;
                if (chart.type === 'line' && long && chart.labels.length > 8)
                    throw Error('Line chart labels are too long for 9–12 readable categories. Use shorter labels or explicit separate slides.');
                const max = Math.max(0, ...chart.values), min = Math.min(0, ...chart.values), step = 10 ** Math.floor(Math.log10(Math.max(Math.abs(max), Math.abs(min), 1)));
                for (let at = 0; at < chart.labels.length; at += perPage)
                    plans.push({ ...item, ...frame, chart: { ...chart, labels: chart.labels.slice(at, at + perPage), values: chart.values.slice(at, at + perPage) }, axisMin: Math.floor(min / step) * step, axisMax: Math.ceil(max / step) * step || step });
            }
        }
        else {
            const source = normalizedBlocks(item), chunks = [];
            let text = [];
            const flush = () => {
                if (text.length) {
                    chunks.push({ layout: 'text', items: text });
                    text = [];
                }
            };
            for (const block of source) {
                if (block.kind === 'table') {
                    flush();
                    chunks.push({ layout: 'table', rows: block.rows, align: block.align });
                }
                else
                    text.push(block);
            }
            flush();
            if (!chunks.length)
                chunks.push({ layout: 'text', items: [] });
            for (const chunk of chunks) {
                const y = head.bottom + .3, height = SLIDE.bottom - y;
                if (chunk.layout === 'table') {
                    const layout = tableLayout(chunk.rows, SLIDE.widthInside, height);
                    plans.push(...layout.pages.map(indices => ({ ...item, layout: 'table', head, y, height, note: { paragraphs: [], height: 0 }, rows: indices.map(i => chunk.rows[i]), align: chunk.align, rowHeights: indices.map(i => layout.heights[i]), widths: layout.widths, font: layout.font, pad: layout.pad })));
                }
                else
                    plans.push(...textPages(chunk.items, SLIDE.widthInside, height).map(bodyPlan => ({ ...item, layout: 'text', head, y, height, bodyPlan })));
            }
        }
        for (const [part, plan] of plans.entries())
            result.push({ ...plan, sourceSlide: index + 1, part: part + 1, parts: plans.length });
        if (result.length > 120)
            throw Error('Presentation exceeds 120 rendered slides.');
    }
    return result;
}
