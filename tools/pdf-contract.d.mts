export type PdfPage = {
    page: number;
    text: string;
    images: number;
    ocr: boolean;
    readable: boolean;
    deferredOcr?: boolean;
    partial?: boolean;
    image?: string;
};
export type PdfSource = {
    version: 1;
    id: string;
    conversionDocumentId?: string;
    name: string;
    pages: PdfPage[];
    totalPages: number;
    indexedPages: number;
    totalChars: number;
    partial: boolean;
    warnings: string[];
};
export function pdfOverview(source: PdfSource): Record<string, unknown>;
export function pdfTool(sources: PdfSource[], visual?: boolean): {
    type: 'function';
    function: {
        name: string;
        description: string;
        parameters: Record<string, unknown>;
    };
};
export function readPdfSource(source: PdfSource, args: Record<string, unknown>, compact?: boolean): Record<string, unknown>;
