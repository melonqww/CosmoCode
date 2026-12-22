export const wordSchema = {
    type: 'object', description: 'Optional DOCX features; omit unless requested. Images use standalone Markdown ![alt text](relative/path.png "caption"); PNG/JPEG project files only, with file access enabled. Enclose paths with spaces in <...>. No remote URLs.',
    properties: {
        imageWidths:{type:"array",maxItems:24,items:{type:"integer",minimum:0,maximum:1200},description:"Image widths in pixels, in image order. Zero keeps automatic fit. Aspect ratio and page bounds are preserved."},
        header: { type: 'string', maxLength: 180, description: 'Running header, in the document language.' },
        footer: { type: 'string', maxLength: 180, description: 'Running footer text; page numbering remains automatic.' },
        contentsTitle: { type: 'string', maxLength: 100, description: 'Include a linked native table of contents for headings 1–3. Set its title in the document language. Page numbers populate when the viewer updates fields.' },
        tableCaptions: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 300 }, description: 'Complete caption text for each table in document order; use an empty string to skip a table. Keep the supplied language and numbering.' }
    }, additionalProperties: false
};
export function wordOptions(value = {}, items) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !Object.hasOwn(wordSchema.properties, key))) throw Error('Invalid Word options.');
    for (const [key, max] of [['header', 180], ['footer', 180], ['contentsTitle', 100]])
        if (value[key] !== undefined && (typeof value[key] !== 'string' || value[key].length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\r\n]/.test(value[key]))) throw Error(`word.${key}: expected a single line up to ${max} characters.`);
    if (value.tableCaptions !== undefined && (!Array.isArray(value.tableCaptions) || value.tableCaptions.length > 100 || value.tableCaptions.some(text => typeof text !== 'string' || text.length > 300 || /[\x00-\x1f]/.test(text)))) throw Error('word.tableCaptions: expected up to 100 caption strings, each up to 300 characters.');
    if (value.tableCaptions?.length > items.filter(item => item.kind === 'table').length) throw Error('word.tableCaptions has more entries than the document has tables.');
    if (value.contentsTitle?.trim() && !items.some(item => item.kind === 'heading' && item.level <= 3)) throw Error('A Word table of contents requires headings at levels 1–3.');
    if(value.imageWidths!==undefined&&(!Array.isArray(value.imageWidths)||value.imageWidths.length>24||value.imageWidths.some(n=>!Number.isInteger(n)||n<0||n>1200)))throw Error("Invalid Word image widths.");
    return value;
}
