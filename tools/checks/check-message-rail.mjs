import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, rm, readFile } from 'node:fs/promises';

await mkdir('tests/.rail-runtime', { recursive: true });
try {
  await build({
    stdin: {
      contents: [
        "export * from './src/lib/messageRail';",
        "export * from './src/lib/revisionView';",
      ].join('\n'),
      resolveDir: process.cwd(),
    },
    outfile: 'tests/.rail-runtime/check.mjs',
    bundle: true,
    platform: 'node',
    format: 'esm',
  });

  const {
    extractRailTurns,
    buildMessageRailItems,
    formatRailRange,
    revisionView,
  } = await import('../../tests/.rail-runtime/check.mjs');

  // 1. Fewer than 2 turns -> empty rail
  assert.deepEqual(buildMessageRailItems([]), []);
  assert.deepEqual(
    buildMessageRailItems([{ id: 'u1', messageIndex: 0, text: 'Hello' }]),
    [],
  );

  // 2. 2..14 turns -> individual dots only
  const sixTurns = Array.from({ length: 6 }, (_, i) => ({
    id: `u-${i}`,
    messageIndex: i * 2,
    text: `Message ${i}`,
    sentAt: 1_700_000_000_000 + i * 60_000,
  }));
  const sixItems = buildMessageRailItems(sixTurns);
  assert.equal(sixItems.length, 6);
  assert.ok(sixItems.every((item) => item.kind === 'dot'));

  // 3. 12 turns remain dots until a complete group of ten plus recent messages exists
  const twelveTurns = Array.from({ length: 12 }, (_, i) => ({
    id: `u-${i}`,
    messageIndex: i * 2,
    text: `Prompt number ${i + 1} with enough detail`,
    sentAt: 1_700_000_000_000 + i * 120_000,
  }));
  const twelveItems = buildMessageRailItems(twelveTurns);
  const ovals12 = twelveItems.filter((item) => item.kind === 'oval');
  const dots12 = twelveItems.filter((item) => item.kind === 'dot');
  assert.equal(dots12.length, 12);
  assert.equal(ovals12.length, 0);
  assert.ok(ovals12.every((oval) => oval.turns.length >= 2));

  // 4. A synthetic 35-turn fixture produces three full groups and five dots.
  const demo = {messages: Array.from({length:35}, (_,index) => [
    {id:`fixture-u-${index}`,role:'user',text:`Synthetic request ${index}`,sentAt:1700000000000+index*60000},
    {id:`fixture-a-${index}`,role:'assistant',text:`Synthetic response ${index}`,sentAt:1700000010000+index*60000},
  ]).flat()};
  const appSource = await readFile('src/App.tsx','utf8');
  assert(!appSource.includes('createDemoRailChat') && !appSource.includes('./lib/demoChat'), 'Production startup must not seed demonstration conversations');
  assert.equal(demo.messages.length, 70);
  const layout = revisionView(demo.messages, {});
  const demoTurns = extractRailTurns(demo.messages, layout.visible);
  assert.equal(demoTurns.length, 35);
  const demoItems = buildMessageRailItems(demoTurns);
  const demoOvals = demoItems.filter((item) => item.kind === 'oval');
  const demoDots = demoItems.filter((item) => item.kind === 'dot');
  assert.equal(demoOvals.length, 3);
  assert.equal(demoDots.length, 5);
  assert.ok(demoOvals.every((oval) => oval.turns.length === 10));
  assert.ok(demoOvals.every((oval) => oval.title.length > 0 && oval.startAt && oval.endAt));

  // 5. Range formatting
  const rangeText = formatRailRange(
    demoOvals[0].startAt,
    demoOvals[0].endAt,
    '5 сообщ.',
    'ru',
  );
  assert.ok(rangeText.includes('5 сообщ.'));
  assert.ok(rangeText.includes('–'));

  // 6. Unloaded stub preview fallback works when text is empty
  const stubTurns = extractRailTurns(
    [
      { id: 's1', role: 'user', text: '', preview: 'Сохранённый   превью текст', sentAt: 1000 },
      { id: 'a1', role: 'assistant', text: '' },
      { id: 's2', role: 'user', text: 'Второе сообщение', sentAt: 2000 },
    ],
    new Set([0, 1, 2]),
  );
  assert.equal(stubTurns.length, 2);
  assert.equal(stubTurns[0].text, 'Сохранённый превью текст');

  console.log('PASS message rail grouping, synthetic fixture, no production demo seed, and unloaded preview extraction');
} finally {
  await rm('tests/.rail-runtime', { recursive: true, force: true });
}
