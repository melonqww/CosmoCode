import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import JSZip from 'jszip';
import { executeDocument, documentTools } from '../documents.mjs';
import { readOfficeDocument } from '../document-reader.mjs';
import { validateToolInput } from '../tool-contracts.mjs';
const root = path.resolve('Architecture/validation/word-features-regression');
const project = path.join(root, 'project');
await mkdir(project, { recursive: true });
function png(width, height) {
    const chunk = (name, data) => {
        const body = Buffer.concat([Buffer.from(name), data]); let crc = -1;
        for (const byte of body) { crc ^= byte; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
        const size = Buffer.alloc(4), sum = Buffer.alloc(4); size.writeUInt32BE(data.length); sum.writeUInt32BE((crc ^ -1) >>> 0);
        return Buffer.concat([size, body, sum]);
    };
    const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
    const pixels = Buffer.alloc((width * 3 + 1) * height, 190); for (let y = 0; y < height; y++) pixels[y * (width * 3 + 1)] = 0;
    return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
await writeFile(path.join(project, 'wide.png'), png(1200, 600));
await writeFile(path.join(project, 'tall.png'), png(200, 3000));
const input = { name: 'create_document', documentDir: root, roots: [project], config: { docx: true, files: true } };
async function generate(content, word, extra = {}) {
    const created = await executeDocument({ ...input, ...extra, args: { format: 'docx', content, word } });
    const file = path.join(root, created.artifact.id, 'document.docx'), zip = await JSZip.loadAsync(await readFile(file));
    return { created, file, zip, xml: await zip.file('word/document.xml').async('string'), manifest: JSON.parse(await readFile(path.join(root, created.artifact.id, 'manifest.json'), 'utf8')) };
}
const checks = [], skipped = [];
async function check(name, fn) { await fn(); checks.push(name); console.log('PASS ' + name); }
await check('Native contents is immediately readable, linked to unique heading bookmarks and refreshable', async () => {
    const doc = await generate('# Overview\nBody.\n\n## Detail\nText.\n\n# Overview\nEnd.', { contentsTitle: 'Contents' });
    assert(doc.xml.includes('TOC ')); assert(doc.xml.includes('1-3')); assert(doc.xml.includes('w:anchor="cosmo_heading_1"')); assert(doc.xml.includes('w:name="cosmo_heading_3"'));
    assert.equal((doc.xml.match(/w:bookmarkStart /g) ?? []).length, 3);
    assert(doc.xml.indexOf('Contents') < doc.xml.indexOf('Overview'));
    assert((await doc.zip.file('word/settings.xml').async('string')).includes('updateFields'));
    assert(doc.created.warnings.some(warning => warning.includes('Refresh fields')));
    const text = await readOfficeDocument(doc.file); assert(text.text.includes('Detail')); assert(text.text.includes('End.'));
});
await check('Running header/footer and page fields coexist with captions above their tables', async () => {
    const table = '| Code | Description |\n|---|---|\n' + Array.from({ length: 25 }, (_, i) => `| R${i} | Detail ${i} |`).join('\n');
    const doc = await generate('# Register\n' + table, { header: 'Project Alpha', footer: 'Internal copy', tableCaptions: ['Table 1 — Register'] });
    const header = await doc.zip.file('word/header1.xml').async('string'), footer = await doc.zip.file('word/footer1.xml').async('string');
    assert(header.includes('Project Alpha')); assert(footer.includes('Internal copy')); assert(footer.includes('NUMPAGES')); assert(footer.includes('PAGE'));
    assert(doc.xml.indexOf('Table 1 — Register') < doc.xml.indexOf('<w:tbl>')); assert(doc.xml.includes('w:pStyle w:val="Caption"')); assert(doc.xml.includes('w:keepNext'));
});
await check('Embedded images preserve bytes, aspect ratio, alternative text and adjacent captions', async () => {
    const doc = await generate('# Figures\n\n![Two to one diagram](wide.png "Figure 1 — Diagram")\n\n![Tall sample](tall.png "Figure 2 — Tall image")\n\nAFTER_FIGURES');
    const media = Object.keys(doc.zip.files).filter(name => /^word\/media\/[^/]+\.png$/.test(name)); assert.equal(media.length, 2);
    const blobs = await Promise.all(media.map(name => doc.zip.file(name).async('nodebuffer'))); assert(blobs.some(bytes => bytes.equals(png(1200, 600))));
    const extents = [...doc.xml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"/g)].map(match => [Number(match[1]), Number(match[2])]);
    assert.equal(extents.length, 2); assert(Math.abs(extents[0][0] / extents[0][1] - 2) < .01); assert(Math.abs(extents[1][0] / extents[1][1] - 1 / 15) < .002);
    assert(extents.every(([w,h]) => w <= 6130000 && h <= 8560000));
    assert(doc.xml.includes('descr="Two to one diagram"')); assert(doc.xml.includes('Figure 1 — Diagram')); assert(!doc.xml.includes('wp:anchor'));
    const relationships = await doc.zip.file('word/_rels/document.xml.rels').async('string'); assert(!relationships.includes('TargetMode="External"'));
    assert.equal(doc.manifest.images.length, 2);
});
await check('JPEG signatures and media types are retained instead of mislabeled as PNG', async () => {
    const bytes=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAQACADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDlKKKK/WT48KKKKAP/2Q==','base64'); await writeFile(path.join(project,'photo.bin'),bytes);
    const doc=await generate('![JPEG sample](photo.bin "Photo caption")');
    const names=Object.keys(doc.zip.files).filter(name=>/^word\/media\/[^/]+\.jpg$/.test(name)); assert.equal(names.length,1); assert((await doc.zip.file(names[0]).async('nodebuffer')).equals(bytes)); assert.equal(doc.manifest.images[0].type,'jpg');
});
await check('Editing reuses immutable image snapshots and Word options after original source removal', async () => {
    await writeFile(path.join(project, 'ephemeral.png'), png(40, 20));
    const doc = await generate('# Source\n\n![Saved image](ephemeral.png "Saved caption")', { header: 'Retained header', contentsTitle: 'Contents' });
    await rm(path.join(project, 'ephemeral.png'));
    const created = await executeDocument({ ...input, name: 'edit_document', config: { docx: true, files: false }, roots: [], args: { documentId: doc.created.artifact.id, content: '# Updated\n\n![Saved image](ephemeral.png "Saved caption")' } });
    const zip = await JSZip.loadAsync(await readFile(path.join(root, created.artifact.id, 'document.docx')));
    assert((await zip.file('word/header1.xml').async('string')).includes('Retained header')); assert((await zip.file('word/document.xml').async('string')).includes('Updated'));
    assert.equal(created.artifact.sourceId, doc.created.artifact.id); assert((await readFile(doc.file)).length > 0);
});
await check('Image references cannot read outside project roots, fetch URLs or bypass file settings', async () => {
    await writeFile(path.join(root, 'outside.png'), png(8, 8));
    for (const source of ['../outside.png', 'https://example.invalid/image.png', 'data:image/png;base64,AAAA', '//server/share/image.png', '%2e%2e/outside.png']) await assert.rejects(() => generate(`![Alt](${source})`));
    await assert.rejects(() => generate('![Alt](wide.png)', undefined, { config: { docx: true, files: false } }), /file access/i);
    await assert.rejects(() => generate('![Alt](wide.png)', undefined, { roots: [] }), /project folder/i);
    const link = path.join(project, 'escaped');
    let linked = false;
    try { await symlink(root, link, 'junction'); linked = true; }
    catch (error) { if (error.code !== 'EPERM') throw error; skipped.push('Junction creation is prohibited in this environment.'); console.log('SKIP junction escape fixture: EPERM'); }
    if (linked) try { await assert.rejects(() => generate('![Alt](escaped/outside.png)'), /outside/i); } finally { await rm(link); }
});
await check('Unsupported placement, formats, missing alt text and invalid options fail explicitly', async () => {
    for (const content of ['Before ![Alt](wide.png) after', '| A |\n|---|\n| ![Alt](wide.png) |', '- ![Alt](wide.png)', '![](wide.png)']) await assert.rejects(() => generate(content));
    await assert.rejects(() => generate('![Alt](folder with spaces/wide.png)'), /Invalid Markdown image/);
    const spaced = path.join(project, 'with space.png'); await writeFile(spaced, png(16, 8));
    for (const source of ['with%20space.png', '<with space.png>']) assert.equal((await generate(`![Alt](${source})`)).manifest.images.length, 1);
    await writeFile(path.join(project, 'fake.png'), 'not a PNG'); await assert.rejects(() => generate('![Alt](fake.png)'), /PNG and JPEG/);
    await assert.rejects(() => generate('Text', { contentsTitle: 'Contents' }), /requires headings/);
    await assert.rejects(() => generate('# Text', { tableCaptions: ['No table'] }), /more entries/);
    await assert.rejects(() => generate('# Text', { header: 'a\nb' }), /single line/);
    await assert.rejects(() => generate('# Text', { unknown: true }), /Invalid Word/);
    await assert.rejects(() => executeDocument({ ...input, config: { pdf: true }, args: { format: 'pdf', content: '![Alt](wide.png)' } }), /only in DOCX/);
});
await check('Image limits prevent unbounded work without creating a partial document', async () => {
    await assert.rejects(() => generate(Array.from({ length: 25 }, () => '![Alt](wide.png)').join('\n\n')), /at most 24/);
    await writeFile(path.join(project, 'huge.png'), Buffer.alloc(8 * 1024 * 1024 + 1)); await assert.rejects(() => generate('![Alt](huge.png)'), /8 MiB/); await rm(path.join(project, 'huge.png'));
});
await check('Optional Word guidance remains English and explains local images and field refresh', async () => {
    const word = documentTools({ docx: true })[0].function.parameters.properties.word;
    assert(!/[А-Яа-яЁё]/.test(JSON.stringify(word))); assert(word.description.includes('PNG/JPEG')); assert(word.properties.contentsTitle.description.includes('updates fields'));
});
await check('Shared agent and adapter argument validation accepts DOCX images on creation and replacement edits', async () => {
    const tools = documentTools({ docx: true, pdf: true });
    const create = tools.find(tool => tool.function.name === 'create_document').function.parameters;
    const edit = tools.find(tool => tool.function.name === 'edit_document').function.parameters;
    const content = '# Figure\n\n![Diagram](wide.png "Caption")';
    assert.equal(validateToolInput('create_document', { format: 'docx', content }, create), null);
    assert.equal(validateToolInput('edit_document', { documentId: 'a'.repeat(36), content }, edit), null);
    assert.match(validateToolInput('create_document', { format: 'pdf', content }, create), /only in DOCX/);
});
await writeFile(path.join(root, 'results.json'), JSON.stringify({ passed: checks.length, checks, skipped }, null, 2));
