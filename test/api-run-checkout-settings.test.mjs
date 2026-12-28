import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
let homeDir, srv, base, prevHome, runs;
before(async () => {
  homeDir = tmpDir('worca-cc-checkout-settings-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const mod = await import('../ui/server.mjs');
  runs = mod._testing.ctx.runs;
  srv = appServer(mod.app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  await rm(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});
const projects = [];
const runDir = async () => { const d = tmpDir('worca-cc-checkout-settings-proj-'); projects.push(d); return d; };
function gitInit(dir) {
  const g = (a) => spawnSync('git', a, { cwd: dir });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'README.md'), '# x\n');
  g(['add', '-A']); g(['commit', '-qm', 'init']);
}
after(() => Promise.all(projects.map((d) => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))));
const api = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const newestRow = () => getDb().prepare('SELECT id, status, stepper FROM pipelines ORDER BY started_at DESC, rowid DESC LIMIT 1').get();
async function waitForLog(file, re) {
  for (let i = 0; i < 600; i += 1) {
    if (existsSync(file)) {
      const text = readFileSync(file, 'utf8');
      if (re.test(text)) return text;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${re} in live-log.ndjson`);
}

async function waitForRow(pred, notId = null) {
  for (let i = 0; i < 600; i += 1) {
    const row = newestRow();
    if (row && row.id !== notId && pred(row)) return row;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('timed out waiting for the pipelines row');
}
const newestId = () => newestRow()?.id ?? null;

const withFlags = async (value, fn) => {
  const prev = process.env.WORCA_FLAGS;
  if (value === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = value;
  try { return await fn(); } finally { if (prev === undefined) delete process.env.WORCA_FLAGS; else process.env.WORCA_FLAGS = prev; }
};

test('POST /api/run: noCheckoutSettings must be a boolean', async () => {
  await withFlags(undefined, async () => {
    const r = await api('POST', '/api/run', { projectDir: await runDir(), prompt: 'demo task', noCheckoutSettings: 'yes', mock: true });
    assert.equal(r.status, 400);
    assert.match(JSON.stringify(r.body), /must be true or false/);
  });
});

test('POST /api/run: a run started with noCheckoutSettings carries it', async () => {
  await withFlags(undefined, async () => {
    const prev = newestId();
    const r = await api('POST', '/api/run', { projectDir: await runDir(), prompt: 'demo task', workflowId: 'wf_auto', humanInLoop: false, noCheckoutSettings: true, mock: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const orch = runs.get(r.body.runId)?.orch;
    assert.equal(orch?.noCheckoutSettings, true);
    await waitForRow((x) => x.status === 'done', prev);
    const log = await waitForLog(join(orch.pipeline.dir, 'live-log.ndjson'), /Checkout settings: not loaded/);
    assert.match(log, /Checkout settings: not loaded/);
  });
});

test('POST /api/run: with WORCA_FLAGS=prReview left over, a run with noCheckoutSettings still starts', async () => {
  await withFlags('prReview', async () => {
    const prev = newestId();
    const r = await api('POST', '/api/run', { projectDir: await runDir(), prompt: 'demo task', workflowId: 'wf_auto', humanInLoop: false, noCheckoutSettings: true, mock: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const orch = runs.get(r.body.runId)?.orch;
    assert.equal(orch?.noCheckoutSettings, true);
    await waitForRow((x) => x.status === 'done', prev);
    const log = await waitForLog(join(orch.pipeline.dir, 'live-log.ndjson'), /Checkout settings: not loaded/);
    assert.match(log, /Checkout settings: not loaded/);
  });
});
