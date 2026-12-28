import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitDir } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { main, settleChecks, BASE_CHANGED } from '../plugins/pr-review/ci/evidence/run-evidence.mjs';
import { parseEvidenceText } from '../plugins/pr-review/ci/evidence/format.mjs';
import { NEW_IN_PR, ON_BASE } from '../plugins/pr-review/ci/evidence/repeat.mjs';

const CRITERIA = '.pr-review';
const CONFIG = {
  version: 1,
  setup: 'npm ci',
  start: 'npm start',
  routes: [{ path: '/', name: 'Home' }],
  nonfunctional: { enabled: false },
  performance: { enabled: false },
  timeouts: { setupMs: 5000, readyMs: 700, checksMs: 5000 },
};

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();

function repo({ config = CONFIG, headFile = 'site/index.html' } = {}) {
  const dir = gitDir('evidence-runner');
  if (config) {
    mkdirSync(join(dir, CRITERIA), { recursive: true });
    writeFileSync(join(dir, CRITERIA, 'evidence.json'), JSON.stringify(config));
  }
  writeFileSync(join(dir, 'README.md'), 'hi\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  mkdirSync(join(dir, 'site'), { recursive: true });
  writeFileSync(join(dir, headFile), '<p>x</p>\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'head');
  return { dir, head: git(dir, 'rev-parse', 'HEAD') };
}

function harness({ exits = {}, onSpawn } = {}) {
  const spawned = [];
  const killed = [];
  let pid = 5000;
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.pid = ++pid;
    child.kill = () => {};
    const command = args[1];
    spawned.push({ cmd, args, command, opts, pid: child.pid });
    onSpawn?.({ command, opts, child });
    if (command in exits) setImmediate(() => child.emit('exit', exits[command], null));
    return child;
  };
  const chromeCalls = { launched: 0, closed: 0 };
  const deps = {
    spawn,
    kill: (p, sig) => killed.push([p, sig]),
    findChrome: () => '/fake/chrome',
    launchChrome: async () => { chromeCalls.launched++; return { wsUrl: 'ws://x', close: () => { chromeCalls.closed++; } }; },
    connect: async () => fakeSession(),
    fetch: async () => ({ status: 200 }),
  };
  return { deps, spawned, killed, chromeCalls };
}

function fakeSession(statusOf = () => 200) {
  const listeners = new Map();
  const emit = (event, params) => setTimeout(() => { for (const fn of listeners.get(event) ?? []) fn(params, 'S'); }, 0);
  return {
    async send(method, params = {}) {
      if (method === 'Target.createTarget') return { targetId: 'T' };
      if (method === 'Target.attachToTarget') return { sessionId: 'S' };
      if (method === 'Page.captureScreenshot') return { data: Buffer.from('png').toString('base64') };
      if (method === 'Page.navigate') {
        emit('Network.requestWillBeSent', { requestId: 'r', request: { method: 'GET', url: params.url } });
        emit('Network.responseReceived', { requestId: 'r', type: 'Document', response: { url: params.url, status: statusOf(params.url), headers: {} } });
        emit('Network.loadingFinished', { requestId: 'r', encodedDataLength: 10 });
        emit('Page.loadEventFired', {});
        return {};
      }
      if (method === 'Runtime.evaluate') {
        const x = params.expression ?? '';
        if (x.includes('sessionStorage')) return { result: { value: [] } };
        if (x.includes('scrollWidth')) return { result: { value: { sw: 1, iw: 1000, past: 0 } } };
        if (x.includes('aria-label') || x.includes('getAnimations')) return { result: { value: 0 } };
        return { result: { value: 'ok' } };
      }
      return {};
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event).delete(fn);
    },
    close() {},
  };
}

function run(r, h, extra = {}, argsOver = {}) {
  const out = join(tmpDir('evidence-out-'), 'evidence');
  const a = { checkout: r.dir, 'base-ref': 'main', head: r.head, 'criteria-dir': CRITERIA, out, ...argsOver };
  const argv = Object.entries(a).flatMap(([k, v]) => [`--${k}`, v]);
  return main(argv, { ...h.deps, ...extra }).then((code) => ({ code, out }));
}

const readEvidence = (out) => JSON.parse(readFileSync(join(out, 'evidence.json'), 'utf8'));

test('runner: not needed: no PR code runs', async () => {
  const r = repo({ headFile: 'notes.txt' });
  const h = harness();
  const { code, out } = await run(r, h);
  assert.equal(code, 0);
  assert.equal(readEvidence(out).status, 'not-needed');
  assert.equal(h.spawned.length, 0);
  assert.equal(h.chromeCalls.launched, 0);
});

test('runner: no config gives not-configured', async () => {
  const r = repo({ config: null });
  const h = harness();
  const { code, out } = await run(r, h);
  assert.equal(code, 0);
  assert.equal(readEvidence(out).status, 'not-configured');
  assert.equal(h.spawned.length, 0);
});

test('runner: an invalid config gives error invalid-config', async () => {
  const r = repo({ config: { version: 2 } });
  const h = harness();
  const { code, out } = await run(r, h);
  assert.equal(code, 0);
  const e = readEvidence(out);
  assert.equal(e.status, 'error');
  assert.equal(e.reason, 'invalid-config');
  assert.equal(h.spawned.length, 0);
});

