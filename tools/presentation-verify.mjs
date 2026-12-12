import { XMLParser, XMLValidator } from 'fast-xml-parser';
const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false });
const array = value => value === undefined ? [] : Array.isArray(value) ? value : [value];
export async function verifyPresentation(zip, expected) {
    const entries = Object.values(zip.files);
    if (entries.length > 5000 || entries.reduce((n, e) => n + (e._data?.uncompressedSize ?? 0), 0) > 64 * 1024 * 1024)
        throw Error('Expanded presentation exceeds limits.');
    const xml = async (name) => {
        const entry = zip.file(name);
        if (!entry || (entry._data?.uncompressedSize ?? 0) > 8 * 1024 * 1024)
            throw Error('Invalid presentation part size: ' + name);
        const value = await entry.async('string');
        if (value.length > 8 * 1024 * 1024 || /<!DOCTYPE|<!ENTITY/i.test(value) || XMLValidator.validate(value) !== true)
            throw Error('Invalid presentation XML: ' + name);
        return value;
    };
    const presentation = parser.parse(await xml('ppt/presentation.xml'))['p:presentation'];
    if (!presentation?.['p:sldSz'])
        throw Error('Presentation has no slide size.');
    const size = presentation['p:sldSz'], width = Number(size['@_cx']), height = Number(size['@_cy']);
    const names = entries.filter(e => /^ppt\/slides\/slide\d+\.xml$/.test(e.name)).map(e => e.name);
    const listed = array(presentation['p:sldIdLst']?.['p:sldId']).length;
    if (!names.length || names.length > 120 || listed !== names.length || expected?.slideCount !== undefined && expected.slideCount !== names.length)
        throw Error('Presentation slide count does not match its layout.');
    for (const name of names) {
        const raw = await xml(name), tree = parser.parse(raw)['p:sld']?.['p:cSld']?.['p:spTree'];
        for (const paragraph of raw.match(/<a:p(?:\s[^>]*)?>[\s\S]*?<\/a:p>/g) ?? [])
            if ((paragraph.match(/<a:pPr\b/g) ?? []).length > 1)
                throw Error('Duplicate PowerPoint paragraph properties.');
        for (const frame of array(tree?.['p:graphicFrame'])) {
            const transform = frame['p:xfrm'], table = frame['a:graphic']?.['a:graphicData']?.['a:tbl'];
            if (!table)
                continue;
            const y = Number(transform?.['a:off']?.['@_y']), x = Number(transform?.['a:off']?.['@_x']);
            const total = array(table['a:tr']).reduce((n, row) => n + Number(row['@_h']), 0), w = array(table['a:tblGrid']?.['a:gridCol']).reduce((n, col) => n + Number(col['@_w']), 0);
            if (!Number.isFinite(y + total + x + w) || y < 0 || x < 0 || y + total > height + 200 || x + w > width + 200)
                throw Error('Native table extends outside the slide.');
        }
    }
    for (const entry of entries.filter(e => /^ppt\/charts\/chart\d+\.xml$/.test(e.name)))
        await xml(entry.name);
    for (const entry of entries.filter(e => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(e.name)))
        await xml(entry.name);
    return { slideCount: names.length, layout: 'structural; viewer rendering is checked separately' };
}
