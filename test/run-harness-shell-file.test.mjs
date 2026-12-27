import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { createOrchestrator } from '../src/core/orchestrator.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { shellNoteOf } from '../src/shared/cli-finding.mjs';

useTempHome(after);
process.env.WORCA_RECOVERY_BACKOFF_MS = '0';

const finding = { engine: 'claude', state: 'shell', reason: 'shell-file', command: 'git', file: '~/.zshrc' };
const result = { file: '~/.zshrc', replaces: ['git'], tested: true, fails: ['git'] };

async function pausedRun(shellFileTest) {
  const dir = tmpDir('worca-cc-shellnote-');
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, shellFileTest,
    runners: { producer: async () => { throw new Error('something odd happened'); }, verifier: async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' }) } });
  const frames = []; orch.on('state', (s) => frames.push(s));
  const res = await orch.run();
  await orch.backgroundChecks();
  return { orch, res, frames };
}

test('an unclassified failure appends the shell note once, persists it and announces it', async () => {
  const { orch, res, frames } = await pausedRun(async () => result);
  assert.equal(res.status, 'paused');
  const note = shellNoteOf(orch.state.pauseDetail);
  assert.match(note.cause, /~\/\.zshrc/);
  assert.equal(shellNoteOf(orch.state.resumePoint.pauseDetail)?.cause, note.cause);
  assert.ok(frames.some((f) => shellNoteOf(f.pauseDetail)));
  assert.equal(orch._noteShellFinding(finding), false, 'once');
});

test('a resumed or stopped run is not touched; no finding is no note', async () => {
  const { orch } = await pausedRun(async () => ({ ...result, fails: [] }));
  assert.equal(shellNoteOf(orch.state.pauseDetail), null);
  orch.state.pauseReason = null;
  assert.equal(orch._noteShellFinding(finding), false);
  orch.state.pauseReason = 'error';
  orch.state.status = 'stopped';
  assert.equal(orch._noteShellFinding(finding), false);
});

test('the run check gets the spawn env, not process.env', async () => {
  const had = process.env.WORCA_BROKER_SECRET;
  process.env.WORCA_BROKER_SECRET = 'x';
  let seen = null;
  try { await pausedRun(async (o) => { seen = o.env; return result; }); } finally { if (had === undefined) delete process.env.WORCA_BROKER_SECRET; else process.env.WORCA_BROKER_SECRET = had; }
  assert.notEqual(seen, process.env);
  assert.ok(!('WORCA_BROKER_SECRET' in seen));
});

test('a step failure inside a sandbox starts no shell check', async () => {
  const dir = tmpDir('worca-cc-shellnote-');
  execSync('git init -q && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m init', { cwd: dir });
  let started = 0;
  const orch = createOrchestrator({ projectDir: dir, prompt: 'demo', auto: true, claude: { mock: true }, shellFileTest: async () => { started++; return result; },
    runners: { producer: async () => { orch.execEnv = { fatalError: () => null, syncBack: async () => {}, park: async () => {}, resumeRecord: () => ({}), close: async () => {} }; throw new Error('something odd happened'); },
      verifier: async () => ({ status: 'ok', issues: [], review: { issues: [] }, summary: '' }) } });
  await orch.run();
  await orch.backgroundChecks();
  assert.equal(started, 0);
});

test('backgroundChecks settles when the test rejects', async () => {
  const { orch, res } = await pausedRun(async () => { throw new Error('boom'); });
  assert.equal(res.status, 'paused');
  assert.deepEqual((await orch.backgroundChecks()).map((r) => r.status), ['fulfilled']);
});

test('stopBackgroundChecks aborts the shell check\'s signal', async () => {
  const seen = [];
  const { orch } = await pausedRun(async (o) => { seen.push(o.signal); return null; });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].aborted, false);
  orch.stopBackgroundChecks();
  assert.equal(seen[0].aborted, true);
});