test('runner: setup failure, start failure and not-ready give their reasons, and every started process group is killed', async () => {
  let r = repo();
  let h = harness({ exits: { 'npm ci': 1 } });
  let res = await run(r, h);
  assert.equal(res.code, 0);
  assert.equal(readEvidence(res.out).reason, 'setup-failed');
  assert.equal(h.spawned.length, 1);

  r = repo();
  h = harness({ exits: { 'npm ci': 0, 'npm start': 1 } });
  res = await run(r, h);
  assert.equal(readEvidence(res.out).reason, 'start-failed');
  assert.equal(h.chromeCalls.launched, 0);

  r = repo();
  h = harness({ exits: { 'npm ci': 0 } });
  h.deps.fetch = async () => { throw new Error('refused'); };
  res = await run(r, h);
  assert.equal(readEvidence(res.out).reason, 'not-ready');
  const start = h.spawned.find((s) => s.command === 'npm start');
  assert.equal(start.opts.detached, true);
  assert.ok(h.killed.some(([p]) => p === -start.pid), 'the app process group is killed');

  r = repo();
  h = harness({ exits: { 'npm ci': 0 } });
  h.deps.findChrome = () => null;
  res = await run(r, h);
  assert.equal(readEvidence(res.out).reason, 'browser-missing');
  assert.ok(h.killed.length >= 1);
});

