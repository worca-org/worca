import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync, realpathSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluateFileRead, guardDecisionsCover } from '../src/core/file-read-guard.mjs';
import { runClaude } from '../src/core/claude-runner.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const POSIX = { skip: process.platform === 'win32' ? 'symlinks and the fake claude shim are POSIX' : false };
const dirs = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = realpathSync.native(tmpDir('att-read-guard-')); dirs.push(d); return d; };
const same = (p) => p;
const spy = (impl = same) => { const calls = []; const f = (p) => { calls.push(p); return impl(p); }; f.calls = calls; return f; };
const read = (file_path, extra = {}) => ({ tool_name: 'Read', tool_input: { file_path }, ...extra });

test('POSIX forms: the copy is allowed; a sibling, a .. step, another absolute path, a relative path are refused unread', () => {
  const real = spy();
  const o = { platform: 'linux', real };
  const copy = '/w/tmp/requirements/att-read-0a1b2c3d/ratt_0123456789ab.pdf';
  assert.equal(evaluateFileRead(read(copy), copy, o), null);
  assert.equal(evaluateFileRead(read('/w/tmp/requirements/att-read-0a1b2c3d/./ratt_0123456789ab.pdf'), copy, o), null, 'the same file');
  assert.equal(evaluateFileRead(read('/w/tmp//requirements/att-read-0a1b2c3d/ratt_0123456789ab.pdf'), copy, o), null, 'a doubled slash');
  const refused = ['/w/tmp/requirements/att-read-0a1b2c3d/other.pdf', '/w/tmp/requirements/att-read-0a1b2c3d/../../settings.json',
    '/w/tmp/requirements/x/../att-read-0a1b2c3d/ratt_0123456789ab.pdf', '/home/me/.aws/credentials', '/proc/self/environ',
    '/net/host/share/x', '/W/tmp/requirements/att-read-0a1b2c3d/ratt_0123456789ab.pdf', 'ratt_0123456789ab.pdf', './ratt_0123456789ab.pdf'];
  for (const p of refused) assert.ok(evaluateFileRead(read(p), copy, o), p);
  assert.ok(evaluateFileRead(read('ratt_0123456789ab.pdf', { cwd: '/w/tmp/requirements/att-read-0a1b2c3d' }), copy, o), 'relative: refused, cwd or not');
  for (const p of refused) assert.equal(real.calls.includes(p), false, `never touched: ${p}`);
});

test('Windows forms: either separator, any case, the /c/ form; UNC, device, 8.3, a trailing dot and a .. step refused unread', () => {
  const real = spy();
  const o = { platform: 'win32', real };
  const copy = 'C:\\Users\\me\\.worca-cc\\tmp\\requirements\\att-read-0a1b2c3d\\ratt_0123456789ab.pdf';
  for (const p of [copy, 'c:/users/ME/.worca-cc/tmp/requirements/att-read-0a1b2c3d/RATT_0123456789AB.pdf',
    '/c/Users/me/.worca-cc/tmp/requirements/att-read-0a1b2c3d/ratt_0123456789ab.pdf']) {
    assert.equal(evaluateFileRead(read(p), copy, o), null, p);
  }
  const refused = ['D:\\Users\\me\\.worca-cc\\tmp\\requirements\\att-read-0a1b2c3d\\ratt_0123456789ab.pdf', 'C:\\Users\\me\\.ssh\\id_rsa',
    'C:\\Users\\me\\.worca-cc\\tmp\\requirements\\att-read-0a1b2c3d\\..\\..\\..\\settings.json',
    'C:\\Users\\me\\.worca-cc\\tmp\\requirements\\x\\..\\att-read-0a1b2c3d\\ratt_0123456789ab.pdf',
    '\\\\localhost\\C$\\Users\\me\\.worca-cc\\tmp\\requirements\\att-read-0a1b2c3d\\ratt_0123456789ab.pdf',
    '\\\\attacker.example\\share\\x.pdf', '//attacker.example/share/x.pdf',
    '\\\\?\\C:\\Users\\me\\.worca-cc\\tmp\\requirements\\att-read-0a1b2c3d\\ratt_0123456789ab.pdf',
    '\\\\.\\C:\\Users\\me\\.worca-cc\\tmp\\requirements\\att-read-0a1b2c3d\\ratt_0123456789ab.pdf', '\\\\.\\pipe\\x',
    'C:\\Users\\me\\.WORCA~1\\tmp\\requirements\\att-read-0a1b2c3d\\ratt_0123456789ab.pdf',
    `${copy}.`, `${copy} `, `${copy}::$DATA`, '\\Users\\me\\.worca-cc\\tmp\\requirements\\att-read-0a1b2c3d\\ratt_0123456789ab.pdf',
    'C:Users\\me\\x.pdf', 'ratt_0123456789ab.pdf'];
  for (const p of refused) assert.ok(evaluateFileRead(read(p), copy, o), p);
  for (const p of refused) assert.equal(real.calls.includes(p), false, `never touched: ${p}`);
});

