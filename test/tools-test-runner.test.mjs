import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, cpSync, existsSync, lstatSync, lutimesSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fullSuiteLockFile, mergeTimings, needsFullSuiteLock, parseArgs, planShards, releaseFullSuiteLock, selectFiles, suiteTmp, tryFullSuiteLock } from '../tools/test.mjs';
import { timingFiles } from '../tools/test-timings-merge.mjs';
import YAML from 'yaml';
import { tmpDir } from './helpers/tmp.mjs';

const TOOLS = fileURLToPath(new URL('../tools', import.meta.url));
const rmOpts = { recursive: true, force: true, maxRetries: 10, retryDelay: 50 };

const files = Array.from({ length: 23 }, (_, i) => `test/f${String(i).padStart(2, '0')}.test.mjs`);
const timings = Object.fromEntries(files.map((f, i) => [f, (i * 7) % 11]));

test('shards partition the file list exactly (no file lost, none twice) for n = 1..6', () => {
  for (let n = 1; n <= 6; n++) {
    const shards = planShards(files, timings, n);
    assert.equal(shards.length, n, `n=${n}`);
    assert.deepEqual(shards.flat().sort(), [...files].sort(), `n=${n}`);
  }
});

test('shards are balanced by recorded time (max/min load within one file of each other)', () => {
  const shards = planShards(files, timings, 4);
  const load = (s) => s.reduce((a, f) => a + timings[f] + 0.5, 0);
  const loads = shards.map(load);
  assert.ok(Math.max(...loads) - Math.min(...loads) <= 10.5, loads.join(','));
});

test('unknown files get the mean weight and are still placed', () => {
  const extra = [...files, 'test/new-file.test.mjs'];
  assert.ok(planShards(extra, timings, 3).flat().includes('test/new-file.test.mjs'));
  const skewed = { 'test/a.test.mjs': 10, 'test/b.test.mjs': 6, 'test/c.test.mjs': 0, 'test/d.test.mjs': 0, 'test/e.test.mjs': 0 };
  assert.deepEqual(planShards([...Object.keys(skewed), 'test/new.test.mjs'], skewed, 2),
    [['test/a.test.mjs', 'test/d.test.mjs'], ['test/b.test.mjs', 'test/new.test.mjs', 'test/c.test.mjs', 'test/e.test.mjs']]);
});

test('files of equal time are planned by code unit, so a shard in any locale makes the same plan', () => {
  assert.deepEqual(planShards(['test/b.test.mjs', 'test/a.test.mjs', 'test/B.test.mjs'], {}, 1), [['test/B.test.mjs', 'test/a.test.mjs', 'test/b.test.mjs']]);
});

test('tier selection: slow globs and keepFast override', () => {
  const tiers = { slow: ['test/orchestrator-*.test.mjs', 'test/git-sync.test.mjs'], keepFast: ['test/orchestrator-guardrails.test.mjs'] };
  const all = ['test/a.test.mjs', 'test/git-sync.test.mjs', 'test/orchestrator-x.test.mjs', 'test/orchestrator-guardrails.test.mjs'];
  assert.deepEqual(selectFiles({ all, tier: 'slow', tiers }).sort(), ['test/git-sync.test.mjs', 'test/orchestrator-x.test.mjs']);
  assert.deepEqual(selectFiles({ all, tier: 'fast', tiers }).sort(), ['test/a.test.mjs', 'test/orchestrator-guardrails.test.mjs']);
  assert.deepEqual(selectFiles({ all, tier: 'all', tiers }).sort(), [...all].sort());
  const quarantined = new Set(['test/a.test.mjs', 'test/orchestrator-x.test.mjs']);
  assert.deepEqual(selectFiles({ all, tier: 'slow', tiers, quarantined }).sort(), ['test/git-sync.test.mjs']);
  assert.deepEqual(selectFiles({ all, tier: 'fast', tiers, quarantined }).sort(), ['test/orchestrator-guardrails.test.mjs']);
  assert.deepEqual(selectFiles({ all, tier: 'all', tiers, quarantined }).sort(),
    ['test/git-sync.test.mjs', 'test/orchestrator-guardrails.test.mjs']);
});

test('filesToRun: a temp root\'s quarantined file leaves fast, slow and all, an explicit list keeps it, and a malformed list throws', async () => {
  const { filesToRun } = await import('../tools/test.mjs');
  assert.equal(typeof filesToRun, 'function', 'tools/test.mjs exports filesToRun(root, o)');
  const root = tmpDir('worca-cc-runner-quarantine-');
  try {
    mkdirSync(join(root, 'test'));
    writeFileSync(join(root, 'test', 'tiers.json'), JSON.stringify({ slow: ['test/s.test.mjs'], keepFast: [] }));
    writeFileSync(join(root, 'test', 'quarantine.json'), JSON.stringify({ entries: [{ path: 'test/q.test.mjs', reason: 'flaky', exitCondition: 'green 20x' }] }));
    for (const n of ['f', 's', 'q']) writeFileSync(join(root, 'test', `${n}.test.mjs`), '');
    const got = {};
    for (const tier of ['fast', 'slow', 'all']) {
      const r = filesToRun(root, { files: [], tier });
      assert.ok(!r.files.includes('test/q.test.mjs'), `${tier}: ${r.files}`);
      assert.equal(r.left, 1, `${tier}: left`);
      got[tier] = r.files;
    }
    assert.deepEqual(got.fast, ['test/f.test.mjs']);
    assert.deepEqual(got.slow, ['test/s.test.mjs']);
    assert.deepEqual(got.all, ['test/f.test.mjs', 'test/s.test.mjs']);
    assert.deepEqual([...got.fast, ...got.slow, 'test/q.test.mjs'].sort(), ['test/f.test.mjs', 'test/q.test.mjs', 'test/s.test.mjs']);
    assert.deepEqual(filesToRun(root, { files: ['test/q.test.mjs'], tier: 'all' }), { files: ['test/q.test.mjs'], left: 0 });
    writeFileSync(join(root, 'test', 'quarantine.json'), '{ not json');
    assert.throws(() => filesToRun(root, { files: [], tier: 'fast' }), /not valid JSON/);
  } finally { rmSync(root, rmOpts); }
  const src = readFileSync(join(TOOLS, 'test.mjs'), 'utf8');
  const body = src.slice(src.indexOf('async function main()'));
  assert.ok(body.includes('filesToRun(ROOT, o)'), 'main() calls filesToRun(ROOT, o)');
  assert.ok(!body.includes('selectFiles('), 'main() makes no selectFiles( call');
});

test('test/quarantine.json: every entry names an existing test file, spec or proof and carries reason and exitCondition', async () => {
  const { readQuarantine, quarantineProblems } = await import('../tools/quarantine.mjs');
  const ROOT = fileURLToPath(new URL('..', import.meta.url));
  const exists = (p) => existsSync(join(ROOT, p));
  const tiers = JSON.parse(readFileSync(new URL('./tiers.json', import.meta.url), 'utf8'));
  const entries = readQuarantine(ROOT);
  assert.deepEqual(quarantineProblems(entries, { exists, tiers }), []);
  const withEntry = (e) => quarantineProblems([...structuredClone(entries).filter((x) => x.path !== e.path), e], { exists, tiers });
  assert.deepEqual(withEntry({ path: 'test/ui-ask-side-shell.test.mjs', exitCondition: 'x' }), ['test/ui-ask-side-shell.test.mjs: no reason']);
  assert.deepEqual(withEntry({ path: 'test/ui-ask-side-shell.test.mjs', reason: 'x' }), ['test/ui-ask-side-shell.test.mjs: no exitCondition']);
  assert.deepEqual(withEntry({ path: 'test/no-such-file.test.mjs', reason: 'x', exitCondition: 'x' }), ['test/no-such-file.test.mjs: no such file']);
});

test('main() runs when tools/test.mjs is reached through a symlink (else npm test exits 0 having run nothing)', () => {
  const dir = tmpDir('worca-cc-runner-link-');
  try {
    const link = join(dir, 'tools');
    symlinkSync(TOOLS, link, 'junction');
    const refusedBeforeItWipesTheTestHome = ['--shard', '0/1'];
    const r = spawnSync(process.execPath, [join(link, 'test.mjs'), ...refusedBeforeItWipesTheTestHome], { encoding: 'utf8' });
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /bad shard "0\/1"/);
  } finally { rmSync(dir, rmOpts); }
});

test('parseArgs: a flag that needs a value refuses a missing one (a bare --shard once ran the whole suite); the shard env never splits a file list', () => {
  for (const flag of ['--shard', '--tier', '--concurrency', '--timings-out', '--failures-out']) {
    assert.throws(() => parseArgs([flag], {}), new RegExp(`${flag} needs a value`));
    assert.throws(() => parseArgs([flag, '--write-timings'], {}), new RegExp(`${flag} needs a value`));
  }
  assert.throws(() => parseArgs(['--concurrency', '0'], {}), /positive integer/);
  assert.equal(parseArgs([], { WORCA_TEST_SHARD: '2/4' }).shard, '2/4');
  assert.equal(parseArgs(['test/a.test.mjs'], { WORCA_TEST_SHARD: '2/4' }).shard, null);
  assert.equal(parseArgs(['--shard', '1/3', 'test/a.test.mjs'], {}).shard, '1/3');
});

test('parseArgs takes the worker cap from WORCA_TEST_CONCURRENCY', () => {
  assert.equal(parseArgs([], { WORCA_TEST_CONCURRENCY: '6' }).concurrency, 6);
});

test('--concurrency beats WORCA_TEST_CONCURRENCY; a bad value is ignored', () => {
  assert.equal(parseArgs([], { WORCA_TEST_CONCURRENCY: '4' }).concurrency, 4);
  assert.equal(parseArgs(['--concurrency', '2'], { WORCA_TEST_CONCURRENCY: '6' }).concurrency, 2);
  for (const v of ['', '0', 'x', '2.5']) assert.equal(parseArgs([], { WORCA_TEST_CONCURRENCY: v }).concurrency, null, `"${v}"`);
});

test('a test file never inherits WORCA_TEST_CONCURRENCY (the worker cap travels in files.json)', () => {
  const dir = tmpDir('worca-cc-runner-cap-');
  try {
    const file = join(dir, 'scope.test.mjs');
    writeFileSync(file, "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('no cap', () => { assert.equal(process.env.WORCA_TEST_CONCURRENCY, undefined); });\n");
    const r = spawnSync(process.execPath, [join(TOOLS, 'test.mjs'), file],
      { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined, WORCA_TEST_CONCURRENCY: '6' } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /pass 1\b/);
  } finally { rmSync(dir, rmOpts); }
});

test('a test file never sees the settings, git config, hosts or tokens of the person who runs the suite', () => {
  const dir = tmpDir('worca-cc-runner-env-');
  try {
    const personal = ['WORCA_SETTINGS_FILE', 'WORCA_HOST_PID', 'WORCA_FLAGS', 'WORCA_KIT',
      'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'XDG_CONFIG_HOME',
      ...['TOKEN', 'READ_TOKEN', 'WRITE_TOKEN', 'GIT_TOKEN', 'BOARDS_TOKEN'].map((k) => `WORCA_ADO_${k}`), 'AZURE_DEVOPS_EXT_PAT',
      ...['TOKEN', 'READ_TOKEN', 'WRITE_TOKEN', 'EMAIL', 'GIT_TOKEN', 'GIT_USER', 'SERVER_HOSTS', 'SERVER_TOKEN', 'SERVER_READ_TOKEN', 'SERVER_WRITE_TOKEN'].map((k) => `WORCA_BB_${k}`),
      'WORCA_GH_AS_PERSON', 'WORCA_BROKER_URL'];
    const file = join(dir, 'env.test.mjs');
    writeFileSync(file, `import { test } from 'node:test';\ntest('env', () => console.log('sees:', ${JSON.stringify(personal)}.filter((k) => k in process.env)));\n`);
    const r = spawnSync(process.execPath, [join(TOOLS, 'test.mjs'), file],
      { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined, ...Object.fromEntries(personal.map((k) => [k, '0'])) } });
    assert.match(r.stdout, /^sees: \[\]$/m, r.stdout + r.stderr);
  } finally { rmSync(dir, rmOpts); }
});

test('a file subset runs in its own WORCA_HOME (never the shared .worca-cc-test a full run may be using), ignores WORCA_TEST_SHARD and never inherits CLAUDE_CONFIG_DIR, exports WORCA_GIT=1 unless set', () => {
  const dir = tmpDir('worca-cc-runner-scope-');
  try {
    const file = join(dir, 'scope.test.mjs');
    writeFileSync(file, [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { isAbsolute, join } from 'node:path';",
      "test('scoped', () => {",
      '  const h = process.env.WORCA_HOME;',
      "  assert.ok(isAbsolute(h) && !h.endsWith('.worca-cc-test'), h);",
      "  assert.equal(process.env.WORCA_NO_REAL_CLAUDE_LOG, join(h, 'real-claude-spawns.log'));",
      "  assert.equal(process.env.CLAUDE_CONFIG_DIR, undefined, 'a test never reads the developer Claude config');",
      "  assert.equal(process.env.WORCA_GIT, '1', 'the suite runs with git forced on unless set (P0, S1)');",
      '});',
      '',
    ].join('\n'));
    const env = { ...process.env, NODE_TEST_CONTEXT: undefined, WORCA_TEST_SHARD: '2/4', CLAUDE_CONFIG_DIR: dir, WORCA_GIT: undefined };
    const r = spawnSync(process.execPath, [join(TOOLS, 'test.mjs'), file], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /pass 1\b/);
  } finally { rmSync(dir, rmOpts); }
});

