import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpDir } from './helpers/tmp.mjs';
import { world, g, GITCONFIG, teammatePush, commitOnFeat } from './helpers/base-world.mjs';
import { main, outcomeOf, TEST_REASONS } from '../plugins/pr-review/ci/fix-bundle.mjs';

const APP = join(import.meta.dirname, '..');
const root = tmpDir('pr-review-ci-fix-bundle');
after(() => rm(root, { recursive: true, force: true }));
const gitconfig = join(root, 'gitconfig');
writeFileSync(gitconfig, GITCONFIG);
process.env.GIT_CONFIG_GLOBAL = gitconfig;

let n = 0;
function scenario({ extraCommit = false } = {}) {
  const w = world(root);
  commitOnFeat(w, 'f.txt', 'feat\n');
  teammatePush(w, 'f.txt', 'dev\n');
  g(w.a, 'push', '-q', 'origin', 'feat');
  g(w.a, 'fetch', '-q', 'origin');
  const head = g(w.a, 'rev-parse', 'feat');
  const base = g(w.a, 'rev-parse', 'origin/dev');
  g(w.a, 'checkout', '-q', '-B', 'worca-fix', head);
  spawnSync('git', ['merge', '--no-ff', '--no-commit', base], { cwd: w.a });
  writeFileSync(join(w.a, 'f.txt'), 'feat\ndev\n');
  g(w.a, 'add', '-A'); g(w.a, 'commit', '-qm', 'merge');
  if (extraCommit) { writeFileSync(join(w.a, 'g.txt'), 'more\n'); g(w.a, 'commit', '-qam', 'more'); }
  const commit = g(w.a, 'rev-parse', 'HEAD');
  const out = join(root, `out${++n}`); mkdirSync(out);
  g(w.a, 'bundle', 'create', join(out, 'fix.bundle'), 'refs/heads/worca-fix', `^${head}`, `^${base}`);
  const result = { version: 1, commit, head, base, baseRef: 'dev', headRef: 'feat', conflicted: ['f.txt'], files: [{ path: 'f.txt', how: 'both' }] };
  writeFileSync(join(out, 'result.json'), JSON.stringify(result));
  g(w.b, 'fetch', '-q', 'origin', 'feat');
  return { w, out, result, repo: w.b, head, base, commit };
}

async function load(s, { head = s.head } = {}) {
  const output = join(root, `gh${++n}`);
  writeFileSync(output, '');
  const code = await main(['load', '--worca-app', APP, '--from', s.out, '--dir', s.repo, '--head', head, '--output', output]);
  return { code, out: readFileSync(output, 'utf8') };
}
const rewrite = (s, over) => writeFileSync(join(s.out, 'result.json'), JSON.stringify({ ...s.result, ...over }));
const refused = (r) => { assert.equal(r.code, 3); assert.match(r.out, /^status=refused\nreason=bundle\n$/); };

test('load: a valid bundle is fetched and its facts written', async () => {
  const s = scenario();
  const r = await load(s);
  assert.equal(r.code, 0);
  assert.match(r.out, new RegExp(`^status=yes\\ncommit=${s.commit}\\nbase=${s.base}\\nhead-ref=feat\\nbase-ref=dev\\n$`));
  assert.equal(g(s.repo, 'rev-parse', 'refs/worca-fix/commit'), s.commit);
});

test('load: two commits in the bundle give bundle', async () => {
  const s = scenario({ extraCommit: true });
  refused(await load(s));
});

test('load: a wrong head, a mismatched commit and a bad shape give bundle', async () => {
  const s = scenario();
  refused(await load(s, { head: 'f'.repeat(40) }));
  rewrite(s, { commit: 'e'.repeat(40) });
  refused(await load(s));
  rewrite(s, { version: 2 });
  refused(await load(s));
  rewrite(s, { headRef: '--evil' });
  refused(await load(s));
  rewrite(s, { conflicted: 'f.txt' });
  refused(await load(s));
});

test('load: a path in files that is not in conflicted gives bundle', async () => {
  const s = scenario();
  rewrite(s, { files: [{ path: 'other.txt', how: 'x' }] });
  refused(await load(s));
});

test('load: an extra file, a symlink and a missing file give bundle', async () => {
  const s = scenario();
  writeFileSync(join(s.out, 'extra.txt'), 'x');
  refused(await load(s));
  const t = scenario();
  await rm(join(t.out, 'result.json'));
  symlinkSync(join(t.out, 'fix.bundle'), join(t.out, 'result.json'));
  refused(await load(t));
  const u = scenario();
  await rm(join(u.out, 'fix.bundle'));
  refused(await load(u));
});

