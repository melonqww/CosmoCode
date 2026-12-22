// DOCX layout is application-owned; docx serializes the native Word structures.
const A4 = { width: 11906, height: 16838 }, margin = 1134;
const plain = runs => runs.map(run => run.text).join('');
const numeric = value => /^[+\-−]?\d[\d\s.,]*(?:\s*(?:%|[₽$€₸]|RUB|USD|EUR|KZT|руб\.?|шт\.?))?$/iu.test(value.trim());
// Approximate Calibri 9.5 pt advance widths, in twips. Bounded samples avoid a
// single long outlier consuming the entire table; cell text is never truncated.
function advance(value) {
    return [...value].reduce((sum, c) => sum + (/\s/u.test(c) ? 45 : /[ilI1.,:;!'|]/u.test(c) ? 48 : /[MWЖШЩЮФ@%]/u.test(c) ? 145 : /[A-ZА-ЯЁ]/u.test(c) ? 112 : 90), 0);
}
export function wordTableLayout(rows, availableWidth) {
    const count = rows[0]?.length ?? 0;
    if (!count || rows.some(row => row.length !== count))
        throw Error('Word tables require equally sized, nonempty rows.');
    const columns = Array.from({ length: count }, (_, col) => {
        const header = plain(rows[0][col]);
        const values = rows.slice(1, 201).map(row => plain(row[col])).filter(value => value.trim());
        const sizes = values.map(value => Math.max(...value.split('\n').map(advance))).sort((a, b) => a - b);
        const typical = sizes[Math.floor(Math.max(0, sizes.length - 1) * .8)] ?? 0;
        const longestWord = Math.max(0, ...[header, ...values].flatMap(value => value.split(/\s+/u)).map(advance));
        const min = Math.min(availableWidth / count, Math.max(540, Math.min(longestWord + 180, availableWidth * .22)));
        return { numeric: values.length > 0 && values.filter(numeric).length / values.length >= .8, min,
            preferred: Math.max(min, Math.min(advance(header) + 180, availableWidth * .25), Math.min(typical + 180, availableWidth * .42)) };
    });
    const minimum = columns.reduce((sum, col) => sum + col.min, 0);
    const remaining = Math.max(0, availableWidth - minimum);
    const weights = columns.map(col => Math.max(120, col.preferred - col.min));
    const totalWeight = weights.reduce((sum, value) => sum + value, 0);
    const widths = columns.map((col, i) => Math.floor(col.min + remaining * weights[i] / totalWeight));
    widths[widths.length - 1] += availableWidth - widths.reduce((sum, width) => sum + width, 0);
    return { widths, numeric: columns.map(col => col.numeric) };
}
function rowHeight(row, widths) {
    const wrappedLines = (text, width) => text.split('\n').reduce((total, line) => {
        let lines = 1, used = 0;
        for (const word of line.match(/\S+\s*/gu) ?? []) {
            const size = advance(word);
            if (used && used + size > width) {
                lines++;
                used = 0;
            }
            if (size > width) {
                lines += Math.floor((size - 1) / width);
                used = size % width || width;
            }
            else
                used += size;
        }
        return total + lines;
    }, 0);
    return Math.max(...row.map((runs, i) => wrappedLines(plain(runs), Math.max(100, widths[i] - 180)))) * 260 + 140;
}
export async function wordDocument(title, items, design = {}, word = {}) {
    const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, HeadingLevel, ExternalHyperlink, InternalHyperlink, LevelFormat, AlignmentType, WidthType, TableLayoutType, BorderStyle, VerticalAlign, PageOrientation, Footer, Header, PageNumber, ImageRun, Bookmark, TableOfContents } = await import('docx');
    const maxColumns = Math.max(0, ...items.filter(item => item.kind === 'table').map(item => item.rows[0]?.length ?? 0));
    const landscape = (design.orientation ?? (maxColumns >= 7 ? 'landscape' : 'portrait')) === 'landscape';
    const pageWidth = landscape ? A4.height : A4.width, pageHeight = landscape ? A4.width : A4.height;
    const availableWidth = pageWidth - margin * 2, availableHeight = pageHeight - margin * 2;
    const ink = (design.accent ? design.palette?.accent ?? design.accent.replace('#', '').toUpperCase() : design.palette?.ink) ?? '1F2937', soft = design.palette?.soft ?? 'E2E8F0';
    const border = { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' };
    const runs = values => values.flatMap(run => {
        const children = run.text.split('\n').map((text, index) => new TextRun({ text, break: index ? 1 : undefined, bold: run.bold, italics: run.italics, strike: run.strike,
            ...(run.code ? { style: 'CosmoInlineCode' } : {}), ...(run.href ? { style: 'Hyperlink' } : {}) }));
        return run.href ? [new ExternalHyperlink({ link: run.href, children })] : children;
    });
    const paragraph = (values, options = {}) => new Paragraph({ ...options, children: options.children ?? runs(values) });
    const lists = [...new Map(items.filter(item => item.list).map(item => [item.list.reference, item.list])).values()];
    const numbering = { config: lists.map(list => ({ reference: list.reference, levels: Array.from({ length: 9 }, (_, level) => ({ level, format: list.ordered ? LevelFormat.DECIMAL : LevelFormat.BULLET, text: list.ordered ? '%' + (level + 1) + '.' : '•', start: list.start, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 480 * (level + 1), hanging: 240 } } } })) })) };
    const long = items.reduce((sum, item) => sum + (item.runs ? plain(item.runs).length : item.rows?.reduce((n, row) => n + row.reduce((m, cell) => m + plain(cell).length, 0), 0) ?? 0), 0) > 5000 || items.some(item => item.kind === 'table' && item.rows.length > 20);
    const children = [];
    const headings = items.filter(item => item.kind === 'heading');
    const bookmarks = new Map(headings.map((item, index) => [item, 'cosmo_heading_' + (index + 1)]));
    if (word.contentsTitle?.trim()) {
        children.push(new Paragraph({ style: 'CosmoContentsTitle', text: word.contentsTitle }));
        children.push(new TableOfContents(word.contentsTitle, { headingStyleRange: '1-3', hyperlink: true, contentChildren: headings.filter(item => item.level <= 3).map(item => new Paragraph({ style: 'TOC' + item.level, children: [new InternalHyperlink({ anchor: bookmarks.get(item), children: runs(item.runs) })] })) }));
    }
    let tableIndex = 0;
    let previousTable = false;
    let imageIndex=0;
    for (const item of items) {
        if (item.kind === 'table') {
            const caption = word.tableCaptions?.[tableIndex++];
            if (caption) children.push(new Paragraph({ style: 'Caption', text: caption, keepNext: true }));
            const layout = wordTableLayout(item.rows, availableWidth);
            const headerHeight = rowHeight(item.rows[0], layout.widths);
            children.push(new Table({ width: { size: availableWidth, type: WidthType.DXA }, columnWidths: layout.widths, layout: TableLayoutType.FIXED,
                margins: { top: 65, bottom: 65, left: 90, right: 90 },
                borders: { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border },
                rows: item.rows.map((row, rowIndex) => {
                    const keep = rowHeight(row, layout.widths) <= availableHeight - (rowIndex ? headerHeight : 0) - 300;
                    return new TableRow({ ...(rowIndex === 0 && keep ? { tableHeader: true } : {}), ...(keep ? { cantSplit: true } : {}), children: row.map((cell, col) => new TableCell({
                            width: { size: layout.widths[col], type: WidthType.DXA }, verticalAlign: VerticalAlign.CENTER,
                            shading: { fill: rowIndex === 0 ? soft : rowIndex % 2 === 0 ? 'F8FAFC' : 'FFFFFF' },
                            children: [paragraph(cell, { style: rowIndex === 0 ? 'CosmoTableHeader' : 'CosmoTable',
                                    alignment: rowIndex && (item.align?.[col] === 'right' || !item.align?.[col] && layout.numeric[col]) ? AlignmentType.RIGHT : item.align?.[col] === 'center' ? AlignmentType.CENTER : AlignmentType.LEFT,
                                    keepNext: rowIndex === 0 && keep, widowControl: true })]
                        })) });
                }) }));
            previousTable = true;
            continue;
        }
        if (item.kind === 'image') {
            if (!item.image) throw Error('Word image was not prepared.');
            const image = item.image;
            // 96 dpi, never upscale. Reserve space for a caption on the same page.
            const wanted=word.imageWidths?.[imageIndex++]||image.width;
            const scale = Math.min(wanted/image.width, (availableWidth / 15) / image.width, ((availableHeight - 1100) / 15) / image.height);
            children.push(new Paragraph({ alignment: AlignmentType.CENTER, keepNext: !!item.caption, spacing: { before: 160, after: 120 }, children: [new ImageRun({ type: image.type, data: image.data, transformation: { width: Math.max(1, Math.round(image.width * scale)), height: Math.max(1, Math.round(image.height * scale)) }, altText: { name: 'Figure', description: item.alt, title: item.caption || item.alt } })] }));
            if (item.caption) children.push(new Paragraph({ style: 'Caption', alignment: AlignmentType.CENTER, text: item.caption }));
            previousTable = false;
            continue;
        }
        if (item.separator) {
            children.push(new Paragraph({ style: 'CosmoRule', border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' } } }));
            previousTable = false;
            continue;
        }
        const heading = item.kind === 'heading';
        const values = item.listPrefix ? item.runs.slice(1) : item.runs;
        children.push(paragraph(values, {
            ...(heading ? { children: [new Bookmark({ id: bookmarks.get(item), children: runs(values) })] } : {}),
            ...(heading ? { heading: [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6][item.level - 1], keepNext: true } : {}),
            ...(item.list ? { numbering: { reference: item.list.reference, level: item.list.level } } : {}),
            ...(item.kind === 'code' ? { style: 'CosmoCode' } : {}),
            ...(previousTable ? { spacing: { before: 240, after: 120 } } : {}), widowControl: true
        }));
        previousTable = false;
    }
    const headingStyle = size => ({ run: { font: 'Calibri', size, bold: true, color: ink }, paragraph: { keepNext: true, keepLines: true, spacing: { before: 240, after: 120 }, widowControl: true } });
    const footer = long || word.footer ? new Footer({ children: [new Paragraph({ style: 'CosmoFooter', alignment: AlignmentType.CENTER, children: [...(word.footer ? [new TextRun(word.footer), ...(long ? [new TextRun(' · ')] : [])] : []), ...(long ? [new TextRun({ children: [PageNumber.CURRENT] }), new TextRun(' / '), new TextRun({ children: [PageNumber.TOTAL_PAGES] })] : [])] })] }) : undefined;
    const header = word.header ? new Header({ children: [new Paragraph({ style: 'CosmoFooter', text: word.header })] }) : undefined;
    return Packer.toBuffer(new Document({ title, creator: 'CosmoCode', numbering, features: { updateFields: true },
        styles: { default: { document: { run: { font: 'Calibri', size: 22, color: '1F2937' }, paragraph: { spacing: { line: 276, after: 120 }, widowControl: true } }, title: headingStyle(40), heading1: headingStyle(36), heading2: headingStyle(28), heading3: headingStyle(24), heading4: headingStyle(22), heading5: headingStyle(22), heading6: headingStyle(22) },
            paragraphStyles: [
                { id: 'Caption', name: 'Caption', basedOn: 'Normal', run: { size: 19, color: '475569' }, paragraph: { spacing: { before: 100, after: 120 }, widowControl: true } },
                { id: 'CosmoContentsTitle', name: 'Contents title', basedOn: 'Normal', ...headingStyle(28) },
                ...[1, 2, 3].map(level => ({ id: 'TOC' + level, name: 'toc ' + level, basedOn: 'Normal', paragraph: { indent: { left: (level - 1) * 240 }, spacing: { before: 0, after: 80 } } })),
                { id: 'CosmoTable', name: 'Table text', basedOn: 'Normal', run: { font: 'Calibri', size: 19 }, paragraph: { spacing: { before: 0, after: 0, line: 240 }, widowControl: true } },
                { id: 'CosmoTableHeader', name: 'Table header', basedOn: 'CosmoTable', run: { bold: true, color: ink }, paragraph: { keepNext: true } },
                { id: 'CosmoCode', name: 'Code block', basedOn: 'Normal', run: { font: 'Consolas', size: 19 }, paragraph: { shading: { fill: 'F1F5F9' }, spacing: { before: 120, after: 120, line: 260 }, keepNext: false } },
                { id: 'CosmoRule', name: 'Section separator', basedOn: 'Normal', run: { size: 2 }, paragraph: { spacing: { before: 100, after: 160, line: 40 }, keepNext: true } },
                { id: 'CosmoFooter', name: 'Page numbering', basedOn: 'Normal', run: { font: 'Calibri', size: 18, color: '64748B' }, paragraph: { spacing: { before: 0, after: 0 } } }
            ], characterStyles: [{ id: 'CosmoInlineCode', name: 'Inline code', run: { font: 'Consolas' } }] },
        sections: [{ properties: { page: { size: { width: A4.width, height: A4.height, orientation: landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT }, margin: { top: margin, bottom: margin, left: margin, right: margin, header: 567, footer: 567 } } }, ...(footer ? { footers: { default: footer } } : {}), ...(header ? { headers: { default: header } } : {}), children }] }));
}
