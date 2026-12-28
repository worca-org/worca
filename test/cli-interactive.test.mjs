import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, chmodSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { attachAndDrive } from '../src/cli/shared.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { GRAPH_DEFAULT_WORKFLOW } from '../src/core/graph/builtin-workflows.mjs';
import { writeGraphWorkflow } from '../src/core/workflows.mjs';
import { readStepQuestions } from '../src/core/artifacts.mjs';
import { getDb } from '../src/core/db.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '..', 'src', 'cli', 'worca-cc.mjs');

const home = useTempHome(after, 'worca-cc-cliix-home-');

const scratch = [];
after(() => Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true }))));

function freshRepo(prefix = 'worca-cc-cliix-repo-') {
  const dir = templateRepo('cliix-repo', { branch: 'main', user: true, files: { 'seed.txt': 'seed\n' }, prefix });
  scratch.push(dir);
  return dir;
}

// Why: Only a hang detector: on a loaded Windows machine one good run takes far longer than 30 s.
const DRIVE_TIMEOUT_MS = process.platform === 'win32' ? 120000 : 30000;
function driveCli(args, {
  script = [], env = {}, mock = true, stdin = 'pipe',
  closeStdinAfter = null, sigintAfter = null, timeoutMs = DRIVE_TIMEOUT_MS,
} = {}) {
  return new Promise((res) => {
    const childEnv = { ...process.env, WORCA_HOME: home, ...env };
    if (mock) childEnv.WORCA_MOCK = '1';
    else delete childEnv.WORCA_MOCK;
    const child = spawn(process.execPath, [CLI, ...args], {
      env: childEnv,
      stdio: [stdin, 'pipe', 'pipe'],
    });
    // Why: Without a listener, a write just after the CLI exits is an uncaught EPIPE that ends this file.
    child.stdin?.on('error', () => {});
    const t0 = Date.now();
    let stdout = '';
    let stderr = '';
    let pos = 0;
    let sent = 0;
    let timedOut = false;
    let closed = false;
    let signalled = false;
    const pump = () => {
      while (sent < script.length && child.stdin) {
        const { cue, send } = script[sent];
        const re = cue instanceof RegExp ? new RegExp(cue.source, cue.flags.replace(/[gy]/g, '')) : new RegExp(cue);
        const m = re.exec(stdout.slice(pos));
        if (!m) break;
        pos += m.index + m[0].length;
        sent += 1;
        child.stdin.write(send);
      }
      if (closeStdinAfter && !closed && child.stdin && closeStdinAfter.test(stdout)) {
        closed = true;
        child.stdin.end();
      }
      if (sigintAfter && !signalled && sigintAfter.test(stdout)) {
        signalled = true;
        child.kill('SIGINT');
      }
    };
    child.stdout.on('data', (b) => { stdout += b.toString(); pump(); });
    child.stderr.on('data', (b) => { stderr += b.toString(); });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      res({ code, signal, stdout, stderr, sent, timedOut, ms: Date.now() - t0 });
    });
  });
}

function pipelineStatuses() {
  return getDb().prepare('SELECT id, status FROM pipelines').all();
}

function pipelineIdFrom(stdout) {
  const m = /Pipeline directory: .*-([0-9a-f]{8})\s*$/m.exec(stdout);
  return m ? m[1] : null;
}

const POSIX_STUB = { skip: process.platform === 'win32' ? 'the failing-claude stub is a POSIX shell script (no .exe stand-in on Windows)' : false };
const POSIX_SIGINT = { skip: process.platform === 'win32' ? 'SIGINT is not deliverable to a child on Windows (kill = TerminateProcess)' : false };

function failingClaudeBin(message) {
  const dir = tmpDir('worca-cc-cliix-bin-');
  scratch.push(dir);
  const calls = join(dir, 'calls');
  mkdirSync(calls);
  const bin = join(dir, 'claude');
  writeFileSync(bin, `#!/bin/sh\nf=$(mktemp "${calls}/callXXXXXXXX")\np="$*"; { [ -p /dev/stdin ] || [ -S /dev/stdin ]; } && p="$p $(cat)"\nprintf '%s' "$p" > "$f"\necho "${message}" >&2\nexit 1\n`);
  chmodSync(bin, 0o755);
  return {
    bin,
    calls,
    spawnsMatching: (needle) =>
      readdirSync(calls).filter((f) => readFileSync(join(calls, f), 'utf8').includes(needle)).length,
  };
}

async function seedWorkflow(id, name, mut) {
  const d = GRAPH_DEFAULT_WORKFLOW;
  const { nodes = d.nodes, wires = d.wires } = mut({ nodes: d.nodes, wires: d.wires });
  return writeGraphWorkflow({ id, name, domain: d.domain, nodes, wires });
}

