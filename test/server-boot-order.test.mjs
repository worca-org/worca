import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { startFakeUpstream } from './helpers/fake-upstream-proxy.mjs';
import { fakeVault } from './helpers/vault-on.mjs';
import { waitFor } from './helpers/wait.mjs';
import { startSecretVault } from '../src/core/secrets/flag.mjs';
import { saveProxyLogin } from '../src/core/proxy-credentials.mjs';
import { readUiInstance, uiInstanceFile } from '../src/core/ui-instance.mjs';

const SERVER = fileURLToPath(new URL('../ui/server.mjs', import.meta.url));
const skip = process.platform === 'win32' && 'a shell script stands in for git';
const home = useTempHome(after);
const secrets = { WORCA_BROKER_SECRET: 'b'.repeat(40), WORCA_EGRESS_SECRET: 'e'.repeat(40) };
const gitEnv = join(home, 'git-env.txt');
const closers = [];
after(async () => { for (const close of closers.reverse()) await close(); });

let started = null;
const startServer = () => (started ??= (async () => {
  const { state, vaultOn } = fakeVault(home);
  await vaultOn(async () => {
    await saveProxyLogin({ domain: 'Domain', user: 'User', password: 'Password' });
    assert.equal((await startSecretVault({ reason: 'start', deployment: 'local' })).state, 'done');
  });
  writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf8')), delayMs: 200 }));
  const answer = JSON.stringify({ mode: 'single', slots: [] });
  const broker = createServer((req, res) => res.end(answer)).listen(0, '127.0.0.1');
  await once(broker, 'listening');
  const proxy = await startFakeUpstream({ reply: () => answer, originPort: broker.address().port });
  closers.push(() => { broker.close(); broker.closeAllConnections(); }, proxy.close);
  mkdirSync(join(home, '.worca-cc'), { recursive: true });
  writeFileSync(join(home, '.worca-cc', 'settings.json'), JSON.stringify({ networkProxy: { enabled: true, upstream: proxy.url() } }));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nenv >> "${gitEnv}"\necho "git version 9.9.9"\n`);
  chmodSync(join(bin, 'git'), 0o755);
  const env = { ...process.env, ...secrets, WORCA_TEST_OS_STORE: state, WORCA_TEST_ALLOW_HOME_FALLBACK: '1', WORCA_MOCK: '1', PORT: '0',
    WORCA_BROKER_URL: 'http://broker.invalid', PATH: `${bin}${delimiter}${process.env.PATH}` };
  for (const k of Object.keys(env)) if (/^(WORCA_(GIT|FLAGS|ALLOWED_HOSTS|IDENTITY_.*|AGENT_.*)|(HTTPS?|NO|ALL)_PROXY)$/i.test(k)) delete env[k];
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const server = { child, proxy, out: '', left: new Promise((r) => child.on('exit', r)) };
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { server.out += d; });
  closers.push(() => { child.kill('SIGKILL'); return server.left; });
  return server;
})());
const listening = async (server) => { await waitFor(() => /\] listening on /.test(server.out), { timeout: 20_000 }).catch(() => assert.fail(`the server did not start:\n${server.out}`)); };

test('the first program a server starts does not get the broker secret or the egress secret', { skip }, async () => {
  await startServer();
  await waitFor(() => existsSync(gitEnv) && /^WORCA_BROKER_URL=/m.test(readFileSync(gitEnv, 'utf8')));
  assert.doesNotMatch(readFileSync(gitEnv, 'utf8'), new RegExp(Object.values(secrets).join('|')));
});

test('the first request of a start, the broker check, already goes through the corporate proxy, signed in with the login from a slow vault', { skip }, async () => {
  const server = await startServer();
  await listening(server);
  assert.match(server.out, /Corporate proxy: via \S+ \((?!no login)/, 'the login is there at once, not only after the next look at its file');
  assert.match(server.out, /credentials: broker single/);
  const { heads, type3 } = server.proxy.stats;
  assert.match(heads[0].line, /^((GET|HEAD) http:\/\/broker\.invalid\/internal\/info|CONNECT broker\.invalid:80) /);
  assert.ok(type3 > 0, 'signed in');
});

test('a server that stops leaves the instance file of the server that took over its home', { skip }, async () => {
  const server = await startServer();
  await waitFor(() => readUiInstance()?.pid === server.child.pid, { timeout: 20_000 });
  const next = JSON.stringify({ pid: process.pid, port: 1, token: 'of the next server' });
  writeFileSync(uiInstanceFile(), next);
  server.child.kill('SIGTERM');
  await server.left;
  assert.equal(readFileSync(uiInstanceFile(), 'utf8'), next);
});
