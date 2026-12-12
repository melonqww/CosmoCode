import { blocks, textOf } from './markdown-content.mjs';
import { planPresentation } from './presentation-layout.mjs';
export function planMarkdownSlides(title, items) {
    let heading = title, body = [], explicit = false;
    const result = [];
    const emit = () => { if (!body.length && !explicit)
        return; result.push({ title: heading, layout: 'text', blocks: body, body: body.map(item => item.kind === 'table' ? item.rows.map(row => row.map(textOf).join(' | ')).join('\n') : textOf(item.runs)).join('\n\n') }); body = []; explicit = false; };
    for (const item of items) {
        if (item.kind === 'heading') {
            emit();
            heading = textOf(item.runs);
            explicit = true;
        }
        else if (!item.separator)
            body.push(item);
    }
    emit();
    if (!result.length)
        result.push({ title, layout: 'text', body: title, blocks: blocks(title) });
    if (result.length > 120)
        throw Error('Presentation exceeds 120 slides.');
    return result;
}
export function presentationSlideCount(args) {
    const slides = Array.isArray(args.slides) ? args.slides : typeof args.content === 'string' ? planMarkdownSlides(args.title ?? 'Document', blocks(args.content)) : [];
    return planPresentation(slides).length;
}
