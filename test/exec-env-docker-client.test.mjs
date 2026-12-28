import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { dockerClient, hardeningArgs, assertHardened, KEPT_CAPS, SANDBOX_USER, HELPER_USER, ROOT_USER, cliEnv } from '../src/core/exec-env/backends/docker.mjs';
import { createFakeDocker } from '../src/core/exec-env/backends/docker-fake.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after, 'worca-docker-client-home-');

const POSIX = { skip: process.platform === 'win32' ? 'the sandbox scripts are POSIX shell' : false };
const scratch = []; after(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = (p = 'worca-docker-client-') => { const d = tmpDir(p); scratch.push(d); return d; };

function stubRunner(reply = () => ({ code: 0 })) {
  const calls = [];
  return {
    calls, kind: 'docker', network: false, pathPrefix: () => '',
    spawn(args, { env = {}, stdin = false } = {}) {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough();
      const call = { args: [...args], env: { ...env }, input: null, killed: null };
      calls.push(call);
      child.kill = (sig) => { call.killed = sig; return true; };
      const answer = () => setImmediate(() => {
        const r = reply(call.args, call) || {};
        if (r.stdout) child.stdout.write(r.stdout);
        if (r.stderr) child.stderr.write(r.stderr);
        child.stdout.end(); child.stderr.end();
        setImmediate(() => child.emit('close', r.code ?? 0, null));
      });
      if (stdin) {
        const parts = [];
        child.stdin = new PassThrough();
        child.stdin.on('data', (d) => parts.push(Buffer.from(d)));
        child.stdin.on('end', () => { call.input = Buffer.concat(parts); answer(); });
      } else { child.stdin = null; answer(); }
      return child;
    },
  };
}
const box = { name: 'worca-r1-abc', prefix: '' };

test('hardening: no mount, no socket, no privilege; only CHOWN and DAC_OVERRIDE are kept', () => {
  const flags = hardeningArgs({ memory: '6g', cpus: 3, pids: 999, runtime: 'runsc' });
  assert.deepEqual(KEPT_CAPS, ['CHOWN', 'DAC_OVERRIDE']);
  assert.doesNotThrow(() => assertHardened(flags));
  const pair = (n, v) => flags.some((a, i) => a === n && flags[i + 1] === v);
  for (const [n, v] of [['--network', 'none'], ['--cap-drop', 'ALL'], ['--security-opt', 'no-new-privileges'], ['--pids-limit', '999'],
    ['--memory', '6g'], ['--memory-swap', '6g'], ['--cpus', '3'], ['--runtime', 'runsc'], ['--user', HELPER_USER], ['--ipc', 'private']]) {
    assert.ok(pair(n, v), `${n} ${v}`);
  }
  assert.ok(flags.includes('--init'));
  assert.equal(flags.filter((a) => a === '--cap-add').length, 2);
  assert.ok(!hardeningArgs().includes('--runtime'), 'no runtime unless one is set');
  for (const extra of [['-v', '/:/host'], ['--volume', '/x:/y'], ['--mount', 'type=bind,src=/,dst=/h'], ['--privileged'],
    ['--device', '/dev/kvm'], ['--pid', 'host'], ['--userns', 'host'], ['--volumes-from', 'x'], ['-p', '80:80'], ['--add-host', 'h:1.2.3.4'],
    ['--cap-add', 'SYS_ADMIN'], ['--cap-add', 'NET_ADMIN'], ['--security-opt', 'seccomp=unconfined'], ['--security-opt', 'apparmor=unconfined'],
    ['-e', 'X=/var/run/docker.sock'], ['--label', 'x=/run/docker.sock'], ['--group-add', 'docker'], ['--tmpfs', '/x']]) {
    assert.throws(() => assertHardened([...flags, ...extra]), /refusing to start a sandbox container/, extra.join(' '));
  }
  const without = (n) => { const f = [...flags]; const i = f.indexOf(n); f.splice(i, 2); return f; };
  assert.throws(() => assertHardened(without('--cap-drop')), /every capability/);
  assert.throws(() => assertHardened(without('--pids-limit')), /--pids-limit/);
  assert.throws(() => assertHardened(flags.map((a, i) => (flags[i - 1] === '--network' ? 'bridge' : a))), /network must be none/);
  assert.throws(() => assertHardened(flags.map((a, i) => (flags[i - 1] === '--user' ? '0:0' : a))), /must not run as root/);
});

test('run: the env goes as -e NAME with the value in the CLI env, never on the argv; exit codes and stdout', async () => {
  const r = stubRunner((args) => (args.includes('fail') ? { code: 3, stderr: 'boom\n', stdout: 'partial' } : { code: 0, stdout: 'ok\n' }));
  const client = dockerClient(r);
  const out = await client.run(box, 'echo ok', { cwd: '/w', env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1/x', MCPSECRET_A: 's3cret', PATH: '/evil', DOCKER_AUTH_TOKEN: 't', 'BAD NAME': 'x' } });
  assert.deepEqual(out, { exitCode: 0, stdout: 'ok\n', stderr: '' });
  const c = r.calls[0];
  assert.deepEqual(c.args.slice(0, 5), ['exec', '-u', SANDBOX_USER, '-e', 'HOME=/home/user']);
  assert.ok(c.args.includes('MCPSECRET_A') && c.env.MCPSECRET_A === 's3cret');
  assert.ok(!c.args.some((a) => a.includes('s3cret')), 'no value on the argv');
  assert.ok(c.args.includes('PATH=/evil'), 'a name the CLI reads itself goes on the argv');
  assert.ok(c.args.includes('DOCKER_AUTH_TOKEN') && c.env.DOCKER_AUTH_TOKEN === 't', 'a name the CLI does not read is passed like any other');
  assert.ok(!c.args.includes('BAD NAME'));
  const tail = c.args.slice(c.args.indexOf(box.name));
  assert.equal(tail[1], 'bash'); assert.equal(tail[2], '-c');
  assert.match(tail[4], /^worca-cmd:[0-9a-f]{24}$/); assert.equal(tail[5], '/w'); assert.equal(tail[6], 'echo ok');
  await assert.rejects(client.run(box, 'fail'), (e) => e.exitCode === 3 && /boom/.test(e.stderr) && client.classifyError(e) === null);
  const bg = await client.run(box, 'fail', { background: true });
  assert.equal(bg.pid, undefined, 'no host pid is handed out');
  await assert.rejects(bg.wait(), (e) => e.exitCode === 3);
  await client.run(box, 'x', { user: 'root' });
  assert.equal(r.calls.at(-1).args[2], ROOT_USER);
  await assert.rejects(client.run(box, 'x', { user: 'nobody' }), /unknown sandbox user/);
  assert.deepEqual(Object.keys(cliEnv({ PATH: '/b', DOCKER_HOST: 'unix:///x', ANTHROPIC_API_KEY: 'k', HOME: '/h' })).sort(), ['DOCKER_HOST', 'HOME', 'PATH']);
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn, ms = 5000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, 50)); } return true; };

test('kill() ends the command and its children INSIDE the container; stopping only the host side does not', POSIX, async () => {
  const fake = createFakeDocker({ root: tmp() });
  const client = dockerClient(fake.runner, { resources: {} });
  const h = await client.create({ environment: 'acme/tools:1', tags: { worca: '1' }, timeoutMs: 60_000 });
  const pids = join(h.pathPrefix, 'tmp');
  const cmd = (tag) => `echo $$ > ${pids}/${tag}-g; sleep 300 & echo $! > ${pids}/${tag}-a; (set -m; sleep 301 & echo $! > ${pids}/${tag}-b; wait) & sleep 302`;
  const read = (f) => Number(readFileSync(join(pids, f), 'utf8'));
  const started = (tag) => until(() => existsSync(join(pids, `${tag}-a`)) && existsSync(join(pids, `${tag}-b`)));

  const naive = await client.run(h.box, cmd('n'), { background: true });
  assert.ok(await started('n'));
  const execs = [...fake.containers.get(h.id).children];
  for (const c of execs) c.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(alive(read('n-a')) && alive(read('n-b')), 'the processes outlive the host side');
  await naive.kill();

  const handle = await client.run(h.box, cmd('k'), { background: true });
  assert.ok(await started('k'));
  const [a, b] = [read('k-a'), read('k-b')];
  assert.ok(alive(a) && alive(b));
  assert.equal(await handle.kill(), true);
  assert.ok(await until(() => !alive(a) && !alive(b)), 'kill() ended the child and the grandchild in its own group');
  await assert.rejects(handle.wait(), (e) => e.exitCode === 137);
  const k = fake.calls.find((c) => c.includes('worca-kill'));
  assert.ok(k.includes(SANDBOX_USER), 'the kill runs as the command\'s own user');
  if (existsSync('/proc/self')) assert.ok(await until(() => !alive(read('n-a')) && !alive(read('n-b'))), 'the naive one is gone after its own kill()');
  for (const p of [-read('n-g'), read('n-b')]) { try { process.kill(p, 'SIGKILL'); } catch {} }
  await client.remove(h.id);
});

