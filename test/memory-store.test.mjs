import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { join } from 'node:path';
import { checkRows } from './helpers/rows.mjs';
import { envWithNoRealHome, useTempHome } from './helpers/temp-home.mjs';
import { worcaHome } from '../src/core/home.mjs';
import { addLine, changeBack, changeLine, fixLine, forgetLine, readList } from '../src/core/memory/list.mjs';

const home = useTempHome(after);
const SHOP = 'shop-0a1b2c3d';
const MINE = 'Use pnpm, never npm.';
const folder = () => join(worcaHome(), 'memory');
const file = (end) => join(folder(), `${SHOP}.${end}`);
const bothFiles = () => ['md', 'json'].map((end) => readFileSync(file(end), 'utf8'));

async function done(change) {
  const answer = await change;
  assert.equal(answer.refused, undefined, `${answer.refused}: ${answer.say}`);
  return answer;
}
async function refused(change, code) {
  const before = bothFiles();
  assert.equal((await change).refused, code);
  assert.deepEqual(bothFiles(), before, `${code} changes nothing`);
}
const add = async (text, more) => (await done(addLine(SHOP, { text, ...more }))).line;
const fix = (old, now, by = 'Reviewer') => fixLine([SHOP], { old, now, why: 'The lock file says so.', by });
const entryOf = (id) => { const { lines, removed } = readList(SHOP); return [...lines, ...removed].find((entry) => entry.id === id); };
const numbered = (what, n) => Array.from({ length: n }, (_, i) => `${what} ${i}.`);
const emptyList = () => rmSync(folder(), { recursive: true, force: true });

const WRITER = `
  import { addLine, fixLine } from ${JSON.stringify(new URL('../src/core/memory/list.mjs', import.meta.url).href)};
  const [name, list, fixes, adds] = process.argv.slice(1);
  process.stdin.once('data', async () => {
    const answers = await Promise.all([
      ...JSON.parse(fixes).map((old) => fixLine([list], { old, now: old + ' Fixed by ' + name + '.', why: 'Two at once.', by: name })),
      ...JSON.parse(adds).map((text) => addLine(list, { text })),
    ]);
    process.stdout.write(JSON.stringify(answers.filter((answer) => answer.refused)), () => process.exit());
  });
  process.stdout.write('ready ');`;

function startWriter(name, fixes, adds) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', WRITER, name, SHOP, JSON.stringify(fixes), JSON.stringify(adds)],
    { env: { ...process.env, ...envWithNoRealHome(home) }, stdio: ['pipe', 'pipe', 'inherit'] });
  let said = '';
  const isReady = new Promise((resolve) => { child.stdout.on('data', (chunk) => { said += chunk; resolve(); }); });
  return { isReady: Promise.race([isReady, once(child, 'exit')]), go: async () => { child.stdin.end('go'); await once(child, 'close'); return said; } };
}

async function twoProcessesAtOnce() {
  const old = numbered('Rule', 16);
  for (const text of old) await add(text);
  const ids = new Map(readList(SHOP).lines.map(({ text, id }) => [text, id]));
  const fresh = { one: numbered('New from one', 10), two: numbered('New from two', 10) };
  const writers = [startWriter('one', old.slice(0, 8), fresh.one), startWriter('two', old.slice(8), fresh.two)];
  await Promise.all(writers.map(({ isReady }) => isReady));
  assert.deepEqual(await Promise.all(writers.map(({ go }) => go())), ['ready []', 'ready []']);
  const { lines, damaged } = readList(SHOP);
  const fixed = lines.filter(({ was }) => was);
  assert.deepEqual(new Map(fixed.map(({ was, id }) => [was.text, id])), ids, 'each fixed line keeps its id and the words of the user');
  assert.deepEqual(lines.filter(({ was }) => !was).map(({ text }) => text).sort(), [...fresh.one, ...fresh.two].sort());
  assert.deepEqual([lines.length, damaged], [36, null]);
}

