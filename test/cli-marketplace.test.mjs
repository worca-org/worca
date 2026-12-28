import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdir, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useTempHome } from './helpers/temp-home.mjs';
import { tmpDir } from './helpers/tmp.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '..', 'src', 'cli', 'worca-cc.mjs');
const execFileP = promisify(execFile);

useTempHome(after);
const created = [];
const scratchCwd = tmpDir('worca-cc-cli-mkt-cwd-');
created.push(scratchCwd);
after(() => Promise.all(created.map((d) => rm(d, { recursive: true, force: true }))));

const REPO_ROOT = resolve(__dirname, '..');
function run(args, { home, builtin = REPO_ROOT } = {}) {
  return new Promise((res) => {
    const env = { ...process.env, WORCA_MOCK: '1' };
    if (home) env.WORCA_HOME = home;
    delete env.WORCA_BUILTIN_MARKETPLACE;
    if (builtin) env.WORCA_BUILTIN_MARKETPLACE = builtin;
    const child = spawn(process.execPath, [CLI, ...args], {
      env, cwd: scratchCwd, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (b) => (stdout += b.toString()));
    child.stderr.on('data', (b) => (stderr += b.toString()));
    child.on('exit', (code) => res({ code: code ?? 0, stdout, stderr }));
  });
}

async function makeMarketRepo() {
  const dir = tmpDir('worca-cc-cli-mktrepo-');
  created.push(dir);
  await mkdir(join(dir, 'plugins', 'cli-demo'), { recursive: true });
  await writeFile(join(dir, 'worca-cc-marketplace.json'),
    JSON.stringify({ name: 'CLI Market', plugins: ['plugins/cli-demo'] }));
  await writeFile(join(dir, 'plugins', 'cli-demo', 'worca-cc-plugin.json'), JSON.stringify({
    name: 'cli-demo', version: '0.1.0',
    taskSources: [{ id: 'main', displayName: 'Demo', module: './index.mjs',
      inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }] }],
  }));
  await writeFile(join(dir, 'plugins', 'cli-demo', 'index.mjs'), 'export default () => ({});\n');
  const git = (...args) => execFileP('git', ['-C', dir, ...args]);
  await execFileP('git', ['init', '-q', '-b', 'main', dir]);
  await git('config', 'user.email', 't@t');
  await git('config', 'user.name', 't');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'fixture');
  return dir;
}

test('a damaged list of marketplaces or plugins says so, instead of "none"', async () => {
  const home = tmpDir('worca-cc-cli-mkt-');
  created.push(home);
  const root = join(home, '.worca-cc');
  await mkdir(join(root, 'plugins'), { recursive: true });
  for (const [file, ...calls] of [
    [join(root, 'plugins', 'marketplaces.json'), ['marketplace', 'list'], ['marketplace', 'refresh'],
      ['plugin', 'install', 'demo'], ['plugin', 'install', 'demo', '--marketplace', 'x']],
    [join(root, 'plugins', 'plugins.lock.json'), ['plugin', 'list'], ['plugin', 'doctor'],
      ...['doctor', 'update', 'reimport', 'install', 'purge'].map((verb) => ['plugin', verb, 'demo'])],
  ]) {
    await writeFile(file, '{"a":');
    for (const args of calls) {
      const r = await run(args, { home });
      assert.equal(r.code, 1, `${args.join(' ')}: ${r.stdout}`);
      assert.match(r.stderr, /(marketplaces|plugins\.lock)\.json is not valid JSON/, args.join(' '));
      assert.equal(readFileSync(file, 'utf8'), '{"a":');
    }
  }
});

