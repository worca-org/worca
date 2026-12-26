import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import net from 'node:net';
import { ActionRegistry, reapOrphans, busyRunIdsFromPidFile } from '../src/core/actions/registry.mjs';
import { runStack } from '../src/core/actions/stack.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const dir = tmpDir('act-reg-');
const server = join(dir, 'srv.mjs');
writeFileSync(server, `import http from 'node:http';
  http.createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT), '127.0.0.1', () => console.log('listening ' + process.env.PORT));`);
const deaf = join(dir, 'deaf.mjs');
writeFileSync(deaf, 'setInterval(() => {}, 1000);');
const node = `"${process.execPath}"`;
const reg = new ActionRegistry({ pidFile: join(dir, 'live.json'), portRange: () => ({ low: 4460, high: 4499 }) });
after(() => reg.stopAll());

const spec = (over) => ({ runId: 'ab12cd34', member: 'web-5e6f7a8b', worktreeDir: dir, branch: 'worca-cc/x',
  action: { id: 'run', label: 'Run', kind: 'service', cmd: `${node} "${server}"`, cwd: '.',
    env: [{ name: 'PORT', type: 'port', value: 'auto' }], openUrl: 'http://localhost:{PORT}',
    ready: { kind: 'port', port: 'PORT', timeoutMs: 10000 } }, ...over });
const DEAF = { ...spec().action, cmd: `${node} "${deaf}"`, ready: { kind: 'immediate' } };
const task = (cmd) => ({ id: 'test', label: 'Test', kind: 'task', cmd, cwd: '.', env: [], openUrl: null, ready: { kind: 'immediate' } });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('service gets an auto port, becomes ready, exposes its url, stops', async () => {
  const snap = await reg.start(spec());
  const ready = await reg.waitFor(snap.instanceId, (s) => s.status === 'ready');
  assert.ok(ready.ports.PORT >= 4460 && ready.ports.PORT <= 4499);
  assert.equal(ready.url, `http://localhost:${ready.ports.PORT}`);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'live.json'), 'utf8')).map((e) => e.instanceId), [snap.instanceId]);
  await reg.stop(snap.instanceId);
  assert.equal(reg.get(snap.instanceId).status, 'stopped');
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'live.json'), 'utf8')), []);
});

test('auto never hands out a port held by another running action', async () => {
  const a = await reg.start(spec({ member: 'a-11111111' }));
  const b = await reg.start(spec({ member: 'b-22222222' }));
  assert.notEqual(reg.get(a.instanceId).ports.PORT, reg.get(b.instanceId).ports.PORT);
  await reg.stopAll();
});

test('typed port held by another action warns', async () => {
  const a = await reg.start(spec({ member: 'a-11111111' }));
  const held = reg.get(a.instanceId).ports.PORT;
  const b = await reg.start(spec({ member: 'b-22222222', action: { ...spec().action, env: [{ name: 'PORT', type: 'port', value: held }] } }));
  assert.match(b.warnings.join(' '), new RegExp(`${held}.*already`));
  await reg.stopAll();
});

test('port ready check accepts a service that listens on ::1 only', async (t) => {
  const v6 = join(dir, 'v6.mjs');
  writeFileSync(v6, `import http from 'node:http';
    http.createServer((q, s) => s.end('ok')).listen(Number(process.env.PORT), '::1').on('error', () => process.exit(9));`);
  const s = await reg.start(spec({ member: 'v-66666666', action: { ...spec().action, cmd: `${node} "${v6}"` } }));
  const r = await reg.waitFor(s.instanceId, (x) => x.status === 'ready' || x.readyError || x.status === 'exited');
  if (r.status === 'exited' && r.exitCode === 9) { await reg.stop(s.instanceId); return t.skip('no IPv6 loopback on this host'); }
  assert.equal(r.status, 'ready');
  await reg.stop(s.instanceId);
});

test('port ready check times out with a readable message, service keeps running', async () => {
  const s = await reg.start(spec({ action: { ...spec().action, cmd: `${node} "${deaf}"`, ready: { kind: 'port', port: 'PORT', timeoutMs: 1000 } } }));
  const r = await reg.waitFor(s.instanceId, (x) => x.readyError);
  assert.match(r.readyError, /never listened on port \d+ that Worca gave it \(PORT\)/);
  assert.equal(r.status, 'running');
  await reg.stop(s.instanceId);
});

test('task reports exit code; re-run replaces the finished instance', async () => {
  const f = join(dir, 'fail.mjs'); writeFileSync(f, 'console.log("x"); process.exit(2)');
  const t = { action: { id: 'test', label: 'Test', kind: 'task', cmd: `${node} "${f}"`, cwd: '.', env: [], openUrl: null, ready: { kind: 'immediate' } } };
  const s1 = await reg.start(spec(t));
  const done = await reg.waitFor(s1.instanceId, (x) => x.status === 'exited');
  assert.equal(done.exitCode, 2);
  const s2 = await reg.start(spec(t));
  assert.equal(s2.instanceId, s1.instanceId);
  assert.notEqual(s2.startedAt, done.startedAt);
});

