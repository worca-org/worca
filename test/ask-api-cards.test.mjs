import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { WebSocket } from 'ws';
import http from 'node:http';

import { useTempHome } from './helpers/temp-home.mjs';
import { setCurrentSourceBranch, useSandboxHome } from './helpers/source-branch-current.mjs';
import { _resetForTests as closeDbForTests } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
useSandboxHome(after);

const origCwd = process.cwd();
let cwdSandbox = null;
let homeDir, srv, base, wsBase, mod, prevHome;
let projectDir, projectDir2, projectKey, workspaceId;
const JSONH = { 'Content-Type': 'application/json' };
const MODEL = { model: 'claude-opus-5-5', effort: 'high' };

function gitInit(dir) {
  const g = (a) => spawnSync('git', a, { cwd: dir });
  g(['init', '-q', '-b', 'main']); g(['config', 'user.email', 't@t']); g(['config', 'user.name', 't']);
  writeFileSync(join(dir, 'README.md'), '# x\n');
  g(['add', '-A']); g(['commit', '-qm', 'init']);
}

before(async () => {
  cwdSandbox = tmpDir('worca-cc-askcards-cwd-');
  gitInit(cwdSandbox);
  process.chdir(cwdSandbox);
  homeDir = tmpDir('worca-cc-askcards-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  mod = await import('../ui/server.mjs');
  await (await import('../src/core/settings.mjs')).setChatPrefs({ replyToRuns: false, runStart: 'ask' });
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
  wsBase = `ws://127.0.0.1:${srv.address().port}/ws`;

  projectDir = tmpDir('worca-cc-askcards-proj-');
  gitInit(projectDir);
  projectDir2 = tmpDir('worca-cc-askcards-proj2-');
  gitInit(projectDir2);
  const { addProject, listProjects } = await import('../src/core/projects.mjs');
  await addProject({ name: 'demo', path: projectDir });
  await addProject({ name: 'demo2', path: projectDir2 });
  await setCurrentSourceBranch(projectDir, projectDir2);
  projectKey = (await listProjects()).find((p) => p.path === projectDir).key;
  const wsRes = await fetch(`${base}/api/workspaces`, {
    method: 'POST', headers: JSONH,
    body: JSON.stringify({ name: 'Team', projectPaths: [projectDir, projectDir2] }),
  });
  assert.equal(wsRes.status, 201, 'workspace seeded');
  workspaceId = (await wsRes.json()).workspace.id;
});

after(async () => {
  for (const [, job] of mod._testing.askJobs) { try { job.turn?.stop?.(); } catch {} }
  for (const r of mod._testing.ctx.runs.values()) { try { r.orch?.stop?.(); } catch {} }
  mod._testing.ctx.runs.clear();
  if (srv) {
    await Promise.race([
      new Promise((r) => { srv.close(r); srv.closeAllConnections?.(); }),
      new Promise((r) => { const t = setTimeout(r, 500); t.unref?.(); }),
    ]);
  }
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  process.chdir(origCwd);
  // Why: On Windows rm retries an open SQLite file at every folder level and never ends: close it first.
  closeDbForTests();
  const reap = (dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }).catch(() => {});
  if (cwdSandbox) await reap(cwdSandbox);
  await reap(homeDir);
  await reap(projectDir);
  await reap(projectDir2);
});

const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: JSONH, body: JSON.stringify(body) });
const newThread = async () => (await (await post('/api/ask/threads', {})).json()).thread;
const snapshot = async (id) => (await fetch(`${base}/api/ask/threads/${id}`)).json();

