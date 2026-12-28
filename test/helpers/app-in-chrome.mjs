import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { noChrome, openChrome } from './browser.mjs';
import { useTempHomeUntilRunsStop } from './temp-home.mjs';

export const inChrome = { skip: noChrome };

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' }).trim();
export function commit(dir, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
  if (!existsSync(join(dir, '.git'))) git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'next');
  return git(dir, 'rev-parse', 'HEAD');
}

export function useAppInChrome() {
  let page; let server; let sockets; let runs; let base;
  after(async () => { await page?.close(); server?.close(); server?.closeAllConnections(); });
  const home = useTempHomeUntilRunsStop(after, () => runs, 'worca-chrome-');
  Object.assign(process.env, { WORCA_MOCK: '1', WORCA_TEST_ALLOW_HOME_FALLBACK: '1' });

  before(async () => {
    if (noChrome) return;
    const started = await import('../../ui/server.mjs');
    ({ server, _testing: { sockets, ctx: { runs } } } = started);
    // Why: without it Chrome asks for each of the 750 modules again at every page load, which takes seconds.
    server.prependListener('request', (req, res) => { if (/\.(mjs|js|css|svg|woff2)$/.test(req.url)) res.setHeader('Cache-Control', 'max-age=3600'); });
    await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
    base = `http://127.0.0.1:${server.address().port}`;
    page = await openChrome(base);
  });

  async function call(method, path, body) {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    const answer = await r.json();
    assert.ok(r.ok, `${method} ${path}: ${r.status} ${JSON.stringify(answer)}`);
    return answer;
  }
  return {
    home, call, get: (path) => call('GET', path),
    get page() { return page; },
    cutConnections() { for (const socket of sockets) socket.terminate(); },
    skipSetupGuide: () => Promise.all([call('POST', '/api/onboarding', { setupFinished: true, welcomeSeen: true }), call('POST', '/api/settings', { uiLevel: 'expert' })]),
    async addProject(name) {
      const path = join(home, 'code', name.replace(/\W+/g, '-'));
      commit(path, { 'kept.txt': 'mine' });
      const { projects } = await call('POST', '/api/projects', { name, path });
      return projects.find((p) => p.name === name);
    },
  };
}
