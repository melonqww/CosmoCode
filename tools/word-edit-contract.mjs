export const wordSourceFields = { path: { type: 'string', description: 'For an existing project file, e.g. source.docx. Do not put a file path in documentId. The source is never overwritten.' }, documentId: { type: 'string', pattern: '^[0-9a-fA-F-]{36}$', description: 'Only an artifact UUID returned by document creation, not a filename or path.' } };
export function validateWordSource(args) {
    if (Boolean(args.documentId) === Boolean(args.path)) throw Error('Provide exactly one of documentId or path.');
    if (args.documentId !== undefined && (typeof args.documentId !== 'string' || !/^[a-f\d-]{36}$/i.test(args.documentId))) throw Error('documentId must be an artifact UUID. For a project file such as source.docx, use path instead of documentId.');
    if (args.path !== undefined && (typeof args.path !== 'string' || !args.path.trim())) throw Error('path must name an existing project DOCX.');
}
export const editsSchema = { type: 'array', minItems: 1, maxItems: 20, description: 'DOCX only: exact literal text replacements inside paragraphs or table cells. Preserve all other content and formatting. Read the source first. No Markdown, regex, paragraph insertion or whole-file rewrite.', items: { type: 'object', properties: { find: { type: 'string', minLength: 1, maxLength: 4000 }, replace: { type: 'string', maxLength: 8000 }, paragraph: { type: 'integer', minimum: 1, description: 'Optional paragraph number from read_word_document to disambiguate repeated text.' } }, required: ['find', 'replace'], additionalProperties: false } };
export function validateWordEdits(args) {
    if (!Array.isArray(args.edits) || !args.edits.length || args.edits.length > 20) throw Error('edits: provide 1–20 exact text replacements.');
    if (args.content !== undefined || args.slides !== undefined || args.design !== undefined || args.word !== undefined || args.title !== undefined) throw Error('Do not combine native DOCX edits with content, slides, design, word or title.');
    validateWordSource(args);
    if (args.sourceHash !== undefined && !/^[a-f\d]{64}$/i.test(args.sourceHash)) throw Error('sourceHash: copy the SHA-256 from read_word_document.');
    let total = 0;
    for (const edit of args.edits) {
        if (!edit || typeof edit !== 'object' || Array.isArray(edit) || Object.keys(edit).some(key => !['find','replace','paragraph'].includes(key)) || typeof edit.find !== 'string' || !edit.find.length || edit.find.length > 4000 || typeof edit.replace !== 'string' || edit.replace.length > 8000 || (edit.paragraph !== undefined && (!Number.isInteger(edit.paragraph) || edit.paragraph < 1))) throw Error('Each edit requires find and replace strings, with an optional positive paragraph number.');
        if (/[\x00-\x1f\uFFFE\uFFFF]/u.test(edit.find) || /[\x00-\x1f\uFFFE\uFFFF]/u.test(edit.replace) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(edit.find) || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(edit.replace)) throw Error('Edits must contain valid single-line XML text. Use separate edits for separate paragraphs.');
        if (edit.find === edit.replace) throw Error('The replacement must change the text.');
        total += edit.find.length + edit.replace.length;
    }
    if (total > 100000) throw Error('Combined edit text exceeds 100000 characters.');
}