const CLI = fileURLToPath(new URL('../src/core/file-read-guard-cli.mjs', import.meta.url));
const runHook = (allowed, payload, { args = [], env = process.env, nodeArgs = [], script = CLI } = {}) => spawnSync(process.execPath,
  [...nodeArgs, script, ...(allowed === undefined ? [] : [allowed]), ...args],
  { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8', env, timeout: 30_000 });

test('the hook CLI: exit 0 only for the copy; exit 2 with the reason for anything else, an unreadable payload or no allowed file', () => {
  const dir = tmp();
  const copy = join(dir, 'ratt_0123456789ab.pdf');
  writeFileSync(copy, 'x');
  assert.equal(runHook(copy, read(copy)).status, 0);
  const no = runHook(copy, read(join(dir, 'other.pdf')));
  assert.deepEqual([no.status, no.stderr.trim()], [2, 'file-read guard: this read may open only the attached file.']);
  assert.equal(runHook(copy, { tool_name: 'Grep', tool_input: { pattern: 'x', path: dir } }).status, 2);
  for (const bad of ['not json', '', 'null', '[]']) {
    const r = runHook(copy, bad);
    assert.equal(r.status, 2, JSON.stringify(bad));
    assert.match(r.stderr, /^file-read guard: /, JSON.stringify(bad));
  }
  assert.equal(runHook(undefined, read(copy)).status, 2, 'run without its allowed file, nothing is allowed');
  assert.equal(runHook('', read(copy)).status, 2);
});

test('runClaude returns the guard\'s decisions; they cover the stream\'s tool calls (fake claude runs the hook)', POSIX, async () => {
  const dir = tmp();
  const copy = join(dir, 'ratt_0123456789ab.pdf');
  writeFileSync(copy, 'x');
  const bin = join(dir, 'fake-claude.mjs');
  writeFileSync(bin, `#!${process.execPath}
import { spawnSync } from 'node:child_process';
const argv = process.argv.slice(2);
const settings = JSON.parse(argv[argv.indexOf('--settings') + 1]);
const { command } = settings.hooks.PreToolUse.find((h) => h.matcher === '*').hooks[0];
const calls = [{ id: 'tu_1', name: 'Read', input: { file_path: ${JSON.stringify(copy)} } }, { id: 'tu_2', name: 'Glob', input: { pattern: '*' } }];
const codes = calls.map((c) => spawnSync('sh', ['-c', command], { input: JSON.stringify({ tool_name: c.name, tool_input: c.input, tool_use_id: c.id }) }).status);
console.log(JSON.stringify({ type: 'assistant', message: { content: calls.map((c) => ({ type: 'tool_use', ...c })) } }));
console.log(JSON.stringify({ type: 'result', result: codes.join(','), total_cost_usd: 0 }));
`);
  chmodSync(bin, 0o755);
  const prev = { mock: process.env.WORCA_MOCK, orch: process.env.ORCH_MOCK, broker: process.env.WORCA_BROKER_URL };
  delete process.env.WORCA_MOCK; delete process.env.ORCH_MOCK; delete process.env.WORCA_BROKER_URL;
  const events = [];
  let res;
  try {
    res = await runClaude({ cwd: dir, prompt: 'hi', bin, readGuard: copy, onEvent: (e) => events.push(e) });
  } finally {
    for (const [k, v] of [['WORCA_MOCK', prev.mock], ['ORCH_MOCK', prev.orch], ['WORCA_BROKER_URL', prev.broker]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.equal(res.text, '0,2', 'the hook allowed the copy and refused the Glob');
  assert.deepEqual(res.readGuardDecisions, [
    { tool: 'Read', path: copy, decision: 'allow', id: 'tu_1' }, { tool: 'Glob', path: null, decision: 'deny', id: 'tu_2' }]);
  assert.equal(guardDecisionsCover(events, res.readGuardDecisions), true);
  assert.equal(guardDecisionsCover(events, res.readGuardDecisions.slice(0, 1)), false);
});
