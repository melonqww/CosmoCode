import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { executeDocument, documentTools } from '../documents.mjs';
import { validateSlides, designOptions, palettes } from '../document-validation.mjs';
import { presentationFonts, contrastInk } from '../presentation-style.mjs';
import { validateToolInput } from '../tool-contracts.mjs';
import { verifyPresentation } from '../presentation-verify.mjs';
import { planPresentation } from '../presentation-layout.mjs';
const root = path.resolve('Architecture/validation/presentation-features-regression');
const project = path.join(root, 'project');
await mkdir(project, { recursive: true });
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aFOsAAAAASUVORK5CYII=', 'base64');
await writeFile(path.join(project, 'sample.png'), pixel);
const input = { name: 'create_document', documentDir: root, roots: [project], config: { pptx: true, files: true } };
const schema = documentTools(input.config).find(t => t.function.name === 'create_document').function.parameters;
const checks = [];
async function check(name, fn) { await fn(); checks.push(name); console.log('PASS ' + name); }
async function create(slides, design, extra = {}) {
    const args = { format: 'pptx', title: 'Fixture', slides, ...(design ? { design } : {}) };
    assert.equal(validateToolInput('create_document', args, schema), null);
    const result = await executeDocument({ ...input, ...extra, args: { ...args, ...extra.args } });
    const zip = await JSZip.loadAsync(await readFile(path.join(root, result.artifact.id, 'document.pptx')));
    await verifyPresentation(zip, result.presentation);
    const xml = (await Promise.all(Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).map(n => zip.file(n).async('string')))).join('\n');
    const manifest = JSON.parse(await readFile(path.join(root, result.artifact.id, 'manifest.json'), 'utf8'));
    return { result, zip, xml, manifest };
}
await check('Three templates and six fonts persist through edits with native text', async () => {
    for (const [i, font] of presentationFonts.entries()) {
        const template = ['classic', 'editorial', 'minimal'][i % 3];
        const d = await create([{ layout: 'title', title: 'Editable cover', body: 'Subtitle' }, { layout: 'text', title: 'Details', body: 'A concise **message**.' }], { font, template, theme: Object.keys(palettes)[i] });
        assert(d.xml.includes(`typeface="${font}"`));
        assert.equal(d.manifest.design.template, template);
        assert.equal(d.manifest.design.font, font);
        const edit = await create([{ layout: 'text', title: 'Updated', body: 'Retained design' }], undefined, { name: 'edit_document', args: { documentId: d.result.artifact.id } });
        assert.equal(edit.manifest.design.font, font);
        assert.equal(edit.manifest.design.template, template);
    }
});
await check('All ten palettes and bright custom accents choose readable table header text', async () => {
    assert.equal(Object.keys(palettes).length, 10);
    assert.equal(contrastInk('FFFFFF'), '111827');
    assert.equal(contrastInk('000000'), 'FFFFFF');
    const d = await create([{ layout: 'table', title: 'Data', rows: [['Label', 'Value'], ['A', '12']] }], { accent: '#FFFF00' });
    assert(d.xml.includes('val="111827"'));
    assert(d.xml.includes('val="FFFF00"'));
    assert.throws(() => designOptions({ font: 'Unknown font' }));
    assert.throws(() => designOptions({ template: 'unknown' }));
});
await check('Native image, alternative text and caption remain after the source is deleted', async () => {
    const slides = [{ layout: 'image', title: 'Source image', body: 'Explanation', image: { source: 'sample.png', alt: 'Accessible fixture', caption: 'Caption text' }, notes: 'Private speaker explanation' }];
    const d = await create(slides, { template: 'editorial' });
    assert(d.xml.includes('<p:pic>'));
    assert(d.xml.includes('Accessible fixture'));
    assert(d.xml.includes('Caption text'));
    assert(d.xml.includes('Explanation'));
    assert.equal(d.manifest.images.length, 1);
    assert(!JSON.stringify(d.manifest).includes('imageAsset'));
    await rm(path.join(project, 'sample.png'));
    const e = await create(slides, undefined, { name: 'edit_document', config: { pptx: true, files: false }, args: { documentId: d.result.artifact.id } });
    assert(e.xml.includes('<p:pic>'));
});
await check('Image insertion respects file access, project containment and data signatures', async () => {
    const image = source => [{ layout: 'image', title: 'Image', image: { source, alt: 'Fixture' } }];
    await assert.rejects(() => create(image('https://example.com/image.png')), /local project paths/);
    await writeFile(path.join(root, 'outside.png'), pixel);
    await assert.rejects(() => create(image('../outside.png')), /outside the project/);
    await writeFile(path.join(project, 'fake.png'), Buffer.from('not an image'));
    await assert.rejects(() => create(image('fake.png')), /PNG and JPEG/);
    await assert.rejects(() => create(image('fake.png'), undefined, { config: { pptx: true, files: false } }), /file access/);
});
await check('Speaker notes are separate from visible content and survive pagination', async () => {
    const d = await create([{ layout: 'text', title: 'Long text', body: ('Complete content. '.repeat(85)), notes: 'Speaker-only SECRET_NOTE' }]);
    assert(d.result.presentation.slideCount > 1);
    assert(!d.xml.includes('SECRET_NOTE'));
    const notes = Object.keys(d.zip.files).filter(n => /^ppt\/notesSlides\/notesSlide\d+\.xml$/.test(n));
    assert.equal(notes.length, d.result.presentation.slideCount);
    for (const n of notes)
        assert((await d.zip.file(n).async('string')).includes('SECRET_NOTE'));
});
await check('Processes are native ordered shapes and all six steps remain editable', async () => {
    const steps = Array.from({ length: 6 }, (_, i) => ({ title: 'Stage ' + (i + 1), body: 'Short action ' + (i + 1) }));
    const d = await create([{ layout: 'process', title: 'Workflow', steps, body: 'Follow the numbered order.' }]);
    assert.equal(d.result.presentation.slideCount, 1);
    assert(!d.xml.includes('<p:pic>'));
    for (const step of steps)
        assert(d.xml.includes(step.title) && d.xml.includes(step.body));
    assert(d.manifest.content.includes('Stage 6') && d.manifest.content.includes('Short action 6'));
    assert(d.xml.includes('prst="chevron"'));
    const short = planPresentation([{ layout: 'process', title: 'Short process', steps: steps.slice(0, 3) }])[0];
    assert(short.stepsPlan[0].height < short.height * .7);
});
await check('Section and quote layouts preserve text; invalid feature input fails', async () => {
    const d = await create([{ layout: 'section', title: 'A new section', body: 'Context' }, { layout: 'quote', title: 'A quoted passage', body: 'Exact quotation. — Source' }]);
    assert.equal(d.result.presentation.slideCount, 2);
    assert(d.xml.includes('Exact quotation.'));
    assert.throws(() => validateSlides([{ title: 'X', layout: 'image', image: { source: 'x' } }]), /alt/);
    assert.throws(() => validateSlides([{ title: 'X', layout: 'process', steps: [] }]), /steps/);
    assert.throws(() => validateSlides([{ title: 'X', layout: 'text', notes: 'x'.repeat(8001) }]), /notes/);
    assert.throws(() => validateSlides([{ title: 'X', layout: 'quote' }]), /quotation in body/);
});
await check('Oversized combined metadata fails before creating an artifact folder', async () => {
    const before = (await readdir(root)).sort();
    const slides = Array.from({ length: 80 }, (_, i) => ({ layout: 'text', title: 'Slide ' + i, notes: 'A'.repeat(8000) }));
    await assert.rejects(() => create(slides), /Слишком много данных оформления/);
    assert.deepEqual((await readdir(root)).sort(), before);
});
console.log(JSON.stringify({ passed: checks.length }));