const AGENTS = [
  { name: 'one fix', acts: () => done(fix(MINE, 'Use npm.')) },
  { name: 'two fixes in a row', acts: async () => { await done(fix(MINE, 'Use npm.')); await done(fix('Use npm.', 'Use yarn.', 'Hindsight')); } },
  { name: 'taken out', acts: () => done(fix(MINE, null)) },
  { name: 'fixed, then taken out by another agent', acts: async () => { await done(fix(MINE, 'Use npm.')); await done(fix('Use npm.', null, 'the chat')); } },
  { name: 'changed by the user, then set back to the older words by an agent', older: 'Use npm.', acts: () => done(fix(MINE, 'Use npm.')) },
];

async function comesBackAndStays({ older, acts }) {
  await add('Another line.');
  const first = await add(older ?? MINE);
  const { id } = older ? (await done(changeLine(SHOP, first.id, { text: MINE, rev: first.rev }))).line : first;
  await acts();
  for (let presses = 0; entryOf(id).text !== MINE || 'by' in entryOf(id); presses += 1) {
    const { by, was, rev } = entryOf(id);
    assert.ok(by ? by !== 'you' : was, 'the page shows that an agent was at this line');
    assert.ok(presses < 2, `it does not come back: ${JSON.stringify(entryOf(id))}`);
    await done(changeBack(SHOP, id, { rev }));
  }
  assert.equal(entryOf(id).locked, true);
  await refused(fix(MINE, 'Use npm.'), 'locked');
  await refused(fix(MINE, null), 'locked');
  await refused(addLine(SHOP, { text: 'Use npm.', from: 'hindsight', instead: { id, rev: entryOf(id).rev } }), 'gone');
}

async function aLateButtonTakesNothing() {
  const { id, rev } = await add('Use npm.');
  await done(changeLine(SHOP, id, { text: MINE, rev }));
  const removed = await add('Ask Mia.');
  const forgotten = await done(forgetLine(SHOP, removed.id, { rev: removed.rev }));
  await done(changeBack(SHOP, removed.id, { rev: forgotten.line.rev }));
  await done(changeLine(SHOP, removed.id, { text: 'Ask Mia or Bo.', rev: removed.rev }));
  await refused(changeLine(SHOP, id, { text: 'Use yarn.', rev }), 'stale');
  await refused(forgetLine(SHOP, id, { rev }), 'stale');
  await refused(changeBack(SHOP, id, { rev }), 'stale');
  await refused(addLine(SHOP, { text: 'Use yarn.', instead: { id, rev } }), 'stale');
  await refused(changeBack(SHOP, removed.id, { rev: forgotten.line.rev }), 'stale');
  assert.deepEqual(readList(SHOP).lines.map(({ text }) => text), ['Ask Mia or Bo.', MINE]);
}

async function aWriteCutOffHalfwayTakesNothing(t) {
  const rename = fsp.rename.bind(fsp);
  const cutOffAfterOneFile = async (write) => {
    let files = 0;
    const { mock } = t.mock.method(fsp, 'rename', async (...paths) => {
      files += 1;
      if (files > 1) throw new Error('the power is gone');
      return rename(...paths);
    });
    try { await assert.rejects(write(), { message: 'the power is gone' }); } finally { mock.restore(); }
  };
  await add('Another line.');
  const { id } = await add('Use npm.');
  await done(fix('Use npm.', MINE));
  const { rev } = entryOf(id);
  for (const write of [() => fix(MINE, 'Use yarn.'), () => fix(MINE, null), () => changeLine(SHOP, id, { text: 'Use yarn.', rev }), () => forgetLine(SHOP, id, { rev }),
    () => changeBack(SHOP, id, { rev }), () => addLine(SHOP, { text: 'Use yarn.', instead: { id, rev } })]) {
    const list = readList(SHOP);
    await cutOffAfterOneFile(write);
    assert.deepEqual(readList(SHOP), list, `${write}`);
    const next = await add('The next write.');
    assert.deepEqual(readList(SHOP).lines.slice(1), list.lines, `after the next write: ${write}`);
    await done(forgetLine(SHOP, next.id, { rev: next.rev }));
  }
}