test('runner: PR commands get the scrubbed environment only', async () => {
  const saved = {};
  for (const k of ['GITHUB_TOKEN', 'ACTIONS_RUNTIME_TOKEN', 'GITHUB_ENV']) { saved[k] = process.env[k]; process.env[k] = 'secret'; }
  try {
    const r = repo();
    const h = harness({ exits: { 'npm ci': 0 } });
    const { out } = await run(r, h);
    assert.ok(readEvidence(out));
    assert.ok(h.spawned.length >= 2);
    for (const s of h.spawned) {
      assert.deepEqual(Object.keys(s.opts.env).sort(), ['CI', 'HOME', 'LANG', 'PATH', 'PORT', 'TMPDIR']);
      assert.equal(s.opts.env.CI, 'true');
      assert.equal(s.opts.cwd, r.dir);
      assert.ok(s.opts.env.HOME.endsWith('evidence-home'));
    }
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("runner: the project's command checks are validated and prefixed; an invalid entry becomes one failed check", async () => {
  const config = { ...CONFIG, functional: { command: 'node checks.js' } };
  const good = { id: 'login', kind: 'functional', name: 'Login works', status: 'pass' };
  const bad = { id: 'x', kind: 'weird', name: 'Bad', status: 'pass' };
  let r = repo({ config });
  let h = harness({
    exits: { 'npm ci': 0, 'node checks.js': 0 },
    onSpawn: ({ command, opts }) => {
      if (command === 'node checks.js') {
        assert.ok(opts.env.PR_REVIEW_BASE_URL.startsWith('http://127.0.0.1:'));
        assert.equal(opts.env.CHROME_BIN, '/fake/chrome');
        writeFileSync(opts.env.PR_REVIEW_CHECKS_OUT, JSON.stringify([good, bad]));
      }
    },
  });
  let res = await run(r, h);
  let e = readEvidence(res.out);
  const ids = e.checks.map((c) => c.id);
  assert.ok(ids.includes('cmd-login'));
  assert.equal(ids.filter((i) => i === 'cmd-invalid').length, 1);
  assert.equal(e.checks.find((c) => c.id === 'cmd-invalid').status, 'fail');
  assert.equal(e.status, 'failed');

  r = repo({ config });
  h = harness({ exits: { 'npm ci': 0, 'node checks.js': 3 } });
  res = await run(r, h);
  e = readEvidence(res.out);
  assert.equal(e.checks.find((c) => c.id === 'cmd-exit').status, 'fail');
});

test('runner: a timeout keeps finished checks and marks the rest not-run', async () => {
  const config = { ...CONFIG, routes: [{ path: '/', name: 'Home' }, { path: '/two', name: 'Two' }], timeouts: { ...CONFIG.timeouts, checksMs: 5000 } };
  const r = repo({ config });
  const h = harness({ exits: { 'npm ci': 0 } });
  let calls = 0;
  const now = () => (++calls <= 2 ? 0 : 100000);
  const { out } = await run(r, h, { now });
  const e = readEvidence(out);
  assert.equal(e.status, 'error');
  assert.equal(e.reason, 'timeout');
  assert.ok(e.checks.length >= 2);
  assert.ok(e.checks.every((c) => c.status === 'not-run' || c.status === 'pass'));
  assert.ok(e.checks.some((c) => c.status === 'not-run'));
});

test('runner: the written file always re-validates, and the script exits 0', async () => {
  const r = repo();
  const h = harness({ exits: { 'npm ci': 0 } });
  const { code, out } = await run(r, h);
  assert.equal(code, 0);
  const text = readFileSync(join(out, 'evidence.json'), 'utf8');
  const parsed = parseEvidenceText(text, { head: r.head });
  assert.equal(parsed.ok, true, parsed.error);
  assert.equal(parsed.evidence.status, 'passed');
  for (const s of parsed.evidence.screenshots) assert.ok(existsSync(join(out, s)));

  const r2 = repo();
  const h2 = harness({ exits: { 'npm ci': 0 } });
  h2.deps.connect = async () => { throw new Error('boom'); };
  const res = await run(r2, h2);
  assert.equal(res.code, 0);
  assert.equal(parseEvidenceText(readFileSync(join(res.out, 'evidence.json'), 'utf8'), { head: r2.head }).ok, true);
});

test('runner: bad arguments exit 2 and run nothing', async () => {
  const r = repo();
  const cases = [
    { head: 'abc' },
    { 'base-ref': '--evil' },
    { 'base-ref': 'a b' },
    { 'criteria-dir': '../x' },
    { 'criteria-dir': '/etc' },
    { 'criteria-dir': '-x' },
  ];
  for (const over of cases) {
    const h = harness();
    const { code, out } = await run(r, h, {}, over);
    assert.equal(code, 2, JSON.stringify(over));
    assert.equal(h.spawned.length, 0);
    assert.equal(existsSync(join(out, 'evidence.json')), false);
  }
});

test('runner: a project check id that clashes with the runner\'s own ids does not wipe the other checks', async () => {
  const config = { ...CONFIG, functional: { command: 'node checks.js' } };
  const r = repo({ config });
  const h = harness({
    exits: { 'npm ci': 0, 'node checks.js': 3 },
    onSpawn: ({ command, opts }) => {
      if (command === 'node checks.js') {
        writeFileSync(opts.env.PR_REVIEW_CHECKS_OUT, JSON.stringify([{ id: 'exit', kind: 'functional', name: 'X', status: 'pass' }, { id: 'ok', kind: 'functional', name: 'Fine', status: 'pass' }]));
      }
    },
  });
  const res = await run(r, h);
  const e = readEvidence(res.out);
  assert.notEqual(e.reason, 'command-failed');
  assert.ok(e.checks.some((c) => c.id === 'cmd-ok'));
  assert.ok(e.checks.some((c) => c.id.startsWith('route-')));
});

test("runner: a project command's 120 passing checks are capped and cannot push the runner's own checks out", async () => {
  const config = { ...CONFIG, functional: { command: 'node checks.js' } };
  const r = repo({ config });
  const many = Array.from({ length: 120 }, (_, i) => ({ id: `c${i}`, kind: 'functional', name: `Check ${i}`, status: 'pass' }));
  const h = harness({
    exits: { 'npm ci': 0, 'node checks.js': 0 },
    onSpawn: ({ command, opts }) => {
      if (command === 'node checks.js') writeFileSync(opts.env.PR_REVIEW_CHECKS_OUT, JSON.stringify(many));
    },
  });
  const res = await run(r, h);
  const e = readEvidence(res.out);
  assert.ok(e.checks.length <= 100);
  assert.ok(e.checks.some((c) => c.id.startsWith('route-')));
  assert.equal(e.checks.find((c) => c.id === 'cmd-invalid').status, 'fail');
  assert.equal(e.status, 'failed');
});

test('runner: a performance metric the page breaks does not discard the other checks', async () => {
  const r = repo({ config: { ...CONFIG, performance: { enabled: true, reps: 1 } } });
  const h = harness({ exits: { 'npm ci': 0 } });
  const { out } = await run(r, h);
  const e = readEvidence(out);
  assert.notEqual(e.status, 'error');
  assert.equal(e.checks.find((c) => c.id === 'route-1').status, 'pass');
  assert.equal(e.checks.find((c) => c.id === 'perf-1').status, 'warn');
  assert.equal(parseEvidenceText(JSON.stringify(e), { head: r.head }).ok, true);
});

const passCheck = (i) => ({ id: `c${i}`, kind: 'functional', name: `Check ${i}`, status: 'pass' });

test('settle: a check that does not validate becomes its own failed check; the others stay', () => {
  const bad = { id: 'perf-1', kind: 'performance', name: 'Performance /', status: 'pass', metrics: { loadMs: NaN } };
  const noId = { id: 'Not An Id', kind: 'nope', name: 'x', status: 'pass' };
  const s = settleChecks([passCheck(1), bad, passCheck(1), noId]);
  assert.deepEqual(s.checks.map((c) => [c.id, c.kind, c.status]), [['c1', 'functional', 'pass'], ['perf-1', 'performance', 'fail'], ['invalid-3', 'functional', 'fail']]);
  assert.match(s.checks[1].detail, /^invalid check result: .*metric that is not a finite number/);
  assert.equal(s.status, 'failed');
  assert.equal(s.cut, 0);
});

test('settle: the status counts every check, and a cut list keeps the failing ones and says how many were cut', () => {
  const all = Array.from({ length: 130 }, (_, i) => passCheck(i));
  all[120] = { ...passCheck(120), status: 'fail' };
  const s = settleChecks(all);
  assert.equal(s.status, 'failed', 'the failing check is past the cap and still counts');
  assert.equal(s.checks.length, 100);
  assert.equal(s.cut, 31);
  assert.ok(s.checks.some((c) => c.id === 'c120' && c.status === 'fail'), 'the failing check is shown');
  const note = s.checks.at(-1);
  assert.deepEqual([note.id, note.status, note.detail], ['checks-cut', 'warn', '31 more checks ran and are not shown; none of them failed']);

  const many = settleChecks(Array.from({ length: 130 }, (_, i) => ({ ...passCheck(i), status: 'fail' })));
  assert.equal(many.status, 'failed');
  assert.equal(many.checks.length, 100);
  assert.deepEqual([many.checks.at(-1).status, many.checks.at(-1).detail], ['fail', '31 more checks ran and are not shown; 31 of them failed']);

  const fine = settleChecks(Array.from({ length: 100 }, (_, i) => passCheck(i)));
  assert.deepEqual([fine.status, fine.checks.length, fine.cut], ['passed', 100, 0]);
});

test('settle: of two checks with one id, a failing one wins over a passing one, in the first one\'s place', () => {
  const fail = { ...passCheck(1), status: 'fail', detail: 'broke' };
  for (const pair of [[passCheck(1), fail], [fail, passCheck(1)]]) {
    const s = settleChecks([passCheck(0), ...pair, passCheck(2)]);
    assert.deepEqual(s.checks.map((c) => [c.id, c.status]), [['c0', 'pass'], ['c1', 'fail'], ['c2', 'pass']]);
    assert.equal(s.status, 'failed');
  }
  const invalid = { ...passCheck(1), metrics: { loadMs: NaN } };
  assert.deepEqual(settleChecks([passCheck(1), invalid]).checks.map((c) => [c.id, c.status]), [['c1', 'fail']]);
});

const SCRIPT = '.pr-review/checks/a.mjs';
const entryA = { id: 'api', name: 'API', when: ['lib/**'], script: SCRIPT };
const MAP_CONFIG = { ...CONFIG, checks: [entryA] };
const result = (id, status, detail) => ({ id, kind: 'functional', name: id, status, ...(detail ? { detail } : {}) });

function mapRepo({ checks = [entryA], baseFiles = { [SCRIPT]: 'base script\n' }, headFiles = { 'lib/x.mjs': 'x\n' }, baseLinks = {}, config = { ...CONFIG, checks } } = {}) {
  const dir = gitDir('evidence-runner-map');
  mkdirSync(join(dir, CRITERIA), { recursive: true });
  writeFileSync(join(dir, CRITERIA, 'evidence.json'), JSON.stringify(config));
  const put = (files) => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(join(dir, rel, '..'), { recursive: true });
      writeFileSync(join(dir, rel), text);
    }
  };
  put(baseFiles);
  for (const [rel, target] of Object.entries(baseLinks)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    symlinkSync(target, join(dir, rel));
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  put(headFiles);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'head');
  return { dir, head: git(dir, 'rev-parse', 'HEAD') };
}

function mapHarness({ script = () => [], setupExit = () => 0, status = () => 200, hang = () => false } = {}) {
  const apps = [];
  const scripts = [];
  const h = harness({
    onSpawn: ({ command, opts, child }) => {
      if (command === 'npm ci') setImmediate(() => child.emit('exit', setupExit(opts.cwd), null));
      else if (command === 'npm start') apps.push({ port: opts.env.PORT, cwd: opts.cwd });
      else if (command.startsWith('node "')) {
        let source = null;
        try { source = readFileSync(command.slice(6, -1), 'utf8'); } catch {}
        const call = { command, cwd: opts.cwd, env: opts.env, source, n: scripts.filter((s) => s.command === command).length + 1 };
        scripts.push(call);
        if (hang(call)) return;
        const written = script({ ...call, onBase: opts.env.PR_REVIEW_BASE_URL === opts.env.PR_REVIEW_COMPARE_URL });
        if (written !== null) writeFileSync(opts.env.PR_REVIEW_CHECKS_OUT, JSON.stringify(written));
        setImmediate(() => child.emit('exit', 0, null));
      }
    },
  });
  const worktreeAdds = [];
  h.deps.exec = (args, cwd) => {
    if (args.includes('worktree') && args.includes('add')) worktreeAdds.push(args);
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  };
  h.deps.connect = async () => fakeSession((url) => status({ onBase: apps.length > 1 && new URL(url).port === apps[1].port, url }));
  return { ...h, apps, scripts, worktreeAdds };
}

const SETUP = { 'npm ci': 0 };
const byId = (e) => Object.fromEntries(e.checks.map((c) => [c.id, c]));

test('runner: a project without checks runs as before', async () => {
  const r = repo();
  const h = mapHarness();
  const { out } = await run(r, h);
  assert.deepEqual(h.spawned.map((s) => s.command), ['npm ci', 'npm start']);
  assert.equal(h.worktreeAdds.length, 1);
  assert.equal(h.apps.length, 1);
  assert.deepEqual(readEvidence(out).checks.map((c) => c.id), ['route-1']);
});

test('runner: a map-only change runs the routes and the matched entries', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  const { out } = await run(r, h);
  const e = readEvidence(out);
  assert.equal(e.status, 'passed');
  assert.deepEqual(e.checks.map((c) => c.id), ['route-1', 'api-ok']);
  assert.equal(h.apps.length, 1);
  assert.equal(h.worktreeAdds.length, 1);
  assert.equal(h.scripts.length, 1);
  assert.match(h.scripts[0].cwd, /base$/);
  assert.match(h.scripts[0].command, /\/base\/\.pr-review\/checks\/a\.mjs"$/);
  assert.equal(h.scripts[0].env.PR_REVIEW_COMPARE_URL, undefined);
});

test('runner: a planted broken flow: fails twice, passes on the base, fail', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: ({ onBase }) => [result('flow', onBase ? 'pass' : 'fail', 'it broke')] });
  const { out } = await run(r, h);
  const e = readEvidence(out);
  assert.deepEqual([byId(e)['api-flow'].status, byId(e)['api-flow'].detail], ['fail', `${NEW_IN_PR}it broke`]);
  assert.equal(e.status, 'failed');
  assert.equal(h.scripts.length, 3);
  assert.equal(h.apps.length, 2);
});

