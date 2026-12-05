// An ordinary run (no `shape`, the Default workflow) is the same whether Shaper small runs are on or off: the same
// start answer, saved run, run page data, log, /slice answer and run groups. Boot = test/api-run-auto.test.mjs
// (WORCA_MOCK=1 keeps /api/run offline); the run is stopped at its Clarify question. A server is needed: the claim spans POST /api/run, the orchestrator and the
// History routes.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm, realpath } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { projectKey } from '../src/core/store.mjs';
import { runModel } from '../src/shared/run-model.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
process.env.WORCA_MOCK = '1';
const prevFlags = process.env.WORCA_FLAGS;
const mod = await import('../ui/server.mjs');
const srv = appServer(mod.app);
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}`;
const projects = [];
after(async () => {
  await new Promise((r) => srv.close(r));
  delete process.env.WORCA_MOCK;
  if (prevFlags === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = prevFlags;
  await Promise.all(projects.map((d) => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })));
});

function gitProject() {
  const dir = tmpDir('worca-cc-ordinary-run-');
  projects.push(dir);
  const g = (a) => spawnSync('git', a, { cwd: dir });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'README.md'), '# x\n');
  g(['add', '-A']); g(['commit', '-qm', 'init']);
  return dir;
}
const call = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* a text answer */ }
  return { status: res.status, text, json };
};
const newestRow = () => getDb().prepare('SELECT id, status FROM pipelines ORDER BY started_at DESC, rowid DESC LIMIT 1').get();
async function waitStatus(status, notId) {
  for (let i = 0; i < 600; i += 1) {
    const row = newestRow();
    if (row && row.id !== notId && row.status === status) return row;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for the run to read ${status}`);
}

/** The one text normaliser: ids, the project's path and key, clocks, durations, costs, token counts and the git checkpoint. No other text is rewritten. */
const CANON = {
  id: (s, ctx) => s.replaceAll(ctx.id, 'RUN'),
  dir: (s, ctx) => s.replaceAll(ctx.realDir, 'PROJECT').replaceAll(ctx.dir, 'PROJECT'),
  key: (s, ctx) => s.replaceAll(ctx.key, 'KEY'),
  iso: (s) => s.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g, 'TIME'),
  figures: (s) => s.replace(/("[A-Za-z]*(?:Ms|ms|Cost|cost|Usd|usd|Tokens|tokens|At|Time|Seconds|Secs|Sec)"\s*:\s*)-?\d+(\.\d+)?/g, '$10'),
  sha: (s) => s.replace(/Git checkpoint at `[0-9a-f]+`/g, 'Git checkpoint at `SHA`').replace(/\b[0-9a-f]{40}\b/g, 'SHA'),
  titleJob: (s) => s.replace(/run-title-[0-9a-f]+/g, 'run-title-ID'),
  uuid: (s) => s.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'UUID'),
};
const canon = (v, ctx) => {
  const text = typeof v === 'string' ? v : JSON.stringify(v);
  return Object.values(CANON).reduce((s, f) => f(s, ctx), text);
};

async function ordinaryRun(flagValue, expectOn) {
  process.env.WORCA_FLAGS = flagValue;
  const flags = (await call('GET', '/api/flags')).json.flags;
  assert.equal(flags.find((f) => f.key === 'shaperSmallRuns').on, expectOn, `the flag is ${expectOn ? 'on' : 'off'}`);
  const dir = gitProject();
  const before = newestRow()?.id ?? null;
  const start = await call('POST', '/api/run', { projectDir: dir, prompt: 'demo task', workflowId: 'wf_default', mock: true, humanInLoop: false });
  // A saved workflow parks on its Clarify question (a fresh HOME keeps it), so the run is stopped there on both sides.
  await waitStatus('running', before);
  const key = projectKey(dir);
  const started = newestRow();
  for (let i = 0; i < 600; i += 1) {
    if ((await call('GET', `/api/history/${key}/${started.id}/log`)).text.includes('done role=clarify')) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal((await call('POST', '/api/stop', { runId: start.json.runId })).status, 200);
  const row = await waitStatus('stopped', before);
  const ctx = { id: row.id, dir, realDir: await realpath(dir), key };
    // The stop tears the run root down a beat after the row reads stopped: its last log line is the base check.
  let log = await call('GET', `/api/history/${key}/${row.id}/log`);
  for (let i = 0; i < 300 && !log.text.includes('base check'); i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    log = await call('GET', `/api/history/${key}/${row.id}/log`);
  }
  assert.match(log.text, /base check/, 'the stopped run finished its teardown');
  const page = await call('GET', `/api/history/${key}/${row.id}`);
  const slice = await call('GET', `/api/shape/pipelines/${row.id}/slice`);
  const groups = await call('GET', '/api/run-groups');
  const saved = page.json?.state || page.json;
  return {
    flagOn: expectOn,
    collected: {
      start: [start.status, Object.keys(start.json || {}).sort()],
      row: row.status,
      page: canon(page.json, ctx),
      log: canon(log.text, ctx),
      slice: [slice.status, slice.json],
      groups: canon(groups.json, ctx),
      modelOn: canon(runModel(saved, { smallRunsOn: true }), ctx),
      modelOff: canon(runModel(saved, { smallRunsOn: false }), ctx),
    },
  };
}

test("an ordinary run's start and run page data are the same with shaperSmallRuns on and off", async () => {
  const off = await ordinaryRun('-shaperSmallRuns', false);
  const on = await ordinaryRun('shaperSmallRuns', true);
  assert.notEqual(off.flagOn, on.flagOn, 'the flag state differed between the two runs');
  assert.equal(off.collected.start[0], 200);
  assert.deepEqual(off.collected.slice, [404, { error: 'not a slice' }]);
  assert.deepEqual(on.collected, off.collected);
});