test('clarify arm: the numbered options render and both answers reach clarify.json', async () => {
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'clarify arm e2e'], {
    script: [
      { cue: /Choose \[number or text\]/, send: '2\n' },
      { cue: /Choose \[number or text\]/, send: 'Soft delete\n' },
    ],
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.sent, 2, `only ${r.sent} prompt(s) rendered:\n${r.stdout}`);
  assert.equal(r.code, 0, r.stderr);

  assert.match(r.stdout, /Q: How should the feature handle invalid input/);
  assert.match(r.stdout, /^ {2}1\) Fail fast with a clear error$/m);
  assert.match(r.stdout, /^ {2}5\) type your own$/m);

  const id = pipelineIdFrom(r.stdout);
  assert.ok(id, `no pipeline id in:\n${r.stdout}`);
  const round = readStepQuestions(id).find((q) => q.nodeId === 'n_clarify');
  assert.ok(round, `no n_clarify round for ${id}`);
  assert.deepEqual(round.answers.map((a) => [a.id, a.choice]), [
    ['invalid-input', 'Coerce to a safe default'],
    ['delete-behavior', 'Soft delete'],
  ]);
});

test('gate arm: the header names the wire and its budget, and "another cycle" spends one', async () => {
  await seedWorkflow('wf_cliix_gate', 'Gate arm', ({ nodes, wires }) => ({
    nodes,
    wires: wires.map((w) => (w.id === 'w9' ? { ...w, config: { ...w.config, maxCycles: 1 } } : w)),
  }));
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'gate arm e2e', '--workflow', 'wf_cliix_gate'], {
    script: [
      { cue: /Choose \[number or text\]/, send: '1\n' },
      { cue: /Choose \[number or text\]/, send: '1\n' },
      { cue: /Choose \[1-2\]/, send: '2\n' },
    ],
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.sent, 3, `only ${r.sent} prompt(s) rendered:\n${r.stdout}`);
  assert.equal(r.code, 0, r.stderr);

  assert.match(r.stdout, /\? Loop gate · Review Implementation → Implementation {2}1\/1 cycles used/);
  assert.match(r.stdout, /Open critical\/major issues:/);
  assert.match(r.stdout, /- \[major\] Unhandled empty-string input/);
  assert.match(r.stdout, /^ {2}1\) Don't have another cycle and continue$/m);
  assert.match(r.stdout, /^ {2}2\) I approve another cycle$/m);

  assert.match(r.stdout, /▶ Implementation #2 · fix ← Review Implementation/);
  assert.match(r.stdout, /^9 executions · /m);
});

test('gate arm: "continue" spends no cycle — the loop body never re-runs', async () => {
  await seedWorkflow('wf_cliix_gate', 'Gate arm', ({ nodes, wires }) => ({
    nodes,
    wires: wires.map((w) => (w.id === 'w9' ? { ...w, config: { ...w.config, maxCycles: 1 } } : w)),
  }));
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'gate continue e2e', '--workflow', 'wf_cliix_gate'], {
    script: [
      { cue: /Choose \[number or text\]/, send: '1\n' },
      { cue: /Choose \[number or text\]/, send: '1\n' },
      { cue: /Choose \[1-2\]/, send: '1\n' },
    ],
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.sent, 3, `only ${r.sent} prompt(s) rendered:\n${r.stdout}`);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /\? Loop gate · Review Implementation → Implementation {2}1\/1 cycles used/);
  assert.equal(/▶ Implementation #2/.test(r.stdout), false, r.stdout);
  assert.match(r.stdout, /^7 executions · /m);
});

test('recovery arm: Pause parks the run (paused · error) and exits non-zero', POSIX_STUB, async () => {
  const stub = failingClaudeBin('API Error: 401 Invalid authentication credentials');
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'recovery pause e2e'], {
    mock: false,
    env: { WORCA_CLAUDE_BIN: stub.bin, WORCA_RECOVERY_BACKOFF_MS: '0',
           PATH: `${dirname(stub.bin)}:${process.env.PATH}` },
    script: [{ cue: /Choose \[1-2\]/, send: '2\n' }],
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.sent, 1, `no recovery prompt rendered:\n${r.stdout}`);
  assert.equal(r.code, 1, `an error-pause exits non-zero\n${r.stdout}`);

  assert.match(r.stdout, /Recoverable auth error. The pipeline could not reach the model\./);
  assert.match(r.stdout, /Fix: re-authenticate \(claude setup-token or \/login\) in another terminal, then retry\./);
  assert.match(r.stdout, /^ {2}1\) Retry$/m);
  assert.match(r.stdout, /^ {2}2\) Pause the run/m);
  assert.match(r.stdout, /Pipeline paused after an error\./);
  assert.match(r.stdout, /401 Invalid authentication credentials/);
  assert.match(r.stdout, /Resume with: .*worca resume /);
  assert.doesNotMatch(r.stdout, /Pipeline ended with status: error/);

  assert.equal(stub.spawnsMatching('# Task: Clarify'), 1);
  const id = /worca resume ([A-Za-z0-9_-]+)/.exec(r.stdout)?.[1];
  assert.equal(pipelineStatuses().find((p) => p.id === id)?.status, 'paused', 'the row is parked, resumable');
});