test('marketplace add/list/refresh/remove lifecycle; builtin seeded on first use', async () => {
  const home = tmpDir('worca-cc-cli-mkt-');
  created.push(home);
  const dir = await makeMarketRepo();

  const add = await run(['marketplace', 'add', dir], { home });
  assert.equal(add.code, 0, add.stderr);
  assert.match(add.stdout, /CLI Market/);
  assert.match(add.stdout, /cli-demo/);

  const list = await run(['marketplace', 'list'], { home });
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /CLI Market/);
  assert.match(list.stdout, /Worca CC Official/, 'builtin seeded from the host checkout');

  const dup = await run(['marketplace', 'add', dir], { home });
  assert.equal(dup.code, 1);
  assert.match(dup.stderr, /already added/);

  const refresh = await run(['marketplace', 'refresh'], { home });
  assert.equal(refresh.code, 0, refresh.stderr);
  assert.match(refresh.stdout, /CLI Market/);

  const idLine = list.stdout.split('\n').find((l) => l.includes('CLI Market'));
  const id = idLine.split('\t')[1];
  const rm1 = await run(['marketplace', 'remove', id, '--yes'], { home });
  assert.equal(rm1.code, 0, rm1.stderr);
  assert.match(rm1.stdout, /installed plugins remain/i);
  assert.doesNotMatch((await run(['marketplace', 'list'], { home })).stdout, /CLI Market/);
});

test('plugin install resolves the repo through marketplace snapshots (no --repo)', async () => {
  const home = tmpDir('worca-cc-cli-mkt2-');
  created.push(home);
  const dir = await makeMarketRepo();
  assert.equal((await run(['marketplace', 'add', dir], { home })).code, 0);
  const inst = await run(['plugin', 'install', 'cli-demo', '--yes'], { home });
  assert.equal(inst.code, 0, inst.stderr);
  assert.match(inst.stdout, /installed:/);
  const list = await run(['plugin', 'list'], { home });
  assert.match(list.stdout, /cli-demo/);
  const lock = JSON.parse(readFileSync(join(home, '.worca-cc', 'plugins', 'plugins.lock.json'), 'utf8'));
  assert.ok(lock['cli-demo'].marketplace, 'marketplace id recorded from the resolved snapshot');
});

test('plugin add is a marketplace-add alias', async () => {
  const home = tmpDir('worca-cc-cli-mkt3-');
  created.push(home);
  const dir = await makeMarketRepo();
  const r = await run(['plugin', 'add', dir], { home });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /added marketplace/);
  assert.match((await run(['marketplace', 'list'], { home })).stdout, /CLI Market/);
});

test('bare `worca marketplace` prints help and exits 0 (never starts a pipeline) (B1)', async () => {
  const home = tmpDir('worca-cc-cli-mkt0-');
  created.push(home);
  const r = await run(['marketplace'], { home });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /worca marketplace: manage plugin marketplaces/);
  assert.doesNotMatch(r.stdout + r.stderr, /orchestrator|preflight|pipeline/);
});

test('plugin install of a bundled plugin works on a fresh home with no prior refresh (C5)', async () => {
  const home = tmpDir('worca-cc-cli-mkt4-');
  created.push(home);
  const inst = await run(['plugin', 'install', 'github-source', '--yes'], { home });
  assert.equal(inst.code, 0, inst.stderr);
  assert.match(inst.stdout, /installed:/);
});

test('with no override the builtin marketplace is the GitHub repo on dev (listing seeds it without touching the network)', async () => {
  const home = tmpDir('worca-cc-cli-mkt5-');
  created.push(home);
  const list = await run(['marketplace', 'list'], { home, builtin: null });
  assert.equal(list.code, 0, list.stderr);
  assert.match(list.stdout, /Worca CC Official\t[^\t]+\thttps:\/\/github\.com\/worca-org\/worca\tnever synced\tbuilt-in/);
});

