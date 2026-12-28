import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { fetchTaskAttachments, taskAttachmentName } from '../src/core/task-attachments.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { setMockSourceResponses } from '../src/core/plugin-shim.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { outsOf } from './helpers/orchestrator-runners.mjs';

useTempHome(after, 'worca-task-att-');
const scratch = mkdtempSync(join(tmpdir(), 'worca-task-att-base-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const POSIX = process.platform !== 'win32';
const SRC = Object.freeze({ plugin: 'jira-source', sourceId: 'jira', taskId: 'SHOP-124', profile: 'client', inputs: { writeBack: 'yes' } });
const att = (id, name, bytes = 0) => ({ id, name, mime: 'text/plain', bytes });
const base = () => mkdtempSync(join(scratch, 'b-'));
const left = (dir) => { try { return readdirSync(dir); } catch { return []; } };
const sends = (body) => (args) => { writeFileSync(args.dest, body, { flag: 'wx' }); return { bytes: Buffer.byteLength(body) }; };

function fake({ capabilities = { attachments: true }, download = (args) => sends(`body of ${args.id}`)(args) } = {}) {
  const calls = [];
  return {
    calls,
    downloads: () => calls.filter((c) => c.op === 'downloadAttachment'),
    callSource: async (o) => {
      calls.push(o);
      if (o.op !== 'capabilities') return download(o.args);
      if (capabilities instanceof Error) throw capabilities;
      return capabilities;
    },
  };
}
const codes = (r) => r.skipped.map((s) => [s.name, s.code]);

test('gone, forbidden, not sent, empty, size mismatch and a link at dest are skipped', async () => {
  const outside = join(base(), 'outside.txt');
  writeFileSync(outside, 'not yours');
  const answers = {
    gone: () => ({ gone: true }),
    forbidden: () => ({ gone: true, forbidden: true }),
    unsent: () => ({ bytes: 3 }),
    nothing: () => undefined,
    empty: sends(''),
    mismatch: (args) => ({ ...sends('four')(args), bytes: 9 }),
    link: (args) => { symlinkSync(outside, args.dest); return { bytes: 9 }; },
  };
  const ids = Object.keys(answers).filter((id) => POSIX || id !== 'link');
  const dir = base();
  const r = await fetchTaskAttachments(SRC, ids.map((id) => att(id, `${id}.txt`)), {}, { callSource: fake({ download: (args) => answers[args.id](args) }).callSource, base: dir });
  assert.deepEqual(codes(r), [
    ['gone.txt', 'gone'], ['forbidden.txt', 'forbidden'], ['unsent.txt', 'unsent'], ['nothing.txt', 'unsent'],
    ['empty.txt', 'unsent'], ['mismatch.txt', 'refused'], ...(POSIX ? [['link.txt', 'refused']] : []),
  ]);
  assert.deepEqual([r.copied, r.dir], [[], null]);
  assert.deepEqual(left(dir), []);
  assert.equal(readFileSync(outside, 'utf8'), 'not yours');
});

test('unsafe names become safe unique names inside the staging folder', async () => {
  const names = ['../../etc/passwd', 'a\\b\\c.txt', 'CON.txt', 'x"y<z>|?.md', 'inv‮txt.exe', 'a`b`.md', '', '.', 'A.png', 'a.png', 'Notes.md'];
  const expected = ['passwd', 'c.txt', '_CON.txt', 'x_y_z___.md', 'invtxt.exe', "a'b'.md", 'file', 'file (2)', 'A.png', 'a (2).png', 'Notes (2).md'];
  const r = await fetchTaskAttachments(SRC, names.map((n, i) => att(String(i), n)), { taken: ['notes.md'] }, { callSource: fake().callSource, base: base() });
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.copied.map((c) => c.name), expected);
  assert.ok(r.copied.every((c) => dirname(c.path) === r.dir && basename(c.path) === c.name));
  assert.deepEqual(readdirSync(r.dir).sort(), [...expected].sort());
  r.cleanup();
  assert.equal(taskAttachmentName(undefined), 'file');
  assert.equal(taskAttachmentName({ toString: 1 }), 'file');
});

test('a run gets the files a person attached and those of its ticket, and is told of the one that could not be copied', { timeout: 60000 }, async () => {
  const mine = join(base(), 'notes.md');
  writeFileSync(mine, 'my own notes');
  process.env.WORCA_MOCK = '1';
  setMockSourceResponses({
    getTask: { id: 'SHOP-124', title: 'Pay by card', body: 'Do it.', attachments: [att('1', 'notes.md'), att('2', 'screen.png'), att('3', 'gone.txt')] },
    capabilities: { attachments: true },
    downloadAttachment: (args) => (args.id === '3' ? { gone: true } : sends(`body of ${args.id}`)(args)),
  });
  try {
    const step = async (ctx) => ({ outputs: outsOf(ctx), verdict: ctx.verdict ? { issues: [], summary: '' } : null, summary: '' });
    const orch = createOrchestrator({ projectDir: gitDir('ticket'), source: { type: 'plugin', ...SRC }, extras: [mine], auto: true, claude: { mock: true }, runners: { producer: step, verifier: step, clarifier: step } });
    const res = await orch.run();
    assert.equal(res.status, 'done', res.error);
    const dir = join(res.pipelineDir, 'extras');
    assert.deepEqual(Object.fromEntries(readdirSync(dir).sort().map((n) => [n, readFileSync(join(dir, n), 'utf8')])),
      { 'notes (2).md': 'body of 1', 'notes.md': 'my own notes', 'screen.png': 'body of 2' });
    assert.equal(orch.getState().title, '[SHOP-124] Pay by card');
    assert.match(readFileSync(join(res.pipelineDir, 'task.md'), 'utf8'), /Do it\.[^]*gone\.txt/);
  } finally { delete process.env.WORCA_MOCK; setMockSourceResponses(null); }
});