test('concurrent starts neither crash nor share a port; a duplicate start is idempotent', async () => {
  const [a, b, a2] = await Promise.all([
    reg.start(spec({ member: 'a-11111111' })), reg.start(spec({ member: 'b-22222222' })), reg.start(spec({ member: 'a-11111111' }))]);
  assert.equal(a2.instanceId, a.instanceId);
  assert.equal(a2.alreadyActive, true);
  assert.notEqual(reg.get(a.instanceId).ports.PORT, reg.get(b.instanceId).ports.PORT);
  assert.equal(reg.list().filter((s) => s.instanceId === a.instanceId).length, 1);
  await reg.stopAll();
});

test('two starts at once get two ports even when every port looks free to both', async (t) => {
  t.mock.method(net.Server.prototype, 'listen', function (_opts, listening) { process.nextTick(listening); return this; });
  const started = await Promise.all(['a-11111111', 'b-22222222'].map((member) => reg.start(spec({ member, action: DEAF }))));
  assert.deepEqual(started.map((s) => s.ports.PORT), [4460, 4461]);
  await reg.stopAll();
});

test('a start that found no free port does not make the next start fail', async () => {
  let range = { low: 4460, high: 4459 };
  const own = new ActionRegistry({ portRange: () => range });
  await assert.rejects(own.start(spec({ action: DEAF })), { code: 'PORTS_EXHAUSTED' });
  range = { low: 4460, high: 4499 };
  assert.equal((await own.start(spec({ action: DEAF }))).status, 'ready');
  await own.stopAll();
});

test('a stop during a start leaves no process behind', async (t) => {
  const starting = reg.start(spec({ member: 's-77777777', action: DEAF }));
  assert.equal(await reg.stop('act:ab12cd34:s-77777777:run'), true);
  const { pid } = await starting;
  t.after(() => { if (alive(pid)) process.kill(-pid, 'SIGKILL'); });
  assert.equal(alive(pid), false);
});

test('a stopped task never counts as passed, even when its process exits 0: its stack does not go on',
  { skip: process.platform === 'win32' ? 'a stop signal is POSIX' : false }, async () => {
    const cmds = { 'a-11111111': "trap 'exit 0' TERM; echo up; while :; do sleep 0.01; done", 'b-22222222': 'exit 0' };
    const up = new Promise((resolve) => { reg.on('line', ({ text }) => { if (text === 'up') resolve(); }); });
    const ran = runStack({ runId: 'ab12cd34', aliases: {}, registry: reg,
      stack: { id: 'ci', kind: 'task', steps: Object.keys(cmds).map((member) => ({ member, action: 'test', env: [] })) },
      resolveStep: ({ member }) => ({ worktreeDir: dir, branch: 'x', action: task(cmds[member]) }) });
    await up;
    await reg.stop('act:ab12cd34:a-11111111:test');
    assert.equal((await ran).status, 'failed');
    assert.equal(reg.get('act:ab12cd34:b-22222222:test'), null);
  });

test('an action runs to its end when its pid file cannot be written', async () => {
  const own = new ActionRegistry({ pidFile: join(server, 'live.json') });
  const { instanceId } = await own.start(spec({ action: task('exit 0') }));
  assert.equal((await own.waitFor(instanceId, (s) => s.status === 'exited')).exitCode, 0);
});

test('an escaping cwd is refused before anything is reserved', async () => {
  await assert.rejects(reg.start(spec({ member: 'c-33333333', action: { ...spec().action, cwd: '../x' } })), /inside the worktree/);
  assert.equal(reg.get('act:ab12cd34:c-33333333:run'), null);
  assert.equal(reg.heldPorts().size, 0);
});

test('busyRunIdsFromPidFile reads live rows only', () => {
  const f = join(dir, 'busy.json');
  writeFileSync(f, JSON.stringify([{ pid: 1, ownerPid: process.pid, instanceId: 'act:r1:m:run' }, { pid: 2, ownerPid: 999999, instanceId: 'act:r2:m:run' }]));
  assert.deepEqual([...busyRunIdsFromPidFile(f, { isAlive: (p) => p !== 999999 })], ['r1']);
});

test('reapOrphans kills entries whose owner is dead and clears the file', async () => {
  const killed = [];
  const file = join(dir, 'orph.json');
  writeFileSync(file, JSON.stringify([{ pid: 111, ownerPid: 999999, instanceId: 'act:x:y:z' }, { pid: 222, ownerPid: process.pid, instanceId: 'act:x:y:w' }]));
  const n = await reapOrphans({ pidFile: file, isAlive: (pid) => pid !== 999999, isGroupLeader: async () => true, kill: (pid) => killed.push(pid) });
  assert.equal(n, 1);
  assert.deepEqual(killed, [111]);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).map((e) => e.pid), [222]);
});

test('reapOrphans leaves the services of another running server alone', async () => {
  const file = join(dir, 'other-server.json');
  const rows = [{ pid: 333, ownerPid: 444, instanceId: 'act:x:y:z' }];
  writeFileSync(file, JSON.stringify(rows));
  const kill = () => assert.fail('killed a service in use');
  assert.equal(await reapOrphans({ pidFile: file, isAlive: () => true, isGroupLeader: async () => true, kill }), 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), rows);
});
