// test/run-log-tail.test.mjs
// The saved-log routes (a project run's and a workspace run's): `?tail=N` answers the last N whole lines read from the
// file end, with the file size and whether lines were left out; with no `tail` the whole file is streamed. The file is
// never read through a link at its name.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, constants, openSync, readFileSync, readdirSync } from 'node:fs';
import { appendFile, mkdir, rm, writeFile, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { appServer } from './helpers/app-server.mjs';
import { leaveWhileOpening } from './helpers/early-leave.mjs';
import { watchOpens } from './helpers/fs-gate.mjs';
import { _resetForTests } from '../src/core/db.mjs';
import { findPipelineRowById, writeStoreMeta, readMemoryLedger, readRunArtifactText, readRunLog, readRunLogText, readRunResultsById } from '../src/core/artifacts.mjs';
import { readDiffPatch } from '../src/core/ask/tool-deps.mjs';
import { readRunContextBundle } from '../src/core/results.mjs';
import { readTrySetup } from '../src/core/workflow-tests/shell-step.mjs';
import { seedPipeline, seedWorkspacePipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let homeDir, prevHome, srv, base, proj, key, id, dir, wk, wsId, wsDir;

before(async () => {
  homeDir = tmpDir('worca-cc-logtail-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  _resetForTests();
  proj = tmpDir('worca-cc-logtail-proj-');
  ({ id, dir, key } = await seedPipeline(proj, { title: 'log run', status: 'done' }));
  writeStoreMeta(key, 'project', { key, name: 'Alpha', path: proj });
  wk = 'wks-team-a-00000001';
  ({ id: wsId, dir: wsDir } = await seedWorkspacePipeline(proj, wk, { title: 'ws run', status: 'done' },
    [{ projectKey: key, projectDir: proj, projectName: 'alpha' }]));
  const { app } = await import('../ui/server.mjs');
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(homeDir, { recursive: true, force: true });
  await rm(proj, { recursive: true, force: true });
});

// Mostly 3-byte characters, so the edges of the reads from the file end fall inside a character.
const line = (i, pad = '') => JSON.stringify({ source: 'planner', level: 'info', text: `${i} 日本語のログ行 ✓ ${'界'.repeat(i % 7)}${pad}` });
const lines = (n, pad) => Array.from({ length: n }, (_, i) => line(i, pad));
const logUrl = (q = '') => `${base}/api/history/${key}/${id}/log${q}`;
const wsLogUrl = (q = '') => `${base}/api/workspaces/${wk}/runs/${wsId}/log${q}`;
async function writeLog(runDir, text) {
  const file = join(runDir, 'live-log.ndjson');
  await rm(file, { force: true });
  await writeFile(file, text);
  return Buffer.byteLength(text);
}

test('tail=4000 of a 10,000-line log: exactly the last 4,000 whole lines, multibyte text intact, the torn last line dropped', async () => {
  const all = lines(10_000);
  const size = await writeLog(dir, `${all.join('\n')}\n{"source":"planner","text":"torn 日本`);
  const r = await fetch(logUrl('?tail=4000'));
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/x-ndjson/);
  assert.equal(r.headers.get('x-log-total-bytes'), String(size));
  assert.equal(r.headers.get('x-log-truncated'), '1');
  const text = await r.text();
  assert.equal(text, `${all.slice(-4000).join('\n')}\n`);
  assert.ok(!text.includes('\uFFFD'), 'no character was cut');
});

test('the last lines are whole wherever the reads from the end fall', async () => {
  for (const pad of ['', 'a', 'ab']) {
    const all = lines(3000, pad);
    await writeLog(dir, `${all.join('\n')}\n`);
    for (const n of [1, 2, 999, 2999]) {
      const log = await readRunLog(key, id, { tail: n });
      assert.equal(log.text, `${all.slice(-n).join('\n')}\n`, `tail ${n}, pad ${pad.length}`);
      assert.equal(log.truncated, true);
    }
  }
});

test('a tail longer than the log answers the whole log, not truncated; an empty log answers nothing', async () => {
  const all = lines(5);
  await writeLog(dir, `${all.join('\n')}\n`);
  let r = await fetch(logUrl('?tail=100000'));
  assert.equal(r.headers.get('x-log-truncated'), '0');
  assert.equal(await r.text(), `${all.join('\n')}\n`);
  r = await fetch(logUrl('?tail=5'));
  assert.equal(r.headers.get('x-log-truncated'), '0', 'exactly as many lines as asked: nothing left out');
  assert.equal(await r.text(), `${all.join('\n')}\n`);
  await writeLog(dir, '{"torn":');
  r = await fetch(logUrl('?tail=10'));
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '', 'a log of one unfinished line has no whole line');
});

test('with no tail the whole file is streamed as it is, with its content type', async () => {
  const text = `${lines(20_000).join('\n')}\n{"torn`;
  await writeLog(dir, text);
  const r = await fetch(logUrl());
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /application\/x-ndjson/);
  assert.equal(r.headers.get('x-log-truncated'), null);
  assert.equal(await r.text(), text);
});