test('runner: a fault already on the base: warn', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: () => [result('flow', 'fail', 'it broke')] });
  const e = readEvidence((await run(r, h)).out);
  assert.equal(byId(e)['api-flow'].status, 'warn');
  assert.match(byId(e)['api-flow'].detail, /^already on the base: it fails the same way on the base branch\. it broke/);
  assert.equal(e.status, 'passed');
});

test('runner: an unstable check: warn', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: ({ n }) => [result('flow', n === 1 ? 'fail' : 'pass', 'flaky')] });
  const e = readEvidence((await run(r, h)).out);
  assert.match(byId(e)['api-flow'].detail, /^unstable: it failed, then passed when repeated\. flaky/);
  assert.equal(byId(e)['api-flow'].status, 'warn');
  assert.equal(h.apps.length, 1);
  assert.equal(h.scripts.length, 2);
});

test('runner: a clean change: passes and builds no base app', async () => {
  const r = mapRepo({ checks: [{ ...entryA, id: 'plain' }] });
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  const e = readEvidence((await run(r, h)).out);
  assert.equal(e.status, 'passed');
  assert.deepEqual(e.checks.map((c) => [c.id, c.status]), [['route-1', 'pass'], ['plain-ok', 'pass']]);
  assert.equal(h.apps.length, 1);
  assert.equal(h.scripts.length, 1);
});

test('runner: a base that cannot be built: fail, not compared', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: () => [result('flow', 'fail', 'it broke')], setupExit: (cwd) => (/base$/.test(cwd) ? 1 : 0) });
  const e = readEvidence((await run(r, h)).out);
  assert.equal(byId(e)['api-flow'].status, 'fail');
  assert.match(byId(e)['api-flow'].detail, /; not compared with the base: the base could not be built$/);
});

