import { docxTool, docxRequest, readDocxSource, type DocxSource } from '../../tools/docx-contract.mjs';
export type DocxAttachment = {
    name: string;
    docxSource?: DocxSource;
};
export function collectDocxAttachments(items: DocxAttachment[], query = '') {
    const unique = [...new Map(items.filter(i => i.docxSource?.version === 1).map(i => [i.docxSource!.id, i])).values()];
    const named = unique.filter(i => query.toLowerCase().includes(i.name.toLowerCase()));
    return [...new Map([...unique.slice(-8), ...named].map(i => [i.docxSource!.id, i])).values()].slice(-8);
}
export const attachmentDocxTool = (items: DocxAttachment[], visual = false, compact = false) => docxTool(items.map(i => i.docxSource!), visual, compact);
export function readAttachedDocx(items: DocxAttachment[], args: Record<string, unknown>, compact: boolean, visual = false) {
    args = docxRequest(args);
    if (args.image !== undefined && !visual)
        throw Error('DOCX image inspection requires confirmed image-input support.');
    const item = args.document === undefined && items.length === 1 ? items[0] : items.find(i => i.docxSource!.id === args.document);
    if (!item?.docxSource)
        throw Error('Select an attached DOCX document ID.');
    const result = readDocxSource(item.docxSource, args, compact);
    const image = args.image !== undefined ? item.docxSource.images.find(i => i.image === args.image)?.dataUrl : undefined;
    return { result, image };
}

