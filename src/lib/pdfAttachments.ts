import { invoke } from '@tauri-apps/api/core';
import { pdfTool, readPdfSource, type PdfSource } from '../../tools/pdf-contract.mjs';
export type PdfAttachment = {
    docxSource?: import('../../tools/docx-contract.mjs').DocxSource;
    name: string;
    dataUrl?: string;
    xlsxSource?: import('../../tools/xlsx-contract.mjs').XlsxSource;
    pdfSource?: PdfSource;
    historyPdf?: {
        chatId: string;
        messageId: string;
        attachmentIndex: number;
    };
};
export function collectPdfAttachments(items: PdfAttachment[], query = ''): PdfAttachment[] {
    const unique = [...new Map(items.filter(item => item.pdfSource?.version === 1).map(item => [item.pdfSource!.id, item])).values()];
    const named = unique.filter(item => query.toLowerCase().includes(item.name.toLowerCase()));
    return [...new Map([...unique.slice(-8), ...named].map(item => [item.pdfSource!.id, item])).values()].slice(-8);
}
export function attachmentPdfTool(items: PdfAttachment[], visualSupported = false) {
    return pdfTool(items.map(item => item.pdfSource!), visualSupported);
}
export async function readAttachedPdf(items: PdfAttachment[], args: Record<string, unknown>, compact: boolean, visualSupported = false) {
    if(args.view === true && !visualSupported)throw Error('PDF image inspection requires confirmed image-input support. Read the extracted text or OCR instead.');
    const item = args.document === undefined && items.length === 1 ? items[0] : items.find(item => item.pdfSource!.id === args.document);
    if (!item?.pdfSource)
        throw Error('Select a PDF from the attached document IDs.');
    let source = item.pdfSource;
    let result = readPdfSource(source, args, compact);
    let image: string | undefined;
    if (args.page !== undefined && (args.view === true || result.needsPage === true)) {
        if (!item.dataUrl && !item.historyPdf)
            throw Error('Original PDF bytes are unavailable; attach it again to inspect this page.');
        const loaded = item.historyPdf && !item.dataUrl
            ? await invoke<{
                pdfSource: PdfSource;
            }>('read_history_pdf_attachment', { ...item.historyPdf, page: args.page, view: args.view === true })
            : await invoke<{
                pdfSource: PdfSource;
            }>('extract_document_attachment', { name: item.name, dataUrl: item.dataUrl, page: args.page, view: args.view === true });
        if (loaded.pdfSource.id !== source.id)
            throw Error('PDF source changed; attach it again.');
        source = loaded.pdfSource;
        image = source.pages[0]?.image ? 'data:image/jpeg;base64,' + source.pages[0].image : undefined;
        result = readPdfSource(source, args, compact);
    }
    return { result: { ...result, ...(image ? { imageProvided: true } : {}) }, image };
}
