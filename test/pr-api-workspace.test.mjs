import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { appServer } from './helpers/app-server.mjs';
import { rm } from 'node:fs/promises';
import { app } from '../ui/server.mjs';
import { _testing as gitInfo } from '../src/core/git-info.mjs';
import { _resetForTests, getDb } from '../src/core/db.mjs';
import { readMemberPrStates, readPrState } from '../src/core/artifacts.mjs';
import { readPrRemotePrefs } from '../src/core/config.mjs';
import { seedWorkspacePipeline } from './helpers/db-seed.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const WK = 'wks-team-a-00000001';
const KEY = `workspaces/${WK}`;
let srv, base, home, prevHome, runId, apiDir, webDir;

before(async () => {
  home = tmpDir('worca-cc-wspr-');
  prevHome = process.env.WORCA_HOME; process.env.WORCA_HOME = home;
  _resetForTests();
  apiDir = tmpDir('worca-cc-wspr-api-');
  webDir = tmpDir('worca-cc-wspr-web-');
  const members = [
    { projectKey: 'api-00000001', projectDir: apiDir, projectName: 'api' },
    { projectKey: 'web-00000002', projectDir: webDir, projectName: 'web' },
  ];
  const branches = {
    'api-00000001': { source: 'main', feature: 'worca-cc/feat-api', branchKept: true },
    'web-00000002': { source: 'dev', feature: 'worca-cc/feat-web', branchKept: true },
  };
  ({ id: runId } = await seedWorkspacePipeline(apiDir, WK, {
    title: 'Cross repo', status: 'done', workspaceName: 'Team A',
    projects: members, projectKeys: members.map((m) => m.projectKey), branches, branch: { ...branches['api-00000001'] },
  }, members));
  srv = appServer(app);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  gitInfo.reset(); _resetForTests();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  await rm(home, { recursive: true, force: true });
});
beforeEach(() => gitInfo.reset());

const json = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const REMOTES_V = 'origin\thttps://github.com/o/REPO.git (fetch)\norigin\thttps://github.com/o/REPO.git (push)\n';

function stubWs(seen, { failPushIn = null, bodies = {} } = {}) {
  gitInfo.setRunner((cmd, args, opts = {}) => {
    seen.push({ argv: [cmd, ...args], cwd: opts.cwd });
    const ok = (stdout = '') => Promise.resolve({ ok: true, stdout, stderr: '', code: 0 });
    const repo = opts.cwd === webDir ? 'web' : 'api';
    if (cmd === 'gh' && args[0] === '--version') return ok('gh 2');
    if (cmd === 'git' && args[0] === 'remote') return ok(REMOTES_V.replaceAll('REPO', repo));
    if (cmd === 'git' && args[0] === 'for-each-ref') return ok(`refs/remotes/origin/main\nrefs/remotes/origin/dev\n`);
    if (cmd === 'git' && args[0] === 'push') {
      return opts.cwd === failPushIn ? Promise.resolve({ ok: false, stdout: '', stderr: `${'remote: Checking what was pushed.\n'.repeat(80)}denied`, code: 1 }) : ok();
    }
    if (cmd === 'gh' && args[1] === 'create') return ok(`https://github.com/o/${repo}/pull/${repo === 'web' ? 2 : 1}\n`);
    if (cmd === 'gh' && args[1] === 'view' && args.includes('body')) return ok(`${bodies[args[2]] ?? 'Cross repo'}\n`);
    if (cmd === 'gh' && args[1] === 'view') return ok('MERGEABLE\n');
    if (cmd === 'gh' && args[1] === 'edit') return ok();
    return ok();
  });
}

test('POST /api/pr with memberKey pushes + opens in THAT member repo, records it per member', async () => {
  const seen = []; stubWs(seen);
  const r = await json('/api/pr', { projectKey: KEY, id: runId, memberKey: 'web-00000002' });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(j, { ok: true, url: 'https://github.com/o/web/pull/2', mergeable: 'MERGEABLE', existed: false, draft: false, memberKey: 'web-00000002' });
  const push = seen.find((c) => c.argv[1] === 'push');
  assert.deepEqual(push.argv, ['git', 'push', '-u', 'origin', 'worca-cc/feat-web']);
  assert.equal(push.cwd, webDir);
  const create = seen.find((c) => c.argv[2] === 'create');
  assert.equal(create.cwd, webDir);
  assert.deepEqual(create.argv.slice(create.argv.indexOf('--base'), create.argv.indexOf('--base') + 4),
    ['--base', 'dev', '--head', 'worca-cc/feat-web']);
  assert.equal(readMemberPrStates(runId)['web-00000002'].url, 'https://github.com/o/web/pull/2');
  assert.equal(readPrState(runId).url, 'https://github.com/o/web/pull/2', 'the row carries the rollup');
  assert.deepEqual(readPrRemotePrefs(webDir), { pushRemote: 'origin', baseRemote: 'origin' }, 'prefs per member repo');

  getDb().prepare('UPDATE pipelines SET source_ref = ? WHERE id = ?').run(JSON.stringify({ type: 'github-issues', url: 'https://github.com/o/web/issues/42' }), runId);
  const closes = {};
  for (const memberKey of ['web-00000002', 'api-00000001']) {
    const calls = []; stubWs(calls);
    assert.equal((await json('/api/pr', { projectKey: KEY, id: runId, memberKey, body: 'Did it.' })).status, 200);
    const { argv } = calls.find((c) => c.argv[2] === 'create');
    closes[memberKey] = /closes .*#42/i.test(argv[argv.indexOf('--body') + 1]);
  }
  assert.deepEqual(closes, { 'web-00000002': true, 'api-00000001': false }, 'only the PR in the repository of the issue closes it');
});
