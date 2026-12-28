import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { rm, readFile } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { useTempHome } from './helpers/temp-home.mjs';
import { UI_HEALTH_NAME, probeUi, waitForUiState } from '../src/core/ui-instance.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '..', 'src', 'cli', 'worca-cc.mjs');

useTempHome(after);

const created = [];
async function freshHome() {
  const dir = tmpDir('worca-cc-cli-ui-');
  created.push(dir);
  return dir;
}
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

function run(args, { home, extraEnv } = {}) {
  return new Promise((res) => {
    const env = { ...process.env, ...(extraEnv || {}) };
    if (home) env.WORCA_HOME = home;
    const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('exit', (code) => res({ code, stdout, stderr }));
  });
}

function runDetachedCli(args, { home, extraEnv } = {}) {
  const env = { ...process.env, ...(extraEnv || {}) };
  if (home) env.WORCA_HOME = home;
  const child = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const exited = new Promise((res) => child.on('exit', (code) => res(code)));
  return { child, exited, out: () => stdout, err: () => stderr };
}

async function serve(handler) {
  const srv = http.createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, port: srv.address().port, close: () => new Promise((r) => srv.close(r)) };
}
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
async function freePort() { const { port, close } = await serve(() => {}); await close(); return port; }

test('ui stop without --port never signals a Worca UI this WORCA_HOME did not start', { skip: process.platform === 'win32' && 'signal semantics differ on Windows' }, async () => {
  const bystander = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  let signalled = null;
  bystander.on('exit', (_c, sig) => { signalled = sig || 'exited'; });
  const { port, close } = await serve((req, res) => {
    if (req.url === '/api/health') return json(res, 200, { name: UI_HEALTH_NAME, version: '1.0.0', pid: bystander.pid });
    json(res, 401, {});
  });
  try {
    const home = await freshHome();
    const r = await run(['ui', 'stop'], { home, extraEnv: { PORT: String(port) } });
    assert.equal(r.code, 1, r.stdout + r.stderr);
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(signalled, null, 'the bystander must not be signalled');
  } finally { try { bystander.kill('SIGKILL'); } catch {} await close(); }
});

test('the code that finishes an update is loaded before npm replaces the files', () => {
  const log = join(tmpDir('worca-cc-cli-ui-imports-'), 'imports.log');
  const recorder = pathToFileURL(resolve(__dirname, 'helpers', 'import-recorder.mjs')).href;
  const r = spawnSync(process.execPath, ['--import', recorder, CLI, '--version'], { env: { ...process.env, WORCA_TEST_IMPORT_LOG: log }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const loaded = readFileSync(log, 'utf8').split('\n');
  for (const file of ['ui-supervisor.mjs', 'ui-update.mjs']) assert.ok(loaded.some((url) => url.endsWith(`/src/core/${file}`)), file);
});

const waitForInstanceFileThatUiStopReads = (file, pid) => waitFor(async () => {
  try { return JSON.parse(await readFile(file, 'utf8')).pid === pid; } catch { return false; }
});

test('lifecycle: real server start -> instance file -> restart (new pid) -> stop (graceful, exit 0)', { timeout: 90000 }, async () => {
  const home = await freshHome();
  const port = await freePort();
  const env = { WORCA_MOCK: '1' };

  const first = runDetachedCli(['ui', 'start', '--port', String(port)], { home, extraEnv: env });
  try {
    const up = await waitForUiState({ port, states: ['worca'], timeoutMs: 45000 });
    assert.ok(up, `server did not come up: ${first.err()}`);
    const pid1 = up.info.pid;

    const file = join(home, '.worca-cc', 'ui.json');
    for (let i = 0; i < 50 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
    const inst = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(inst.pid, pid1);
    assert.equal(inst.port, port);
    assert.match(inst.token, /^[0-9a-f]{64}$/);

    let r = await run(['ui', 'status'], { home });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.includes(String(pid1)));

    const second = runDetachedCli(['ui', 'restart'], { home, extraEnv: env });
    try {
      assert.equal(await first.exited, 0, `stopped server exits 0 (graceful), got stderr: ${first.err()}`);
      let pid2 = null;
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        const p = await probeUi({ port });
        if (p.state === 'worca' && p.info.pid && p.info.pid !== pid1) { pid2 = p.info.pid; break; }
        await new Promise((res) => setTimeout(res, 150));
      }
      assert.ok(pid2, `restart did not bring up a new server: ${second.out()} ${second.err()}`);
      await waitForInstanceFileThatUiStopReads(file, pid2);

      r = await run(['ui', 'stop'], { home });
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.equal(await second.exited, 0, `stopped server exits 0, stderr: ${second.err()}`);
      assert.ok(!existsSync(file), 'instance file removed on exit');
      assert.deepEqual(await probeUi({ port }), { state: 'free' });
    } finally { try { second.child.kill('SIGKILL'); } catch {} }
  } finally { try { first.child.kill('SIGKILL'); } catch {} }
});

