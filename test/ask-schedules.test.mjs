import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { WebSocket } from 'ws';

import { useTempHome } from './helpers/temp-home.mjs';
import { setCurrentSourceBranch, useSandboxHome } from './helpers/source-branch-current.mjs';
import { _resetForTests as closeDbForTests } from '../src/core/db.mjs';
import { checkRows } from './helpers/rows.mjs';
import { _stopToolProbes } from '../src/core/preflight.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
useSandboxHome(after);

const origCwd = process.cwd();
let cwdSandbox = null;
let homeDir, srv, base, wsBase, mod, prevHome;
let projectDir, projectKey;
const JSONH = { 'Content-Type': 'application/json' };
const MODEL = { model: 'claude-opus-5-5', effort: 'high' };
const TZ = 'Asia/Tokyo';

function gitInit(dir) {
  const g = (a) => spawnSync('git', a, { cwd: dir });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'README.md'), '# x\n');
  g(['add', '-A']); g(['commit', '-qm', 'init']);
}

before(async () => {
  cwdSandbox = tmpDir('worca-cc-asksched-cwd-');
  gitInit(cwdSandbox);
  process.chdir(cwdSandbox);
  homeDir = tmpDir('worca-cc-asksched-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  mod = await import('../ui/server.mjs');
  await (await import('../src/core/settings.mjs')).setChatPrefs({ replyToRuns: false });
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  wsBase = `ws://127.0.0.1:${srv.address().port}/ws`;
  projectDir = tmpDir('worca-cc-asksched-proj-');
  gitInit(projectDir);
  const { addProject, listProjects } = await import('../src/core/projects.mjs');
  await addProject({ name: 'demo', path: projectDir });
  await setCurrentSourceBranch(projectDir);
  projectKey = (await listProjects()).find((p) => p.path === projectDir).key;
});

after(async () => {
  for (const [, job] of mod._testing.askJobs) { try { job.turn?.stop?.(); } catch {} }
  for (const r of mod._testing.ctx.runs.values()) { try { r.orch?.stop?.(); } catch {} }
  mod._testing.ctx.runs.clear();
  _stopToolProbes();
  if (srv) {
    await Promise.race([
      new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
      new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
    ]);
  }
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  process.chdir(origCwd);
  closeDbForTests();
  const reap = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
  if (cwdSandbox) await reap(cwdSandbox);
  await reap(homeDir);
  await reap(projectDir);
});

const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
const newThread = async () => (await (await post('/api/ask/threads', {})).json()).thread;
const snapshot = async (id) => (await fetch(`${base}/api/ask/threads/${id}`)).json();
const blocksOf = async (id) => (await snapshot(id)).messages.flatMap((m) => m.blocks || []);
const WAIT_FOR_MS = 60_000;
function waitFor(pred, timeoutMs = WAIT_FOR_MS) {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    (async function tick() {
      const v = await pred();
      if (v) return res(v);
      if (Date.now() - t0 > timeoutMs) return rej(new Error('waitFor timed out'));
      setTimeout(tick, 20);
    })();
  });
}
function openWs(query = '') {
  const ws = new WebSocket(`${wsBase}${query}`, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  const msgs = [];
  ws.on('message', (d) => { try { msgs.push(JSON.parse(String(d))); } catch {} });
  const opened = new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  return { ws, msgs, opened };
}
async function turn(threadId, text, context = { projectKey, timeZone: TZ }) {
  const w = openWs(`?threadId=${threadId}`);
  await w.opened;
  const before = (await blocksOf(threadId)).filter((b) => b.kind === 'card').length;
  const r = await post(`/api/ask/threads/${threadId}/messages`, { text, ...MODEL, context });
  assert.equal(r.status, 202, 'turn accepted');
  const { assistantMessageId } = await r.json();
  await waitFor(async () => {
    const snap = await snapshot(threadId);
    const m = snap.messages.find((x) => x.id === assistantMessageId);
    return m && m.status !== 'streaming' && !snap.inFlight;
  });
  w.ws.close();
  const cards = (await blocksOf(threadId)).filter((b) => b.kind === 'card');
  return { cards: cards.slice(before), msgs: w.msgs };
}
const runBody = (thread, card, extra = {}) => ({
  projectDir, prompt: card.card.brief, workflowId: card.card.workflowId, guardrailsId: card.card.guardrailsId,
  title: card.card.title, askThreadId: thread.id, askCardId: card.id, ...extra,
});

test('"schedule …" proposes a one-off card in the browser zone; "… every …" becomes a series it follows (delete hands it back)', async () => {
  await checkRows([
    { name: '"schedule …" proposes a run card carrying its schedule, read in the browser\'s timezone', run: async () => {
      const t = await newThread();
      const t0 = Date.now();
      const { cards } = await turn(t.id, 'schedule a dependency upgrade for this project');
      assert.equal(cards.length, 1);
      const s = cards[0].card.schedule;
      assert.equal(cards[0].state, 'proposed');
      assert.equal(s.kind, 'once');
      assert.equal(s.timeZone, TZ, 'the thread context carried the zone to the proposal');
      const at = Date.parse(s.runAt);
      assert.ok(at >= t0 + 110_000 && at <= Date.now() + 125_000, 'the mock asked for +2m');
      assert.equal((await snapshot(t.id)).thread.context.timeZone, TZ);

      const made = await post('/api/run', runBody(t, cards[0], { scheduledFor: s.runAt }));
      assert.equal(made.status, 202);
      const { runId } = await made.json();
      let block = (await blocksOf(t.id)).find((b) => b.id === cards[0].id);
      assert.equal(block.state, 'scheduled');
      assert.equal(block.runId, runId);
      const tick = await mod._testing.ctx.schedulerTick({ now: at + 1000 });
      assert.ok(tick.fired.includes(runId), JSON.stringify(tick));
      block = (await blocksOf(t.id)).find((b) => b.id === cards[0].id);
      assert.equal(block.state, 'started');
      assert.equal(block.runId, runId);
    } },
    { name: '"schedule … every …": the card becomes a repeating schedule it follows; deleting the series hands it back', run: async () => {
      const t = await newThread();
      const { cards } = await turn(t.id, 'schedule a nightly audit every weekday');
      const card = cards[0];
      assert.equal(card.card.schedule.kind, 'repeat');
      assert.equal(card.card.schedule.rule.tz, TZ);
      assert.equal(card.card.schedule.next.length, 3);
      const s = card.card.schedule;
      const made = await post('/api/run', runBody(t, card, { repeat: { rule: s.rule, overlap: 'start', maxFailures: s.maxFailures } }));
      assert.equal(made.status, 202, 'an Ask card may now start a repeating schedule');
      const out = await made.json();
      assert.match(out.scheduleId, /^sch_[0-9a-f]{8}$/);
      let block = (await blocksOf(t.id)).find((b) => b.id === card.id);
      assert.equal(block.state, 'scheduled');
      assert.equal(block.scheduleId, out.scheduleId);
      assert.equal(block.runId ?? null, null, 'a series card follows the schedule, not one run of it');
      const detail = await (await fetch(`${base}/api/schedules/${out.scheduleId}`)).json();
      assert.equal(detail.item.askCardId, card.id, 'the series remembers the card that made it');

      const { listRunLinks } = await import('../src/core/ask/store.mjs');
      const scheduleItem = async () => (await (await fetch(`${base}/api/schedules/${out.scheduleId}`)).json()).item;
      const cardFollows = async (runId) => {
        assert.ok(mod._testing.ctx.runs.get(runId), 'the run entry is live under the ticket id');
        assert.ok(listRunLinks(t.id).some((l) => l.runId === runId && l.cardId === card.id), 'the run is linked to the thread through the card');
        block = (await blocksOf(t.id)).find((b) => b.id === card.id);
        assert.equal(block.state, 'scheduled', 'the card still follows the series');
        assert.equal(block.scheduleId, out.scheduleId);
        assert.equal(block.runId ?? null, null);
        assert.equal(block.scheduledFor, (await scheduleItem()).nextRunAt, 'the card shows the next occurrence');
      };
      const runNow = async () => {
        const r = await post(`/api/schedules/${out.scheduleId}/run-now`, {});
        assert.equal(r.status, 200);
        const now = await r.json();
        assert.equal(now.status, 'fired', `the occurrence started: ${now.failReason}`);
        await cardFollows(now.runId);
        return now.runId;
      };
      const first = await runNow();
      const dueAt = (await scheduleItem()).nextRunAt;
      const tick = await mod._testing.ctx.schedulerTick({ now: Date.parse(dueAt) + 1000 });
      const fired = tick.fired.filter((id) => mod._testing.ctx.runs.get(id)?.scheduleId === out.scheduleId);
      assert.equal(fired.length, 1, JSON.stringify(tick));
      const timed = fired[0];
      await cardFollows(timed);
      assert.notEqual(block.scheduledFor, dueAt, 'the card moved to the occurrence after the one that fired');
      const manual = await post('/api/run', runBody(t, card));
      assert.equal(manual.status, 409);
      mod._testing.ctx.runs.get(first).orch.emit('error', { message: 'boom' });
      block = (await blocksOf(t.id)).find((b) => b.id === card.id);
      assert.equal(block.state, 'scheduled', 'one failed occurrence does not end the series card');

      const del = await fetch(`${base}/api/schedules/${out.scheduleId}`, { method: 'DELETE' });
      assert.equal(del.status, 200);
      block = (await blocksOf(t.id)).find((b) => b.id === card.id);
      assert.equal(block.state, 'proposed', 'deleting the series hands the card back');
      assert.equal(block.scheduleId ?? null, null);

      const byHand = await post('/api/run', runBody(t, card));
      assert.equal(byHand.status, 200, 'a handed-back card starts by hand');
      const { runId: runB } = await byHand.json();
      block = (await blocksOf(t.id)).find((b) => b.id === card.id);
      assert.equal(block.state, 'started');
      assert.equal(block.runId, runB);
      mod._testing.ctx.runs.get(timed).orch.emit('error', { message: 'the occurrence failed after its series went' });
      block = (await blocksOf(t.id)).find((b) => b.id === card.id);
      assert.equal(block.state, 'started', 'the other run\'s card is left alone');
      assert.equal(block.runId, runB);
      mod._testing.ctx.runs.get(runB).orch.emit('error', { message: 'run B failed' });
      block = (await blocksOf(t.id)).find((b) => b.id === card.id);
      assert.equal(block.state, 'failed');
      assert.equal(block.error, 'run B failed');
    } },
  ]);
});
