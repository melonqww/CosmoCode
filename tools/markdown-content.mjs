import { marked } from 'marked';
export function textOf(tokens = []) { return tokens.map(t => t.tokens ? textOf(t.tokens) : t.type === 'br' ? '\n' : t.text ?? '').join(''); }
export function inline(tokens = [], style = {}) {
    if (tokens.some(t => t.type === 'image'))
        throw Error('Place each Word image on its own Markdown paragraph, outside lists and tables.');
    return tokens.flatMap(t => t.type === 'strong' ? inline(t.tokens, { ...style, bold: true }) : t.type === 'em' ? inline(t.tokens, { ...style, italics: true }) : t.type === 'del' ? inline(t.tokens, { ...style, strike: true }) : t.type === 'link' ? inline(t.tokens, { ...style, ...(/^(https?:|mailto:)/i.test(t.href ?? '') ? { href: t.href } : {}) }) : [{ text: t.tokens ? textOf(t.tokens) : t.type === 'br' ? '\n' : t.text ?? '', ...style, ...(t.type === 'codespan' ? { code: true } : {}) }]);
}
export function blocks(content, { images = false } = {}) {
    const tokens = marked.lexer(content, { gfm: true });
    let count = 0, listId = 0;
    function listItems(list, level = 0) { if (level > 8)
        throw Error('Lists support up to 9 levels.'); const reference = 'list-' + (++listId); return list.items.flatMap((item, index) => { const prefix = list.ordered ? `${(list.start || 1) + index}. ` : '• '; const result = []; let first = true; for (const token of item.tokens) {
        if (token.type === 'list') {
            result.push(...listItems(token, level + 1));
            continue;
        }
        for (const block of visit([token])) {
            if (block.kind === 'image')
                throw Error('Place Word images outside lists.');
            if (first) {
                block.runs = [{ text: prefix }, ...(block.runs ?? [])];
                Object.assign(block, { list: { reference, level, ordered: list.ordered, start: list.start || 1, number: (list.start || 1) + index }, listPrefix: true });
                first = false;
            }
            result.push(block);
        }
    } return result; }); }
    function visit(items, depth = 0) {
        if (depth > 12)
            throw new Error('Слишком глубокая вложенность документа.');
        return items.flatMap(t => {
            if (++count > 3000)
                throw new Error('Слишком много элементов документа.');
            if (t.type === 'space')
                return [];
            if (t.type === 'heading')
                return [{ kind: 'heading', level: t.depth, runs: inline(t.tokens) }];
            if (t.type === 'paragraph' || t.type === 'text') {
                const parts = t.tokens ?? marked.Lexer.lexInline(t.text);
                if (parts.some(part => part.type === 'text' && /(?<!\\)!\[[^\]\n]*\]\(/.test(part.raw ?? part.text)))
                    throw Error('Invalid Markdown image. Use ![alt](relative/path.png "caption"); put paths with spaces in angle brackets or encode spaces as %20.');
                if (parts.some(part => part.type === 'image')) {
                    if (!images)
                        throw Error('Images are currently supported only in DOCX.');
                    if (parts.some(part => part.type !== 'image' && !(part.type === 'text' && !part.text.trim()) && part.type !== 'br'))
                        throw Error('Place each Word image on its own Markdown paragraph.');
                    return parts.filter(part => part.type === 'image').map(part => ({ kind: 'image', source: part.href, alt: part.text ?? '', caption: part.title ?? '', runs: [] }));
                }
                return [{ kind: 'paragraph', runs: inline(parts) }];
            }
            if (t.type === 'code')
                return [{ kind: 'code', runs: [{ text: t.text }] }];
            if (t.type === 'list')
                return listItems(t);
            if (t.type === 'blockquote')
                return visit(t.tokens, depth + 1);
            if (t.type === 'table')
                return [{ kind: 'table', align: t.align, rows: [t.header, ...t.rows].map(row => row.map(cell => inline(cell.tokens))) }];
            if (t.type === 'hr')
                return [{ kind: 'paragraph', separator: true, runs: [{ text: '—' }] }];
            if (t.type === 'html')
                throw new Error('Используйте Markdown вместо HTML.');
            return [{ kind: 'paragraph', runs: [{ text: t.raw ?? '' }] }];
        });
    }
    return visit(tokens);
}
