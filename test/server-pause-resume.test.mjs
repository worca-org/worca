import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { _resetForTests } from '../src/core/db.mjs';
import { addProject } from '../src/core/projects.mjs';
import { seedPipeline } from './helpers/db-seed.mjs';
import { graphResumePoint } from './helpers/graph-templates.mjs';
import { tmpDir } from './helpers/tmp.mjs';

let homeDir, prevHome, runs, _testing;

before(async () => {
  homeDir = tmpDir('worca-cc-pauseapi-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  _resetForTests();

  const mod = await import('../ui/server.mjs');
  ({ _testing, _testing: { ctx: { runs } } } = mod);
});

after(async () => {
  _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(homeDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function freshResumable(tag) {
  const proj = tmpDir(`worca-cc-pauseapi-${tag}-`);
  const wt = tmpDir(`worca-cc-pauseapi-${tag}wt-`);
  await addProject({ name: `pauseapi-${tag}`, path: proj });
  const { id } = await seedPipeline(proj, {
    title: `${tag} run`, status: 'paused',
    branch: { source: 'main', feature: 'f', worktreeDir: wt, reusedExisting: false },
    resumePoint: graphResumePoint({ pipelineDir: proj }),
  });
  return { id, wt };
}
function fakeSocket() {
  const got = [];
  const ws = { OPEN: 1, readyState: 1, send: (t) => got.push(JSON.parse(t)) };
  _testing.sockets.add(ws);
  return { got, close: () => _testing.sockets.delete(ws) };
}
const entriesOf = (id) => [...runs.values()].filter((e) => e.pipelineId === id);

test('two concurrent resumes of one paused run: one registers, the other is refused as already live and leaves no entry', async () => {
  const { id, wt } = await freshResumable('dbl');
  const sock = fakeSocket();
  try {
    const res = await Promise.allSettled([_testing.resumeRun(id, { mock: true }), _testing.resumeRun(id, { mock: true })]);
    assert.equal(res.filter((r) => r.status === 'fulfilled').length, 1);
    const lost = res.find((r) => r.status === 'rejected').reason;
    assert.equal(lost.status, 400);
    assert.equal(entriesOf(id).length, 1);
    const winner = res.find((r) => r.status === 'fulfilled').value;
    assert.equal(sock.got.filter((f) => f.type === 'run-created' && f.runId === winner.runId).length, 1);
    assert.ok(!sock.got.some((f) => f.type === 'error' && f.runId === winner.runId));
  } finally {
    sock.close();
    await rm(wt, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