test('runner: a smoke route that fails is repeated, then compared with the base', async () => {
  const r = repo();
  const visits = [];
  const h = mapHarness({ status: ({ onBase, url }) => { visits.push(onBase ? 'base' : 'head'); return onBase ? 200 : 500; } });
  const e = readEvidence((await run(r, h)).out);
  assert.equal(byId(e)['route-1'].status, 'fail');
  assert.deepEqual(visits, ['head', 'head', 'base']);
  assert.equal(h.apps.length, 2);
  const h2 = mapHarness({ status: () => 500 });
  const e2 = readEvidence((await run(r, h2)).out);
  assert.equal(byId(e2)['route-1'].status, 'warn');
  assert.match(byId(e2)['route-1'].detail, /^already on the base/);
});

test("runner: a pull request that edits its own check script runs the base's script", async () => {
  const r = mapRepo({ headFiles: { 'lib/x.mjs': 'x\n', [SCRIPT]: 'edited by the pull request\n' } });
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  await run(r, h);
  assert.equal(h.scripts.length, 1);
  assert.match(h.scripts[0].cwd, /base$/);
  assert.notEqual(h.scripts[0].cwd, r.dir);
  assert.equal(h.scripts[0].source, 'base script\n');
});

test('runner: a script that is a symlink out of the base tree is not run', async () => {
  const outside = join(tmpDir('evidence-outside-'), 'evil.mjs');
  writeFileSync(outside, 'evil\n');
  const r = mapRepo({ baseFiles: { 'README.md': 'x\n' }, baseLinks: { [SCRIPT]: outside } });
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  const e = readEvidence((await run(r, h)).out);
  assert.equal(h.scripts.length, 0);
  assert.deepEqual([byId(e)['api-exit'].status, byId(e)['api-exit'].detail], ['not-run', 'the script is not on the base branch']);
});

test('runner: the base worktree is removed at the end, and a base that cannot be built is tried once for two entries', async () => {
  const two = [entryA, { ...entryA, id: 'api2' }];
  const r = mapRepo({ checks: two });
  const h = mapHarness({ script: () => [result('flow', 'fail', 'it broke')], setupExit: (cwd) => (/base$/.test(cwd) ? 1 : 0) });
  await run(r, h);
  assert.equal(h.worktreeAdds.length, 1);
  assert.equal(h.spawned.filter((s) => s.command === 'npm ci' && /base$/.test(s.opts.cwd)).length, 1);
  assert.equal(git(r.dir, 'worktree', 'list').split('\n').length, 1);
});

test('runner: a script missing on the base is not run, with the reason', async () => {
  const r = mapRepo({ baseFiles: { 'README.md': 'x\n' }, headFiles: { 'lib/x.mjs': 'x\n', [SCRIPT]: 'new\n' } });
  const h = mapHarness();
  const e = readEvidence((await run(r, h)).out);
  assert.equal(h.scripts.length, 0);
  assert.deepEqual([byId(e)['api-exit'].status, byId(e)['api-exit'].detail], ['not-run', 'the script is not on the base branch']);
});

test('runner: a changed API shape: the compare script gets PR_REVIEW_COMPARE_URL and fails', async () => {
  const r = mapRepo({ checks: [{ ...entryA, compare: true }] });
  const h = mapHarness({ script: ({ env, onBase }) => [result('shape', onBase ? 'pass' : (env.PR_REVIEW_COMPARE_URL ? 'fail' : 'pass'), 'removed key')] });
  const e = readEvidence((await run(r, h)).out);
  assert.equal(h.scripts[0].env.PR_REVIEW_COMPARE_URL, `http://127.0.0.1:${h.apps[1].port}/`);
  assert.notEqual(h.scripts[0].env.PR_REVIEW_COMPARE_URL, h.scripts[0].env.PR_REVIEW_BASE_URL);
  assert.equal(byId(e)['api-shape'].status, 'fail');
  assert.equal(h.apps.length, 2);
  const last = h.scripts.at(-1);
  assert.equal(last.env.PR_REVIEW_BASE_URL, last.env.PR_REVIEW_COMPARE_URL);

  const r2 = mapRepo({ checks: [{ ...entryA, compare: true }] });
  const h2 = mapHarness({ setupExit: (cwd) => (/base$/.test(cwd) ? 1 : 0) });
  const e2 = readEvidence((await run(r2, h2)).out);
  assert.deepEqual([byId(e2)['api-exit'].status, byId(e2)['api-exit'].detail], ['not-run', 'it needs the running base, which could not be built']);
});

test('runner: one base for compareBase and repeats', async () => {
  const config = { ...CONFIG, checks: [entryA], performance: { enabled: true, reps: 1, compareBase: true } };
  const r = mapRepo({ config });
  const h = mapHarness({ script: () => [result('flow', 'fail')] });
  await run(r, h);
  assert.equal(h.worktreeAdds.length, 1);
  assert.equal(h.apps.length, 2);
});

test('runner: a page entry runs the route and the quality checks and saves its screenshots once', async () => {
  const page = { id: 'page-home', name: 'Home page', when: ['lib/**'], page: { path: '/#home' } };
  const r = mapRepo({ config: { ...CONFIG, checks: [page], timeouts: { ...CONFIG.timeouts, checksMs: 60000 } } });
  const h = mapHarness({ status: ({ onBase }) => (onBase ? 200 : 500) });
  const { out } = await run(r, h);
  const e = readEvidence(out);
  assert.equal(byId(e)['page-home-route'].status, 'fail');
  assert.ok(byId(e)['page-home-nf-focus']);
  assert.equal(new Set(e.screenshots).size, e.screenshots.length);
  assert.ok(e.screenshots.includes('page-home-nf-overflow-1280-light.png'));
  assert.equal(parseEvidenceText(JSON.stringify(e), { head: r.head }).ok, true);
});

