import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { callSidecar, sealEgressSecret, egressSecretEnvForUiServerOnly, _resetSealedEgressSecret } from '../src/core/egress-sidecar-client.mjs';
import { tmpDir } from './helpers/tmp.mjs';
import { waitFor } from './helpers/wait.mjs';

const CLI = fileURLToPath(new URL('../src/cli/worca-cc.mjs', import.meta.url));
const SECRET = 'e'.repeat(40);

function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
    s.on('error', rej);
  });
}

test('egressSecretEnvForUiServerOnly hands back the sealed value, or the file it came from, and nothing when none was sealed', () => {
  try {
    _resetSealedEgressSecret();
    assert.deepEqual(egressSecretEnvForUiServerOnly(), {});
    const env = { WORCA_EGRESS_SECRET: SECRET };
    sealEgressSecret({ env });
    assert.deepEqual(env, {}, 'sealed out of the environment');
    assert.deepEqual(egressSecretEnvForUiServerOnly(), { WORCA_EGRESS_SECRET: SECRET });
    const fileEnv = { WORCA_EGRESS_SECRET_FILE: '/run/secrets/worca_egress_secret' };
    sealEgressSecret({ env: fileEnv, readFile: () => `${SECRET}\n` });
    assert.deepEqual(egressSecretEnvForUiServerOnly(), { WORCA_EGRESS_SECRET_FILE: '/run/secrets/worca_egress_secret' }, 'the file, which the server reads and checks');
  } finally { _resetSealedEgressSecret(); }
});

test('a program that the CLI starts sees neither the egress sidecar secret nor the file that holds it', { skip: process.platform === 'win32' && 'a shell script stands in for git' }, () => {
  const home = tmpDir('worca-cc-egress-child-');
  const seen = join(home, 'seen');
  writeFileSync(join(home, 'secret'), SECRET);
  writeFileSync(join(home, 'git'), `#!/bin/sh\nenv >> "${seen}"\necho "git version 2.99.0"\n`, { mode: 0o755 });
  const env = { ...process.env, HOME: home, USERPROFILE: home, WORCA_HOME: home, PATH: `${home}:${process.env.PATH}` };
  delete env.WORCA_GIT;
  for (const given of [{ WORCA_EGRESS_SECRET: SECRET }, { WORCA_EGRESS_SECRET_FILE: join(home, 'secret') }]) {
    const r = spawnSync(process.execPath, [CLI, 'script', 'help'], { env: { ...env, ...given }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const got = readFileSync(seen, 'utf8');
    assert.match(got, /^WORCA_HOME=/m);
    assert.doesNotMatch(got, /WORCA_EGRESS_SECRET/);
  }
  rmSync(home, { recursive: true, force: true });
});

test('`worca egress` reads its secret from the environment and answers on its API port', async () => {
  const home = tmpDir('worca-cc-egress-cli-');
  const child = spawn(process.execPath, [CLI, 'egress'], {
    env: { ...process.env, HOME: home, USERPROFILE: home, WORCA_HOME: home, WORCA_EGRESS_SECRET: SECRET, WORCA_EGRESS_DATA_DIR: home,
      WORCA_EGRESS_HOST: '127.0.0.1', WORCA_EGRESS_PORT: '0', WORCA_EGRESS_API_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise((r) => child.once('close', r));
  let log = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { log += d; });
  try {
    await waitFor(() => /listening: /.test(log));
    const url = `http://127.0.0.1:${/API :(\d+)/.exec(log)?.[1]}`;
    assert.equal((await callSidecar({ url, secret: SECRET }, 'GET', '/v1/status')).status, 200, log);
  } finally {
    child.kill('SIGKILL');
    await closed;
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('the server `worca ui` starts can use the egress sidecar secret', { skip: process.platform === 'win32', timeout: 60000 }, async () => {
  const home = tmpDir('worca-cc-uiegress-');
  await writeFile(join(home, '.keep'), '');
  const port = await freePort();
  const child = spawn(process.execPath, [CLI, 'ui', '--port', String(port), '--mock'], {
    env: { ...process.env, HOME: home, USERPROFILE: home, WORCA_HOME: home, WORCA_EGRESS_API_URL: 'http://127.0.0.1:1', WORCA_EGRESS_SECRET: SECRET },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  try {
    let body = null;
    for (let i = 0; i < 100 && !body; i++) {
      try { const r = await fetch(`http://127.0.0.1:${port}/api/proxy/status`); if (r.status === 200) body = await r.json(); } catch {}
      if (!body) await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(body, `the UI never answered:\n${log}`);
    assert.equal(body.sidecar, true, JSON.stringify(body));
    assert.doesNotMatch(JSON.stringify(body), /is required with WORCA_EGRESS_API_URL/, JSON.stringify(body));
    assert.doesNotMatch(log, /is required with WORCA_EGRESS_API_URL/, log);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child.once('exit', r));
      child.kill('SIGTERM');
      const t = setTimeout(() => child.kill('SIGKILL'), 15000);
      await exited; clearTimeout(t);
    }
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