test('a run is red when one of its tests reached the real claude, also when that test passed', () => {
  const dir = tmpDir('worca-cc-runner-claude-');
  try {
    const file = join(dir, 'swallowed.test.mjs');
    writeFileSync(file, [
      "import { test } from 'node:test';",
      "import { appendFileSync, mkdirSync } from 'node:fs';",
      "import { dirname } from 'node:path';",
      "test('swallows its failed spawn', () => {",
      '  const log = process.env.WORCA_NO_REAL_CLAUDE_LOG;',
      '  mkdirSync(dirname(log), { recursive: true });',
      "  appendFileSync(log, 'args=-p a title\\n');",
      '});',
      '',
    ].join('\n'));
    const r = spawnSync(process.execPath, [join(TOOLS, 'test.mjs'), file], { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.match(r.stdout, /pass 1\b/);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /args=-p a title/);
  } finally { rmSync(dir, rmOpts); }
});

test('--timings-out writes the run\'s own per-file seconds, spawn to exit (what a CI shard uploads), and leaves test/timings.json alone', () => {
  const dir = tmpDir('worca-cc-runner-timings-');
  try {
    const file = join(dir, 'timed.test.mjs');
    writeFileSync(file, "import { test } from 'node:test';\nawait new Promise((r) => setTimeout(r, 400));\ntest('a', () => {});\ntest('b', () => {});\n");
    const out = join(dir, 'nested', 'shard-1.json');
    const before = readFileSync(new URL('./timings.json', import.meta.url), 'utf8');
    const r = spawnSync(process.execPath, [join(TOOLS, 'test.mjs'), '--timings-out', out, file],
      { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const measured = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(Object.keys(measured), [Object.keys(measured)[0]]);
    assert.ok(Object.keys(measured)[0].endsWith('/timed.test.mjs'), Object.keys(measured)[0]);
    assert.ok(Object.values(measured)[0] >= 0.4, `the file's whole run, not just its tests: ${Object.values(measured)[0]}`);
    assert.equal(readFileSync(new URL('./timings.json', import.meta.url), 'utf8'), before, 'only --write-timings rewrites test/timings.json');
  } finally { rmSync(dir, rmOpts); }
});

const failuresFixture = (fn) => {
  const dir = tmpDir('worca-cc-runner-failures-');
  try {
    const w = (name, body) => { const f = join(dir, name); writeFileSync(f, "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n" + body); return f; };
    const f = {
      bad: w('bad.test.mjs', "test('passes', () => {});\ntest('fails', () => { assert.equal(1, 2); });\n"),
      good: w('good.test.mjs', "test('passes', () => {});\n"),
      todo: w('todo.test.mjs', "test('a failing todo', { todo: true }, () => { assert.equal(1, 2); });\n"),
      boom: w('boom.test.mjs', "throw new Error('boom at import');\n"),
    };
    return fn({ dir, f });
  } finally { rmSync(dir, rmOpts); }
};
const runFailures = (args) => spawnSync(process.execPath, [join(TOOLS, 'test.mjs'), ...args],
  { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });

test('--failures-out lists the failing file only', () => failuresFixture(({ dir, f }) => {
  const out = join(dir, 'nested', 'fast-24-3.json');
  const r = runFailures(['--failures-out', out, '--shard', '1/1', f.bad, f.good, f.todo]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.ok(existsSync(out), 'a red run writes its record: ' + r.stderr);
  const record = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(Object.keys(record).sort(), ['files', 'node', 'shard', 'tier', 'version']);
  assert.deepEqual({ ...record, files: undefined }, { version: 1, tier: 'all', shard: '1/1', node: process.versions.node, files: undefined });
  assert.equal(record.files.length, 1, JSON.stringify(record.files));
  assert.ok(record.files[0].endsWith('/bad.test.mjs'), record.files[0]);
  assert.equal(r.stdout.trimEnd().split('\n').at(-1), 'test run: FAILED · phase run · shard 1/1, 3 files · exit 1', 'an ordinary red run ends in its summary line');

  const out2 = join(dir, 'boom.json');
  const r2 = runFailures(['--failures-out', out2, f.boom, f.good]);
  assert.equal(r2.status, 1, r2.stdout + r2.stderr);
  const record2 = JSON.parse(readFileSync(out2, 'utf8'));
  assert.equal(record2.shard, '1/1', 'unsharded reads 1/1');
  assert.equal(record2.files.length, 1, JSON.stringify(record2.files));
  assert.ok(record2.files[0].endsWith('/boom.test.mjs'), record2.files[0]);
  assert.equal(r2.stdout.trimEnd().split('\n').at(-1), 'test run: FAILED · phase run · 2 test files (not the full suite) · exit 1');
}));

test('--failures-out: a green run writes nothing', () => failuresFixture(({ dir, f }) => {
  const out = join(dir, 'green.json');
  const r = runFailures(['--failures-out', out, '--shard', '1/1', f.good, f.todo]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(existsSync(out), false, 'a green run (a failing todo included) writes no record');
}));

test('failureRecord: the D2 shape, files sorted by code unit and deduped', async () => {
  const mod = await import('../tools/test.mjs');
  assert.equal(typeof mod.failureRecord, 'function', 'tools/test.mjs exports failureRecord');
  assert.deepEqual(mod.failureRecord({ tier: 'fast', shard: '3/4', node: '24.11.0', files: ['test/b.test.mjs', 'test/B.test.mjs', 'test/a.test.mjs', 'test/b.test.mjs'] }),
    { version: 1, tier: 'fast', shard: '3/4', node: '24.11.0', files: ['test/B.test.mjs', 'test/a.test.mjs', 'test/b.test.mjs'] });
});

const heldTimer = "import { test } from 'node:test';\ntest('arms a timer', () => { setTimeout(() => {}, 4000); });\n";
const cleanTimer = "import { test } from 'node:test';\ntest('arms an unref timer', () => { setTimeout(() => {}, 4000).unref(); });\n";
const runTools = (args, extra = {}) => spawnSync(process.execPath, [join(TOOLS, 'test.mjs'), ...args],
  { encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ...extra } });

test('parseArgs: --measure-tails is a bare flag, off by default, and combines with --timings-out', () => {
  assert.equal(parseArgs([]).measureTails, false);
  assert.equal(parseArgs(['--measure-tails']).measureTails, true);
  const o = parseArgs(['--measure-tails', '--timings-out', 'x.json']);
  assert.equal(o.measureTails, true);
  assert.equal(o.timingsOut, 'x.json');
});

test('forceExit under --timings-out: a file holding a 4 s timer frees its slot in under 1 s and the log names the Timeout handle', () => {
  const dir = tmpDir('worca-cc-runner-slot-');
  try {
    const held = join(dir, 'held.test.mjs');
    const clean = join(dir, 'clean.test.mjs');
    writeFileSync(held, heldTimer);
    writeFileSync(clean, cleanTimer);
    const out = join(dir, 't.json');
    const t0 = Date.now();
    const r = runTools(['--timings-out', out, held, clean]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(Date.now() - t0 < 20_000, `took ${Date.now() - t0} ms`);
    const measured = JSON.parse(readFileSync(out, 'utf8'));
    const key = Object.keys(measured).find((k) => k.endsWith('/held.test.mjs'));
    assert.ok(key, JSON.stringify(measured));
    assert.ok(measured[key] < 1, `the slot is freed at once: ${measured[key]} s`);
    const lines = r.stderr.split('\n').filter((l) => l.startsWith('warning: '));
    const handle = lines.filter((l) => /held\.test\.mjs held the process open after its tests: Timeout \(force-closed/.test(l));
    assert.equal(handle.length, 1, r.stderr);
    assert.ok(!lines.some((l) => /clean\.test\.mjs/.test(l)), 'an unref\'d timer holds nothing: ' + r.stderr);
    assert.ok(!lines.some((l) => /stayed up/.test(l)), r.stderr);
  } finally { rmSync(dir, rmOpts); }
});

test('measure-tails: the same 4 s fixture logs a tail warning of about 4 s; a clean file none', () => {
  const dir = tmpDir('worca-cc-runner-tail-');
  try {
    const held = join(dir, 'held.test.mjs');
    const clean = join(dir, 'clean.test.mjs');
    writeFileSync(held, heldTimer);
    writeFileSync(clean, cleanTimer);
    const r = runTools(['--measure-tails', held, clean]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const warned = r.stderr.split('\n').filter((l) => l.startsWith('warning: '));
    const tails = warned.filter((l) => /stayed up/.test(l));
    assert.equal(tails.length, 1, r.stderr);
    const m = tails[0].match(/\/held\.test\.mjs stayed up (\d+\.\d) s outside its tests/);
    assert.ok(m && +m[1] >= 3.9 && +m[1] < 8, tails[0]);
    assert.ok(!warned.some((l) => /held the process open/.test(l)), 'forceExit is off, so no handle line: ' + r.stderr);
  } finally { rmSync(dir, rmOpts); }
});

test('forceExit: a file still held open after its tests (a live server, a ref\'d timer) no longer holds the run, and its handles are named', () => {
  const dir = tmpDir('worca-cc-runner-force-');
  try {
    const held = join(dir, 'held.test.mjs');
    writeFileSync(held, "import { test } from 'node:test';\nimport { createServer } from 'node:http';\ntest('leaves a server listening', () => { createServer().listen(0); setTimeout(() => {}, 60_000); });\n");
    const t0 = Date.now();
    const r = runTools([held]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(Date.now() - t0 < 20_000, `took ${Date.now() - t0} ms: the file's process outlived its tests`);
    const line = r.stderr.split('\n').find((l) => /held the process open after its tests/.test(l));
    assert.ok(line, r.stderr);
    assert.match(line, /TCPServerWrap/);
    assert.match(line, /Timeout/);
  } finally { rmSync(dir, rmOpts); }
});

test('a slow top-level after() hook is hook time, not a tail: no tail line under forceExit; under --measure-tails the line names hooks too', () => {
  const dir = tmpDir('worca-cc-runner-hook-');
  try {
    const hook = join(dir, 'hook.test.mjs');
    writeFileSync(hook, "import { test, after } from 'node:test';\nafter(() => new Promise((r) => setTimeout(r, 2500)));\ntest('a', () => {});\n");
    const forced = runTools([hook]);
    assert.equal(forced.status, 0, forced.stdout + forced.stderr);
    assert.ok(!/stayed up/.test(forced.stderr), forced.stderr);
    const measured = runTools(['--measure-tails', hook]);
    assert.equal(measured.status, 0, measured.stdout + measured.stderr);
    assert.match(measured.stderr, /hook\.test\.mjs stayed up \d+\.\d s outside its tests \(top-level hooks, or a timer or child/);
  } finally { rmSync(dir, rmOpts); }
});

test('a file whose last results never arrived is red and named, and listed as failed, also when none of them did', () => {
  const dir = tmpDir('worca-cc-runner-cut-');
  try {
    const w = (name, body) => { const f = join(dir, name); writeFileSync(f, body); return f; };
    const cut = w('cut.test.mjs', "import { test } from 'node:test';\ntest('arrives', () => {});\ntest('ends the process', async () => { await new Promise((r) => setTimeout(r, 200)); process.reallyExit(0); });\n");
    const good = w('good.test.mjs', "import { test } from 'node:test';\ntest('passes', () => {});\n");
    const out = join(dir, 'failures.json');
    const atOnce = w('at-once.test.mjs', "import { test } from 'node:test';\ntest('ends the process', () => { process.reallyExit(0); });\n");
    w('lib.mjs', "import { test } from 'node:test';\nexport const check = () => test('from a helper', () => {});\n");
    const helped = w('helped.test.mjs', "import { check } from './lib.mjs';\ncheck();\n");
    const r = runTools(['--failures-out', out, cut, good, atOnce, helped]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.deepEqual(r.stderr.split('\n').filter((l) => /results/.test(l)).map((l) => l.replace(/^.*\//, '')).sort(),
      ['at-once', 'cut'].map((f) => `${f}.test.mjs ended before all its results arrived: tests may be missing above`));
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')).files.map((f) => f.replace(/^.*\//, '')), ['at-once.test.mjs', 'cut.test.mjs']);
  } finally { rmSync(dir, rmOpts); }
});

test('a red file under forceExit still reports red and still gets its handle line', () => {
  const dir = tmpDir('worca-cc-runner-redforce-');
  try {
    const bad = join(dir, 'bad.test.mjs');
    writeFileSync(bad, "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fails', () => { setTimeout(() => {}, 4000); assert.equal(1, 2); });\n");
    const r = runTools([bad]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /bad\.test\.mjs held the process open after its tests: Timeout/);
  } finally { rmSync(dir, rmOpts); }
});

test('ci.yml never passes --measure-tails (forceExit stays on in every tier)', () => {
  const wf = YAML.parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  const runs = Object.values(wf.jobs).flatMap((j) => (j.steps || []).map((s) => String(s.run || '')));
  assert.ok(runs.length > 0);
  assert.equal(runs.filter((r) => r.includes('--measure-tails')).length, 0);
});

test('the whole-suite timeout stops the run and every test process it started (WORCA_TEST_SUITE_TIMEOUT_MIN)', async () => {
  const dir = tmpDir('worca-cc-runner-limit-');
  try {
    const hung = join(dir, 'hung.test.mjs');
    const pidFile = join(dir, 'pid');
    writeFileSync(hung, `import { test } from 'node:test';\nimport { writeFileSync } from 'node:fs';\ntest('never ends', async () => { writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); await new Promise(() => setInterval(() => {}, 1000)); });\n`);
    const ok = join(dir, 'ok.test.mjs');
    writeFileSync(ok, "import { test } from 'node:test';\ntest('ok', () => {});\n");
    const lock = join(dir, 'l.lock');
    const t0 = Date.now();
    const child = spawn(process.execPath, [join(TOOLS, 'test.mjs'), hung, ok],
      { env: { ...process.env, NODE_TEST_CONTEXT: undefined, WORCA_TEST_SUITE_TIMEOUT_MIN: '0.05', WORCA_TEST_LOCK_FILE: lock } });
    let err = '', out = '';
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => { out += d; });
    const code = await new Promise((r) => child.on('close', r));
    const { EXIT } = await import('../tools/test.mjs');
    assert.equal(code, EXIT.runTimeout, err + out);
    assert.match(err, /ran past its \d+ min limit/);
    const summary = out.trimEnd().split('\n').at(-1);
    assert.match(summary, /^test run: RUN TIMEOUT · phase run · 2 test files \(not the full suite\) · exit 4 — /);
    assert.match(summary, /1 of 2 files did not finish: [^ ]*hung\.test\.mjs/);
    assert.ok(!summary.includes('ok.test.mjs'), `the finished sibling is not named: ${summary}`);
    assert.ok(!/refused/.test(summary), 'a file list has no relaunch guard');
    assert.equal(existsSync(join(dir, 'l.timeouts.json')), false, 'an unlocked run never writes a relaunch record');
    assert.ok(Date.now() - t0 < 20_000, `took ${Date.now() - t0} ms`);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise((r) => setTimeout(r, 200));
    assert.throws(() => process.kill(pid, 0), /ESRCH/, 'the test file\'s own process was killed too');
  } finally { rmSync(dir, rmOpts); }
});

test('Ctrl-C and a stop signal reach the test processes, and the runner ends with 128 + the signal', { skip: process.platform === 'win32' && 'no signals on Windows', timeout: 30_000 }, async () => {
  const dir = tmpDir('worca-cc-runner-signal-');
  const server = createServer((line) => line.resume());
  await once(server.listen(0, '127.0.0.1'), 'listening');
  try {
    const file = join(dir, 'runs.test.mjs');
    writeFileSync(file, `import { test } from 'node:test';\nimport { once } from 'node:events';\nimport { connect } from 'node:net';\ntest('runs until it is stopped', () => once(connect(${server.address().port}, '127.0.0.1'), 'close'));\n`);
    for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
      const runner = spawn(process.execPath, [join(TOOLS, 'test.mjs'), file], { stdio: 'ignore', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
      const ended = once(runner, 'close');
      const [line] = await once(server, 'connection');
      try {
        const testProcessGone = once(line, 'close');
        runner.kill(signal);
        assert.deepEqual(await ended, [code, null], signal);
        await testProcessGone;
      } finally { line.destroy(); }
    }
  } finally { await new Promise((r) => server.close(r)); rmSync(dir, rmOpts); }
});

test('full-suite lock: an empty or half-written lock file counts as left behind only after ten seconds', () => {
  const dir = tmpDir('worca-cc-runner-lock-');
  try {
    const me = { pid: process.pid, cwd: '/a', at: Date.now() };
    for (const text of ['', '{"pid":']) {
      const file = join(dir, `${text.length}.lock`);
      writeFileSync(file, text);
      assert.deepEqual(tryFullSuiteLock(file, me), { ok: false, holder: null });
      const old = Date.now() / 1000 - 11;
      utimesSync(file, old, old);
      assert.deepEqual(tryFullSuiteLock(file, me), { ok: true });
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).cwd, '/a');
    }
  } finally { rmSync(dir, rmOpts); }
});

test('full-suite lock: one holder at a time, a dead holder is taken over, release only frees our own lock; only unscoped local runs take it', () => {
  const dir = tmpDir('worca-cc-runner-lock-');
  try {
    const file = join(dir, 'full.lock');
    const now = Date.now();
    const me = { pid: process.pid, cwd: '/a', at: now };
    assert.deepEqual(tryFullSuiteLock(file, me), { ok: true });
    const other = tryFullSuiteLock(file, { pid: process.ppid, cwd: '/b', at: now });
    assert.equal(other.ok, false);
    assert.equal(other.holder.cwd, '/a');
    releaseFullSuiteLock(file, process.ppid);
    assert.equal(tryFullSuiteLock(file, { pid: process.ppid, cwd: '/b', at: now }).ok, false);
    releaseFullSuiteLock(file, process.pid);
    assert.equal(tryFullSuiteLock(file, { pid: process.ppid, cwd: '/b', at: now }).ok, true);
    writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 12345, cwd: '/dead', at: 0 }));
    assert.equal(tryFullSuiteLock(file, me).ok, true);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).cwd, '/a');
    writeFileSync(file, JSON.stringify({ pid: process.ppid, cwd: '/old', at: now - 3 * 3600_000 }));
    assert.equal(tryFullSuiteLock(file, me).ok, true);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).cwd, '/a');
    const stuck = join(dir, 'stuck.lock');
    mkdirSync(stuck); writeFileSync(join(stuck, 'f'), 'x'); utimesSync(stuck, 1, 1);
    assert.deepEqual(tryFullSuiteLock(stuck, me), { ok: true });
    const o = (x) => ({ files: [], shard: null, ...x });
    assert.equal(needsFullSuiteLock(o({}), {}), true);
    assert.equal(needsFullSuiteLock(o({ files: ['test/a.test.mjs'] }), {}), false);
    assert.equal(needsFullSuiteLock(o({ shard: '1/4' }), {}), false);
    assert.equal(needsFullSuiteLock(o({}), { CI: 'true' }), false);
    assert.equal(needsFullSuiteLock(o({}), { WORCA_TEST_NO_LOCK: '1' }), false);
    assert.equal(fullSuiteLockFile({ TMPDIR: '/Users/u/.worca-cc/runs/r1/.scratch' }, 'darwin', 501), '/tmp/worca-cc-full-suite-501.lock');
    assert.equal(fullSuiteLockFile({}, 'linux', 1000), '/tmp/worca-cc-full-suite-1000.lock');
    assert.equal(fullSuiteLockFile({ WORCA_TEST_LOCK_FILE: '/x/l.lock' }, 'darwin'), '/x/l.lock');
    assert.equal(fullSuiteLockFile({}, 'win32'), join(tmpdir(), 'worca-cc-full-suite.lock'));
  } finally { rmSync(dir, rmOpts); }
});

// ── the queue: a bounded, observable wait for the full-suite lock ────────────────────────────

/** A fake clock: `sleep` moves it, so a wait of minutes runs in microseconds and every try's time is known. */
const fakeClock = () => {
  const c = { t: 0, sleeps: [], tries: [] };
  c.now = () => c.t;
  c.sleep = async (ms) => { c.sleeps.push(ms); c.t += ms; };
  return c;
};
// Imported per test, so a missing export fails its own case (runnerExport below is defined after these rows).
const testExport = async (name) => {
  const mod = await import('../tools/test.mjs');
  assert.equal(typeof mod[name], 'function', `tools/test.mjs exports ${name}`);
  return mod[name];
};
const HOLDER = { pid: 4242, cwd: '/other/checkout', at: 0 };

test('lockWaitMs: 30 min by default, fractional minutes, 0 = no wait, junk refused', async () => {
  const lockWaitMs = await testExport('lockWaitMs');
  assert.equal(lockWaitMs({}), 30 * 60_000);
  assert.equal(lockWaitMs({ WORCA_TEST_LOCK_WAIT_MIN: '' }), 30 * 60_000);
  assert.equal(lockWaitMs({ WORCA_TEST_LOCK_WAIT_MIN: '0' }), 0);
  assert.equal(lockWaitMs({ WORCA_TEST_LOCK_WAIT_MIN: '0.5' }), 30_000);
  assert.equal(lockWaitMs({ WORCA_TEST_LOCK_WAIT_MIN: '45' }), 45 * 60_000);
  for (const bad of ['-1', 'abc', 'Infinity', '1e999', ' ']) {
    assert.throws(() => lockWaitMs({ WORCA_TEST_LOCK_WAIT_MIN: bad }),
      new RegExp(`^Error: WORCA_TEST_LOCK_WAIT_MIN must be a number of minutes, 0 or more \\(got "${bad.replace(/[.]/g, '\\.')}"\\)$`), bad);
  }
});

test('waitForFullSuiteLock: gives up at the deadline, never later, with the holder', async () => {
  const waitForFullSuiteLock = await testExport('waitForFullSuiteLock');
  const c = fakeClock();
  const tryLock = () => { c.tries.push(c.t); return { ok: false, holder: HOLDER }; };
  const r = await waitForFullSuiteLock('/unused', { waitMs: 5000, pollMs: 2000, now: c.now, sleep: c.sleep, tryLock, log: () => {} });
  assert.deepEqual(r, { ok: false, reason: 'timeout', waitedMs: 5000, holder: HOLDER });
  assert.deepEqual(c.tries, [0, 2000, 4000, 5000], 'ceil(waitMs / pollMs) + 1 tries, the last one AT the deadline');
  assert.deepEqual(c.sleeps, [2000, 2000, 1000], 'the last sleep is cut to the deadline');
});

test('waitForFullSuiteLock: a lock freed just before the deadline is taken at the deadline', async () => {
  const waitForFullSuiteLock = await testExport('waitForFullSuiteLock');
  const c = fakeClock();
  const tryLock = () => { c.tries.push(c.t); return c.t >= 5000 - 1 ? { ok: true } : { ok: false, holder: HOLDER }; };
  const r = await waitForFullSuiteLock('/unused', { waitMs: 5000, pollMs: 2000, now: c.now, sleep: c.sleep, tryLock, log: () => {} });
  assert.deepEqual(r, { ok: true, waitedMs: 5000 });
  assert.deepEqual(c.tries, [0, 2000, 4000, 5000]);
});

test('waitForFullSuiteLock: 0 means one try and no sleep', async () => {
  const waitForFullSuiteLock = await testExport('waitForFullSuiteLock');
  const c = fakeClock();
  const lines = [];
  const tryLock = () => { c.tries.push(c.t); return { ok: false, holder: HOLDER }; };
  const r = await waitForFullSuiteLock('/unused', { waitMs: 0, now: c.now, sleep: c.sleep, tryLock, log: (l) => lines.push(l) });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'timeout');
  assert.equal(r.waitedMs, 0);
  assert.deepEqual(c.tries, [0]);
  assert.deepEqual(c.sleeps, [], 'never sleeps');
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /will not wait/);
  assert.match(lines[0], /WORCA_TEST_LOCK_WAIT_MIN/);
  // A free lock is taken on that one try.
  const free = await waitForFullSuiteLock('/unused', { waitMs: 0, now: c.now, sleep: c.sleep, tryLock: () => ({ ok: true }), log: () => {} });
  assert.deepEqual(free, { ok: true, waitedMs: 0 });
});

test('waitForFullSuiteLock: an abort during the wait stops it and never takes the lock', async () => {
  const waitForFullSuiteLock = await testExport('waitForFullSuiteLock');
  const dir = tmpDir('worca-cc-runner-abort-');
  try {
    const file = join(dir, 'full.lock');
    writeFileSync(file, JSON.stringify({ pid: process.ppid, cwd: '/b', at: Date.now() }));
    const ac = new AbortController();
    let tries = 0;
    const tryLock = (f) => { tries++; return tryFullSuiteLock(f); };
    // The holder leaves while we sleep, and the abort comes in the same moment: the abort wins, nothing is taken.
    const sleep = async () => { ac.abort(); };
    const r = await waitForFullSuiteLock(file, { waitMs: 60_000, sleep, tryLock, signal: ac.signal, log: () => {} });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'aborted');
    assert.equal(tries, 1, 'no try after the abort');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).pid, process.ppid, 'the holder keeps its lock');
    // Aborted before the first try: no try at all.
    let none = 0;
    const r2 = await waitForFullSuiteLock(file, { waitMs: 60_000, tryLock: () => { none++; return { ok: true }; }, signal: AbortSignal.abort(), log: () => {} });
    assert.equal(r2.reason, 'aborted');
    assert.equal(none, 0);
  } finally { rmSync(dir, rmOpts); }
});