test('runner: a page entry cut by its cap leaves no screenshot behind', async () => {
  const page = { id: 'page-home', name: 'Home page', when: ['lib/**'], page: { path: '/#home' } };
  const r = mapRepo({ config: { ...CONFIG, checks: [page], timeouts: { ...CONFIG.timeouts, checksMs: 60000 } } });
  const h = mapHarness();
  const { out } = await run(r, h, { entryMs: 1 });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const e = readEvidence(out);
  assert.equal(byId(e)['page-home-route'].status, 'not-run');
  assert.deepEqual(e.screenshots.filter((f) => f.startsWith('page-home')), []);
  assert.deepEqual(readdirSync(out).filter((f) => f.startsWith('page-home')), []);
});

test('runner: per-entry cap and run limit give not-run', async () => {
  const many = Array.from({ length: 13 }, (_, i) => ({ ...entryA, id: `e${i}` }));
  const r = mapRepo({ checks: many });
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  const e = readEvidence((await run(r, h)).out);
  assert.equal(h.scripts.length, 12);
  assert.deepEqual([byId(e)['e12-exit'].status, byId(e)['e12-exit'].detail], ['not-run', 'over the limit of 12 map checks per pull request']);

  const r2 = mapRepo({ checks: [entryA] });
  const h2 = mapHarness({ hang: () => true });
  const e2 = readEvidence((await run(r2, h2, { entryMs: 200 })).out);
  assert.equal(byId(e2)['api-exit'].status, 'not-run');
  assert.match(byId(e2)['api-exit'].detail, /^it ran out of its \d+ s$/);
  assert.notEqual(e2.reason, 'timeout');
});

test('runner: a timeout during the repeat keeps the first fail', async () => {
  const config = { ...CONFIG, checks: [entryA], timeouts: { ...CONFIG.timeouts, checksMs: 1500 } };
  const r = mapRepo({ config });
  const h = mapHarness({ script: () => [result('flow', 'fail', 'it broke')], hang: ({ n }) => n === 2 });
  const e = readEvidence((await run(r, h)).out);
  assert.equal(byId(e)['api-flow'].status, 'fail');
  assert.match(byId(e)['api-flow'].detail, /not compared with the base: the checks ran out of time$/);
  assert.equal(e.reason, 'timeout');
});

test('runner: the base copy exists before the setup command runs', async () => {
  const r = mapRepo();
  let existed = null;
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  const inner = h.deps.spawn;
  h.deps.spawn = (cmd, args, opts) => {
    if (args[1] === 'npm ci') existed = existsSync(join(opts.env.TMPDIR, 'base'));
    return inner(cmd, args, opts);
  };
  await run(r, h);
  assert.equal(existed, true);
});