test('load: an oversized result.json gives bundle', async () => {
  const s = scenario();
  writeFileSync(join(s.out, 'result.json'), ' '.repeat(300 * 1024));
  refused(await load(s));
});

test('outcome: every reason maps to itself, an unknown one to git-failed, yes to passed', () => {
  for (const reason of TEST_REASONS) assert.equal(outcomeOf(JSON.stringify({ status: 'refused', reason }), 3), reason);
  assert.equal(outcomeOf(JSON.stringify({ status: 'refused', reason: 'weird' }), 3), 'git-failed');
  assert.equal(outcomeOf(JSON.stringify({ status: 'yes' }), 0), 'passed');
  assert.equal(outcomeOf(JSON.stringify({ status: 'yes' }), 1), 'git-failed');
  assert.equal(outcomeOf('nope', 0), 'git-failed');
  assert.equal(outcomeOf(null, 0), 'bundle');
});

test('outcome: main writes result= to the output file', async () => {
  const file = join(root, 'verify.json');
  writeFileSync(file, JSON.stringify({ status: 'refused', reason: 'tests-failed' }));
  const output = join(root, 'o.txt');
  writeFileSync(output, '');
  assert.equal(await main(['outcome', '--verify', file, '--exit', '3', '--output', output]), 0);
  assert.equal(readFileSync(output, 'utf8'), 'result=tests-failed\n');
});

test('usage errors exit 2', async () => {
  assert.equal(await main([]), 2);
  assert.equal(await main(['load', '--worca-app', APP]), 2);
});

async function pushed(s, over = {}) {
  const chunks = [];
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (c) => { chunks.push(String(c)); return true; };
  let code;
  try {
    code = await main(['push', '--worca-app', APP, '--dir', s.repo, '--branch', 'feat', '--head', s.head, '--base', s.base, '--commit', s.commit, '--pr', '7', ...(over.args ?? [])]);
  } finally { process.stdout.write = write; }
  return { code, res: JSON.parse(chunks.join('').trim().split('\n').pop()) };
}

async function loaded() {
  const s = scenario();
  assert.equal((await load(s)).code, 0);
  return s;
}

test('push: a plain push gives yes and the branch holds the commit', async () => {
  const s = await loaded();
  const r = await pushed(s);
  assert.equal(r.code, 0);
  assert.equal(r.res.status, 'yes');
  assert.equal(g(s.w.a, 'ls-remote', 'origin', 'refs/heads/feat').split('\t')[0], s.commit);
});

test('push: a branch already at the commit is yes', async () => {
  const s = await loaded();
  await pushed(s);
  const r = await pushed(s);
  assert.deepEqual([r.code, r.res.status], [0, 'yes']);
});

test('push: a failed push whose commit landed is yes', async () => {
  const s = await loaded();
  g(s.repo, 'push', '-q', 'origin', `${s.commit}:refs/pull/7/head`);
  g(s.repo, 'remote', 'set-url', '--push', 'origin', join(root, 'no-such-remote.git'));
  const r = await pushed(s);
  assert.deepEqual([r.code, r.res.status], [0, 'yes']);
});

test('push: an unreadable branch after a failed push is push-unknown', async () => {
  const s = await loaded();
  g(s.repo, 'remote', 'set-url', 'origin', join(root, 'no-such-remote.git'));
  const r = await pushed(s);
  assert.deepEqual([r.code, r.res.status, r.res.reason], [1, 'unknown', 'push-unknown']);
});

test('push: a branch that moved is refused', async () => {
  const s = await loaded();
  writeFileSync(join(s.w.a, 'h.txt'), 'x\n');
  g(s.w.a, 'checkout', '-q', 'feat');
  g(s.w.a, 'add', '-A'); g(s.w.a, 'commit', '-qm', 'moved'); g(s.w.a, 'push', '-q', 'origin', 'feat');
  const r = await pushed(s);
  assert.deepEqual([r.code, r.res.status, r.res.reason], [3, 'refused', 'moved']);
});

test('push: usage errors exit 2', async () => {
  assert.equal(await main(['push']), 2);
  const s = await loaded();
  const r = await main(['push', '--worca-app', APP, '--dir', s.repo, '--branch', 'feat', '--head', 'x', '--base', s.base, '--commit', s.commit, '--pr', '7']);
  assert.equal(r, 2);
});
