// test/stat-tiles-run-page-snapshot.test.mjs — R-arch-3: the run page's stat tiles (`.rd-facts .rd-stats`), live and
// saved, byte for byte as they were at checkpoint 82d2c5f1e, before the tile builder moved to ui/public/stat-tiles.mjs.
//
// The fixture was captured on the untouched tree. NEVER regenerate it after the move: a regenerated fixture proves
// nothing. To capture it again, take a copy of the checkpoint, put this file in it and run it there:
//   git archive 82d2c5f1e | tar -x -C "$D" && ln -s "$PWD/node_modules" "$D/node_modules" && cp test/stat-tiles-run-page-snapshot.test.mjs "$D/test/"
//   (cd "$D" && UPDATE_STAT_TILES_SNAPSHOT=1 node tools/test.mjs test/stat-tiles-run-page-snapshot.test.mjs)
// The one normalisation: in the running case the ticking time text (`b.run-time`) reads `T`.
// The agent time tile was removed by hand from `live-running` and `saved-parallel` afterwards, every other byte as captured.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';
import { helloRun } from './helpers/run-page-boot.mjs';
import { openDetail, settle as hdSettle, ok, DETAIL, RESULTS, detailOn, historyFetch } from './helpers/history-detail-boot.mjs';

const FIXTURE = new URL('./fixtures/stat-tiles-run-page.json', import.meta.url);
const CAPTURED_AT = '82d2c5f1e';
const CASES = ['live-running', 'live-finished-git', 'live-finished-folder', 'saved-changes', 'saved-parallel'];
const UPDATE = process.env.UPDATE_STAT_TILES_SNAPSHOT === '1';
const captured = {};

const app = useSharedApp({ before, beforeEach, after }, { fetchHandler: historyFetch() });
const bootDetail = detailOn(app).detail;

after(() => {
  if (!UPDATE) return;
  mkdirSync(new URL('./fixtures/', import.meta.url), { recursive: true });
  const cases = Object.fromEntries(CASES.map((name) => [name, captured[name]]));
  writeFileSync(FIXTURE, `${JSON.stringify({ capturedAt: CAPTURED_AT, cases }, null, 2)}\n`);
});

/** The one tile row under `host` ('#run-detail' or '#hist-detail'). */
function statsOf(host) {
  const found = app.document.querySelectorAll(`${host} .rd-facts .rd-stats`);
  assert.equal(found.length, 1, `${host}: one tile row`);
  return found[0];
}
const labelsOf = (stats) => [...stats.querySelectorAll(':scope > div > span')].map((s) => s.textContent);

/** Compare `html` with the frozen case `name` (or keep it, when capturing). */
function pin(name, html) {
  if (UPDATE) { captured[name] = html; return; }
  const frozen = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  assert.deepEqual(html, frozen.cases[name], `${name}: the run page's .rd-stats is byte-identical to ${CAPTURED_AT}`);
}

test('the fixture was captured at the checkpoint and holds the five cases', { skip: UPDATE }, () => {
  const frozen = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  assert.equal(frozen.capturedAt, CAPTURED_AT);
  assert.deepEqual(Object.keys(frozen.cases), CASES);
});

// ── live ──────────────────────────────────────────────────────────────────────────────────────────────────────────
test('live, running with two steps in parallel: time and cost, the time tile ticking', async () => {
  const t0 = Date.now();
  const steps = [1, 2].map((i) => ({ key: `implement#${i}`, nodeId: 'implement', cycle: i, status: 'start', activeMs: 20_000, runningSince: t0, costUsd: 0.1 }));
  app.recv({ type: 'run-created', runId: 'r-par', title: 'Add dark mode', projectDir: '/tmp/proj',
    status: 'running', startedAt: '2026-08-19T10:00:00Z', kind: 'run' });
  app.recv({ type: 'state', runId: 'r-par', id: 'p-par', status: 'running', totalCostUsd: 1.5, elapsedMs: 10_000, elapsedSince: t0, steps });
  app.go('running/r-par');
  await app.settle(6);
  const stats = statsOf('#run-detail').cloneNode(true);
  assert.deepEqual(labelsOf(stats), ['time', 'cost'], 'the fixture: parallel work draws no second time tile');
  const ticking = [...stats.querySelectorAll('b.run-time')];
  assert.equal(ticking.length, 1, 'the fixture: the ticking class');
  for (const b of ticking) b.textContent = 'T';
  pin('live-running', stats.outerHTML);
});

const MANIFEST = {
  version: 2, template: { id: 'wf', name: 'WF' },
  graph: {
    nodes: ['plan', 'impl', 'docs'].map((k, i) => ({
      id: `n_${k}`, kind: 'agent', key: k, label: { plan: 'Plan', impl: 'Implement', docs: 'Docs' }[k],
      color: 'blue', x: i * 300, y: 0, ports: { inputs: [], outputs: [], await: true },
    })),
    wires: [],
  },
};
const at = (m) => `2026-08-19T10:0${m}:00Z`;
const liveStep = (node, ord, m0, status, activeMs, costUsd) => ({ key: `x:${node}:${ord}`, executionId: `x:${node}:${ord}`, nodeId: node, ordinal: ord,
  cycle: ord, kind: 'cycle', status, startedAt: at(m0), endedAt: status === 'done' ? at(m0 + 1) : null, activeMs, costUsd,
  ...(status === 'start' ? { runningSince: at(m0) } : {}) });

