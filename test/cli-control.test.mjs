import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostname } from 'node:os';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { enqueuePipelineCommand, claimPipelineCommand } from '../src/core/pipeline-commands.mjs';
import { RunHarness } from '../src/core/run-harness.mjs';
import { gitDir } from './helpers/git-dir.mjs';
import { graphResumePoint } from './helpers/graph-templates.mjs';
import { projectKey } from '../src/core/store.mjs';
import { addProject } from '../src/core/projects.mjs';
import { checkRows } from './helpers/rows.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '..', 'src', 'cli', 'worca-cc.mjs');
const SRC = resolve(__dirname, '..', 'src');
const home = useTempHome(after);
const HOST = hostname();

function run(args) {
  return new Promise((res) => {
    const env = { ...process.env, WORCA_HOME: home, HOME: home, USERPROFILE: home };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (b) => (stdout += b.toString()));
    child.stderr.on('data', (b) => (stderr += b.toString()));
    child.on('exit', (code) => res({ code: code ?? 0, stdout, stderr }));
  });
}

function insertPipeline({ id, title, status, minutesAgo = 1, ownerPid = null, ownerHost = null, heartbeatAt = null }) {
  const iso = (ms) => new Date(ms).toISOString();
  const t = Date.now() - minutesAgo * 60_000;
  getDb().prepare(`
    INSERT INTO pipelines (id, project_key, target, title, status, phase, cycle, started_at, updated_at)
    VALUES (?, 'proj-a', 'project', ?, ?, 'plan', 1, ?, ?)
  `).run(id, title, status, iso(t), iso(t + 30_000));
  if (ownerPid != null || ownerHost || heartbeatAt) {
    getDb().prepare('UPDATE pipelines SET owner_pid = ?, owner_host = ?, heartbeat_at = ? WHERE id = ?')
      .run(ownerPid, ownerHost, heartbeatAt, id);
  }
}

async function insertParked({ id, title, status = 'paused' }) {
  const dir = gitDir(`cli-${id}`);
  await addProject({ name: `cli-${id}`, path: dir });
  const iso = new Date().toISOString();
  getDb().prepare(`
    INSERT INTO pipelines (id, project_key, target, title, status, phase, cycle, started_at, updated_at, resume_point)
    VALUES (?, ?, 'project', ?, ?, 'plan', 1, ?, ?, ?)
  `).run(id, projectKey(dir), title, status, iso, iso,
    JSON.stringify(graphResumePoint({ pipelineDir: tmpDir('cli-stop-pdir-') })));
}

const commandsOf = (pipelineId) => getDb().prepare(
  'SELECT id, action, consumed_at, consumed_by FROM pipeline_commands WHERE pipeline_id = ? ORDER BY id',
).all(pipelineId);

test('claim is at-most-once and FIFO, carries actor and JSON payload; the losing side of a race gets null', async (t) => {
  await checkRows([
    { name: 'claim is at-most-once and FIFO; the losing side of a race gets null', run: async () => {
      insertPipeline({ id: 'ccc10001', title: 'mailbox demo', status: 'running' });
      const a = enqueuePipelineCommand('ccc10001', 'stop', { by: 'alice' });
      const b = enqueuePipelineCommand('ccc10001', 'pause');
      assert.ok(b.id > a.id, 'FIFO arrival order');
      const first = claimPipelineCommand('ccc10001');
      assert.equal(first.action, 'stop');
      assert.equal(first.by, 'alice', "the command's actor rides through");
      const second = claimPipelineCommand('ccc10001');
      assert.equal(second.action, 'pause');
      assert.equal(claimPipelineCommand('ccc10001'), null, 'nothing left to claim');
      assert.ok(commandsOf('ccc10001').every((r) => r.consumed_at), 'both rows are consumed');
    } },
    { name: 'payload round-trips as JSON (the reserved column the answer action will use)', run: async () => {
      enqueuePipelineCommand('ccc10001', 'pause', { payload: { choice: 'approve' } });
      const cmd = claimPipelineCommand('ccc10001');
      assert.deepEqual(cmd.payload, { choice: 'approve' });
      assert.equal(claimPipelineCommand('ccc10001'), null);
    } },
    { name: 'a command that another process takes between the look and the claim is left to it', run: async () => {
      enqueuePipelineCommand('ccc10001', 'stop');
      let other;
      const { prepare } = getDb();
      t.mock.method(getDb(), 'prepare', function (sql) {
        if (sql.startsWith('UPDATE') && other === undefined) { other = null; other = claimPipelineCommand('ccc10001', { by: 'other' }); }
        return prepare.call(this, sql);
      });
      assert.equal(claimPipelineCommand('ccc10001'), null);
      assert.deepEqual([other?.action, commandsOf('ccc10001').at(-1).consumed_by], ['stop', 'other']);
    } },
  ]);
});

