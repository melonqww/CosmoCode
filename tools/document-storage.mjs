import path from 'node:path';
import { realpath, readFile, stat } from 'node:fs/promises';
import { validateWordSource } from './word-edit-contract.mjs';
export const withinDocumentRoot = (root, file) => { const relative = path.relative(root, file); return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)); };
export async function loadDocument(root, id) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw Error('Invalid document ID.');
    const base = await realpath(root), folder = await realpath(path.join(base, id));
    if (path.dirname(folder).toLowerCase() !== base.toLowerCase()) throw Error('Document is outside storage.');
    const file = await realpath(path.join(folder, 'manifest.json'));
    if (path.dirname(file).toLowerCase() !== folder.toLowerCase() || (await stat(file)).size > 600000) throw Error('Invalid document manifest.');
    const manifest = JSON.parse(await readFile(file, 'utf8'));
    if (manifest.id !== id || !['pdf','docx','pptx'].includes(manifest.format)) throw Error('Invalid document manifest.');
    return manifest;
}
export async function wordSource(input) {
    const { documentId, path: requested } = input.args ?? {};
    validateWordSource(input.args ?? {});
    let file, original;
    if (documentId) {
        if (!input.documentDir) throw Error('Document storage is unavailable.');
        original = await loadDocument(input.documentDir, documentId);
        if (original.format !== 'docx') throw Error('Native reading and text edits support DOCX only.');
        const folder = await realpath(path.join(input.documentDir, documentId));
        file = await realpath(path.join(folder, 'document.docx'));
        if (path.dirname(file).toLowerCase() !== folder.toLowerCase()) throw Error('Document binary is outside storage.');
    } else {
        if (typeof requested !== 'string' || !requested.trim() || !input.config.files) throw Error('A local DOCX path requires enabled project file access.');
        const roots = await Promise.all((input.projectRoots ?? input.roots ?? []).map(root => realpath(root)));
        if (!roots.length) throw Error('Connect the project folder containing the DOCX.');
        file = await realpath(path.resolve(roots[0], requested));
        if (!roots.some(root => withinDocumentRoot(root, file))) throw Error('DOCX is outside connected project folders.');
        if (path.extname(file).toLowerCase() !== '.docx') throw Error('Choose a DOCX file.');
    }
    const info = await stat(file);
    if (!info.isFile() || info.size > 25 * 1024 * 1024) throw Error('DOCX must be a regular file up to 25 MiB.');
    const bytes = await readFile(file);
    if (bytes.length > 25 * 1024 * 1024) throw Error('DOCX exceeds 25 MiB.');
    return { file, bytes, original };
}