test('an empty log streams as an empty answer, and a log that grows while it is read goes out with what came', async () => {
  await writeLog(dir, '');
  let r = await fetch(logUrl());
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-log-total-bytes'), '0');
  assert.equal(await r.text(), '');

  const text = `${lines(50).join('\n')}\n`;
  const size = await writeLog(dir, text);
  const later = `${line(51)}\n`;
  const files = watchOpens((file) => file.endsWith('live-log.ndjson'), (fh) => {
    const stat = fh.stat.bind(fh);
    fh.stat = async () => { const st = await stat(); await appendFile(join(dir, 'live-log.ndjson'), later); return st; };   // right after it was sized
  });
  try { r = await fetch(logUrl()); assert.equal(await r.text(), text + later); } finally { await files.stop(); }
  assert.equal(r.headers.get('x-log-total-bytes'), String(size));
});

test('a person who leaves while a log opens leaves no open file behind, on both routes', async () => {
  await writeLog(dir, `${lines(50).join('\n')}\n`);
  await writeLog(wsDir, `${lines(50).join('\n')}\n`);
  const left = {};
  for (const url of [logUrl(), logUrl('?tail=5'), wsLogUrl(), wsLogUrl('?tail=5')]) {
    left[url] = await leaveWhileOpening(srv, url.slice(base.length), (file) => file.endsWith('live-log.ndjson'));
  }
  const closed = { opened: 1, leftOpen: 0 };
  assert.deepEqual(left, { [logUrl()]: closed, [logUrl('?tail=5')]: closed, [wsLogUrl()]: closed, [wsLogUrl('?tail=5')]: closed });
});

test('a bad tail answers 400 on both routes', async () => {
  await writeLog(dir, `${line(1)}\n`);
  await writeLog(wsDir, `${line(1)}\n`);
  for (const q of ['?tail=0', '?tail=-3', '?tail=1.5', '?tail=abc', '?tail=', '?tail=100001', '?tail=1e3', '?tail=1&tail=2', '?tail=%2010']) {
    for (const url of [logUrl(q), wsLogUrl(q)]) {
      const r = await fetch(url);
      assert.equal(r.status, 400, url);
      const body = await r.json();
      assert.equal(body.code, 'BAD_INPUT', url);
      assert.match(body.error, /tail/);
    }
  }
});

test('a log file that is a link or a folder answers 404, with or without a tail', async () => {
  const outside = join(proj, 'secret.txt');
  await writeFile(outside, 'not a log\n');
  const file = join(dir, 'live-log.ndjson');
  await rm(file, { force: true });
  await symlink(outside, file);
  for (const q of ['', '?tail=10']) {
    const r = await fetch(logUrl(q));
    assert.equal(r.status, 404, q);
    assert.deepEqual(await r.json(), { error: 'no log' });
  }
  await rm(file, { force: true });
  // A folder opens fine for reading; only what the open handle is tells it apart from a log.
  await mkdir(file);
  for (const q of ['', '?tail=10']) {
    const r = await fetch(logUrl(q));
    assert.equal(r.status, 404, `a folder, ${q || 'no tail'}`);
    assert.deepEqual(await r.json(), { error: 'no log' });
  }
  await rm(file, { recursive: true, force: true });
  const missing = await fetch(logUrl('?tail=10'));
  assert.equal(missing.status, 404, 'no file at all');
  assert.deepEqual(await missing.json(), { error: 'no log' });
});

test('a pipe planted as the log file answers 404 at once, with or without a tail', { skip: process.platform === 'win32' && 'no named pipes' }, async () => {
  const file = join(dir, 'live-log.ndjson');
  await rm(file, { force: true });
  execFileSync('mkfifo', [file]);
  try {
    for (const q of ['?tail=5', '']) {
      const r = await fetch(logUrl(q), { signal: AbortSignal.timeout(3000) });
      assert.equal(r.status, 404, q || 'no tail');
      assert.deepEqual(await r.json(), { error: 'no log' });
    }
  } finally {
    // A reader stuck opening the pipe is let go by this second end, so a failure here does not hang the file.
    closeSync(openSync(file, constants.O_RDWR | constants.O_NONBLOCK));
    await rm(file, { force: true });
  }
});

