import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { executeDocument } from '../documents.mjs';
import { presentationSlideCount } from '../document-content.mjs';
import { planPresentation, SLIDE, tableLayout } from '../presentation-layout.mjs';
import {verifyPresentation} from '../presentation-verify.mjs';
const root = path.resolve('Architecture/validation/presentation-layout-regression');
await mkdir(root, { recursive: true });
const checks = [];
async function check(name, fn) { await fn(); checks.push(name); console.log('PASS ' + name); }
const chartXml = doc => doc.zip.file(Object.keys(doc.zip.files).find(n => /^ppt\/charts\/chart\d+\.xml$/.test(n))).async('string');
async function create(args) { const result = await executeDocument({ name: 'create_document', documentDir: root, config: { pptx: true }, args: { format: 'pptx', ...args } }), file = path.join(root, result.artifact.id, 'document.pptx'), zip = await JSZip.loadAsync(await readFile(file)); const names = Object.keys(zip.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(a.match(/(\d+)\.xml/)[1]) - Number(b.match(/(\d+)\.xml/)[1])); const xml = await Promise.all(names.map(n => zip.file(n).async('string'))); return { result, file, zip, xml, all: xml.join('\n') }; }
const rows = [['Code', 'Equipment description', 'Qty', 'Price KZT', 'Total KZT', 'Department', 'Status', 'Note'], ...Array.from({ length: 19 }, (_, i) => [`R${String(i + 1).padStart(2, '0')}`, 'Laboratory equipment set ' + (i + 1), String(i + 2), '1200', String((i + 2) * 1200), 'Main warehouse', 'Pending', 'Inspect packaging and serial number'])];
await check('Dense tables paginate without losing rows, repeat headers and expose the real slide count', async () => {
    const slides = [{ title: 'Register', layout: 'table', body: 'Values are synthetic. Currency: KZT.', rows }];
    const doc = await create({ slides });
    assert(doc.xml.length > 1);
    assert.equal(presentationSlideCount({ slides }), doc.xml.length);
    assert.equal(doc.result.presentation.slideCount, doc.xml.length);
    assert(doc.result.warnings[0].includes(String(doc.xml.length)));
    for (let i = 1; i <= 19; i++)
        assert.equal((doc.all.match(new RegExp('>R' + String(i).padStart(2, '0') + '<', 'g')) ?? []).length, 1);
    assert(doc.xml.every(xml => xml.includes('Equipment description') && xml.includes('Values are synthetic.')));
    const plan = planPresentation(slides);
    for (const page of plan)
        assert(page.y + page.rowHeights.reduce((a, b) => a + b, 0) <= SLIDE.bottom + .001);
});
await check('Column widths favor descriptions, numeric columns align right and small tables remain compact', async () => {
    const layout = tableLayout(rows, SLIDE.widthInside, 5);
    assert(layout.widths[1] > layout.widths[0]);
    assert(layout.widths[7] > layout.widths[2]);
    assert(Math.abs(layout.widths.reduce((a, b) => a + b, 0) - SLIDE.widthInside) < .0001);
    const slides = [{ title: 'Small table', layout: 'table', rows: [['Month', 'Sales'], ['Jan', '120'], ['Feb', '150'], ['Mar', '180'], ['Apr', '160']] }];
    const plan = planPresentation(slides);
    assert(plan[0].rowHeights.reduce((a, b) => a + b, 0) < 3);
    const doc = await create({ slides });
    assert(doc.all.includes('algn="r"'));
});
await check('Explanations are visible on tables, charts, cards and comparisons; chart measure names remain visible', async () => {
    const slides = [{ title: 'Table', layout: 'table', body: 'TABLE_NOTE', rows: [['A', 'B'], ['1', '2']] }, { title: 'Chart', layout: 'chart', body: 'CHART_NOTE', chart: { type: 'bar', labels: ['A', 'B'], values: [1, 2], name: 'Revenue KZT' } }, { title: 'Cards', layout: 'cards', body: 'CARDS_NOTE', columns: [{ title: 'A', body: 'One' }, { title: 'B', body: 'Two' }] }, { title: 'Comparison', layout: 'comparison', body: 'COMPARE_NOTE', columns: [{ title: 'A', body: 'One' }, { title: 'B', body: 'Two' }] }];
    const doc = await create({ slides });
    for (const value of ['TABLE_NOTE', 'CHART_NOTE', 'CARDS_NOTE', 'COMPARE_NOTE', 'Revenue KZT'])
        assert(doc.all.includes(value));
});
await check('Pie charts include a category legend and percentage labels without duplicating raw values', async () => {
    const doc = await create({ slides: [{ title: 'Orders', layout: 'chart', chart: { type: 'pie', labels: ['Equipment', 'Supplies', 'Service'], values: [50, 30, 20] } }] });
    const chart = await chartXml(doc);
    assert(chart.includes('<c:legend>'));
    assert(chart.includes('<c:showPercent val="1"'));
    assert(chart.includes('<c:showVal val="0"'));
    for (const label of ['Equipment', 'Supplies', 'Service'])
        assert(chart.includes(label));
    for (const value of [50, 30, 20])
        assert(chart.includes('>' + value + '</c:v>'));
    assert(Object.keys(doc.zip.files).some(n => /^ppt\/embeddings\/.*\.xlsx$/.test(n)));
});
await check('Long bar labels use a horizontal native chart and show every category tick', async () => {
    const labels = Array.from({ length: 12 }, (_, i) => 'Department ' + (i + 1) + ' for technical maintenance');
    const doc = await create({ slides: [{ title: 'Measurements', layout: 'chart', chart: { type: 'bar', labels, values: labels.map((_, i) => i + 1) } }] });
    const xml = await chartXml(doc);
    assert(xml.includes('<c:barDir val="bar"'));
    assert(xml.includes('<c:tickLblSkip val="1"'));
    assert(xml.includes('<c:legend>') === false);
    const all = (await Promise.all(Object.keys(doc.zip.files).filter(n => /^ppt\/charts\/chart\d+\.xml$/.test(n)).map(n => doc.zip.file(n).async('string')))).join('');
    for (let i = 1; i <= 12; i++)
        assert(all.includes('Department ' + i));
    assert.equal(doc.result.presentation.slideCount, 2);
});
await check('Both input paths preserve rich text, code fonts and native bullet/number paragraphs', async () => {
    const body = '**Important** and _emphasis_ with `code`.\n\n- **First** with rich text\n- Second\n\n3. Third\n4. Fourth';
    for (const args of [{ slides: [{ title: 'Formatting', layout: 'text', body }] }, { content: '# Formatting\n\n' + body }]) {
        const doc = await create(args);
        assert(doc.all.includes('b="1"'));
        assert(doc.all.includes('i="1"'));
        assert(doc.all.includes('Consolas'));
        assert(!doc.all.includes('**Important**'));
        assert(!doc.all.includes('`code`'));
        assert.equal((doc.all.match(/<a:buChar /g) ?? []).length, 2);
        for (const paragraph of doc.all.match(/<a:p>[\s\S]*?<\/a:p>/g) ?? [])
            assert((paragraph.match(/<a:pPr\b/g) ?? []).length <= 1);
        assert(doc.all.includes('startAt="3"'));
        assert(doc.all.includes('startAt="4"'));
    }
});
await check('Markdown tables become native tables with retained cell formatting and explicit alignment', async () => {
    const doc = await create({ content: '# Table\n\n| **Code** | Amount |\n|---|---:|\n| A | 1200 |\n| B | 2400 |' });
    assert(doc.all.includes('<a:tbl>'));
    assert(doc.all.includes('algn="r"'));
    assert(doc.all.includes('b="1"'));
    assert(!doc.all.includes('| Amount'));
    assert(!doc.all.includes('**Code**'));
});
await check('Long text and unequal columns continue without text loss or unannounced page changes', async () => {
    const body = 'Original text preserved. '.repeat(60) + 'TAIL_742';
    const slides = [{ title: 'Long text', layout: 'text', body }, { title: 'Unequal comparison', layout: 'comparison', columns: [{ title: 'Short', body: 'Short side remains once.' }, { title: 'Long', body: 'Long side retained. '.repeat(32) + 'COLUMN_END' }] }];
    const doc = await create({ slides });
    assert(doc.xml.length > 2);
    assert.equal((doc.all.match(/Original text preserved\./g) ?? []).length, 60);
    assert(doc.all.includes('TAIL_742'));
    assert.equal((doc.all.match(/Short side remains once\./g) ?? []).length, 1);
    assert(doc.all.includes('COLUMN_END'));
    assert(doc.result.presentation.continuations > 0);
});
await check('Impossible layouts fail explicitly before a partial artifact is written', async () => {
    const before = (await readdir(root)).length;
    await assert.rejects(() => create({ slides: [{ title: 'Too dense', layout: 'table', rows: [Array(8).fill('M'.repeat(200)), Array(8).fill('M'.repeat(200))] }] }), /cannot fit|too long|space/);
    await assert.rejects(() => create({ slides: [{ title: 'M'.repeat(180), layout: 'text', body: 'Text' }] }), /title is too long/);
    assert.equal((await readdir(root)).length, before);
});
await check('Export verification rejects mismatched counts and table geometry outside the slide',async()=>{
 const doc=await create({slides:[{title:'Geometry',layout:'table',rows:[['Code','Value'],['A','12']]}]});
 await assert.rejects(()=>verifyPresentation(doc.zip,{slideCount:2}),/count does not match/);
 const corrupt=await JSZip.loadAsync(await readFile(doc.file));let xml=await corrupt.file('ppt/slides/slide1.xml').async('string');xml=xml.replace(/(<p:graphicFrame>[\s\S]*?<p:xfrm>[\s\S]*?<a:off[^>]*y=")\d+"/,'$199999999"');corrupt.file('ppt/slides/slide1.xml',xml);await assert.rejects(()=>verifyPresentation(corrupt,{slideCount:1}),/outside the slide/);
});
await writeFile(path.join(root, 'results.json'), JSON.stringify({ passed: checks.length, checks }, null, 2));