function fakeOwner(pipelineId) {
  const calls = [];
  return {
    calls,
    pipeline: { id: pipelineId },
    _log() {},
    stop: (by) => calls.push(['stop', by]),
    pause: (by) => { calls.push(['pause', by]); return true; },
    _checkControlSlot: RunHarness.prototype._checkControlSlot,
  };
}

test('a stop left pending before a resume does NOT stop the resumed run', () => {
  insertPipeline({ id: 'ggg10001', title: 'resumed run', status: 'running' });
  enqueuePipelineCommand('ggg10001', 'stop');
  const owner = fakeOwner('ggg10001');
  RunHarness.prototype._startHeartbeat.call(owner);
  try {
    assert.equal(commandsOf('ggg10001').length, 0, 'the stale stop is discarded on ownership');
    owner._checkControlSlot();
    assert.deepEqual(owner.calls, [], 'nothing executes against the resumed run');
    enqueuePipelineCommand('ggg10001', 'pause', { by: 'alice' });
    owner._checkControlSlot();
    assert.deepEqual(owner.calls, [['pause', 'alice']]);
  } finally { RunHarness.prototype._stopHeartbeat.call(owner); }
});

test('stop a PAUSED run: settled right here (stopped, no resume point, nothing enqueued); --json reports the outcome', async () => {
  await checkRows([
    { name: 'stop a PAUSED run: settled right here — stopped, no resume point, nothing enqueued', run: async () => {
      await insertParked({ id: 'hhh10001', title: 'parked work' });
      const r = await run(['stop', 'hhh10001']);
      assert.equal(r.code, 0, r.stderr);
      const row = getDb().prepare('SELECT status, resume_point FROM pipelines WHERE id = ?').get('hhh10001');
      assert.equal(row.status, 'stopped');
      assert.equal(row.resume_point, null);
      assert.equal(commandsOf('hhh10001').length, 0, 'a paused run has no owner to mail');
    } },
    { name: 'stop --json on a paused run reports the outcome', run: async () => {
      await insertParked({ id: 'hhh10002', title: 'parked json' });
      const r = await run(['stop', '--json', 'hhh10002']);
      assert.equal(r.code, 0, r.stderr);
      const out = JSON.parse(r.stdout);
      assert.equal(out.outcome, 'stop');
      assert.equal(out.status, 'stopped');
      assert.equal(out.commandId, null, 'same keys as a live stop: no command was mailed');
      assert.equal(out.consumed, null);
    } },
  ]);
});

test('dead owner: no command is enqueued for a run nobody can execute', async () => {
  insertPipeline({ id: 'ddd10004', title: 'orphaned', status: 'running', ownerPid: 999_999_999, ownerHost: HOST, heartbeatAt: new Date().toISOString() });
  const r = await run(['stop', 'ddd10004']);
  assert.equal(r.code, 1, r.stderr);
  assert.equal(commandsOf('ddd10004').length, 0, 'never enqueue a command nobody will read');
});

const OWNER_SCRIPT = `
  const { claimPipelineCommand } = await import(${JSON.stringify(resolve(SRC, 'core', 'pipeline-commands.mjs'))});
  const { getDb } = await import(${JSON.stringify(resolve(SRC, 'core', 'db.mjs'))});
  const deadline = Date.now() + 15000;
  for (;;) {
    const cmd = claimPipelineCommand(process.env.OWNER_PIPELINE);
    if (cmd) {
      getDb().prepare('UPDATE pipelines SET status = ? WHERE id = ?').run(cmd.action === 'stop' ? 'stopped' : 'paused', process.env.OWNER_PIPELINE);
      process.exit(0);
    }
    if (Date.now() > deadline) process.exit(1);
    await new Promise((r) => setTimeout(r, 50));
  }
`;

function spawnOwner(pipelineId) {
  return spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', OWNER_SCRIPT], {
    env: { ...process.env, WORCA_HOME: home, HOME: home, USERPROFILE: home, OWNER_PIPELINE: pipelineId },
    stdio: 'ignore',
  });
}

test('stop a LIVE run: enqueue -> owner claims and executes -> the CLI reports from the row', { timeout: 60000 }, async () => {
  insertPipeline({ id: 'eee10001', title: 'live run to stop', status: 'running', ownerPid: process.pid, ownerHost: HOST, heartbeatAt: new Date().toISOString() });
  const owner = spawnOwner('eee10001');
  try {
    const r = await run(['stop', 'eee10001']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(getDb().prepare('SELECT status FROM pipelines WHERE id = ?').get('eee10001').status, 'stopped');
    const cmds = commandsOf('eee10001');
    assert.equal(cmds.length, 1);
    assert.ok(cmds[0].consumed_at, 'the owner consumed the command');
    assert.match(cmds[0].consumed_by, /^\d+@/, 'claimed with the pid@host stamp');
  } finally { owner.kill(); }
});

