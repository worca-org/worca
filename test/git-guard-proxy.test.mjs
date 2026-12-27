import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { realpathSync, rmSync } from 'node:fs';
import { execFile, spawnSync } from 'node:child_process';
import { useTempHome } from './helpers/temp-home.mjs';
import { guardedGitEnv } from '../src/core/git-guard.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
const created = [];
after(() => { for (const d of created) rmSync(d, { recursive: true, force: true, maxRetries: 5 }); });

const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};
async function fakeProxy() {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push(req.url); res.writeHead(502).end(); });
  server.on('connect', (req, socket) => { seen.push(req.url); socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}
const lsRemote = (cwd, env) => new Promise((done) => execFile('git', ['ls-remote', 'https://upstream.invalid/repo.git'],
  { cwd, env, timeout: 30_000, windowsHide: true }, () => done()));

test('a guarded git call goes through HTTPS_PROXY, and through it when the repository names another proxy', async () => {
  const proxy = await fakeProxy();
  try {
    const repo = realpathSync(tmpDir('worca-cc-g2-proxy-'));
    created.push(repo);
    git(repo, 'init', '-q');
    const env = { ...process.env, HTTPS_PROXY: proxy.url, https_proxy: proxy.url, NO_PROXY: '', no_proxy: '', GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0' };
    await lsRemote(repo, await guardedGitEnv(repo, { env }));
    assert.deepEqual(proxy.seen, ['upstream.invalid:443'], 'the guarded call asked the env proxy');
    proxy.seen.length = 0;
    git(repo, 'config', 'http.https://upstream.invalid.proxy', 'http://127.0.0.1:9');
    git(repo, 'config', 'http.proxy', 'http://127.0.0.1:9');
    await lsRemote(repo, await guardedGitEnv(repo, { env }));
    assert.deepEqual(proxy.seen, ['upstream.invalid:443'], 'the repository\'s proxy was replaced by the env proxy');
  } finally { await proxy.close(); }
});