async function aFileThatCannotBeReadIsNoEmptyOne() {
  const { id, rev } = await add(MINE);
  await done(fix(MINE, 'Use npm.'));
  for (const broken of ['', '{"version":1,"lines":{', '[]', '{"version":2,"lines":{},"removed":[]}']) {
    writeFileSync(file('json'), broken);
    await refused(addLine(SHOP, { text: 'New.' }), 'damaged');
    await refused(forgetLine(SHOP, id, { rev }), 'damaged');
    await refused(fix('Use npm.', 'Use yarn.'), 'damaged');
    assert.deepEqual(readList(SHOP).lines.map(({ text }) => text), ['Use npm.'], broken);
  }
}

async function undoGivesTheLineBackInAFileLongerThanTheList() {
  const written = numbered('Rule', 42);
  await add('Any line.');
  writeFileSync(file('md'), written.map((text) => `- ${text}\n`).join(''));
  const old = readList(SHOP).lines.at(-1);
  const { line, undo } = await done(addLine(SHOP, { text: MINE, instead: old }));
  const back = undo.find((step) => step.do === 'back');
  await done(changeBack(SHOP, back.id, { rev: back.rev, instead: line }));
  const { lines, left } = readList(SHOP);
  assert.deepEqual([...lines, ...left].map(({ text }) => text).sort(), written.toSorted());
}

async function aNewTextOfNothingButDashesTakesNothing() {
  const { id, rev } = await add(MINE);
  for (const text of ['-', ' - - ', '-\u200b', '<!-- - -->']) {
    await refused(fix(MINE, text), 'empty');
    await refused(changeLine(SHOP, id, { text, rev }), 'empty');
    await refused(addLine(SHOP, { text }), 'empty');
    await refused(addLine(SHOP, { text, instead: { id, rev } }), 'empty');
  }
}

async function aMarkThatStandsTwiceHidesNothing() {
  const markOf = (text) => readFileSync(file('md'), 'utf8').split('\n').find((row) => row.startsWith(`- ${text} <!--`)).slice(`- ${text} `.length);
  for (const copy of ['Ask Mia.', `${MINE} ${'So it stays. '.repeat(13)}`.trim()]) {
    for (const isPastedLater of [false, true]) {
      emptyList();
      const { id } = await add(MINE);
      const mark = markOf(MINE);
      const paste = () => writeFileSync(file('md'), `- ${copy} ${mark}\n`, { flag: 'a' });
      if (!isPastedLater) paste();
      await done(fix(MINE, null));
      if (isPastedLater) paste();
      assert.equal(entryOf(id)?.by, 'Reviewer', `the page still shows it: ${copy}`);
      await add('The next write.');
      await done(changeBack(SHOP, id, { rev: entryOf(id).rev }));
      const { lines, left } = readList(SHOP);
      assert.deepEqual([...lines, ...left].map(({ text }) => text).sort(), [MINE, copy, 'The next write.'].sort());
    }
  }
}

test('a line of the user never disappears unseen: not when two processes write at once, not through an agent, a late button, a write cut off halfway or a broken file', async (t) => {
  await checkRows([
    { name: 'two processes at once', check: twoProcessesAtOnce },
    ...AGENTS.map((row) => ({ name: row.name, check: () => comesBackAndStays(row) })),
    { name: 'a late button', check: aLateButtonTakesNothing },
    { name: 'a write cut off halfway', check: aWriteCutOffHalfwayTakesNothing },
    { name: 'a broken file', check: aFileThatCannotBeReadIsNoEmptyOne },
    { name: 'a new text of nothing but dashes', check: aNewTextOfNothingButDashesTakesNothing },
    { name: 'a mark that stands twice', check: aMarkThatStandsTwiceHidesNothing },
    { name: 'Undo in a file longer than the list', check: undoGivesTheLineBackInAFileLongerThanTheList },
  ].map(({ name, check }) => ({ name, run: async () => { emptyList(); await check(t); } })));
});