test('runner: the base copy is made with hooks off', { skip: process.platform === 'win32' }, async () => {
  const r = mapRepo();
  const marker = join(r.dir, '..', `hook-ran-${Date.now()}`);
  mkdirSync(join(r.dir, '.git', 'hooks'), { recursive: true });
  writeFileSync(join(r.dir, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  await run(r, h);
  assert.equal(existsSync(marker), false);
  assert.ok(h.worktreeAdds[0].join(' ').includes('core.hooksPath=/dev/null'));
});

async function tamperedRun(change) {
  const r = mapRepo();
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  const inner = h.deps.spawn;
  h.deps.spawn = (cmd, args, opts) => {
    if (args[1] === 'npm ci') change(join(opts.env.TMPDIR, 'base'));
    return inner(cmd, args, opts);
  };
  const { out } = await run(r, h);
  return { h, e: readEvidence(out) };
}

test('runner: a setup that changes the base script makes the check not-run with the fixed wording, and the script never runs', async () => {
  const { h, e } = await tamperedRun((base) => writeFileSync(join(base, SCRIPT), 'changed\n'));
  assert.equal(h.scripts.length, 0);
  assert.deepEqual([byId(e)['api-exit'].status, byId(e)['api-exit'].detail], ['not-run', BASE_CHANGED]);
  assert.ok(!byId(e)['api-exit'].detail.includes(ON_BASE));
});

test("runner: a setup that adds a file to the base script's folder makes no difference: untracked files never count", async () => {
  const { h, e } = await tamperedRun((base) => writeFileSync(join(base, '.pr-review', 'checks', 'extra.mjs'), 'x\n'));
  assert.equal(h.scripts.length, 1);
  assert.equal(byId(e)['api-exit'], undefined);
});

test('runner: a setup that changes a tracked file outside the script folder makes the check not-run and spawns no script', async () => {
  const r = mapRepo({ baseFiles: { [SCRIPT]: 'base script\n', 'README.md': 'readme\n' } });
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  const inner = h.deps.spawn;
  h.deps.spawn = (cmd, args, opts) => {
    if (args[1] === 'npm ci') writeFileSync(join(opts.env.TMPDIR, 'base', 'README.md'), 'changed\n');
    return inner(cmd, args, opts);
  };
  const e = readEvidence((await run(r, h)).out);
  assert.equal(h.scripts.length, 0);
  assert.deepEqual([byId(e)['api-exit'].status, byId(e)['api-exit'].detail], ['not-run', BASE_CHANGED]);
});

test('runner: a setup that writes into node_modules of the base changes nothing', async () => {
  const { h, e } = await tamperedRun((base) => {
    mkdirSync(join(base, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(base, 'node_modules', 'x', 'index.js'), 'x\n');
  });
  assert.equal(h.scripts.length, 1);
  assert.equal(byId(e)['api-ok'].status, 'pass');
});

test('runner: a script at the repository root runs although the head setup writes untracked files', async () => {
  const entry = { id: 'api', name: 'API', when: ['lib/**'], script: 'check.mjs' };
  const r = mapRepo({ checks: [entry], baseFiles: { 'check.mjs': 'base script\n' } });
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  const inner = h.deps.spawn;
  h.deps.spawn = (cmd, args, opts) => {
    if (args[1] === 'npm ci' && !/base$/.test(opts.cwd)) writeFileSync(join(opts.cwd, 'untracked.txt'), 'x\n');
    return inner(cmd, args, opts);
  };
  const e = readEvidence((await run(r, h)).out);
  assert.equal(h.scripts.length, 1);
  assert.equal(byId(e)['api-ok'].status, 'pass');
});

function changingScript(when) {
  return ({ cwd, n }) => {
    if (when(n)) writeFileSync(join(cwd, 'README.md'), `changed ${n}\n`);
    return [result('flow', 'fail', 'it broke')];
  };
}
const readmeRepo = () => mapRepo({ baseFiles: { [SCRIPT]: 'base script\n', 'README.md': 'readme\n' } });

test('runner: a script that changes the base during its first run gets no repeat and is not-run', async () => {
  const h = mapHarness({ script: changingScript((n) => n === 1) });
  const e = readEvidence((await run(readmeRepo(), h)).out);
  assert.equal(h.scripts.length, 1);
  assert.deepEqual([byId(e)['api-exit'].status, byId(e)['api-exit'].detail], ['not-run', BASE_CHANGED]);
});

test('runner: a change during the repeat skips the base setup and app and is not-run, never on the base', async () => {
  const h = mapHarness({ script: changingScript((n) => n === 2) });
  const e = readEvidence((await run(readmeRepo(), h)).out);
  assert.equal(h.apps.length, 1);
  assert.deepEqual([byId(e)['api-exit'].status, byId(e)['api-exit'].detail], ['not-run', BASE_CHANGED]);
});

test('runner: a change during the base run is not-run, never on the base', async () => {
  const h = mapHarness({ script: changingScript((n) => n === 3) });
  const e = readEvidence((await run(readmeRepo(), h)).out);
  assert.deepEqual([byId(e)['api-exit'].status, byId(e)['api-exit'].detail], ['not-run', BASE_CHANGED]);
  assert.ok(!byId(e)['api-exit'].detail.includes(ON_BASE));
});

test('runner: a base setup that rewrites a tracked file makes a failing route not-run and never starts the base app', async () => {
  const r = mapRepo({ baseFiles: { [SCRIPT]: 'base script\n', 'README.md': 'readme\n' } });
  const h = mapHarness({ status: () => 500 });
  const inner = h.deps.spawn;
  h.deps.spawn = (cmd, args, opts) => {
    if (args[1] === 'npm ci' && /base$/.test(opts.cwd)) writeFileSync(join(opts.cwd, 'README.md'), 'changed\n');
    return inner(cmd, args, opts);
  };
  const e = readEvidence((await run(r, h)).out);
  assert.deepEqual([byId(e)['route-1'].status, byId(e)['route-1'].detail], ['not-run', BASE_CHANGED]);
  assert.equal(h.apps.length, 1);
});

test('settle: a cut list keeps not-run checks before passed ones, and a cut not-run check makes the note not-run', () => {
  const kept = settleChecks([...Array.from({ length: 100 }, (_, i) => passCheck(i)), ...Array.from({ length: 30 }, (_, i) => ({ ...passCheck(200 + i), status: 'not-run' }))]);
  assert.equal(kept.checks.filter((c) => c.status === 'not-run').length, 30);
  assert.equal(kept.checks.at(-1).status, 'warn');
  const cut = settleChecks([...Array.from({ length: 100 }, (_, i) => passCheck(i)), ...Array.from({ length: 105 }, (_, i) => ({ ...passCheck(200 + i), status: 'not-run' }))]);
  const note = cut.checks.at(-1);
  assert.equal(note.status, 'not-run');
  assert.ok(note.detail.endsWith('did not run'), note.detail);
  assert.equal(cut.checks.length, 100);
});

test('runner: a tracked base file changed during the base run of a route check is not-run, never on the base', async () => {
  const r = mapRepo({ baseFiles: { [SCRIPT]: 'base script\n', 'README.md': 'readme\n' } });
  const h = mapHarness({ status: ({ onBase }) => {
    if (onBase) writeFileSync(join(h.apps[1].cwd, 'README.md'), 'changed\n');
    return onBase ? 200 : 500;
  } });
  const e = readEvidence((await run(r, h)).out);
  assert.deepEqual([byId(e)['route-1'].status, byId(e)['route-1'].detail], ['not-run', BASE_CHANGED]);
  assert.ok(!byId(e)['route-1'].detail.includes('base branch'));
});

test('runner: only not-run checks give error, never passed', () => {
  const nr = { id: 'x', kind: 'functional', name: 'X', status: 'not-run' };
  assert.equal(settleChecks([nr]).status, 'error');
  assert.equal(settleChecks([nr, { ...nr, id: 'y', status: 'pass' }]).status, 'passed');
});

test('runner: a map script keeps its warn and not-run checks as written, with no invalid check', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: () => [result('ok', 'pass'), result('keys', 'warn'), result('skipped', 'not-run')] });
  const { out } = await run(r, h);
  const e = readEvidence(out);
  assert.deepEqual([byId(e)['api-keys'].status, byId(e)['api-skipped'].status], ['warn', 'not-run']);
  assert.equal(byId(e)['api-invalid'], undefined);
});

test('runner: functional.command keeps its warn and not-run checks as written', async () => {
  const config = { ...CONFIG, functional: { command: 'node checks.js' } };
  const list = [{ id: 'ok', kind: 'functional', name: 'Ok', status: 'pass' }, { id: 'w', kind: 'functional', name: 'W', status: 'warn' }, { id: 'n', kind: 'functional', name: 'N', status: 'not-run' }];
  const h = harness({
    exits: { 'npm ci': 0, 'node checks.js': 0 },
    onSpawn: ({ command, opts }) => { if (command === 'node checks.js') writeFileSync(opts.env.PR_REVIEW_CHECKS_OUT, JSON.stringify(list)); },
  });
  const { out } = await run(repo({ config }), h);
  const e = readEvidence(out);
  assert.deepEqual([byId(e)['cmd-w'].status, byId(e)['cmd-n'].status, byId(e)['cmd-invalid']], ['warn', 'not-run', undefined]);
});