function openWs(query = '') {
  const ws = new WebSocket(`${wsBase}${query}`, { headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' } });
  const msgs = [];
  ws.on('message', (d) => { try { msgs.push(JSON.parse(String(d))); } catch {} });
  const opened = new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  return { ws, msgs, opened };
}
const WAIT_FOR_MS = 60_000;
function waitFor(pred, timeoutMs = WAIT_FOR_MS) {
  return new Promise((res, rej) => {
    const t0 = Date.now();
    (function tick() {
      const v = pred();
      if (v) return res(v);
      if (Date.now() - t0 > timeoutMs) return rej(new Error('waitFor timed out'));
      setTimeout(tick, 15);
    })();
  });
}
const frames = (msgs, threadId, type) => msgs.filter((m) => m.threadId === threadId && m.type === type);

function autoAnswerRun(runId) {
  let stopped = false;
  let last = null;
  const tick = async () => {
    if (stopped) return;
    const pq = mod._testing.ctx.runs.get(runId)?.pendingQuestion;
    if (pq && pq !== last) {
      last = pq;
      const payload = (pq.kind === 'clarify' || pq.kind === 'questions')
        ? { answers: (pq.questions || []).map((q) => ({ id: q.id, choice: (q.options || []).find((o) => o && o.trim()) || 'auto' })) }
        : { decision: 'continue' };
      try { await post('/api/answer', { runId, id: pq.id, payload }); } catch {}
    }
    if (!stopped) { const t = setTimeout(tick, 25); t.unref?.(); }
  };
  const t0 = setTimeout(tick, 25); t0.unref?.();
  return () => { stopped = true; };
}

async function proposeCard(context, text) {
  const t = await newThread();
  const w = openWs(`?threadId=${t.id}`);
  await w.opened;
  const r = await post(`/api/ask/threads/${t.id}/messages`, { text, ...MODEL, context });
  assert.equal(r.status, 202);
  await waitFor(() => frames(w.msgs, t.id, 'ask-done').length >= 1);
  const cardFrame = frames(w.msgs, t.id, 'ask-card')[0];
  w.ws.close();
  return { thread: t, card: cardFrame ? cardFrame.block : null, msgs: w.msgs };
}

test('project card: propose → Start via /api/run → started flip, notice, follower done + run-status', async () => {
  const { thread, card } = await proposeCard({ projectKey }, 'propose a run for this project');
  assert.ok(card, 'the mock propose scenario produced a card');
  assert.equal(card.state, 'proposed');
  assert.equal(card.card.projectKey, projectKey);
  assert.equal(card.card.guardrailsId, 'normal');
  const w = openWs();
  await w.opened;
  const start = await post('/api/run', {
    projectDir, prompt: card.card.brief, workflowId: card.card.workflowId,
    guardrailsId: card.card.guardrailsId, title: card.card.title,
    askThreadId: thread.id, askCardId: card.id,
  });
  assert.equal(start.status, 200);
  const { runId } = await start.json();
  const stopPump = autoAnswerRun(runId);
  const snap1 = await snapshot(thread.id);
  const flipped = snap1.messages.flatMap((m) => m.blocks || []).find((b) => b.kind === 'card' && b.id === card.id);
  assert.equal(flipped.state, 'started', 'flip landed synchronously with the 200');
  assert.equal(flipped.runId, runId);
  assert.equal(snap1.runLinks.length, 1);
  assert.equal(snap1.runLinks[0].runId, runId);
  assert.equal(snap1.runLinks[0].cardId, card.id);
  await waitFor(() => frames(w.msgs, thread.id, 'ask-message').some((m) => /Run finished/.test(m.message.text)));
  const statuses = frames(w.msgs, thread.id, 'ask-run-status');
  assert.ok(statuses.length >= 1);
  assert.ok(statuses.some((s) => typeof s.pipelineId === 'string' && s.pipelineId), 'pipeline id captured from state');
  assert.ok(statuses.every((s) => s.origin === 'card'), JSON.stringify(statuses.map((s) => s.origin)));
  const snap2 = await snapshot(thread.id);
  assert.ok(snap2.runLinks[0].pipelineId, 'link row carries the pipeline id');
  assert.equal(snap2.runLinks[0].status, 'done');
  stopPump();
  const moved = await fetch(`${base}/api/ask/threads/${thread.id}`, { method: 'PATCH', headers: JSONH, body: JSON.stringify({ scope: { pinned: true, workspaceId } }) });
  assert.equal(moved.status, 200);
  const { context } = (await snapshot(thread.id)).thread;
  assert.deepEqual([context.workspaceId, context.projectKey, context.projectDir], [workspaceId, undefined, undefined], 'a chat moved to a workspace lets go of its project');
  w.ws.close();
});

test('double Start for one card launches exactly one run: the loser is 409 with no run entry', async () => {
  const { thread, card } = await proposeCard({ projectKey }, 'propose a run for this project');
  assert.ok(card && card.state === 'proposed');
  const body = {
    projectDir, prompt: card.card.brief, workflowId: card.card.workflowId,
    guardrailsId: card.card.guardrailsId, title: card.card.title,
    askThreadId: thread.id, askCardId: card.id,
    sourceBranch: 'main',
  };
  const runsBefore = mod._testing.ctx.runs.size;
  const raw = (p, b) => new Promise((resolve, reject) => {
    const data = JSON.stringify(b);
    const req = http.request(`${base}${p}`, { method: 'POST', agent: false, headers: { ...JSONH, 'Content-Length': Buffer.byteLength(data) } }, (r) => {
      let s = ''; r.on('data', (c) => { s += c; }); r.on('end', () => resolve({ status: r.statusCode, body: JSON.parse(s) }));
    });
    req.on('error', reject); req.end(data);
  });
  const [a, b] = await Promise.all([raw('/api/run', body), raw('/api/run', body)]);
  const started = [a, b].filter((r) => r.status === 200).map((r) => r.body.runId);
  const pumps = started.map((id) => autoAnswerRun(id));
  try {
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409], `one winner, one 409 — got ${statuses}`);
    assert.equal(mod._testing.ctx.runs.size, runsBefore + 1, 'exactly one run entry was created');
    const snap = await snapshot(thread.id);
    assert.equal(snap.runLinks.length, 1, 'one link row');
    assert.equal(snap.runLinks[0].runId, started[0]);
  } finally {
    for (const id of started) { try { mod._testing.ctx.runs.get(id)?.orch?.stop?.(); } catch {} }
    await waitFor(() => started.every((id) => /^(done|error|stopped)$/.test(mod._testing.ctx.runs.get(id)?.status || 'done')), 20000).catch(() => {});
    pumps.forEach((stop) => stop());
  }
});