test('waitForFullSuiteLock: the wait is observable', async () => {
  const waitForFullSuiteLock = await testExport('waitForFullSuiteLock');
  const c = fakeClock();
  const lines = [];
  // pid 1 holds it until 4 s, then pid 2 until 16 s; the lock is free from 16 s.
  const tryLock = () => {
    if (c.t >= 16_000) return { ok: true };
    return { ok: false, holder: { pid: c.t < 4000 ? 1 : 2, cwd: c.t < 4000 ? '/one' : '/two', at: 0 } };
  };
  const r = await waitForFullSuiteLock('/unused', { waitMs: 25 * 60_000, pollMs: 2000, noteMs: 10_000, now: c.now, sleep: c.sleep, tryLock, log: (l) => lines.push(l) });
  assert.equal(r.ok, true);
  assert.equal(r.waitedMs, 16_000);
  assert.equal(lines.length, 3, lines.join('\n'));
  assert.match(lines[0], /^waiting up to 25 min \(until \d\d:\d\d:\d\d, WORCA_TEST_LOCK_WAIT_MIN\) for another full test suite to finish \(pid 1 in \/one, started \d\d:\d\d:\d\d\): one full suite runs at a time on this machine/);
  assert.match(lines[0], /never the other suite/, 'keeps the advice');
  assert.match(lines[0], /--related/);
  assert.match(lines[1], /pid 2 in \/two/, 'a new holder is named');
  assert.match(lines[2], /^still waiting for the full-suite lock: 0\.\d+ of 25 min \(pid 2 in \/two/);
  assert.ok(!lines.some((l) => /pid 1\b/.test(l) && lines.indexOf(l) > 0), 'the old holder is not repeated');
});

// ── the outcome: exit codes and the one summary line ────────────────────────────────────────

test('EXIT codes are distinct and keep 1 for red and 2 for usage', async () => {
  const { EXIT } = await import('../tools/test.mjs');
  assert.deepEqual(EXIT, { passed: 0, failed: 1, usage: 2, queueTimeout: 3, runTimeout: 4, refused: 5 });
  assert.equal(new Set(Object.values(EXIT)).size, Object.keys(EXIT).length);
  assert.ok(Object.isFrozen(EXIT));
  const interruptedCode = await testExport('interruptedCode');
  assert.equal(interruptedCode('SIGINT'), 130);
  assert.equal(interruptedCode('SIGTERM'), 143);
});

test('runOutcome: run timeout beats interrupted beats red beats green; a guard failure is red', async () => {
  const runOutcome = await testExport('runOutcome');
  const s = (x) => ({ code: 0, timedOut: false, interrupted: false, signal: null, ...x });
  const rows = [
    [s({}), false, { outcome: 'passed', code: 0 }],
    [s({}), true, { outcome: 'failed', code: 1 }],
    [s({ code: 1 }), false, { outcome: 'failed', code: 1 }],
    [s({ code: 1, interrupted: true, signal: 'SIGINT' }), false, { outcome: 'interrupted', code: 130 }],
    [s({ code: 1, interrupted: true, signal: 'SIGTERM' }), true, { outcome: 'interrupted', code: 143 }],
    [s({ code: 1, timedOut: true }), false, { outcome: 'run-timeout', code: 4 }],
    [s({ code: 1, timedOut: true, interrupted: true, signal: 'SIGTERM' }), true, { outcome: 'run-timeout', code: 4 }],
    [s({ code: 0, timedOut: true }), false, { outcome: 'run-timeout', code: 4 }],
  ];
  for (const [suite, guardFailed, want] of rows) assert.deepEqual(runOutcome({ suite, guardFailed }), want, JSON.stringify({ suite, guardFailed }));
});

test('suiteScope: full suite, tier, shard, related and file-list scopes; a --related fallback names its triggers', async () => {
  const suiteScope = await testExport('suiteScope');
  const o = (x) => ({ tier: 'all', shard: null, files: [], ...x });
  assert.equal(suiteScope(o({}), { count: 1412, related: null }), 'full suite, 1412 files');
  assert.equal(suiteScope(o({}), { count: 1412, related: { full: true, triggers: ['package.json', 'tools/test.mjs'] } }),
    'full suite, 1412 files (--related fell back: package.json, tools/test.mjs changed)');
  assert.equal(suiteScope(o({ tier: 'fast' }), { count: 900, related: null }), 'fast tier, 900 files');
  assert.equal(suiteScope(o({ shard: '2/4' }), { count: 300, related: null }), 'shard 2/4, 300 files');
  assert.equal(suiteScope(o({ files: ['test/a.test.mjs', 'test/b.test.mjs'] }), { count: 2, related: { full: false } }), 'related tests, 2 files (not the full suite)');
  assert.equal(suiteScope(o({ files: ['test/a.test.mjs', 'test/b.test.mjs'] }), { count: 2, related: null }), '2 test files (not the full suite)');
  assert.equal(suiteScope(o({ files: ['test/a.test.mjs'] }), { count: 1, related: null }), '1 test file (not the full suite)');
});

test('summaryLine: one line per outcome, naming the phase, the scope, the exit code and the coverage', async () => {
  const summaryLine = await testExport('summaryLine');
  const scope = 'full suite, 9 files';
  const unfinished = Array.from({ length: 7 }, (_, i) => `test/u${i}.test.mjs`);
  const holder = { pid: 4242, cwd: '/other/checkout', at: Date.now() };
  const rows = {
    passed: summaryLine({ outcome: 'passed', phase: 'run', code: 0, scope }),
    failed: summaryLine({ outcome: 'failed', phase: 'run', code: 1, scope }),
    queue: summaryLine({ outcome: 'queue-timeout', phase: 'queue', code: 3, scope, waitMs: 30 * 60_000, holder }),
    run: summaryLine({ outcome: 'run-timeout', phase: 'run', code: 4, scope, limitMin: 60, unfinished, total: 9, guardOn: true }),
    refused: summaryLine({ outcome: 'refused', phase: 'preflight', code: 5, scope, record: { at: Date.now() - 3600_000, limitMin: 60, total: 9, unfinished: unfinished.slice(0, 2), tier: 'all' } }),
    interrupted: summaryLine({ outcome: 'interrupted', phase: 'run', code: 130, scope, signal: 'SIGINT', unfinished: unfinished.slice(0, 3), total: 9 }),
  };
  for (const [k, line] of Object.entries(rows)) {
    assert.ok(line.startsWith('test run: '), `${k}: ${line}`);
    assert.ok(!line.includes('\n'), `${k}: one line`);
    assert.ok(line.includes(` · ${scope} · `), `${k}: ${line}`);
  }
  assert.equal(rows.passed, `test run: passed · phase run · ${scope} · exit 0`);
  assert.equal(rows.failed, `test run: FAILED · phase run · ${scope} · exit 1`);
  assert.match(rows.queue, /^test run: QUEUE TIMEOUT · phase queue · full suite, 9 files · exit 3 — /);
  assert.match(rows.queue, /30 min/);
  assert.match(rows.queue, /WORCA_TEST_LOCK_WAIT_MIN/);
  assert.match(rows.queue, /pid 4242 in \/other\/checkout, started \d\d:\d\d:\d\d/);
  assert.match(rows.queue, /no test ran/);
  assert.match(rows.queue, /full suite's coverage is missing/);
  assert.match(rows.run, /^test run: RUN TIMEOUT · phase run · full suite, 9 files · exit 4 — /);
  assert.match(rows.run, /60 min limit \(WORCA_TEST_SUITE_TIMEOUT_MIN\)/);
  assert.match(rows.run, /7 of 9 files did not finish/);
  assert.ok(rows.run.includes('test/u4.test.mjs') && !rows.run.includes('test/u5.test.mjs'), `at most 5 files named: ${rows.run}`);
  assert.match(rows.run, /node tools\/test\.mjs <file>/);
  assert.match(rows.run, /refused/, 'says an unchanged relaunch will be refused while the guard is on');
  assert.ok(!/refused/.test(summaryLine({ outcome: 'run-timeout', phase: 'run', code: 4, scope, limitMin: 60, unfinished, total: 9, guardOn: false })),
    'no refusal promised when the guard is off');
  assert.match(rows.refused, /^test run: REFUSED · phase preflight · full suite, 9 files · exit 5 — /);
  assert.match(rows.refused, /\d\d:\d\d/);
  assert.match(rows.refused, /60 min limit/);
  assert.match(rows.refused, /test\/u0\.test\.mjs/);
  assert.match(rows.refused, /no test ran/);
  assert.match(rows.refused, /--rerun-after-timeout/);
  assert.match(rows.interrupted, /^test run: INTERRUPTED \(SIGINT\) · phase run · full suite, 9 files · exit 130 — 3 of 9 files did not finish/);
  assert.match(summaryLine({ outcome: 'interrupted', phase: 'queue', code: 143, scope, signal: 'SIGTERM' }),
    /^test run: INTERRUPTED \(SIGTERM\) · phase queue · full suite, 9 files · exit 143 — no test ran/);
  assert.match(summaryLine({ outcome: 'queue-timeout', phase: 'queue', code: 3, scope, waitMs: 0, holder: null }), /did not wait/);
});

// ── which files never finished ──────────────────────────────────────────────────────────────

test('unfinishedFiles: run order kept, completed lines removed, a cut last line ignored', async () => {
  const unfinishedFiles = await testExport('unfinishedFiles');
  const files = ['test/c.test.mjs', 'test/a.test.mjs', 'test/b.test.mjs', 'test/d.test.mjs'];
  assert.deepEqual(unfinishedFiles(files, 'test/a.test.mjs\ntest/d.test.mjs\n'), ['test/c.test.mjs', 'test/b.test.mjs']);
  assert.deepEqual(unfinishedFiles(files, 'test/a.test.mjs\ntest/b.test'), ['test/c.test.mjs', 'test/b.test.mjs', 'test/d.test.mjs'], 'a line cut mid-write is not a finished file');
  assert.deepEqual(unfinishedFiles(files, 'test/a.test.mjs\ntest/b.test.mjs'), ['test/c.test.mjs', 'test/b.test.mjs', 'test/d.test.mjs']);
  assert.deepEqual(unfinishedFiles(files, ''), files);
  assert.deepEqual(unfinishedFiles(files, files.join('\n') + '\n'), []);
});

test('test-run records each finished file as it goes (completedOut)', () => {
  const dir = tmpDir('worca-cc-runner-completed-');
  try {
    const a = join(dir, 'a.test.mjs');
    const b = join(dir, 'b.test.mjs');
    for (const f of [a, b]) writeFileSync(f, "import { test } from 'node:test';\ntest('ok', () => {});\n");
    const out = join(dir, 'completed.txt');
    const list = join(dir, 'files.json');
    writeFileSync(list, JSON.stringify({ files: [a, b], concurrency: 2, timingsOut: null, completedOut: out }));
    const r = spawnSync(process.execPath, [join(TOOLS, 'test-run.mjs'), list], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(readFileSync(out, 'utf8').split('\n').filter(Boolean).sort(), ['a.test.mjs', 'b.test.mjs']);
    assert.ok(readFileSync(out, 'utf8').endsWith('\n'), 'each line is ended');
    // No completedOut: nothing written (a direct `node tools/test-run.mjs LIST` is unchanged).
    rmSync(out);
    writeFileSync(list, JSON.stringify({ files: [a], concurrency: 1, timingsOut: null }));
    const r2 = spawnSync(process.execPath, [join(TOOLS, 'test-run.mjs'), list], { cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    assert.equal(r2.status, 0, r2.stdout + r2.stderr);
    assert.equal(existsSync(out), false);
  } finally { rmSync(dir, rmOpts); }
});

// ── the relaunch guard ──────────────────────────────────────────────────────────────────────

test('parseArgs --rerun-after-timeout: a full-suite flag; refused with a file list', () => {
  assert.equal(parseArgs([]).rerunAfterTimeout, false);
  assert.equal(parseArgs(['--rerun-after-timeout']).rerunAfterTimeout, true);
  assert.equal(parseArgs(['--tier', 'fast', '--rerun-after-timeout']).rerunAfterTimeout, true);
  assert.throws(() => parseArgs(['--rerun-after-timeout', 'test/a.test.mjs']), /^Error: --rerun-after-timeout applies to a full suite only: drop the file list$/);
});

test('fullSuiteTimeoutFile sits beside the lock', async () => {
  const fullSuiteTimeoutFile = await testExport('fullSuiteTimeoutFile');
  assert.equal(fullSuiteTimeoutFile(fullSuiteLockFile({}, 'darwin', 501)), '/tmp/worca-cc-full-suite-501.timeouts.json');
  assert.equal(fullSuiteTimeoutFile('/x/l.lock'), '/x/l.timeouts.json');
  assert.equal(fullSuiteTimeoutFile('/x/lockfile'), '/x/lockfile.timeouts.json');
  assert.equal(fullSuiteTimeoutFile('/x.lock/a.lock'), '/x.lock/a.timeouts.json');
});

const DAY = 24 * 3600_000;
const entry = (x = {}) => ({ fingerprint: 'f1', at: 1_000_000, limitMin: 60, total: 9, unfinished: ['test/h.test.mjs'], tier: 'all', ...x });

test('relaunchCheck: refuses only the same root and fingerprint within 24 h, unless overridden; a null fingerprint never refuses', async () => {
  const relaunchCheck = await testExport('relaunchCheck');
  const e = entry();
  const records = { version: 1, entries: { '/r': e } };
  const at = (x) => relaunchCheck(records, { root: '/r', fingerprint: 'f1', now: e.at + 60_000, override: false, ...x });
  assert.deepEqual(at({}), { refuse: true, entry: e });
  assert.deepEqual(at({ override: true }), { refuse: false, overridden: e });
  assert.deepEqual(at({ fingerprint: 'f2' }), { refuse: false });
  assert.deepEqual(at({ root: '/other' }), { refuse: false });
  assert.deepEqual(at({ fingerprint: null }), { refuse: false });
  const nullRecord = { version: 1, entries: { '/r': entry({ fingerprint: null }) } };
  assert.deepEqual(relaunchCheck(nullRecord, { root: '/r', fingerprint: null, now: e.at, override: false }), { refuse: false },
    'a null fingerprint never refuses, even against a record that holds none');
  assert.deepEqual(at({ now: e.at + DAY - 1 }), { refuse: true, entry: e });
  assert.deepEqual(at({ now: e.at + DAY }), { refuse: false }, 'a record expires after 24 h');
  assert.deepEqual(relaunchCheck({ version: 1, entries: {} }, { root: '/r', fingerprint: 'f1', now: e.at, override: false }), { refuse: false });
});

test('relaunch records are per tier: a passing fast tier neither clears nor replaces the full suite\'s record', async () => {
  const [nextTimeoutRecords, relaunchCheck, recordKey] = await Promise.all(['nextTimeoutRecords', 'relaunchCheck', 'recordKey'].map(testExport));
  const now = 10 * DAY;
  const full = recordKey('/r', 'all'), fast = recordKey('/r', 'fast');
  assert.notEqual(full, fast);
  const timedOut = entry({ fingerprint: 'full-fp', at: now - 60_000 });
  const base = { version: 1, entries: { [full]: timedOut } };
  const afterFastPass = nextTimeoutRecords(base, { root: fast, outcome: 'passed', fingerprint: 'fast-fp', now });
  assert.deepEqual(afterFastPass.entries, { [full]: timedOut });
  assert.equal(relaunchCheck(afterFastPass, { root: full, fingerprint: 'full-fp', now, override: false }).refuse, true,
    'the unchanged full suite is still refused');
  const fastTimeout = entry({ fingerprint: 'fast-fp', at: now });
  const afterFastTimeout = nextTimeoutRecords(base, { root: fast, outcome: 'run-timeout', fingerprint: 'fast-fp', now, entry: fastTimeout });
  assert.deepEqual(afterFastTimeout.entries, { [full]: timedOut, [fast]: fastTimeout });
});

test('nextTimeoutRecords: a run timeout records, a finished run clears, other outcomes and other roots are kept, old entries drop', async () => {
  const nextTimeoutRecords = await testExport('nextTimeoutRecords');
  const now = 10 * DAY;
  const keep = entry({ at: now - 3600_000 });
  const old = entry({ at: now - DAY - 1 });
  const mine = entry({ fingerprint: 'mine', at: now - 60_000 });
  const base = { version: 1, entries: { '/keep': keep, '/old': old, '/r': mine } };
  const fresh = entry({ fingerprint: 'new', at: now });
  assert.deepEqual(nextTimeoutRecords(base, { root: '/r', outcome: 'run-timeout', fingerprint: 'new', now, entry: fresh }),
    { version: 1, entries: { '/keep': keep, '/r': fresh } });
  for (const outcome of ['passed', 'failed']) {
    assert.deepEqual(nextTimeoutRecords(base, { root: '/r', outcome, fingerprint: 'new', now }), { version: 1, entries: { '/keep': keep } }, outcome);
  }
  for (const outcome of ['interrupted', 'queue-timeout', 'refused']) {
    assert.deepEqual(nextTimeoutRecords(base, { root: '/r', outcome, fingerprint: 'new', now }), { version: 1, entries: { '/keep': keep, '/r': mine } }, outcome);
  }
  assert.deepEqual(nextTimeoutRecords(base, { root: '/r', outcome: 'run-timeout', fingerprint: null, now, entry: fresh }),
    { version: 1, entries: { '/keep': keep, '/r': mine } }, 'no fingerprint, no record');
  assert.deepEqual(base.entries, { '/keep': keep, '/old': old, '/r': mine }, 'the input is not changed');
});

test('readTimeoutRecords never throws on a missing, empty or junk file', async () => {
  const readTimeoutRecords = await testExport('readTimeoutRecords');
  const writeTimeoutRecords = await testExport('writeTimeoutRecords');
  const dir = tmpDir('worca-cc-runner-records-');
  try {
    const f = join(dir, 'l.timeouts.json');
    const empty = { version: 1, entries: {} };
    assert.deepEqual(readTimeoutRecords(f), empty);
    for (const junk of ['', '{', 'null', '[]', '{"version":2,"entries":{}}', '{"version":1,"entries":[]}', '{"version":1}']) {
      writeFileSync(f, junk);
      assert.deepEqual(readTimeoutRecords(f), empty, junk);
    }
    const recs = { version: 1, entries: { '/r': entry() } };
    writeTimeoutRecords(f, recs);
    assert.deepEqual(readTimeoutRecords(f), recs);
    assert.deepEqual(readdirSync(dir), ['l.timeouts.json'], 'no temp file left');
    // Best effort: a folder it cannot write into is one stderr line, never a throw.
    writeTimeoutRecords(join(dir, 'missing', 'x.json'), recs);
    // An entry of the wrong shape (hand-edited, or a future format) is dropped, never handed to the refusal's summary.
    const good = entry();
    writeFileSync(f, JSON.stringify({ version: 1, entries: { '/ok': good, '/a': { fingerprint: 'f1', at: 1 }, '/b': entry({ at: 'now' }),
      '/c': entry({ fingerprint: 7 }), '/d': entry({ unfinished: 'test/h.test.mjs' }), '/e': entry({ limitMin: null }) } }));
    assert.deepEqual(readTimeoutRecords(f), { version: 1, entries: { '/ok': good } });
  } finally { rmSync(dir, rmOpts); }
});

test('writeTimeoutRecords never writes through a link planted at its temp name', async () => {
  const writeTimeoutRecords = await testExport('writeTimeoutRecords');
  const readTimeoutRecords = await testExport('readTimeoutRecords');
  const dir = tmpDir('worca-cc-runner-records-link-');
  try {
    const f = join(dir, 'l.timeouts.json');
    const victim = join(dir, 'victim.txt');
    writeFileSync(victim, 'keep me\n');
    const recs = { version: 1, entries: { '/r': entry() } };
    // The name it will use (an injected suffix), taken by a link: the write is refused, the target untouched.
    symlinkSync(victim, `${f}.${process.pid}.s1.tmp`);
    writeTimeoutRecords(f, recs, { suffix: 's1' });
    assert.equal(readFileSync(victim, 'utf8'), 'keep me\n', 'the link target is unchanged');
    assert.equal(existsSync(f), false, 'nothing was renamed into place');
    assert.equal(lstatSync(`${f}.${process.pid}.s1.tmp`).isSymbolicLink(), true, 'the planted link is left alone');
    // The default name is not the predictable pid-only one: a link there is never touched, and the write succeeds.
    symlinkSync(victim, `${f}.${process.pid}.tmp`);
    writeTimeoutRecords(f, recs);
    assert.equal(readFileSync(victim, 'utf8'), 'keep me\n');
    assert.deepEqual(readTimeoutRecords(f), recs);
    assert.equal(lstatSync(f).mode & 0o777, 0o600, 'only the user can read or write the records');
  } finally { rmSync(dir, rmOpts); }
});

test('suiteFingerprint: changes with a tracked edit, an untracked file, the tier or the file set; not with the clock; null outside a git root and inside a parent repo\'s subfolder; a symlink is hashed by its target name', async () => {
  const suiteFingerprint = await testExport('suiteFingerprint');
  const outside = tmpDir('worca-cc-runner-fp-none-');
  const root = tmpDir('worca-cc-runner-fp-');
  try {
    const git = (...args) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
    assert.equal(suiteFingerprint(outside, { tier: 'all', files: ['test/a.test.mjs'] }), null, 'not a git checkout');
    git('init', '-q');
    mkdirSync(join(root, 'test'));
    writeFileSync(join(root, 'test', 'a.test.mjs'), 'one\n');
    assert.equal(suiteFingerprint(root, { tier: 'all', files: ['test/a.test.mjs'] }), null, 'no commit yet');
    git('add', '-A'); git('commit', '-q', '-m', 'c1');
    const fp = (x = {}) => suiteFingerprint(root, { tier: 'all', files: ['test/a.test.mjs'], ...x });
    const base = fp();
    assert.match(base, /^[0-9a-f]{64}$/);
    assert.equal(fp(), base, 'the same tree gives the same fingerprint');
    assert.equal(fp({ nodeVersion: process.version }), base);
    assert.notEqual(fp({ nodeVersion: 'v1.0.0' }), base, 'another Node version');
    assert.notEqual(fp({ tier: 'fast' }), base, 'another tier');
    assert.notEqual(fp({ files: ['test/a.test.mjs', 'test/b.test.mjs'] }), base, 'another file set');
    assert.equal(fp({ files: ['test/a.test.mjs'] }), base);
    assert.equal(suiteFingerprint(null, {}) ?? null, null, 'never throws');
    utimesSync(join(root, 'test', 'a.test.mjs'), new Date(), new Date(Date.now() + 5000));
    assert.equal(fp(), base, 'touching a file (the clock) changes nothing');
    writeFileSync(join(root, 'test', 'a.test.mjs'), 'two\n');
    const edited = fp();
    assert.notEqual(edited, base, 'a tracked edit');
    writeFileSync(join(root, 'test', 'a.test.mjs'), 'one\n');
    assert.equal(fp(), base, 'undoing the edit gives the old fingerprint back');
    writeFileSync(join(root, 'new.txt'), 'x');
    const untracked = fp();
    assert.notEqual(untracked, base, 'an untracked file');
    writeFileSync(join(root, 'new.txt'), 'y');
    assert.notEqual(fp(), untracked, 'an untracked file\'s content');
    rmSync(join(root, 'new.txt'));
    assert.equal(fp(), base);
    symlinkSync(outside, join(root, 'link'));
    const linked = fp();
    assert.notEqual(linked, base, 'a symlink counts');
    writeFileSync(join(outside, 'inside-the-target.txt'), 'changed');
    assert.equal(fp(), linked, 'a symlink is never followed');
    rmSync(join(root, 'link'));
    symlinkSync(join(outside, 'elsewhere'), join(root, 'link'));
    assert.notEqual(fp(), linked, 'a symlink is hashed by its target name');
    rmSync(join(root, 'link'));
    // Same link size and times, another target name: differs. Same target, other times: equal (the name is hashed).
    const linkTo = (target, secs) => { rmSync(join(root, 'link'), { force: true }); symlinkSync(join(outside, target), join(root, 'link')); lutimesSync(join(root, 'link'), secs, secs); return fp(); };
    const toA = linkTo('target-a', 1_000_000);
    assert.notEqual(linkTo('target-b', 1_000_000), toA, 'another target name of the same length');
    assert.equal(linkTo('target-a', 2_000_000), toA, 'the link\'s own times are not hashed');
    rmSync(join(root, 'link'));
    assert.equal(suiteFingerprint(join(root, 'test'), { tier: 'all', files: ['test/a.test.mjs'] }), null, 'a parent repository\'s subfolder is never fingerprinted');
  } finally { rmSync(root, rmOpts); rmSync(outside, rmOpts); }
});

test('mergeTimings: later measurements win, files that are gone drop out, keys sorted; timingFiles walks dirs for .json only', () => {
  const live = new Set(['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs']);
  assert.deepEqual(
    Object.entries(mergeTimings({ 'test/b.test.mjs': 9, 'test/gone.test.mjs': 4, 'test/a.test.mjs': 1 },
      [{ 'test/b.test.mjs': 2 }, { 'test/c.test.mjs': 3, 'test/b.test.mjs': 5 }], (k) => live.has(k))),
    [['test/a.test.mjs', 1], ['test/b.test.mjs', 5], ['test/c.test.mjs', 3]],
  );
  const dir = tmpDir('worca-cc-timings-merge-');
  try {
    mkdirSync(join(dir, 'test-timings-fast-2'), { recursive: true });
    writeFileSync(join(dir, 'test-timings-fast-2', 'fast-2.json'), '{}');
    writeFileSync(join(dir, 'fast-1.json'), '{}');
    writeFileSync(join(dir, 'notes.txt'), '');
    assert.deepEqual(timingFiles([dir]).map((f) => f.slice(dir.length + 1).replace(/\\/g, '/')), ['fast-1.json', 'test-timings-fast-2/fast-2.json']);
  } finally { rmSync(dir, rmOpts); }
});

const testRun = (dir, list, nodeArgs = []) => {
  const file = join(dir, 'list.json');
  writeFileSync(file, JSON.stringify({ concurrency: 1, timingsOut: null, ...list }));
  return spawnSync(process.execPath, [...nodeArgs, join(TOOLS, 'test-run.mjs'), file], { cwd: dir, encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
};

test('test-run exits like node --test: a failing test or an import crash is red, a failing todo is green', () => {
  const dir = tmpDir('worca-cc-runner-exit-');
  try {
    const cases = [
      ['todo.test.mjs', "test('t', { todo: true }, () => { throw new Error('later'); });", 0],
      ['red.test.mjs', "test('r', () => { throw new Error('red'); });", 1],
      ['crash.test.mjs', "throw new Error('at import');", 1],
    ];
    for (const [name, body, want] of cases) {
      const file = join(dir, name);
      writeFileSync(file, `import { test } from 'node:test';\n${body}\n`);
      const r = testRun(dir, { files: [file] });
      assert.equal(r.status, want, `${name}\n${r.stdout}${r.stderr}`);
    }
  } finally { rmSync(dir, rmOpts); }
});

test('a failed file is on the failure list while the files after it still run, so a suite stopped at its time limit keeps the list', () => failuresFixture(({ dir, f }) => {
  const failuresOut = join(dir, 'failures.json');
  const later = join(dir, 'later.test.mjs');
  writeFileSync(later, [
    "import { test } from 'node:test';",
    "import { existsSync } from 'node:fs';",
    `test('sees the list', async () => { for (let i = 0; !existsSync(${JSON.stringify(failuresOut)}); i++) { if (i > 100) throw new Error('no list yet'); await new Promise((r) => setTimeout(r, 20)); } });`,
  ].join('\n'));
  const r = testRun(dir, { files: [f.bad, later], failuresOut });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(JSON.parse(readFileSync(failuresOut, 'utf8')).map((p) => p.replace(/^.*\//, '')), ['bad.test.mjs']);
}));

test('a run that ends before its final summary is red, also when no test failed', () => failuresFixture(({ dir, f }) => {
  const endsWithItsFirstFile = "import { subscribe } from 'node:diagnostics_channel'; subscribe('child_process', ({ process: child }) => child.on('exit', () => process.exit()));";
  const r = testRun(dir, { files: [f.good] }, ['--import', `data:text/javascript,${encodeURIComponent(endsWithItsFirstFile)}`]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /ℹ pass/);
}));

test('every tiers.json entry matches at least one test file (a typo silently moves nothing)', () => {
  const tiers = JSON.parse(readFileSync(new URL('./tiers.json', import.meta.url), 'utf8'));
  const all = readdirSync(new URL('.', import.meta.url)).filter((f) => f.endsWith('.mjs')).map((f) => `test/${f}`);
  for (const g of [...tiers.slow, ...tiers.keepFast]) {
    assert.ok(selectFiles({ all, tier: 'slow', tiers: { slow: [g] } }).length > 0, `${g} matches no file`);
  }
});

function slowFilterDrift(doc, slow) {
  const step = (doc?.jobs?.changes?.steps || []).find((s) => s.id === 'filter');
  const engine = (YAML.parse(String(step?.with?.filters || '')) || {}).engine || [];
  const lines = engine.filter((l) => /^test\/[^/]+\.test\.mjs$/.test(l));
  const want = new Set(slow);
  const problems = [];
  const seen = new Set();
  for (const l of lines) {
    if (seen.has(l)) problems.push(`ci.yml engine filter lists ${l} twice`);
    else if (!want.has(l)) problems.push(`ci.yml engine filter has ${l}, which test/tiers.json slow lacks`);
    seen.add(l);
  }
  for (const g of slow) if (!seen.has(g)) problems.push(`ci.yml engine filter is missing ${g}`);
  return problems;
}

test('ci.yml engine filter lists exactly the slow-tier entries of tiers.json, entry for entry', () => {
  const { slow } = JSON.parse(readFileSync(new URL('./tiers.json', import.meta.url), 'utf8'));
  const base = ciDoc();
  assert.deepEqual(slowFilterDrift(base, slow), []);
  const drift = (fn) => {
    const doc = structuredClone(base);
    const step = doc.jobs.changes.steps.find((s) => s.id === 'filter');
    const filters = YAML.parse(step.with.filters);
    fn(filters.engine);
    step.with.filters = YAML.stringify(filters);
    return slowFilterDrift(doc, slow);
  };
  assert.deepEqual(drift((e) => e.push('test/extra-slow.test.mjs')),
    ['ci.yml engine filter has test/extra-slow.test.mjs, which test/tiers.json slow lacks']);
  assert.deepEqual(drift((e) => e.splice(e.indexOf('test/git-sync.test.mjs'), 1)),
    ['ci.yml engine filter is missing test/git-sync.test.mjs']);
  assert.deepEqual(drift((e) => e.push('test/git-sync.test.mjs')),
    ['ci.yml engine filter lists test/git-sync.test.mjs twice']);
});

test('parseArgs --related: takes --base, refuses --base alone and a file list, and never reads the shard env', () => {
  assert.deepEqual(
    (({ related, base, shard, files }) => ({ related, base, shard, files }))(parseArgs(['--related', '--base', 'origin/dev'], { WORCA_TEST_SHARD: '1/4' })),
    { related: true, base: 'origin/dev', shard: null, files: [] },
  );
  assert.throws(() => parseArgs(['--base', 'origin/dev']), /--base needs --related/);
  assert.throws(() => parseArgs(['--related', 'test/a.test.mjs']), /drop the file list/);
  assert.throws(() => parseArgs(['--related', '--base']), /--base needs a value/);
});

test('suiteTmp: the suite gets a temp folder of its own, under TMPDIR or, for a TMPDIR inside a .worca-cc folder, under outsideRoot, sweeping our dead suites\' folders; an unwritable root, none', () => {
  const root = tmpDir('worca-cc-suite-tmp-');
  try {
    const dead = 2 ** 22 + 12345;
    for (const n of [`worca-cc-test-tmp-${dead}-aaaaaa`, `worca-cc-test-tmp-${process.pid}-live01`, 'unrelated']) mkdirSync(join(root, n));
    const victim = join(root, 'unrelated');
    writeFileSync(join(victim, 'keep'), 'x');
    symlinkSync(victim, join(root, `worca-cc-test-tmp-${dead}-link`));
    const run = '/Users/u/.worca-cc/runs/ab12/.scratch';
    const names = () => readdirSync(root).sort();
    const before = names();
    const young = suiteTmp(run, { platform: 'darwin', outsideRoot: root, pid: 776 });
    const foreign = suiteTmp(run, { platform: 'darwin', outsideRoot: root, pid: 776, minAgeMs: 0, uid: -2 });
    assert.deepEqual(names(), [...before, young.slice(root.length + 1), foreign.slice(root.length + 1)].sort());
    const got = suiteTmp(run, { platform: 'darwin', outsideRoot: root, pid: 777, minAgeMs: 0 });
    assert.ok(got.startsWith(join(root, 'worca-cc-test-tmp-777-')), got);
    assert.equal(names().includes(`worca-cc-test-tmp-${dead}-aaaaaa`), false);
    for (const n of [`worca-cc-test-tmp-${process.pid}-live01`, got.slice(root.length + 1), 'unrelated', `worca-cc-test-tmp-${dead}-link`]) assert.ok(names().includes(n), n);
    assert.equal(readFileSync(join(victim, 'keep'), 'utf8'), 'x');
    assert.ok(suiteTmp('/Users/u/.worca-cc', { platform: 'linux', outsideRoot: root }).startsWith(root));
    assert.equal(suiteTmp(run, { platform: 'darwin', outsideRoot: join(root, 'missing') }), null);
    const plain = join(root, 'plain');
    mkdirSync(join(plain, `worca-cc-test-tmp-${dead}-cccccc`), { recursive: true });
    const own = suiteTmp(plain, { platform: 'darwin', outsideRoot: join(root, 'missing'), pid: 779, minAgeMs: 0 });
    assert.ok(own.startsWith(join(plain, 'worca-cc-test-tmp-779-')), own);
    assert.deepEqual(readdirSync(plain), [own.slice(plain.length + 1)]);
    const winRun = join(root, '.worca-cc', 'runs');
    mkdirSync(winRun, { recursive: true });
    assert.ok(suiteTmp(winRun, { platform: 'win32', outsideRoot: join(root, 'missing') }).startsWith(winRun));
    mkdirSync(join(winRun, `worca-cc-test-tmp-${dead}-dddddd`));
    suiteTmp(winRun, { platform: 'win32', pid: 780, minAgeMs: 0, uid: null });
    assert.equal(readdirSync(winRun).includes(`worca-cc-test-tmp-${dead}-dddddd`), false);
    assert.equal(suiteTmp(join(root, 'missing'), { platform: 'linux' }), null);
  } finally { rmSync(root, rmOpts); }
});

test('suiteTmp: minAgeMs 0 sweeps a dead runner\'s folder born in the same millisecond as the sweep (a birth time carries a fraction of a millisecond, the clock does not)', () => {
  const root = tmpDir('worca-cc-suite-tmp-');
  try {
    const name = `worca-cc-test-tmp-${2 ** 22 + 12345}-bbbbbb`;
    mkdirSync(join(root, name));
    const born = lstatSync(join(root, name)).birthtimeMs;
    suiteTmp('/Users/u/.worca-cc/runs/ab12/.scratch', { platform: 'darwin', outsideRoot: root, pid: 778, minAgeMs: 0, now: () => born - 0.5 });
    assert.equal(readdirSync(root).includes(name), false);
  } finally { rmSync(root, rmOpts); }
});

test('suiteTmp: a dead suite\'s folder that cannot be removed never stops the next suite', { skip: (process.platform === 'win32' || process.getuid() === 0) && 'needs folders this user cannot write' }, () => {
  const root = tmpDir('worca-cc-suite-tmp-');
  const readOnly = join(root, `worca-cc-test-tmp-${2 ** 22 + 12345}-eeeeee`, 'read-only');
  mkdirSync(readOnly, { recursive: true });
  try {
    writeFileSync(join(readOnly, 'file'), '');
    chmodSync(readOnly, 0o500);
    const got = suiteTmp(root, { platform: 'linux', pid: 781, minAgeMs: 0 });
    assert.ok(got.startsWith(join(root, 'worca-cc-test-tmp-781-')), got);
    assert.equal(existsSync(join(readOnly, 'file')), true, 'it could not be removed');
  } finally { chmodSync(readOnly, 0o700); rmSync(root, rmOpts); }
});

const ALWAYS = '${{ always() }}';
export const CI_GROUP = "ci-${{ github.event_name == 'pull_request' && format('pr-{0}-{1}', github.event.pull_request.head.repo.full_name, github.head_ref) || format('push-{0}', github.run_id) }}";
const GATE_IF = ALWAYS;
const PR_TYPES = ['opened', 'synchronize', 'reopened'];
export function topLevel(expr) {
  let s = String(expr ?? '').trim();
  const w = s.match(/^\$\{\{([\s\S]*)\}\}$/);
  if (w) s = w[1];
  const parts = [];
  const ops = [];
  let depth = 0;
  let quote = false;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "'") quote = !quote;
    else if (quote) continue;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0 && (s.startsWith('&&', i) || s.startsWith('||', i))) {
      parts.push(s.slice(start, i).trim());
      ops.push(s.slice(i, i + 2));
      start = i + 2;
      i++;
    }
  }
  parts.push(s.slice(start).trim());
  return { parts, ops };
}
export function gateProblems(doc) {
  const problems = [];
  const jobs = doc?.jobs || {};
  for (const ev of ['push', 'pull_request']) {
    for (const key of ['paths', 'paths-ignore']) {
      if (doc?.on?.[ev] && typeof doc.on[ev] === 'object' && key in doc.on[ev]) problems.push(`on.${ev}.${key}: the workflow must always start so the gate always reports`);
    }
  }
  const c = doc?.concurrency || {};
  if (c['cancel-in-progress'] !== "${{ github.event_name == 'pull_request' }}") problems.push(`concurrency: cancel-in-progress must be \${{ github.event_name == 'pull_request' }}, not ${JSON.stringify(c['cancel-in-progress'])}`);
  if (!String(c.group || '').includes('github.run_id')) problems.push('concurrency: the push group must be per run (github.run_id)');
  if (c.group !== CI_GROUP) problems.push('concurrency: group must be CI_GROUP');
  const types = [].concat(doc?.on?.pull_request?.types || []);
  if (!PR_TYPES.every((t) => types.includes(t))) problems.push(`on.pull_request.types must hold opened, synchronize and reopened, not ${JSON.stringify(types)}`);
  if (types.includes('labeled')) problems.push('on.pull_request.types must not hold labeled: a label run that skips the gate reads as Success');

  const gate = jobs['ci-gate'];
  if (!gate) return [...problems, 'ci-gate: no job with id ci-gate'];
  if (gate.name !== 'CI gate') problems.push(`ci-gate name: ${JSON.stringify(gate.name)}, want "CI gate"`);
  if (gate.if !== GATE_IF) problems.push(`ci-gate if: ${JSON.stringify(gate.if)}, want ${GATE_IF} (a skipped gate reads as Success)`);
  if (gate.permissions?.['pull-requests'] !== 'read') problems.push('ci-gate permissions: pull-requests: read is needed for the PR-head lookup');
  const others = Object.keys(jobs).filter((id) => id !== 'ci-gate');
  const needs = [].concat(gate.needs || []);
  for (const id of others) if (!needs.includes(id)) problems.push(`ci-gate needs is missing ${id}`);
  for (const id of needs) if (!others.includes(id)) problems.push(`ci-gate needs names unknown job ${id}`);
  if (others.every((id) => needs.includes(id)) && needs.length === others.length && needs.join() !== others.join()) problems.push(`ci-gate needs: not in file order (${others.join(', ')})`);

  const steps = gate.steps || [];
  const checkout = steps.find((s) => String(s.uses || '').startsWith('actions/checkout@'));
  const sparse = checkout?.with?.['sparse-checkout'];
  if (!checkout) problems.push('ci-gate checkout: no actions/checkout step');
  else if (sparse != null && checkout.with['sparse-checkout-cone-mode'] !== false) {
    const pats = String(sparse).split('\n').map((s) => s.trim()).filter(Boolean);
    if (!pats.some((p) => p === 'tools' || p === 'tools/') || pats.some((p) => /\.[A-Za-z0-9]+$/.test(p)))
      problems.push(`ci-gate checkout: sparse-checkout ${JSON.stringify(sparse)} in cone mode must list the tools directory, not a file`);
  }
  const last = steps[steps.length - 1] || {};
  if (!/\bnode tools\/ci-gate\.mjs\b/.test(String(last.run || '')) || last.env?.NEEDS !== '${{ toJSON(needs) }}')
    problems.push('ci-gate steps: the last step must run node tools/ci-gate.mjs with NEEDS: ${{ toJSON(needs) }}');

  const changes = jobs.changes;
  const codeRef = String(changes?.outputs?.code || '').match(/steps\.([\w-]+)\.outputs\.code/);
  const codeStep = codeRef && (changes.steps || []).find((s) => s.id === codeRef[1]);
  if (!codeRef) problems.push('changes: no outputs.code from a filter step');
  else if (!codeStep || !String(codeStep.uses || '').startsWith('dorny/paths-filter@') || codeStep.with?.['predicate-quantifier'] !== 'every')
    problems.push('changes: the code filter step must be dorny/paths-filter with predicate-quantifier: every');

  for (const id of others.filter((j) => j !== 'changes')) {
    const job = jobs[id] || {};
    const cond = String(job.if || '');
    if (![].concat(job.needs || []).includes('changes')) problems.push(`${id}: needs: changes is missing`);
    if (id === 'test-fast') {
      if (!cond.includes('!cancelled()') || cond.includes('needs.changes.outputs.code'))
        problems.push('test-fast: if must hold !cancelled() and no docs-only skip (fast tests read docs/)');
    } else if (!cond.includes('!cancelled()') || !cond.includes("needs.changes.outputs.code != 'false'"))
      problems.push(`${id}: if must hold !cancelled() and needs.changes.outputs.code != 'false'`);
  }
  if (jobs['test-slow'] && !String(jobs['test-slow'].if || '').includes("needs.changes.outputs.engine != 'false'"))
    problems.push("test-slow: if lost needs.changes.outputs.engine != 'false'");

  const ATTEMPT = 'test-failures-${{ github.run_attempt }}-';
  for (const [id, script] of [['test-fast', 'test:fast'], ['test-slow', 'test:slow']]) {
    const steps = jobs[id]?.steps;
    if (!steps) continue;
    const runStep = steps.find((s) => String(s.run || '').includes(`npm run ${script}`));
    const upload = steps.find((s) => String(s.uses || '').startsWith('actions/upload-artifact@') && String(s.if || '').includes('failure()')
      && String(s.with?.name || '').startsWith(ATTEMPT));
    if (!runStep || !String(runStep.run).includes('--failures-out .test-failures/') || !upload) problems.push(`${id}: no test-failures upload on failure()`);
  }
  const download = steps.slice(0, -1).find((s) => String(s.uses || '').startsWith('actions/download-artifact@'));
  if (!download || download.with?.pattern !== `${ATTEMPT}*` || download.if !== ALWAYS || download['continue-on-error'] !== true)
    problems.push('ci-gate: no test-failures download before the verdict');
  if (!last.env || !('FAILURES_DIR' in last.env) || !('BASE_QUARANTINE_ROOT' in last.env))
    problems.push('ci-gate steps: the verdict needs FAILURES_DIR and BASE_QUARANTINE_ROOT');

  for (const [id, job] of Object.entries(jobs)) {
    for (const s of job?.steps || []) if (String(s.run ?? '').trim() === 'exit 1') problems.push(`${id}: a step runs exactly "exit 1" (a proof step leaked in)`);
  }
  return problems;
}

const ciDoc = () => YAML.parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
const mutated = (fn) => {
  const base = ciDoc();
  assert.deepEqual(gateProblems(base), [], 'the real ci.yml is clean before the mutation');
  const doc = structuredClone(base);
  fn(doc);
  return gateProblems(doc);
};
const hasProblem = (problems, re, what) => assert.ok(problems.some((p) => re.test(p)), `${what}: ${JSON.stringify(problems)}`);

test('ci.yml CI gate: the real workflow has no gate problem', () => {
  assert.deepEqual(gateProblems(ciDoc()), []);
});

test('ci.yml CI gate: a lint job missing from the gate\'s needs is named', () => {
  const p = mutated((d) => { d.jobs.lint = { name: 'lint', needs: 'changes', if: "${{ !cancelled() && (github.event_name != 'pull_request' || needs.changes.outputs.code != 'false') }}", 'runs-on': 'ubuntu-latest', steps: [{ run: 'npm run lint' }] }; });
  hasProblem(p, /ci-gate needs is missing lint/, 'lint missing');
});

test('ci.yml CI gate: paths or paths-ignore under on: is a problem', () => {
  hasProblem(mutated((d) => { d.on.pull_request = { ...(d.on.pull_request || {}), paths: ['**', '!docs/**'] }; }), /on\.pull_request\.paths\b/, 'pull_request.paths');
  hasProblem(mutated((d) => { d.on.push['paths-ignore'] = ['docs/**']; }), /on\.push\.paths-ignore/, 'push.paths-ignore');
});

test('ci.yml CI gate: a job without needs: changes or the docs-only if is named', () => {
  hasProblem(mutated((d) => { delete d.jobs.cdp.needs; }), /^cdp: needs: changes/, 'cdp needs');
  hasProblem(mutated((d) => { d.jobs.cdp.if = "${{ github.event_name != 'pull_request' || needs.changes.outputs.code != 'false' }}"; }), /^cdp: if/, 'cdp no !cancelled()');
  hasProblem(mutated((d) => { d.jobs.cdp.if = '${{ !cancelled() }}'; }), /^cdp: if/, 'cdp no code clause');
});

test('ci.yml CI gate: the fast tier with a docs-only skip is named', () => {
  hasProblem(mutated((d) => { d.jobs['test-fast'].if = "${{ !cancelled() && (github.event_name != 'pull_request' || needs.changes.outputs.code != 'false') }}"; }), /^test-fast: if/, 'test-fast docs-only skip');
});

test('ci.yml CI gate: changes must output code from an every-quantifier filter step', () => {
  hasProblem(mutated((d) => { delete d.jobs.changes.outputs.code; }), /^changes:/, 'no outputs.code');
  hasProblem(mutated((d) => {
    const id = d.jobs.changes.outputs.code.match(/steps\.([\w-]+)\./)[1];
    delete d.jobs.changes.steps.find((s) => s.id === id).with['predicate-quantifier'];
  }), /^changes:/, 'no predicate-quantifier');
});

test('ci.yml CI gate: test-slow keeps its engine clause', () => {
  hasProblem(mutated((d) => { d.jobs['test-slow'].if = d.jobs['test-slow'].if.replace(" && needs.changes.outputs.engine != 'false'", '').replace("needs.changes.outputs.engine != 'false'", 'true'); }), /^test-slow:/, 'engine clause');
});

test('ci.yml CI gate: the gate needs the other jobs in file order', () => {
  hasProblem(mutated((d) => { d.jobs['ci-gate'].needs = [].concat(d.jobs['ci-gate'].needs).reverse(); }), /ci-gate needs: not in file order/, 'reversed needs');
});

test('ci.yml CI gate: concurrency cancels PR runs only, with a per-run push group', () => {
  hasProblem(mutated((d) => { d.concurrency['cancel-in-progress'] = true; }), /^concurrency:/, 'cancel-in-progress: true');
  hasProblem(mutated((d) => { d.concurrency.group = 'ci-${{ github.head_ref || github.ref_name }}'; }), /^concurrency:.*run_id/, 'no run_id');
});

test('ci.yml CI gate: the real ci.yml never starts on labeled, and the gate always runs', () => {
  const d = ciDoc();
  assert.deepEqual(d.on.pull_request.types, ['opened', 'synchronize', 'reopened']);
  assert.equal(d.concurrency.group, CI_GROUP);
  assert.equal(d.jobs['ci-gate'].if, ALWAYS);
});

test('ci.yml CI gate: the gate\'s if must be exactly always()', () => {
  hasProblem(mutated((d) => { d.jobs['ci-gate'].if = '${{ !cancelled() }}'; }), /^ci-gate if:/, '!cancelled()');
  hasProblem(mutated((d) => { delete d.jobs['ci-gate'].if; }), /^ci-gate if:/, 'no if');
});

test('ci.yml CI gate: pull_request types keep the defaults and never add labeled', () => {
  hasProblem(mutated((d) => { d.on.pull_request.types = ['opened', 'reopened']; }), /on\.pull_request\.types must hold/, 'without synchronize');
  hasProblem(mutated((d) => { d.on.pull_request.types = ['opened', 'synchronize', 'reopened', 'labeled']; }), /must not hold labeled/, 'with labeled');
});

test('ci.yml CI gate: the sparse checkout lists the tools directory, never a file', () => {
  const co = (d) => d.jobs['ci-gate'].steps.find((s) => String(s.uses || '').startsWith('actions/checkout@'));
  hasProblem(mutated((d) => { co(d).with = { ...(co(d).with || {}), 'sparse-checkout': 'tools/ci-gate.mjs' }; }), /^ci-gate checkout:/, 'file path');
  const base = ciDoc();
  const none = structuredClone(base); delete co(none).with?.['sparse-checkout'];
  assert.deepEqual(gateProblems(none), [], 'no sparse-checkout passes');
  const dir = structuredClone(base); co(dir).with = { ...(co(dir).with || {}), 'sparse-checkout': 'tools' };
  assert.deepEqual(gateProblems(dir), [], 'tools in cone mode passes');
});

test('ci.yml CI gate: the last gate step runs node tools/ci-gate.mjs with NEEDS from toJSON(needs)', () => {
  hasProblem(mutated((d) => { const s = d.jobs['ci-gate'].steps; s[s.length - 1].run = 'echo ok'; }), /^ci-gate steps:/, 'wrong run');
  hasProblem(mutated((d) => { const s = d.jobs['ci-gate'].steps; delete s[s.length - 1].env.NEEDS; }), /^ci-gate steps:/, 'no NEEDS');
});

test('ci.yml CI gate: a bare "exit 1" proof step is rejected', () => {
  hasProblem(mutated((d) => { d.jobs.extension.steps.unshift({ run: 'exit 1' }); }), /^extension: .*exit 1/, 'exit 1');
});

const failUpload = (d, id) => d.jobs[id].steps.findIndex((s) => String(s.uses || '').startsWith('actions/upload-artifact@') && String(s.if || '').includes('failure()'));

test('ci.yml CI gate: a shard without its test-failures upload is named', () => {
  for (const id of ['test-fast', 'test-slow']) {
    hasProblem(mutated((d) => { d.jobs[id].steps.splice(failUpload(d, id), 1); }), new RegExp(`^${id}: no test-failures upload on failure\\(\\)`), `${id} upload removed`);
    hasProblem(mutated((d) => { d.jobs[id].steps[failUpload(d, id)].with.name = 'test-failures-' + id; }), new RegExp(`^${id}: no test-failures upload`), `${id} name without run_attempt`);
    hasProblem(mutated((d) => { delete d.jobs[id].steps[failUpload(d, id)].if; }), new RegExp(`^${id}: no test-failures upload`), `${id} upload not on failure()`);
    hasProblem(mutated((d) => {
      const s = d.jobs[id].steps.find((x) => String(x.run || '').includes('--failures-out'));
      s.run = s.run.replace(/\s*--failures-out \S+/, '');
    }), new RegExp(`^${id}: no test-failures upload`), `${id} run without --failures-out`);
  }
});

test('ci.yml CI gate: the gate without the test-failures download is named', () => {
  const dl = (d) => d.jobs['ci-gate'].steps.findIndex((s) => String(s.uses || '').startsWith('actions/download-artifact@'));
  hasProblem(mutated((d) => { d.jobs['ci-gate'].steps.splice(dl(d), 1); }), /^ci-gate: no test-failures download before the verdict/, 'download removed');
  hasProblem(mutated((d) => { d.jobs['ci-gate'].steps[dl(d)].with.pattern = 'test-failures-*'; }), /^ci-gate: no test-failures download/, 'every attempt');
  hasProblem(mutated((d) => { delete d.jobs['ci-gate'].steps[dl(d)]['continue-on-error']; }), /^ci-gate: no test-failures download/, 'no continue-on-error');
  hasProblem(mutated((d) => { delete d.jobs['ci-gate'].steps[dl(d)].if; }), /^ci-gate: no test-failures download/, 'not always()');
});

test('ci.yml CI gate: the verdict without FAILURES_DIR or BASE_QUARANTINE_ROOT is named', () => {
  for (const key of ['FAILURES_DIR', 'BASE_QUARANTINE_ROOT']) {
    hasProblem(mutated((d) => { const s = d.jobs['ci-gate'].steps; delete s[s.length - 1].env[key]; }),
      /^ci-gate steps: the verdict needs FAILURES_DIR and BASE_QUARANTINE_ROOT/, `no ${key}`);
  }
});

const runnerExport = async (name, from = '../tools/test.mjs') => {
  const mod = await import(from);
  assert.equal(typeof mod[name], 'function', `${from.slice(3)} exports ${name}`);
  return mod[name];
};
const untimedNames = (n) => Array.from({ length: n }, (_, i) => `test/new${String(i + 1).padStart(2, '0')}.test.mjs`);
const recorded = { 'test/timed-a.test.mjs': 4, 'test/timed-b.test.mjs': 2 };
const priced = 'is priced at the mean recorded time (3.00 s) until the weekly Refresh test timings PR measures it';
const manyUntimed = `12 test files have no recorded timing: each ${priced}`;
const oneUntimed = `1 test file has no recorded timing: each ${priced}`;

test('untimedWarning: 12 untimed files return "12 test files have no recorded timing: …" with the mean shown', async () => {
  const untimedWarning = await runnerExport('untimedWarning');
  assert.equal(untimedWarning([...Object.keys(recorded), ...untimedNames(12)], recorded), manyUntimed);
});

test('untimedWarning: 1 untimed file returns the singular "1 test file has no recorded timing"', async () => {
  const untimedWarning = await runnerExport('untimedWarning');
  assert.equal(untimedWarning([...Object.keys(recorded), ...untimedNames(1)], recorded), oneUntimed);
});

test('untimedWarning: all files timed returns null (a recorded 0 s counts as timed)', async () => {
  const untimedWarning = await runnerExport('untimedWarning');
  assert.equal(untimedWarning(Object.keys(recorded), recorded), null);
  assert.equal(untimedWarning(['test/zero.test.mjs'], { 'test/zero.test.mjs': 0 }), null);
});

test('fallbackWeight returns the mean of the recorded values, and 1 for an empty map', async () => {
  const fallbackWeight = await runnerExport('fallbackWeight');
  assert.equal(fallbackWeight({ a: 10, b: 6, c: 0, d: 0, e: 0 }), 3.2);
  assert.equal(fallbackWeight({}), 1);
});

test('annotateUntimed returns true for GITHUB_ACTIONS=true with no shard or 1/4, false for 2/4 and outside Actions', async () => {
  const annotateUntimed = await runnerExport('annotateUntimed');
  const actions = { GITHUB_ACTIONS: 'true' };
  assert.equal(annotateUntimed(actions, null), true);
  assert.equal(annotateUntimed(actions, ''), true);
  assert.equal(annotateUntimed(actions, '1/4'), true);
  assert.equal(annotateUntimed(actions, '2/4'), false);
  assert.equal(annotateUntimed(actions, '11/12'), false);
  assert.equal(annotateUntimed({}, '1/4'), false);
  assert.equal(annotateUntimed({ GITHUB_ACTIONS: 'false' }, null), false);
});

test('completenessLine returns "0 test files have no recorded timing" when all are timed, else the warning', async () => {
  const completenessLine = await runnerExport('completenessLine', '../tools/test-timings-merge.mjs');
  assert.equal(completenessLine(Object.keys(recorded), recorded), '0 test files have no recorded timing');
  assert.equal(completenessLine([...Object.keys(recorded), ...untimedNames(12)], recorded), manyUntimed);
});

const runnerRepo = (fn, { tests, timings: base, slow = [] }) => {
  const root = tmpDir('worca-cc-runner-untimed-');
  let pending = null; // an async row removes its root once it settles, not when it returns its promise
  try {
    mkdirSync(join(root, 'tools'));
    mkdirSync(join(root, 'test', 'helpers'), { recursive: true });
    for (const n of ['test.mjs', 'test-run.mjs', 'test-handles.mjs', 'test-related.mjs', 'test-timings-merge.mjs', 'quarantine.mjs']) {
      copyFileSync(join(TOOLS, n), join(root, 'tools', n));
    }
    symlinkSync(fileURLToPath(new URL('../src', import.meta.url)), join(root, 'src'), 'junction');
    cpSync(fileURLToPath(new URL('./helpers/no-real-claude', import.meta.url)), join(root, 'test', 'helpers', 'no-real-claude'), { recursive: true });
    for (const f of tests) writeFileSync(join(root, f), "import { test } from 'node:test';\ntest('ok', () => {});\n");
    writeFileSync(join(root, 'test', 'tiers.json'), JSON.stringify({ slow, keepFast: [] }));
    writeFileSync(join(root, 'test', 'quarantine.json'), JSON.stringify({ entries: [] }));
    writeFileSync(join(root, 'test', 'timings.json'), JSON.stringify(base));
    const node = (tool, args, extra = {}) => spawnSync(process.execPath, [join(root, 'tools', tool), ...args], {
      cwd: root, encoding: 'utf8', timeout: 60_000,
      env: { ...process.env, NODE_TEST_CONTEXT: undefined, WORCA_TEST_SHARD: undefined, GITHUB_ACTIONS: undefined, WORCA_TEST_NO_LOCK: '1', ...extra },
    });
    // The same run, not awaited: `seen()` is its stdout so far, `done` settles with its status once it exits.
    const start = (tool, args, extra = {}) => {
      const child = spawn(process.execPath, [join(root, 'tools', tool), ...args], {
        cwd: root, env: { ...process.env, NODE_TEST_CONTEXT: undefined, WORCA_TEST_SHARD: undefined, GITHUB_ACTIONS: undefined, WORCA_TEST_NO_LOCK: '1', ...extra },
      });
      let stdout = '', stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
      const done = new Promise((res) => child.on('close', (status, signal) => { clearTimeout(timer); res({ status, signal, stdout, stderr }); }));
      return { child, seen: () => stdout, done };
    };
    const out = fn({ root, node, start });
    if (out && typeof out.then === 'function') pending = out.finally(() => rmSync(root, rmOpts));
    return pending ?? out;
  } finally { if (!pending) rmSync(root, rmOpts); }
};
const warningLines = (stdout) => stdout.split('\n').filter((l) => /no recorded tim/.test(l));
const twelveNew = {
  tests: [...Object.keys(recorded), ...untimedNames(12), 'test/slow-new.test.mjs'],
  timings: recorded,
  slow: ['test/slow-new.test.mjs'],
};

test('a run with 12 new files logs "12 test files have no recorded timing", once, counted over the whole tier', () => runnerRepo(({ node }) => {
  const r = node('test.mjs', ['--tier', 'fast']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(warningLines(r.stdout), [manyUntimed], r.stdout);
  assert.equal(r.stdout.trimEnd().split('\n').at(-1), 'test run: passed · phase run · fast tier, 14 files · exit 0', 'a green run ends in its summary line');
}, twelveNew));

test('every shard prints the whole tier\'s untimed count; in GitHub Actions only shard 1/n annotates it; the shard line carries no count of its own', () => runnerRepo(({ node }) => {
  const first = node('test.mjs', ['--tier', 'fast', '--shard', '1/2'], { GITHUB_ACTIONS: 'true' });
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.deepEqual(warningLines(first.stdout), [`::warning::${manyUntimed}`], first.stdout);
  const second = node('test.mjs', ['--tier', 'fast'], { GITHUB_ACTIONS: 'true', WORCA_TEST_SHARD: '2/2' });
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.deepEqual(warningLines(second.stdout), [manyUntimed], second.stdout);
  assert.match(first.stdout, /^shard 1\/2: \d+ files$/m);
  assert.match(second.stdout, /^shard 2\/2: \d+ files$/m);
  const local = node('test.mjs', ['--tier', 'fast', '--shard', '1/2']);
  assert.deepEqual(warningLines(local.stdout), [manyUntimed], 'outside Actions: no annotation prefix');
}, twelveNew));

test('no untimed warning for an explicit file list, or for a tier whose files are all timed', () => {
  runnerRepo(({ node }) => {
    assert.deepEqual(warningLines(node('test.mjs', ['--tier', 'fast']).stdout), [manyUntimed]);
    const r = node('test.mjs', ['test/new01.test.mjs']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(warningLines(r.stdout), [], r.stdout);
  }, twelveNew);
  runnerRepo(({ node }) => {
    const r = node('test.mjs', ['--tier', 'fast', '--shard', '1/1'], { GITHUB_ACTIONS: 'true' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(warningLines(r.stdout), [], r.stdout);
    assert.match(r.stdout, /^shard 1\/1: 2 files$/m);
  }, { tests: Object.keys(recorded), timings: recorded });
});

test('the merger adds last week\'s new files to test/timings.json, then prints the untimed count over the fast and slow tiers', () => runnerRepo(({ root, node }) => {
  const shard = (name, body) => {
    const dir = join(root, 'artifacts', `test-timings-${name}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(body));
  };
  const read = () => JSON.parse(readFileSync(join(root, 'test', 'timings.json'), 'utf8'));
  shard('fast-1', { 'test/new-fast.test.mjs': 7 });
  const partial = node('test-timings-merge.mjs', [join(root, 'artifacts')]);
  assert.equal(partial.status, 0, partial.stdout + partial.stderr);
  assert.equal(read()['test/new-fast.test.mjs'], 7);
  assert.match(partial.stdout, /^1 test file has no recorded timing/m, 'the slow-tier file is still untimed');

  shard('slow-1', { 'test/new-slow.test.mjs': 9 });
  const full = node('test-timings-merge.mjs', [join(root, 'artifacts')]);
  assert.equal(full.status, 0, full.stdout + full.stderr);
  assert.deepEqual(read(), { 'test/new-fast.test.mjs': 7, 'test/new-slow.test.mjs': 9, 'test/timed-a.test.mjs': 4, 'test/timed-b.test.mjs': 2 });
  assert.match(full.stdout, /^0 test files have no recorded timing$/m);
}, { tests: [...Object.keys(recorded), 'test/new-fast.test.mjs', 'test/new-slow.test.mjs'], timings: recorded, slow: ['test/new-slow.test.mjs'] }));

test('parseArgs --test-name-pattern: kept with a file list; refused without one, and without a value', () => {
  assert.equal(parseArgs(['test/a.test.mjs'], {}).namePattern, null);
  const o = parseArgs(['test/a.test.mjs', '--test-name-pattern', '^a$'], {});
  assert.equal(o.namePattern, '^a$');
  assert.deepEqual(o.files, ['test/a.test.mjs']);
  assert.throws(() => parseArgs(['--test-name-pattern', '^a$'], {}), { message: '--test-name-pattern needs a file list' });
  assert.throws(() => parseArgs(['--related', '--test-name-pattern', '^a$'], {}), { message: '--test-name-pattern needs a file list' });
  assert.throws(() => parseArgs(['test/a.test.mjs', '--test-name-pattern'], {}), { message: '--test-name-pattern needs a value' });
  assert.throws(() => parseArgs(['test/a.test.mjs', '--test-name-pattern', '--write-timings'], {}), { message: '--test-name-pattern needs a value' });
});

const runTool = (script, args) => spawnSync(process.execPath, [join(TOOLS, script), ...args],
  { encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, FORCE_COLOR: undefined } });

test('--test-name-pattern without a file list exits 2 (it never filters a whole suite)', () => {
  const r = runTool('test.mjs', ['--test-name-pattern', '^a$']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /--test-name-pattern needs a file list/);
});

test('--test-name-pattern runs only the matching test of the file, as Node reads the pattern', () => {
  const dir = tmpDir('worca-cc-runner-name-');
  try {
    const file = join(dir, 'two.test.mjs');
    writeFileSync(file, "import { test } from 'node:test';\ntest('a', () => {});\ntest('b', () => { throw new Error('b must not run'); });\n");
    for (const pattern of ['^a$', '/^A$/i']) {
      const r = runTool('test.mjs', [file, '--test-name-pattern', pattern]);
      assert.equal(r.status, 0, `${pattern}\n${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /ℹ tests 1\b/, pattern);
      assert.match(r.stdout, /ℹ pass 1\b/, pattern);
    }
  } finally { rmSync(dir, rmOpts); }
});

test('sumTimings: rows in the order asked, the total rounded to 0.01 s', async () => {
  const { sumTimings } = await import('../tools/test-timings-merge.mjs');
  assert.equal(typeof sumTimings, 'function', 'tools/test-timings-merge.mjs exports sumTimings(measured, files)');
  assert.deepEqual(
    sumTimings([{ 'test/a.test.mjs': 0.1, 'test/other.test.mjs': 9 }, { 'test/b.test.mjs': 0.2 }], ['test/b.test.mjs', 'test/a.test.mjs']),
    { rows: [{ file: 'test/b.test.mjs', seconds: 0.2 }, { file: 'test/a.test.mjs', seconds: 0.1 }], total: 0.3, missing: [], duplicated: [] },
  );
});

test('sumTimings: a file with no timing is missing, a file timed twice is duplicated', async () => {
  const { sumTimings } = await import('../tools/test-timings-merge.mjs');
  assert.equal(typeof sumTimings, 'function', 'tools/test-timings-merge.mjs exports sumTimings(measured, files)');
  const gone = sumTimings([{ 'test/a.test.mjs': 1.5 }], ['test/x.test.mjs', 'test/a.test.mjs', 'test/y.test.mjs']);
  assert.deepEqual(gone.rows, [{ file: 'test/x.test.mjs', seconds: null }, { file: 'test/a.test.mjs', seconds: 1.5 }, { file: 'test/y.test.mjs', seconds: null }]);
  assert.equal(gone.total, 1.5);
  assert.deepEqual(gone.missing, ['test/x.test.mjs', 'test/y.test.mjs']);
  assert.deepEqual(gone.duplicated, []);
  const twice = sumTimings([{ 'test/a.test.mjs': 1 }, { 'test/a.test.mjs': 2 }], ['test/a.test.mjs']);
  assert.deepEqual(twice.duplicated, ['test/a.test.mjs']);
  assert.deepEqual(twice.missing, []);
});

test('test-timings-merge --sum: prints the table and exits 0, 1 or 2, and never writes test/timings.json', () => {
  const dir = tmpDir('worca-cc-timings-sum-');
  const timingsFile = new URL('./timings.json', import.meta.url);
  const before = readFileSync(timingsFile);
  const one = 'test/ui-one-model.test.mjs';
  const two = 'test/ui-history-shipit.test.mjs';
  try {
    mkdirSync(join(dir, 'test-timings-fast-1'));
    mkdirSync(join(dir, 'test-timings-fast-2'));
    writeFileSync(join(dir, 'test-timings-fast-1', 'fast-1.json'), JSON.stringify({ [one]: 1.5 }));
    writeFileSync(join(dir, 'test-timings-fast-2', 'fast-2.json'), JSON.stringify({ [two]: 2.25 }));
    const sum = (...args) => runTool('test-timings-merge.mjs', ['--sum', ...args]);

    const ok = sum(`${one},${two}`, dir);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const table = ok.stdout.split('\n').filter((l) => l.startsWith('|'));
    const at = (name) => table.findIndex((l) => l.includes(name));
    assert.match(table[at(one)] ?? '', /\|\s*test\/ui-one-model\.test\.mjs\s*\|\s*1\.50?\s*\|/, ok.stdout);
    assert.match(table[at(two)] ?? '', /\|\s*test\/ui-history-shipit\.test\.mjs\s*\|\s*2\.25\s*\|/, ok.stdout);
    assert.match(table[at('Total')] ?? '', /\|\s*Total\s*\|\s*3\.75\s*\|/, ok.stdout);
    assert.ok(at(one) < at(two) && at(two) < at('Total'), ok.stdout);

    const missing = sum(`${one},${two},test/ui-workflows-app.test.mjs,test/ui-running-detail.test.mjs`, dir);
    assert.equal(missing.status, 1, missing.stdout + missing.stderr);
    const named = (missing.stdout + missing.stderr).split('\n').filter((l) => l.includes('has no timing in the given files'));
    assert.deepEqual(named.map((l) => l.trim()).sort(), [
      'test/ui-running-detail.test.mjs has no timing in the given files',
      'test/ui-workflows-app.test.mjs has no timing in the given files',
    ]);

    writeFileSync(join(dir, 'test-timings-fast-2', 'again.json'), JSON.stringify({ [one]: 4 }));
    const twice = sum(one, dir);
    assert.equal(twice.status, 1, twice.stdout + twice.stderr);
    assert.match(twice.stdout + twice.stderr, /test\/ui-one-model\.test\.mjs appears in 2 timing files/);

    assert.equal(sum().status, 2, 'no list');
    assert.equal(sum(one).status, 2, 'no timing files');
    assert.ok(readFileSync(timingsFile).equals(before), '--sum never writes test/timings.json');
  } finally {
    if (!readFileSync(timingsFile).equals(before)) writeFileSync(timingsFile, before);
    rmSync(dir, rmOpts);
  }
});

// ── the queue and the relaunch guard, end to end: a locked run (CI and WORCA_TEST_NO_LOCK cleared, or the row proves
// nothing: see needsFullSuiteLock) on a throwaway root, with its own lock file ────────────────────────────────────
const lastLine = (stdout) => stdout.trimEnd().split('\n').at(-1);
const lockedEnv = (lockFile, x = {}) => ({ WORCA_TEST_NO_LOCK: undefined, CI: undefined, WORCA_TEST_LOCK_FILE: lockFile, ...x });

test('a full suite that cannot get the lock in time exits 3 and starts no test process', () => {
  const side = tmpDir('worca-cc-runner-queue-');
  try {
    const lock = join(side, 'l.lock');
    const marker = join(side, 'marker');
    writeFileSync(lock, JSON.stringify({ pid: process.ppid, cwd: '/other', at: Date.now() }));
    runnerRepo(({ root, node }) => {
      writeFileSync(join(root, 'test', 'mark.test.mjs'), `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nimport { test } from 'node:test';\ntest('ok', () => {});\n`);
      const r = node('test.mjs', [], lockedEnv(lock, { WORCA_TEST_LOCK_WAIT_MIN: '0' }));
      assert.equal(r.status, 3, r.stdout + r.stderr);
      assert.match(lastLine(r.stdout), /^test run: QUEUE TIMEOUT · phase queue · full suite, 2 files · exit 3 — /);
      assert.match(lastLine(r.stdout), /pid \d+ in \/other/);
      assert.match(lastLine(r.stdout), /no test ran/);
      assert.equal(existsSync(marker), false, 'no test file was loaded');
      assert.equal(JSON.parse(readFileSync(lock, 'utf8')).pid, process.ppid, 'the holder keeps its lock');
      assert.equal(existsSync(join(root, '.worca-cc-test')), false, 'the shared test home is never wiped before the lock is ours');
      assert.equal(existsSync(join(side, 'l.timeouts.json')), false, 'a queue timeout writes no relaunch record');
      // A junk wait is a usage error, before any wait.
      const bad = node('test.mjs', [], lockedEnv(lock, { WORCA_TEST_LOCK_WAIT_MIN: 'soon' }));
      assert.equal(bad.status, 2, bad.stdout + bad.stderr);
      assert.match(bad.stderr, /WORCA_TEST_LOCK_WAIT_MIN must be a number of minutes, 0 or more \(got "soon"\)/);
      assert.ok(!/^test run: /m.test(bad.stdout), 'a usage error prints no summary');
    }, { tests: ['test/ok.test.mjs'], timings: {} });
  } finally { rmSync(side, rmOpts); }
});

// A committed git checkout whose suite holds a file that never ends; each load of it appends one byte to `marker`.
const hangingCheckout = (root, marker) => {
  writeFileSync(join(root, 'test', 'hang.test.mjs'), `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(marker)}, 'x');\nimport { test } from 'node:test';\ntest('never ends', async () => { await new Promise(() => setInterval(() => {}, 1000)); });\n`);
  writeFileSync(join(root, '.gitignore'), '.worca-cc-test/\n');
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' });
  assert.equal(git('init', '-q').status, 0);
  assert.equal(git('add', '-A').status, 0);
  assert.equal(git('commit', '-q', '-m', 'fixture').status, 0);
};
const until = async (ok, what, ms = 20_000) => {
  for (const end = Date.now() + ms; !ok();) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('a full suite that timed out is refused when relaunched unchanged, and runs with --rerun-after-timeout', () => {
  const side = tmpDir('worca-cc-runner-relaunch-');
  try {
    const lock = join(side, 'l.lock');
    const records = join(side, 'l.timeouts.json');
    const marker = join(side, 'marker');
    const loads = () => (existsSync(marker) ? readFileSync(marker, 'utf8').length : 0);
    runnerRepo(({ root, node }) => {
      hangingCheckout(root, marker);

      const r1 = node('test.mjs', [], lockedEnv(lock, { WORCA_TEST_SUITE_TIMEOUT_MIN: '0.05' }));
      assert.equal(r1.status, 4, r1.stdout + r1.stderr);
      assert.match(lastLine(r1.stdout), /^test run: RUN TIMEOUT · phase run · full suite, 2 files · exit 4 — /);
      assert.match(lastLine(r1.stdout), /1 of 2 files did not finish: test\/hang\.test\.mjs/);
      const rec = JSON.parse(readFileSync(records, 'utf8'));
      const mine = rec.entries[`${realpathSync(root)}#all`];
      assert.ok(mine, JSON.stringify(rec));
      assert.deepEqual(mine.unfinished, ['test/hang.test.mjs']);
      assert.equal(mine.total, 2);
      assert.equal(mine.limitMin, 0.05);
      assert.equal(existsSync(lock), false, 'the lock is released after the run');
      const after1 = loads();
      assert.equal(after1, 1);

      // A raised limit is not new evidence: still refused, before any wait or test process.
      const r2 = node('test.mjs', [], lockedEnv(lock, { WORCA_TEST_SUITE_TIMEOUT_MIN: '0.06', WORCA_TEST_LOCK_WAIT_MIN: '7' }));
      assert.equal(r2.status, 5, r2.stdout + r2.stderr);
      assert.match(lastLine(r2.stdout), /^test run: REFUSED · phase preflight · full suite, 2 files · exit 5 — /);
      assert.match(lastLine(r2.stdout), /test\/hang\.test\.mjs/);
      assert.match(lastLine(r2.stdout), /--rerun-after-timeout/);
      assert.equal(loads(), after1, 'no test process started');
      assert.equal(existsSync(lock), false, 'a refusal never takes the lock');
      // A junk wait is still a usage error when a record matches: the env is read before the records.
      const junk = node('test.mjs', [], lockedEnv(lock, { WORCA_TEST_LOCK_WAIT_MIN: 'soon' }));
      assert.equal(junk.status, 2, junk.stdout + junk.stderr);
      assert.match(junk.stderr, /WORCA_TEST_LOCK_WAIT_MIN must be a number of minutes/);

      const r3 = node('test.mjs', ['--rerun-after-timeout'], lockedEnv(lock, { WORCA_TEST_SUITE_TIMEOUT_MIN: '0.05' }));
      assert.equal(r3.status, 4, r3.stdout + r3.stderr);
      assert.match(r3.stdout, /on purpose/, 'says the earlier timeout is re-run on purpose');
      assert.equal(loads(), after1 + 1, 'it ran');
    }, { tests: ['test/ok.test.mjs'], timings: {} });
  } finally { rmSync(side, rmOpts); }
});

test('a suite that queued behind the run that timed out is refused once the lock is its own (the records are read again after the wait)', async () => {
  const side = tmpDir('worca-cc-runner-queued-');
  try {
    const lock = join(side, 'l.lock');
    const marker = join(side, 'marker');
    const loads = () => (existsSync(marker) ? readFileSync(marker, 'utf8').length : 0);
    await runnerRepo(async ({ root, start }) => {
      hangingCheckout(root, marker);
      const x = start('test.mjs', [], lockedEnv(lock, { WORCA_TEST_SUITE_TIMEOUT_MIN: '0.05' }));
      await until(() => existsSync(lock), 'run X to take the lock');
      // Y finds no record at preflight (X is still running) and queues behind X.
      const y = start('test.mjs', [], lockedEnv(lock, { WORCA_TEST_SUITE_TIMEOUT_MIN: '0.05', WORCA_TEST_LOCK_WAIT_MIN: '1' }));
      const [rx, ry] = await Promise.all([x.done, y.done]);
      assert.equal(rx.status, 4, rx.stdout + rx.stderr);
      assert.match(ry.stdout, /^waiting up to 1 min /m, 'Y waited in the queue: the interleaving happened');
      assert.equal(ry.status, 5, ry.stdout + ry.stderr);
      assert.match(lastLine(ry.stdout), /^test run: REFUSED · phase queue · full suite, 2 files · exit 5 — /);
      assert.match(lastLine(ry.stdout), /test\/hang\.test\.mjs/);
      assert.equal(loads(), 1, 'the hanging file was loaded once, by X only');
      assert.equal(existsSync(lock), false, 'Y releases the lock it took');
    }, { tests: ['test/ok.test.mjs'], timings: {} });
  } finally { rmSync(side, rmOpts); }
});

test('SIGTERM in the queue ends the run with 143 and its summary line, and leaves the holder\'s lock alone', async () => {
  const side = tmpDir('worca-cc-runner-queue-signal-');
  try {
    const lock = join(side, 'l.lock');
    const held = JSON.stringify({ pid: process.ppid, cwd: '/other', at: Date.now() });
    writeFileSync(lock, held);
    await runnerRepo(async ({ start }) => {
      const r = start('test.mjs', [], lockedEnv(lock, { WORCA_TEST_LOCK_WAIT_MIN: '1' }));
      await until(() => /^waiting up to 1 min /m.test(r.seen()), 'the queue line');
      r.child.kill('SIGTERM');
      const done = await r.done;
      assert.equal(done.status, 143, done.stdout + done.stderr);
      assert.equal(lastLine(done.stdout), 'test run: INTERRUPTED (SIGTERM) · phase queue · full suite, 1 file · exit 143 — no test ran');
      assert.equal(readFileSync(lock, 'utf8'), held, 'the holder keeps its lock');
    }, { tests: ['test/ok.test.mjs'], timings: {} });
  } finally { rmSync(side, rmOpts); }
});
