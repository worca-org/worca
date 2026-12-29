import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { startLiveApp } from './helpers/live-app.mjs';
import { checkRows } from './helpers/rows.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { memoryToolFamily } from '../src/core/ask/memory-tools.mjs';
import { createAskTools } from '../src/core/ask/tools.mjs';
import { worcaHome } from '../src/core/home.mjs';
import { collectFixes, fixFileFor, notFixedText } from '../src/core/memory/fixes.mjs';
import { judgedScan, saveChoice } from '../src/core/memory/hindsight.mjs';
import { addLine, readList } from '../src/core/memory/list.mjs';
import { addProject } from '../src/core/projects.mjs';

useTempHome(after);
const { ask } = await startLiveApp(after);
const [{ key: SHOP }] = await addProject({ name: 'shop', path: tmpDir('worca-shop-') });

const lists = join(worcaHome(), 'memory');
const runFolder = tmpDir('worca-run-');
const HARMLESS = 'Tests need Docker.';
const SECRET = ['A1b2C3d4E5f6', 'G7h8I9j0K1l2', 'M3n4O5p6Q7r8'].join('');
const github = ['ghp', '_', SECRET].join('');
const KEYS = {
  'a GitHub token': `Push with ${github}`,
  'a key for a model': `Use ${['sk', 'ant', 'api03', SECRET].join('-')} for the tests.`,
  'a password in words': `The password is ${SECRET}`,
  'a password with a line break before it': `password:\n${SECRET}`,
  'a variable': `Set DB_PASSWORD=${SECRET} first.`,
  'a login in an address': `Read https://ana:${SECRET}@db.example.com first.`,
  'a token with signs in it that nobody sees': `Push with ${github.slice(0, 9)}\u200b${github.slice(9, 20)}\u202e${github.slice(20)}`,
};
const holdsSecret = (text) => text.replace(/[^A-Za-z0-9]/g, '').includes(SECRET);
const filesIn = (dir) => readdirSync(dir, { withFileTypes: true, recursive: true }).filter((entry) => entry.isFile())
  .map((entry) => [entry.name, readFileSync(join(entry.parentPath, entry.name), 'utf8')]).sort();

const lineOfUser = () => readList(SHOP).lines.find(({ from }) => from === 'you');
const lineOfHindsight = () => readList(SHOP).lines.find(({ from }) => from === 'hindsight');
const page = async (method, end, body) => (await ask(method, `/api/memory/lines${end}`, { json: { project: SHOP, where: 'project', ...body } })).text;
const chatTools = createAskTools({ limits: {}, turnOrigin: 'person', pinnedScope: () => ({ projectKey: SHOP }), toolFamilies: [memoryToolFamily],
  buildCatalog: async () => ({ projects: [{ key: SHOP, name: 'shop' }], workspaces: [] }) });
const chat = async (tool, input) => JSON.stringify(await chatTools.call(tool, { where: 'project', ...input }));

async function agent(fix) {
  const step = { executionId: 'x:build:1', by: 'Builder' };
  const file = fixFileFor(runFolder, step.executionId);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify([{ old: 'Use npm.', ...fix }]));
  const { refused, waiting } = await collectFixes({ pipelineDir: runFolder, projectKeys: [SHOP], steps: [step] });
  return [...refused, ...waiting].map(notFixedText).join('\n');
}

const RUNS = ['1a2b3c4d', '2a2b3c4d', '3a2b3c4d'];
const proof = RUNS.map((run) => `${run}/impl/1/1`);
const SCAN = { size: 50, first: true, fresh: RUNS, filled: [], counted: [], leftOut: [], proofs: RUNS.map((run, i) => ({ id: proof[i], run, inPlan: false })) };
async function hindsight(answer) {
  const { say, ...judged } = judgedScan(JSON.stringify({ add: [], fix: [], say: 'Done.', ...answer }), SCAN, readList(SHOP));
  return JSON.stringify([say, await saveChoice(SHOP, judged)]);
}

const WHY = 'The lock file says so.';
const DOORS = {
  'the page, a new line': (text) => page('POST', '', { text }),
  'the page, a new line for every project': (text) => page('POST', '', { where: 'everywhere', text }),
  'the page, a line in place of another': (text) => page('POST', '', { text, instead: lineOfUser() }),
  'the page, a changed line': (text) => page('PATCH', `/${lineOfUser().id}`, { text, rev: lineOfUser().rev }),
  'the chat, a new line': (text) => chat('remember', { text }),
  'the chat, a line in place of another': (text) => chat('remember', { text, instead: 'Use npm.' }),
  'the chat, a corrected line': (text) => chat('remember', { text, old: 'Use npm.', why: WHY }),
  'the chat, why it corrected a line': (why) => chat('remember', { text: 'Use pnpm.', old: 'Use npm.', why }),
  'the chat, why it took a line out': (why) => chat('forget', { line: 'Use npm.', why }),
  'an agent, a corrected line': (now) => agent({ now, why: WHY }),
  'an agent, why it corrected a line': (why) => agent({ now: 'Use pnpm.', why }),
  'an agent, why it took a line out': (why) => agent({ now: null, why }),
  'Hindsight, a new line': (text) => hindsight({ add: [{ text, proof, instead: null }] }),
  'Hindsight, a corrected line': (now) => hindsight({ fix: [{ old: 'Use npm.', now, why: WHY }] }),
  'Hindsight, why it corrected a line': (why) => hindsight({ fix: [{ old: 'Use npm.', now: 'Use pnpm.', why }] }),
  'Hindsight, a new line that its own check let pass': async (text) => JSON.stringify(await saveChoice(SHOP, { chosen: [{ text, proof, instead: null }], fix: [], refused: [] })),
  'Hindsight, a line in place of its own that its own check let pass': async (text) => JSON.stringify(await saveChoice(SHOP, { chosen: [{ text, proof, instead: lineOfHindsight() }], fix: [], refused: [] })),
};

async function freshLists() {
  rmSync(lists, { recursive: true, force: true });
  await addLine('everywhere', { text: 'Write plain English.' });
  await addLine(SHOP, { text: 'Ask Mia before a release.', from: 'hindsight' });
  await addLine(SHOP, { text: 'Use npm.' });
}

test('a key or password never gets into a memory list or its history, through the page, the chat, an agent or Hindsight, and no answer repeats it', async () => {
  await checkRows(Object.entries(DOORS).flatMap(([door, say]) => [
    { name: `${door}: open for other words`, run: async () => {
      await freshLists();
      const answer = await say(HARMLESS);
      assert.ok(filesIn(lists).some(([, text]) => text.includes(HARMLESS)), answer);
    } },
    ...Object.entries(KEYS).map(([kind, text]) => ({ name: `${door}: ${kind}`, run: async () => {
      await freshLists();
      const before = filesIn(lists);
      const answer = await say(text);
      assert.deepEqual(filesIn(lists), before);
      assert.ok(!holdsSecret(answer), `it repeats the key: ${answer}`);
      assert.deepEqual(filesIn(runFolder), [], 'the file of the agent is gone');
    } })),
  ]));
});