test('marketplace add / list name a repo without a marketplace manifest by its folder, not its hashed id (G6)', async () => {
  const home = tmpDir('worca-cc-cli-mkt6-');
  created.push(home);
  const dir = tmpDir('worca-cc-cli-nameless-');
  created.push(dir);
  await writeFile(join(dir, 'worca-cc-plugin.json'), JSON.stringify({ name: 'nameless-demo', version: '0.1.0',
    taskSources: [{ id: 'main', displayName: 'Demo', module: './index.mjs', inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }] }] }));
  await writeFile(join(dir, 'index.mjs'), 'export default () => ({});\n');
  const git = (...args) => execFileP('git', ['-C', dir, ...args]);
  await execFileP('git', ['init', '-q', '-b', 'main', dir]);
  await git('config', 'user.email', 't@t');
  await git('config', 'user.name', 't');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'fixture');
  const add = await run(['marketplace', 'add', dir], { home });
  assert.equal(add.code, 0, add.stderr);
  assert.ok(add.stdout.startsWith(`added marketplace ${basename(dir)}\t`), add.stdout);
  const list = await run(['marketplace', 'list'], { home });
  assert.ok(list.stdout.split('\n').some((l) => l.startsWith(`${basename(dir)}\t`)), list.stdout);
});

test('marketplace add --branch, branch <id> <name>, --default, list shows the branch; usage errors exit 2; install pins the followed branch', async () => {
  const home = tmpDir('worca-cc-cli-mkt-');
  created.push(home);
  const dir = await makeMarketRepo();
  const git = (...args) => execFileP('git', ['-C', dir, ...args]);
  await git('checkout', '-q', '-b', 'next');
  await mkdir(join(dir, 'plugins', 'only-next'), { recursive: true });
  await writeFile(join(dir, 'worca-cc-marketplace.json'), JSON.stringify({ name: 'CLI Market', plugins: ['plugins/cli-demo', 'plugins/only-next'] }));
  await writeFile(join(dir, 'plugins', 'only-next', 'worca-cc-plugin.json'), JSON.stringify({
    name: 'only-next', version: '0.2.0',
    taskSources: [{ id: 'main', displayName: 'N', module: './index.mjs', inputs: [{ key: 'task', type: 'task-browser', label: 'Task' }] }],
  }));
  await writeFile(join(dir, 'plugins', 'only-next', 'index.mjs'), 'export default () => ({});\n');
  await git('add', '-A');
  await git('commit', '-q', '-m', 'next');
  const tip = (await git('rev-parse', 'HEAD')).stdout.trim();
  await git('checkout', '-q', 'main');

  const bad = await run(['marketplace', 'add', dir, '--branch', 'nope'], { home });
  assert.equal(bad.code, 1);
  assert.match((await run(['marketplace', 'list'], { home })).stdout, /^(?![\s\S]*CLI Market)/);

  const add = await run(['marketplace', 'add', dir, '--branch', 'next'], { home });
  assert.equal(add.code, 0, add.stderr);
  assert.match(add.stdout, /only-next/);
  const list = await run(['marketplace', 'list'], { home });
  assert.match(list.stdout, /CLI Market[^\n]*\tbranch next/);
  const id = /CLI Market\t(\S+)\t/.exec(list.stdout)[1];

  assert.equal((await run(['marketplace', 'branch', id], { home })).code, 2);
  assert.equal((await run(['marketplace', 'branch', id, 'x', '--default'], { home })).code, 2);

  const install = await run(['plugin', 'install', 'only-next', '--marketplace', id, '--yes'], { home });
  assert.equal(install.code, 0, install.stderr + install.stdout);
  const lock = JSON.parse(readFileSync(join(home, '.worca-cc', 'plugins', 'plugins.lock.json'), 'utf8'));
  assert.equal(lock['only-next'].pinnedSha, tip);
  assert.equal(lock['only-next'].ref, 'next');

  const def = await run(['marketplace', 'branch', id, '--default'], { home });
  assert.equal(def.code, 0, def.stderr);
  assert.match(def.stdout, /branch \(default\)/);
  assert.doesNotMatch((await run(['marketplace', 'list'], { home })).stdout, /CLI Market[^\n]*branch next/);
  const back = await run(['marketplace', 'branch', id, 'next'], { home });
  assert.match(back.stdout, /branch next/);
});
