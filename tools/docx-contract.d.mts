export type DocxBlock = {
    block: number;
    kind: string;
    section: string;
    text: string;
};
export type DocxSource = {
    version: 1;
    id: string;
    conversionDocumentId?: string;
    name: string;
    blocks: DocxBlock[];
    totalChars: number;
    images: {
        image: number;
        alt: string;
        available: boolean;
        dataUrl?: string;
        ocr?: string;
    }[];
    warnings: string[];
};
export function docxOverview(source: DocxSource): Record<string, unknown>;
export function docxTool(sources: DocxSource[], visual?: boolean, compact?: boolean): {
    type: 'function';
    function: {
        name: string;
        description: string;
        parameters: Record<string, unknown>;
    };
};
export function readDocxSource(source: DocxSource, args: Record<string, unknown>, compact?: boolean): Record<string, unknown>;
export function docxRequest(args:Record<string,unknown>):Record<string,unknown>;
