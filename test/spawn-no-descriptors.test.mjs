// test/spawn-no-descriptors.test.mjs — out of file handles, a program cannot start and its child has no streams.
// Every spawn of the server answers that with its own error: a throw on `child.stdout` would also leave the child's
// 'error' event unheard, which ends the process. The chat worker and the plugin call have their rows in
// channel-host.test.mjs and plugin-shim.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRows } from './helpers/rows.mjs';
import { childWithoutStreams, withNoDescriptors } from './helpers/no-descriptors.mjs';
import { templateRepo } from './helpers/git-dir.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { runGit } from '../src/core/git-run.mjs';
import { superviseSpawn } from '../src/core/engines/spawn.mjs';
import { spawnScript } from '../src/core/graph/script-runner.mjs';
import { spawnActionProcess } from '../src/core/actions/spawn.mjs';
import { runWithInput } from '../src/core/secrets/wsl-dpapi.mjs';
import { evaluatePac } from '../src/core/pac-eval.mjs';
import { renderFilmJob } from '../src/core/design/film-capture.mjs';
import { createChatLinks } from '../src/core/chat-links.mjs';
import { dockerCliRunner, dockerClient } from '../src/core/exec-env/backends/docker.mjs';
import { EgressRelay } from '../src/core/exec-env/backends/docker-egress.mjs';
import { probe } from '../src/core/mcp/test.mjs';

test('a spawn without streams is the caller\'s own error, never an unhandled one', async () => {
  const cwd = tmpdir();
  await checkRows([
    { name: 'git', run: async () => {
      const { result } = await withNoDescriptors(() => runGit(cwd, ['status'], { guard: false }));
      assert.deepEqual(result, { ok: false, stdout: '', stderr: 'spawn EMFILE', code: -1 });
    } },
    { name: 'an engine: the staging folder is cleaned up once', run: async () => {
      let cleaned = 0;
      const start = () => superviseSpawn({
        file: 'fake', args: [], displayBin: 'fake', cwd, env: undefined, stdin: 'hello', asAgent: false, stagedDir: null,
        cleanup: () => { cleaned += 1; }, onEvent: () => {}, onStdoutLine: () => {}, stdoutErrorDetail: () => '',
        classify: () => null, onDone: (code) => ({ code }),
      });
      await assert.rejects(withNoDescriptors(start), /Failed to spawn fake.*EMFILE/s);
      assert.equal(cleaned, 1);
    } },
    { name: 'a script of a workflow', run: () => assert.rejects(withNoDescriptors(() => spawnScript({
      file: 'fake', args: [], cwd, env: process.env, stdin: '{}', timeoutMs: 5000, onLine: () => {}, stdoutMode: 'frame',
    })), { code: 'EMFILE' }) },
    { name: 'an action: its child is given back, and the caller hears the error', run: async () => {
      const { result } = await withNoDescriptors(async () => {
        const child = spawnActionProcess({ command: 'true', cwd, env: process.env });
        return new Promise((done) => { child.once('error', done); });
      });
      assert.equal(result.code, 'EMFILE');
    } },
    { name: 'the Windows key store', run: async () => {
      const { result } = await withNoDescriptors(() => runWithInput('fake', [], { input: 'x' }));
      assert.deepEqual(result, { code: null, stdout: '' });
    } },
    { name: 'a PAC file', run: async () => {
      const { result } = await withNoDescriptors(() => evaluatePac('x', 'https://a.example/', { myIp: '10.0.0.1' }));
      assert.deepEqual(result, { error: 'the PAC file could not be evaluated' });
    } },
    { name: 'the sound of a film', run: () => assert.rejects(
      withNoDescriptors(() => renderFilmJob({ html: 'x', out: 'x', audio: 'x', mix: ['x'] }, { chrome: 'x', ffmpeg: 'x' })), { code: 'EMFILE' }) },
    { name: 'docker: a call, a file written and a command in the sandbox', run: async () => {
      const client = dockerClient(dockerCliRunner());
      await assert.rejects(withNoDescriptors(() => client.countRunning()), /EMFILE/);
      await assert.rejects(withNoDescriptors(() => client.writeFile({ name: 'b', prefix: '' }, '/w/a', 'x')), /EMFILE/);
      await assert.rejects(withNoDescriptors(() => client.run({ name: 'b', prefix: '' }, 'true')), /EMFILE/);
    } },
    { name: 'the Test of an MCP server: it says why, and there is nothing to kill', run: async () => {
      const killed = [];
      await assert.rejects(probe({ command: 'fake', args: [], env: {} }, { spawnImpl: childWithoutStreams, timeoutMs: 5000, kill: (c) => killed.push(c) }),
        { message: 'the server could not start: spawn EMFILE' });
      assert.deepEqual(killed, []);
    } },
    { name: 'the network relay of a sandbox: the start fails at once and nothing is left open', run: async () => {
      const relay = new EgressRelay({ exec: async () => childWithoutStreams() });
      await assert.rejects(relay.start(), /could not start.*EMFILE/);
      assert.equal(relay.server, null);
      assert.equal(relay.alive, false);
    } },
  ]);
});

test('a chat link to a file on a branch is no link when git cannot start for it', async () => {
  const repo = templateRepo('no-descriptors-links', { branch: 'main', user: true, files: { 'src/a.js': 'x\n' } });
  const root = { kind: 'branch', repoDir: repo, ref: 'refs/heads/main', root: 'run:abcd1234', member: null, label: 'run' };
  const { result, hits } = await withNoDescriptors(() => createChatLinks().resolve([root], ['src/a.js']), (_f, args) => args[0] === 'cat-file' && args[1] === 'blob');
  assert.equal(hits, 1);
  assert.deepEqual(result['src/a.js'], { ok: false });
});

test('a real process that is out of file handles goes on after a git call', { skip: process.platform === 'win32' ? 'no ulimit' : false }, () => {
  const file = join(tmpDir('no-descriptors-'), 'probe.mjs');
  writeFileSync(file, `import { openSync, closeSync } from 'node:fs';
import { runGit } from ${JSON.stringify(new URL('../src/core/git-run.mjs', import.meta.url).href)};
await runGit('/', ['--version'], { guard: false });
const held = [];
try { for (;;) held.push(openSync('/dev/null', 'r')); } catch (e) { if (e.code !== 'EMFILE') throw e; }
const r = await runGit('/', ['--version'], { guard: false });
for (const fd of held) closeSync(fd);
const after = await runGit('/', ['--version'], { guard: false });
console.log(JSON.stringify({ r, after: after.ok }));
`);
  const p = spawnSync('sh', ['-c', 'ulimit -n 128 && exec "$0" "$1"', process.execPath, file], { encoding: 'utf8' });
  assert.equal(p.status, 0, p.stderr);
  const { r, after } = JSON.parse(p.stdout);
  assert.equal(r.ok, false);
  assert.match(r.stderr, /EMFILE/);
  assert.equal(after, true);
});
