import { planPresentation, SLIDE, runText, textAdvance, wrappedLines } from './presentation-layout.mjs';
import { presentationStyle, contrastInk } from './presentation-style.mjs';
import JSZip from 'jszip';
const FONT = 'Arial';
const colors = ['2563EB', '15803D', 'EA580C', '7C3AED', '0891B2', 'BE123C', '4D7C0F', 'A16207', '4338CA', '0F766E', 'C2410C', 'A21CAF'];
function rich(runs, color) { return runs.map(run => ({ text: run.text, options: { bold: run.bold, italic: run.italics, strike: run.strike, color, ...(run.code ? { fontFace: 'Consolas' } : {}), ...(run.href ? { hyperlink: { url: run.href }, underline: true } : {}) } })); }
function paragraphs(slide, items, x, y, w, color, fontFace = FONT) {
    for (const p of items) {
        const list = p.list, indent = (p.left ?? 0), font = p.size ?? 18;
        const bullet = list ? (list.ordered ? { type: 'number', numberType: 'arabicPeriod', numberStartAt: list.number ?? list.start ?? 1, indent: font } : { indent: font }) : undefined;
        const runs = rich(p.runs, color);
        if (list && runs.length)
            Object.assign(runs[0].options, { bullet, hanging: font * .24 });
        slide.addText(runs, { x: x + indent, y, w: w - indent, h: p.height, fontFace: p.kind === 'code' ? 'Consolas' : fontFace, fontSize: font, color, margin: 0, valign: 'top', breakLine: false, paraSpaceAfterPt: 0, lineSpacingMultiple: 1.15,
            ...(p.kind === 'heading' ? { bold: true } : {}), ...(list ? { bullet, hanging: font * .24 } : {}), ...(p.kind === 'code' ? { fill: { color: 'F1F5F9' } } : {}) });
        y += p.height;
    }
}
function labelLines(value, limit) {
    const lines = [];
    let line = '';
    for (const word of value.split(/\s+/u)) {
        if (line && textAdvance(line + ' ' + word, 12) > limit * 6) {
            lines.push(line);
            line = word;
        }
        else
            line += (line ? ' ' : '') + word;
    }
    if (line)
        lines.push(line);
    return lines.join('\n');
}
export async function renderPresentation(title, slides, design) {
    const { font, template } = presentationStyle(design);
    const paint = (...args) => paragraphs(...args, font);
    const plan = planPresentation(slides), { default: PptxGenJS } = await import('pptxgenjs');
    const deck = new PptxGenJS();
    deck.layout = 'LAYOUT_WIDE';
    deck.title = title;
    deck.author = 'CosmoCode';
    deck.lang = 'ru-RU';
    deck.theme = { headFontFace: font, bodyFontFace: font, lang: 'ru-RU' };
    const p = design.palette;
    for (const item of plan) {
        const slide = deck.addSlide();
        slide.background = { color: p.paper };
        if (item.notes)
            slide.addNotes(item.notes);
        if (template === 'classic')
            slide.addShape(deck.ShapeType.rect, { x: 0, y: 0, w: .12, h: SLIDE.height, line: { color: p.accent }, fill: { color: p.accent } });
        if (template === 'editorial')
            slide.addShape(deck.ShapeType.rect, { x: SLIDE.x, y: .18, w: 1.1, h: .055, line: { color: p.accent }, fill: { color: p.accent } });
        if (item.layout === 'title') {
            slide.background = { color: template === 'minimal' ? p.paper : p.ink };
            if (template === 'editorial') {
                slide.addShape(deck.ShapeType.rect, { x: 0, y: 0, w: .28, h: SLIDE.height, line: { color: p.accent }, fill: { color: p.accent } });
                slide.addShape(deck.ShapeType.rect, { x: .8, y: 6.25, w: 3.6, h: .09, line: { color: p.accent }, fill: { color: p.accent } });
            }
            slide.addText(item.title, { x: .8, y: 1.4, w: 11.7, h: item.titleHeight, fontFace: font, fontSize: 40, bold: true, color: template === 'minimal' ? p.ink : 'FFFFFF', margin: 0, valign: 'top', breakLine: false });
            paint(slide, item.bodyPlan.paragraphs, .85, item.bodyY, 11.5, template === 'minimal' ? p.ink : p.soft);
            continue;
        }
        slide.slideNumber = { x: 12.03, y: 7.04, w: .65, h: .22, fontFace: font, fontSize: 10, color: '64748B', align: 'right', margin: 0 };
        if (item.parts > 1)
            slide.addText(`${item.part}/${item.parts}`, { x: 10.9, y: 7.04, w: .8, h: .22, fontFace: font, fontSize: 10, color: '64748B', align: 'right', margin: 0 });
        slide.addText(item.title, { x: SLIDE.x, y: item.head.y, w: SLIDE.widthInside, h: item.head.height, fontFace: font, fontSize: item.head.size, bold: true, color: p.ink, margin: 0, valign: 'top', breakLine: false });
        if (item.note?.height)
            paint(slide, item.note.paragraphs, SLIDE.x, item.noteY, SLIDE.widthInside, p.ink);
        if (item.layout === 'section' || item.layout === 'quote') {
            slide.addShape(deck.ShapeType.rect, { x: SLIDE.x, y: 1.7, w: .08, h: 4.3, line: { color: p.accent }, fill: { color: p.accent } });
            paint(slide, item.bodyPlan.paragraphs, 1.15, item.y, 10.7, p.ink);
        }
        else if (item.layout === 'image') {
            const asset = item.imageAsset;
            if (!asset?.data)
                throw Error('Presentation image snapshot is missing.');
            const scale = Math.min(SLIDE.widthInside / asset.width, item.imageHeight / asset.height, item.image.width?item.image.width/96/asset.width:Infinity), w = asset.width * scale, h = asset.height * scale;
            slide.addImage({ data: 'image/' + asset.type + ';base64,' + asset.data.toString('base64'), x: SLIDE.x + (SLIDE.widthInside - w) / 2, y: item.y + (item.imageHeight - h) / 2, w, h, altText: item.image.alt });
            if (item.caption.height)
                paint(slide, item.caption.paragraphs, SLIDE.x, item.y + item.imageHeight + .18, SLIDE.widthInside, p.ink);
        }
        else if (item.layout === 'process') {
            item.stepsPlan.forEach((step, i) => {
                if (i % 3 && i > 0)
                    slide.addShape(deck.ShapeType.chevron, { x: step.x - .32, y: step.y + .25, w: .22, h: .25, line: { color: p.accent }, fill: { color: p.accent } });
                slide.addShape(deck.ShapeType.rect, { x: step.x, y: step.y, w: step.width, h: step.height, line: { color: p.soft }, fill: { color: p.soft } });
                slide.addText(String(step.number), { x: step.x + .2, y: step.y + .15, w: .45, h: .4, fontFace: font, fontSize: 20, bold: true, color: p.accent, margin: 0 });
                paint(slide, step.title.paragraphs, step.x + .2, step.y + .67, step.width - .4, p.ink);
                paint(slide, step.body.paragraphs, step.x + .2, step.y + .79 + step.title.height, step.width - .4, p.ink);
            });
        }
        else if (item.layout === 'text')
            paint(slide, item.bodyPlan.paragraphs, SLIDE.x, item.y, SLIDE.widthInside, p.ink);
        else if (item.layout === 'table') {
            const plain = cell => Array.isArray(cell) ? runText(cell) : cell;
            const numeric = item.rows[0].map((_, col) => item.rows.slice(1).every(row => /^[+\-−]?\d[\d\s.,]*(?:\s*(?:%|KZT|RUB|USD|EUR|₽|₸|\$|€))?$/u.test(plain(row[col]).trim())));
            const rows = item.rows.map((row, i) => row.map((cell, col) => ({ text: Array.isArray(cell) ? rich(cell, i === 0 ? contrastInk(p.accent) : p.ink) : cell, options: { bold: i === 0, color: i === 0 ? contrastInk(p.accent) : p.ink, fill: i === 0 ? p.accent : i % 2 ? p.soft : p.paper, align: item.align?.[col] ?? (i && numeric[col] ? 'right' : 'left'), valign: 'mid' } })));
            slide.addTable(rows, { x: SLIDE.x, y: item.y, w: SLIDE.widthInside, h: item.rowHeights.reduce((a, b) => a + b, 0), colW: item.widths, rowH: item.rowHeights, fontFace: font, fontSize: item.font, border: { type: 'solid', pt: .5, color: 'CBD5E1' }, margin: item.pad, paraSpaceAfterPt: 0, autoPage: false });
        }
        else if (item.layout === 'comparison' || item.layout === 'cards') {
            item.columnsPlan.forEach((col, i) => {
                const x = SLIDE.x + i * (col.width + .24);
                slide.addShape(template === 'classic' ? deck.ShapeType.roundRect : deck.ShapeType.rect, { x, y: item.y, w: col.width, h: item.boxHeight, rectRadius: .1, radius: .1, line: { color: p.soft }, fill: { color: p.soft } });
                paint(slide, col.title.paragraphs, x + .2, item.y + .18, col.width - .4, p.ink);
                paint(slide, col.body[0].paragraphs, x + .2, item.y + .18 + col.title.height + .12, col.width - .4, p.ink);
            });
        }
        else if (item.layout === 'chart') {
            const c = item.chart ?? { type: item.type, labels: item.labels, values: item.values, name: item.name };
            const longest = Math.max(...c.labels.map(value => textAdvance(value, 12))), horizontal = c.type === 'bar' && (longest > 120 || c.labels.length > 8);
            const labels = c.labels.map(value => labelLines(value, horizontal ? 31 : 20));
            const chartColors = c.type === 'pie' ? [p.accent, ...colors.filter(color => color !== p.accent)] : [p.accent];
            const opts = { x: SLIDE.x, y: item.y, w: SLIDE.widthInside, h: item.height, fontFace: font, showTitle: false, showLegend: c.type === 'pie', showLabel: false, showValue: c.type !== 'pie', showPercent: c.type === 'pie', legendPos: 'r', legendFontFace: font, legendFontSize: 14, chartColors,
                catAxisLabelFontFace: font, valAxisLabelFontFace: font, dataLabelFormatCode: c.type === 'pie' ? '0%' : '0.##', dataLabelColor: p.ink, dataLabelBkgrdColor: p.paper, dataLabelPosition: c.type === 'pie' ? 'bestFit' : horizontal ? 'outEnd' : c.type === 'line' ? 't' : 'outEnd', dataLabelFontFace: font, dataLabelFontSize: 14,
                catAxisLabelFontSize: 12, valAxisLabelFontSize: 12, catAxisLabelRotate: 0, catAxisLabelFrequency: '1', catAxisLineColor: '94A3B8', valAxisLineColor: '94A3B8', valGridLine: { color: 'CBD5E1', width: .5 }, catAxisTitleFontFace: font, valAxisTitleFontFace: font,
                ...(horizontal ? { barDir: 'bar', catAxisMultiLevelLabels: true } : c.type === 'bar' ? { barDir: 'col' } : {}), ...(c.type !== 'pie' ? { valAxisMinVal: item.axisMin, valAxisMaxVal: item.axisMax } : {}) };
            if (c.type === 'pie' && c.labels.reduce((n, v) => n + v.length, 0) > 650)
                throw Error('Pie chart category labels are too long for a readable legend. Use shorter labels or an explicit table slide.');
            slide.addChart(deck.ChartType[c.type], [{ name: c.name ?? item.title, labels, values: c.values }], opts);
        }
    }
    // PptxGenJS emits paragraph properties for every rich run. Keep the first
    // paragraph definition so subsequent inline runs cannot cancel its bullet.
    const zip = await JSZip.loadAsync(await deck.write({ outputType: 'nodebuffer' }));
    for (const name of Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))) {
        const xml = await zip.file(name).async('string');
        const fixed = xml.replace(/<a:p(?:\s[^>]*)?>[\s\S]*?<\/a:p>/g, paragraph => {
            let seen = false;
            return paragraph.replace(/<a:pPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:pPr>)/g, properties => {
                if (seen)
                    return '';
                seen = true;
                return properties;
            });
        });
        if (fixed !== xml)
            zip.file(name, fixed);
    }
    const binary = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    return { binary, layout: { sourceSlides: slides.length, slideCount: plan.length, continuations: plan.length - slides.length } };
}