test('recovery arm: Retry re-runs the failing node before the next prompt', POSIX_STUB, async () => {
  const stub = failingClaudeBin('API Error: 401 Invalid authentication credentials');
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'recovery retry e2e'], {
    mock: false,
    env: { WORCA_CLAUDE_BIN: stub.bin, WORCA_RECOVERY_BACKOFF_MS: '0',
           PATH: `${dirname(stub.bin)}:${process.env.PATH}` },
    script: [
      { cue: /Choose \[1-2\]/, send: '1\n' },
      { cue: /Choose \[1-2\]/, send: '2\n' },
    ],
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.sent, 2, `only ${r.sent} recovery prompt(s) rendered:\n${r.stdout}`);
  assert.equal(r.code, 1, `expected a non-zero exit\n${r.stdout}`);
  assert.match(r.stdout, /Pipeline paused after an error\./);
  assert.doesNotMatch(r.stdout, /Pipeline ended with status: error/);
  assert.equal(stub.spawnsMatching('# Task: Clarify'), 2);
});

test('recovery arm: a --yes run that pauses itself exits 3 — a wrapper must not read success', POSIX_STUB, async () => {
  const stub = failingClaudeBin('API Error: 401 Invalid authentication credentials');
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'auto pause exit e2e', '--yes'], {
    mock: false,
    env: { WORCA_CLAUDE_BIN: stub.bin, WORCA_RECOVERY_BACKOFF_MS: '0',
           PATH: `${dirname(stub.bin)}:${process.env.PATH}` },
    stdin: 'ignore',
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.code, 3, `expected the resumable-pause exit code (0=done, 1=error, 2=usage)\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /Pipeline paused on a recoverable error/);
  assert.match(r.stdout, /auth: .*401/, 'the class and the cause print with the pause block');
  assert.match(r.stdout, /Resume with: /, 'the pause is resumable, and says how');
  const id = pipelineIdFrom(r.stdout);
  assert.ok(id, `no pipeline id in:\n${r.stdout}`);
  assert.equal(pipelineStatuses().find((p) => p.id === id)?.status, 'paused');
});

test('questions arm: the agent banner renders and the answer resumes the same session', async () => {
  await seedWorkflow('wf_cliix_ask', 'Questions arm', ({ nodes, wires }) => ({
    nodes: nodes.map((n) => (n.id === 'n_impl' ? { ...n, config: { ...n.config, askQuestions: true } } : n)),
    wires,
  }));
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'questions arm e2e', '--workflow', 'wf_cliix_ask'], {
    script: [
      { cue: /Choose \[number or text\]/, send: '1\n' },
      { cue: /Choose \[number or text\]/, send: '1\n' },
      { cue: /Choose \[number or text\]/, send: '2\n' },
    ],
    env: { WORCA_IDENTITY_NAME: 'ada' },
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.sent, 3, `only ${r.sent} prompt(s) rendered:\n${r.stdout}`);
  assert.equal(r.code, 0, r.stderr);

  assert.match(r.stdout, /^Implementation has questions:$/m);
  assert.match(r.stdout, /Q: Mock question from implementer\?/);
  assert.match(r.stdout, /resuming with 1 answer\(s\) \(round 1\)/);
  assert.match(r.stdout, /\[mock\] resumed session mock-session-implementer-c1/);

  const id = pipelineIdFrom(r.stdout);
  assert.ok(id, `no pipeline id in:\n${r.stdout}`);
  const round = readStepQuestions(id).find((q) => q.nodeId === 'n_impl');
  assert.ok(round, `no n_impl round for ${id}`);
  assert.deepEqual(round.answers.map((a) => [a.id, a.choice]), [['q1', 'Option B']]);
  assert.equal(round.answeredBy, 'ada');
});

test('MAJ-7: /dev/null stdin without --yes refuses before anything is created', async () => {
  const repo = freshRepo();
  const before = pipelineStatuses().length;
  const r = await driveCli(['--project', repo, '--prompt', 'eof guard e2e'], { stdin: 'ignore' });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.code, 2, `expected the fail() exit code\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.equal(
    r.stderr.trim(),
    'worca: stdin cannot answer prompts (it is /dev/null or closed); pass --yes for a non-interactive run.',
  );
  assert.equal(pipelineStatuses().length, before);
  assert.equal(/\[preflight\]/.test(r.stdout), false, r.stdout);
  assert.equal(/↳ pipeline:/.test(r.stdout), false, r.stdout);
});

