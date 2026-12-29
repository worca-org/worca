import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

import { useTempHome } from './helpers/temp-home.mjs';
import { sendNoProjectRunsToScratchRepo } from './helpers/scratch-cwd.mjs';
import { tmpDir } from './helpers/tmp.mjs';

useTempHome(after);
sendNoProjectRunsToScratchRepo();

let homeDir, srv, base, runs, prevHome;
const created = [];

before(async () => {
  homeDir = tmpDir('worca-cc-wslaunch-');
  prevHome = process.env.WORCA_HOME;
  process.env.WORCA_HOME = homeDir;
  process.env.WORCA_MOCK = '1';
  const mod = await import('../ui/server.mjs');
  runs = mod._testing.ctx.runs;
  srv = mod.server;
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  if (srv) await new Promise((r) => srv.close(r));
  for (const r of runs.values()) {
    try { r.orch && typeof r.orch.stop === 'function' && r.orch.stop(); } catch {}
  }
  runs.clear();
  if (prevHome === undefined) delete process.env.WORCA_HOME; else process.env.WORCA_HOME = prevHome;
  delete process.env.WORCA_MOCK;
  const RM = { recursive: true, force: true, maxRetries: 10, retryDelay: 100 };
  await rm(homeDir, RM);
  await Promise.all(created.map((d) => rm(d, RM)));
});

const git = (dir, ...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
async function repo(label, files, { commit = true } = {}) {
  const dir = tmpDir(`worca-cc-wslaunch-${label}-`);
  created.push(dir);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'config', 'user.name', 't');
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(dir, ...rel.split('/'));
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, text);
  }
  if (commit) { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init'); }
  return dir;
}
async function monorepo(label) {
  const mono = await repo(label, { 'README.md': '# mono\n', 'packages/api/package.json': '{"name":"@acme/api"}\n', 'packages/api/src/server.js': "app.get('/users/:id', h);\n" });
  return { mono, sub: join(mono, 'packages', 'api') };
}
function treeState(dir) {
  const files = [];
  const walk = (abs, rel) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      if (e.name === '.git') { files.push(`${rel}.git`); continue; }
      if (e.isDirectory()) walk(join(abs, e.name), `${rel}${e.name}/`);
      else files.push(`${rel}${e.name} ${createHash('sha1').update(readFileSync(join(abs, e.name))).digest('hex')}`);
    }
  };
  walk(dir, '');
  const out = (...args) => git(dir, ...args).stdout;
  return { files: files.sort(), status: out('status', '--porcelain=v1', '--untracked-files=all'),
    log: out('log', '--all', '--format=%H %s'), refs: out('for-each-ref', '--format=%(refname) %(objectname)') };
}
const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const scanRuns = (names) => [...runs.values()].filter((r) => names.some((n) => r.title === `Workspace scan: ${n}`));

test('a scan leaves every project it reads byte-identical; one over a folder inside another repository, or a repository without a commit, is refused and starts no run', async () => {
  const { mono, sub } = await monorepo('mono');
  const fresh = await repo('fresh', { 'package.json': '{"name":"fresh"}\n', 'notes/private-todo.txt': 'my notes\n' }, { commit: false });
  const ok = await repo('ok', { 'package.json': '{"name":"ok"}\n' });
  const ok2 = await repo('ok2', { 'package.json': '{"name":"ok2","dependencies":{"ok":"1.0.0"}}\n' });
  const states = () => [mono, fresh, ok, ok2].map(treeState);
  const before_ = states();
  for (const [name, paths] of [['Nested', [sub, ok]], ['Fresh', [fresh, ok]]]) {
    assert.equal((await post('/api/workspaces/scan', { name, projectPaths: paths })).status, 400, name);
  }
  assert.deepEqual(scanRuns(['Nested', 'Fresh']), [], 'no scan run started');
  assert.ok(!existsSync(join(sub, '.git')), 'no repository created inside the monorepo');
  assert.equal((await post('/api/workspaces/scan', { name: 'Good', projectPaths: [ok, ok2] })).status, 200);
  const [scan] = scanRuns(['Good']);
  await scan.launch;
  assert.equal(scan.orch.getState().workspaceScan?.outcome, 'created');
  assert.deepEqual(states(), before_, 'every tree byte-identical');
});