test('live, a finished git run: time, cost and the files tile that links to the diff', async () => {
  const results = {
    summary: { filesNew: 1, filesChanged: 1, filesDeleted: 0, linesAdded: 12, linesRemoved: 3, blockingIssues: 1, nitpicks: 0 },
    newFiles: [{ path: 'src/limiter.js', status: 'A', added: 10, removed: 0 }],
    changedFiles: [{ path: 'src/upload.js', status: 'M', added: 2, removed: 3, issues: [] }],
    keyThingsToCheck: [], nitpicks: [],
  };
  const row = { id: 'p-done', projectKey: 'proj-alpha-abcd1234', projectName: 'Alpha', projectDir: '/tmp/proj', title: 'Rate limit uploads',
    status: 'done', startedAt: '2026-08-18T10:00:00Z', mtime: 1, totalCostUsd: 1, totalActiveMs: 1000, live: true, survived: true,
    branch: 'worca-cc/dark-p1', sourceBranch: 'main', pr: null };
  await app.fresh({ fetchHandler: (url) => {
    if (url.endsWith('/api/history/pr')) return ok({ ok: true });
    if (url.endsWith('/api/history')) return ok({ pipelines: [row], ghAvailable: true });
    if (url.includes('/api/runs/p-done?projectDir=')) return ok({ state: { status: 'done' }, results, clarify: { questions: [], answers: [] } });
    return null;
  } });
  app.recv({ type: 'hello', runs: [] });
  await app.settle(6);
  app.recv({ type: 'run-created', runId: 'r-done', title: 'Rate limit uploads', projectDir: '/tmp/proj',
    status: 'running', startedAt: '2026-08-19T10:00:00Z', kind: 'run' });
  app.recv({ type: 'state', runId: 'r-done', id: 'p-done', status: 'running', stepper: MANIFEST,
    active: [{ nodeId: 'n_impl', executionId: 'x:n_impl:1' }],
    steps: [liveStep('n_plan', 1, 0, 'done', 60_000, 0.2), liveStep('n_impl', 1, 1, 'start', 1000, 0.1)],
    subAgents: [], totalCostUsd: 0.5, elapsedMs: 120_000, elapsedSince: null });
  app.go('running/r-done');
  await app.settle(6);
  app.recv({ type: 'done', runId: 'r-done', status: 'done' });
  await app.settle(10);
  const stats = statsOf('#run-detail');
  assert.deepEqual(labelsOf(stats), ['time', 'cost', '2 files changed'], 'the fixture: a finished git run');
  assert.ok(stats.querySelector('a.rd-stat-link > b'), 'the fixture: the files tile links to the diff');
  pin('live-finished-git', stats.outerHTML);
});

test('live, a finished folder run: the changed-files tile', async () => {
  const detail = { state: { id: 'p-fold', title: 'Rename receipts', status: 'done', workMode: 'folder', branch: { workMode: 'folder' }, steps: [],
    subAgents: [], changes: { state: 'pending', counts: { added: 9, modified: 4, deleted: 1 } } },
    results: null, clarify: { questions: [], answers: [] }, stepQuestions: [], artifacts: [] };
  await app.fresh({ fetchHandler: (url) => {
    if (url.startsWith('/api/runs/p-fold?')) return ok(detail);
    if (url.endsWith('/api/history')) return ok({ pipelines: [], ghAvailable: true });
    return null;
  } });
  helloRun(app, { runId: 'r-fold', pipelineId: 'p-fold', status: 'done', workMode: 'folder', projectDir: '/tmp/tax' });
  app.go('running/r-fold');
  await app.settle(8);
  const stats = statsOf('#run-detail');
  assert.ok(stats.querySelector('b.fc-tile .fc-counts'), 'the fixture: the folder changes tile');
  pin('live-finished-folder', stats.outerHTML);
});

// ── saved ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const savedStep = (node, ord, m0) => ({ key: `x:${node}:${ord}`, executionId: `x:${node}:${ord}`, nodeId: node, ordinal: ord, cycle: ord,
  kind: 'cycle', status: 'done', startedAt: `2026-08-17T20:0${m0}:00Z`, endedAt: `2026-08-17T20:0${m0 + 1}:00Z`, activeMs: 60000, costUsd: 0.1 });

async function savedStats(detail) {
  const ctx = await bootDetail({ detail });
  await openDetail(ctx, '');
  await hdSettle(ctx.window, 6);
  return statsOf('#hist-detail');
}

test('saved, a finished run: time, cost and the files tile that links to the diff', async () => {
  const stats = await savedStats({ ...DETAIL,
    state: { ...DETAIL.state, stepper: MANIFEST, steps: [savedStep('n_plan', 1, 0), savedStep('n_impl', 1, 1)] }, results: RESULTS });
  assert.deepEqual(labelsOf(stats), ['time', 'cost', '14 files changed'], 'the fixture');
  assert.ok(stats.querySelector('a.rd-stat-link > b'), 'the fixture: the files tile links to the diff');
  pin('saved-changes', stats.outerHTML);
});

test('saved, a parallel run: time and cost, no agent time tile and no ticking class', async () => {
  const stats = await savedStats({ ...DETAIL, state: { ...DETAIL.state, totalActiveMs: 200_000, elapsedMs: 83_000 } });
  assert.deepEqual(labelsOf(stats), ['time', 'cost'], 'the fixture: parallel work draws no second time tile');
  assert.equal(stats.querySelector('b.run-time'), null, 'a saved run does not tick');
  pin('saved-parallel', stats.outerHTML);
});