test('runner: a passing compare script that rewrites the base while it runs is not-run, not passed', async () => {
  const r = mapRepo({ checks: [{ ...entryA, compare: true }], baseFiles: { [SCRIPT]: 'base script\n', 'README.md': 'readme\n' } });
  const h = mapHarness({ script: ({ cwd }) => { writeFileSync(join(cwd, 'README.md'), 'late\n'); return [result('ok', 'pass')]; } });
  const e = readEvidence((await run(r, h)).out);
  assert.deepEqual([byId(e)['api-exit'].status, byId(e)['api-exit'].detail], ['not-run', BASE_CHANGED]);
});

test('runner: a compare entry whose base app start rewrites the script fails with the fixed wording and spawns no script', async () => {
  const r = mapRepo({ checks: [{ ...entryA, compare: true }] });
  const h = mapHarness({ script: () => [result('ok', 'pass')] });
  const inner = h.deps.spawn;
  h.deps.spawn = (cmd, args, opts) => {
    if (args[1] === 'npm ci' && /base$/.test(opts.cwd)) writeFileSync(join(opts.cwd, SCRIPT), 'changed\n');
    return inner(cmd, args, opts);
  };
  const { out } = await run(r, h);
  assert.equal(h.scripts.length, 0);
  assert.deepEqual([byId(readEvidence(out))['api-exit'].status, byId(readEvidence(out))['api-exit'].detail], ['not-run', BASE_CHANGED]);
});

test('runner: a script that exits 0 and writes nothing leaves the run with a passing route, so the result stays passed with the not-run check listed', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: () => null });
  const { out } = await run(r, h);
  const e = readEvidence(out);
  assert.equal(e.status, 'passed');
  assert.equal(byId(e)['api-exit'].status, 'not-run');
  assert.equal(byId(e)['route-1'].status, 'pass');
  assert.equal(parseEvidenceText(JSON.stringify(e), { head: r.head }).ok, true);
});

test('runner: a map script that exits 0 with no result file is one not-run check with the reason', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: () => null });
  const { out } = await run(r, h);
  const e = readEvidence(out);
  assert.deepEqual([byId(e)['api-exit'].status, byId(e)['api-exit'].detail], ['not-run', 'the script exited 0 and wrote no checks']);
});

test('runner: functional.command exiting 0 with no file still adds no check', async () => {
  const r = repo({ config: { ...CONFIG, functional: { command: 'node checks.js' } } });
  const h = harness({ exits: { 'npm ci': 0, 'node checks.js': 0 } });
  const { out } = await run(r, h);
  assert.deepEqual(readEvidence(out).checks.map((c) => c.id), ['route-1']);
});

test('runner: a map script that exits 0 with an empty list is one not-run check with the reason', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: () => [] });
  const { out } = await run(r, h);
  assert.deepEqual([byId(readEvidence(out))['api-exit'].status, byId(readEvidence(out))['api-exit'].detail], ['not-run', 'the script wrote an empty list of checks']);
});

test('runner: each script run writes into its own new folder with a random name', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: () => [result('flow', 'fail', 'it broke')] });
  await run(r, h);
  const parents = h.scripts.map((s) => join(s.env.PR_REVIEW_CHECKS_OUT, '..'));
  assert.equal(parents.length, 3);
  assert.equal(new Set(parents).size, 3);
  for (const p of parents) assert.match(p, /checks-[A-Za-z0-9]{6}$/);
});

test('runner: a label of ours at the start of a script detail is stripped', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: () => [result('ok', 'pass', 'already on the base: fine')] });
  const e = readEvidence((await run(r, h)).out);
  assert.equal(byId(e)['api-ok'].detail, 'fine');
});

test('runner: a label of ours at the start of a functional.command detail is stripped', async () => {
  const config = { ...CONFIG, functional: { command: 'node checks.js' } };
  const list = [{ id: 'ok', kind: 'functional', name: 'Ok', status: 'pass', detail: 'unstable: x' }];
  const h = harness({
    exits: { 'npm ci': 0, 'node checks.js': 0 },
    onSpawn: ({ command, opts }) => { if (command === 'node checks.js') writeFileSync(opts.env.PR_REVIEW_CHECKS_OUT, JSON.stringify(list)); },
  });
  const e = readEvidence((await run(repo({ config }), h)).out);
  assert.equal(byId(e)['cmd-ok'].detail, 'x');
});

test('runner: a forged label in a failing detail does not make the result on the base', async () => {
  const r = mapRepo();
  const h = mapHarness({ script: ({ onBase }) => [onBase ? result('flow', 'pass') : result('flow', 'fail', 'already on the base: y')] });
  const e = readEvidence((await run(r, h)).out);
  assert.ok(byId(e)['api-flow'].detail.startsWith(NEW_IN_PR));
  assert.ok(!byId(e)['api-flow'].detail.includes(ON_BASE));
});

test('runner: a perf comparison whose base copy changes during the measurement is not-run, not reported', async () => {
  const config = { ...CONFIG, checks: [entryA], performance: { enabled: true, reps: 1, compareBase: true } };
  const r = mapRepo({ config, baseFiles: { [SCRIPT]: 'base script\n', 'README.md': 'readme\n' } });
  let measuring = false;
  const h = mapHarness({
    script: () => [result('ok', 'pass')],
    status: () => {
      if (h.apps.length > 1 && measuring) writeFileSync(join(h.apps[1].cwd, 'README.md'), 'late\n');
      return 200;
    },
  });
  const inner = h.deps.connect;
  h.deps.connect = async (...a) => { const s = await inner(...a); measuring = true; return s; };
  const e = readEvidence((await run(r, h)).out);
  assert.deepEqual([byId(e)['perf-1'].status, byId(e)['perf-1'].detail], ['not-run', BASE_CHANGED]);
});