test('MAJ-7: --yes over the same /dev/null stdin still runs to completion', async () => {
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'eof guard auto e2e', '--yes'], { stdin: 'ignore' });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Pipeline complete\./);
});

test('MAJ-7: stdin closed mid-run stops the run and exits non-zero', async () => {
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'eof midrun e2e'], {
    closeStdinAfter: /Choose \[number or text\]/,
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.notEqual(r.code, 0, `expected a non-zero exit\nstdout:\n${r.stdout}`);
  assert.match(r.stderr, /Failed to read answer: /);
  assert.match(r.stderr, /worca: cannot continue without an answer; stopping the run\. Use --yes for a non-interactive run\./);
  const rows = pipelineStatuses();
  assert.equal(rows.filter((p) => p.status === 'running').length, 0, JSON.stringify(rows));
});

test('MAJ-7 pitfall: Ctrl+C at an open question still PAUSES (never errors)', POSIX_SIGINT, async () => {
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'sigint pause e2e'], {
    sigintAfter: /Choose \[number or text\]/,
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.code, 0, `an interrupted run pauses (exit 0)\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /Failed to read answer/, 'a pause is not a lost answer');
  assert.doesNotMatch(r.stderr, /cannot continue without an answer/);
  assert.match(r.stdout, /Pausing…/);
  assert.match(r.stdout, /Pipeline paused\./);
  const id = pipelineIdFrom(r.stdout);
  assert.ok(id, `no pipeline id in:\n${r.stdout}`);
  assert.equal(pipelineStatuses().find((p) => p.id === id)?.status, 'paused');
});

test('MAJ-7: a question that cannot be READ (rl already closed) stops the run too', async () => {
  await seedWorkflow('wf_cliix_gate', 'Gate arm', ({ nodes, wires }) => ({
    nodes,
    wires: wires.map((w) => (w.id === 'w9' ? { ...w, config: { ...w.config, maxCycles: 1 } } : w)),
  }));
  const repo = freshRepo();
  const r = await driveCli(['--project', repo, '--prompt', 'eof between prompts e2e', '--workflow', 'wf_cliix_gate'], {
    script: [
      { cue: /Choose \[number or text\]/, send: '1\n' },
      { cue: /Choose \[number or text\]/, send: '1\n' },
    ],
    closeStdinAfter: /✓ Clarify #1/,
  });
  assert.equal(r.timedOut, false, `the run hung instead of failing\n${r.stdout}`);
  assert.equal(r.sent, 2, r.stdout);
  assert.notEqual(r.code, 0, `expected a non-zero exit\nstdout:\n${r.stdout}`);
  assert.match(r.stderr, /Failed to read answer: readline was closed/);
  assert.match(r.stderr, /worca: cannot continue without an answer; stopping the run\. Use --yes for a non-interactive run\./);
  assert.match(r.stdout, /Pipeline stopped\./);
  const rows = pipelineStatuses();
  assert.equal(rows.filter((p) => p.status === 'running').length, 0, JSON.stringify(rows));
});

const REAL_STDIO = ['stdin', 'stdout'].map((name) => [name, Object.getOwnPropertyDescriptor(process, name)]);

function attachToFakeRun(t, { terminal = false } = {}) {
  const typed = Object.assign(new PassThrough(), { isTTY: true });
  const shown = Object.assign(new PassThrough(), { isTTY: terminal });
  shown.resume();
  t.after(() => { for (const [name, own] of REAL_STDIO) Object.defineProperty(process, name, own); });
  Object.defineProperty(process, 'stdin', { configurable: true, value: typed });
  Object.defineProperty(process, 'stdout', { configurable: true, value: shown });
  const lines = [];
  const calls = [];
  let end;
  const ended = new Promise((res) => { end = res; });
  const pause = () => { calls.push('pause'); orch.pauseRequested = true; return true; };
  const orch = Object.assign(new EventEmitter(), {
    state: { status: 'running' }, pause, pauseForSignal: pause, stop: () => calls.push('stop'),
    answer: (id, a) => calls.push([id, a.answers[0].choice]),
  });
  const ask = (id) => orch.emit('question', { id, kind: 'clarify', questions: [{ id: 'q', question: `${id}?`, options: ['Red', 'Blue'] }] });
  const code = attachAndDrive(orch, {}, () => ended, { out: (s) => lines.push(s), c: (_k, s) => s, fail: (m) => { throw new Error(m); } });
  return { orch, ask, typed, lines, calls, finish: (status) => { end({ status }); return code; } };
}

for (const [label, answered] of [
  ['Away mode answers', (orch, id) => orch.emit('night-decision', { id, kind: 'clarify', record: { choice: 'Red' } })],
  ['the network is back', (orch, id) => orch.emit('recovery-auto', { id })],
]) test(`when ${label} at an open prompt, the prompt closes, the log goes on and the next question can be answered`, async (t) => {
  const run = attachToFakeRun(t);
  run.ask('first');
  run.orch.emit('log', { source: 'run', level: 'info', text: 'while it asks' });
  answered(run.orch, 'first');
  await tick();
  run.orch.emit('log', { source: 'run', level: 'info', text: 'after it was answered' });
  run.ask('second');
  run.typed.write('2\n');
  await tick();
  assert.deepEqual(run.calls, [['second', 'Blue']], 'the run is not stopped, and the typed answer goes to the open question');
  assert.deepEqual(run.lines.filter((l) => l.includes('[run]')), ['  [run] after it was answered']);
  assert.equal(await run.finish('done'), 0);
});

test('Ctrl+C typed at an open prompt in a terminal pauses the run', async (t) => {
  const run = attachToFakeRun(t, { terminal: true });
  run.ask('first');
  run.typed.write('\x03');
  await tick();
  assert.deepEqual(run.calls, ['pause']);
  assert.equal(await run.finish('paused'), 0);
});

async function answerThatFails(t, pausing) {
  const run = attachToFakeRun(t);
  run.orch.answer = () => { pausing(run.orch); throw new Error('no question is open'); };
  run.ask('first');
  run.typed.write('1\n');
  await tick();
  return run;
}
const pauseNow = (orch) => { orch.pauseRequested = true; };
const pauseInTheSameMoment = (orch) => queueMicrotask(() => pauseNow(orch));

test('an answer that fails because the run is being paused does not stop the run, and the CLI ends with exit code 0', async (t) => {
  const run = await answerThatFails(t, pauseNow);
  assert.deepEqual(run.calls, []);
  assert.equal(await run.finish('paused'), 0);
});

test('an answer that fails because the run is paused in the same moment does not stop the run', async (t) => {
  const run = await answerThatFails(t, pauseInTheSameMoment);
  assert.deepEqual(run.calls, []);
  await run.finish('paused');
});

test('a second SIGTERM does not kill the CLI while it still finishes a run that the first one paused', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const others = process.listeners('SIGTERM');
  t.after(() => process.listeners('SIGTERM').filter((l) => !others.includes(l)).forEach((l) => process.off('SIGTERM', l)));
  const run = attachToFakeRun(t);
  process.emit('SIGTERM');
  assert.equal(await run.finish('paused'), 143);
  assert.equal(process.emit('SIGTERM'), true, 'the signal still has a handler');
  assert.deepEqual(run.calls, ['pause']);
});

test('recovery arm: a CLI path that does not exist asks with the cause and offers Pause only', POSIX_STUB, async () => {
  const repo = freshRepo();
  const missing = join(repo, 'no-such-dir', 'claude');
  const r = await driveCli(['--project', repo, '--prompt', 'cli missing e2e'], {
    mock: false,
    env: { WORCA_CLAUDE_BIN: missing },
    script: [{ cue: /Choose \[/, send: '1\n' }],
  });
  assert.equal(r.timedOut, false, r.stdout);
  assert.equal(r.sent, 1, `no recovery prompt rendered:\n${r.stdout}`);
  assert.match(r.stdout, /WORCA_CLAUDE_BIN leads to a file that doesn't exist/);
  assert.match(r.stdout, /^ {2}1\) Pause the run/m);
  assert.doesNotMatch(r.stdout, /Retry/);
  assert.match(r.stdout, /Pipeline paused: Claude Code can't run\./);
  assert.match(r.stdout, /^ {2}WORCA_CLAUDE_BIN leads to a file that doesn't exist\.$/m);
  assert.match(r.stdout, /^ {2}Correct the path, then restart Worca\.$/m);
  const blocks = r.stdout.replace(/\s*\[\w+\] [^\n]*/g, '');
  assert.doesNotMatch(blocks, /no-such-dir/);
});