test('the run folder\'s other files are read past no link either: the saved diff, the results, the memory ledger, the whole log', async () => {
  const row = findPipelineRowById(id);
  const reads = [
    ['diff-patch.patch', () => readRunArtifactText(key, id, 'diff-patch.patch')],
    ['diff-patch.patch', () => readDiffPatch(row)],
    ['diff-patch.patch', async () => (await readRunContextBundle(dir, id)).diffPatch],
    ['results.json', async () => (await readRunContextBundle(dir, id)).results],
    ['try-setup.json', () => readTrySetup(dir)],
    ['results.json', () => readRunResultsById(id)],
    ['memory.json', () => readMemoryLedger(dir)],
    ['live-log.ndjson', () => readRunLogText(key, id)],
  ];
  const text = JSON.stringify({ changes: [], apiToken: 'canary' });
  const outside = join(proj, 'private.json');
  await writeFile(outside, text);
  for (const [name, read] of reads) {
    const file = join(dir, name);
    await rm(file, { force: true });
    await writeFile(file, text);
    assert.ok(await read(), `precondition: a regular ${name} is read`);
    await rm(file);
    await symlink(outside, file);
    assert.equal(await read(), null, name);
    await rm(file);
  }
  // Nor through a folder on the way to one.
  await mkdir(join(proj, 'away'));
  await writeFile(join(proj, 'away', 'x.md'), 'canary');
  await symlink(join(proj, 'away'), join(dir, 'sub'));
  assert.equal(await readRunArtifactText(key, id, 'sub/x.md'), null);
  await rm(join(dir, 'sub'));
});

test('no module reads a file of a finished run with a plain readFile, which follows a link and waits on a pipe', () => {
  const plain = /readFile(?:Sync)?\([^\n]*\b(?:DIFF_PATCH|CHANGES_PATCH|RESULTS|OVERVIEW|RUN_LOG|DIRECTIONS|TRY_SETUP|TRY_EXCLUDES|CONNECTOR_CALLS|TELEMETRY|MANIFEST)_FILE\b/;
  const root = new URL('../', import.meta.url);
  const found = ['src/', 'ui/routes/', 'ui/server/'].flatMap((top) => readdirSync(new URL(top, root), { recursive: true })
    .filter((f) => f.endsWith('.mjs')).map((f) => top + f)).concat('ui/server.mjs')
    .filter((f) => plain.test(readFileSync(new URL(f, root), 'utf8')));
  assert.deepEqual(found, []);
});

test('the workspace route reads its run the same way: tail, stream and the link refusal', async () => {
  const all = lines(50);
  await writeLog(wsDir, `${all.join('\n')}\n`);
  let r = await fetch(wsLogUrl('?tail=3'));
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-log-truncated'), '1');
  assert.equal(await r.text(), `${all.slice(-3).join('\n')}\n`);
  r = await fetch(wsLogUrl('?tail=50'));
  assert.equal(r.headers.get('x-log-truncated'), '0', 'all 50 lines came');
  assert.equal(await r.text(), `${all.join('\n')}\n`);
  r = await fetch(wsLogUrl());
  assert.equal(await r.text(), `${all.join('\n')}\n`);
  const file = join(wsDir, 'live-log.ndjson');
  await rm(file, { force: true });
  await symlink(join(proj, 'secret.txt'), file);
  r = await fetch(wsLogUrl('?tail=3'));
  assert.equal(r.status, 404);
  await rm(file, { force: true });
});

test('a home folder typed in another Unicode form than on disk: the run\'s saved diff is still read', { skip: process.platform !== 'darwin' && 'only macOS opens a name in another Unicode form' }, async () => {
  const stored = join(tmpDir('worca-cc-spelled-'), 'E\u0301te\u0301');
  await mkdir(stored);
  process.env.WORCA_HOME = stored.normalize('NFC');
  _resetForTests();
  try {
    const run = await seedPipeline(proj, { title: 'spelled', status: 'done' });
    await writeFile(join(run.dir, 'diff-patch.patch'), 'the diff');
    assert.equal(await readRunArtifactText(run.key, run.id, 'diff-patch.patch'), 'the diff');
  } finally { process.env.WORCA_HOME = homeDir; _resetForTests(); }
});
