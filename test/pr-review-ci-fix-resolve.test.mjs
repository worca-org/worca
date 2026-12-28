import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { tmpDir } from './helpers/tmp.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { world, g, GITCONFIG, teammatePush, commitOnFeat } from './helpers/base-world.mjs';
import { main, EDIT_ONLY_NOTE } from '../plugins/pr-review/ci/fix-resolve.mjs';
import { conflictPrepare } from '../src/core/pr-conflict.mjs';
import { resolveTask } from '../src/core/pr-resolve.mjs';

const APP = join(import.meta.dirname, '..');
const home = useTempHome(after, 'fix-resolve-home-');
const root = tmpDir('pr-review-ci-fix-resolve');
after(() => rm(root, { recursive: true, force: true }));
const gitconfig = join(root, 'gitconfig');
writeFileSync(gitconfig, GITCONFIG);
process.env.GIT_CONFIG_GLOBAL = gitconfig;

const ENV = { BASE_REF: 'dev', HEAD_REF: 'feat' };
let n = 0;

async function scenario({ tests = true, devDeletes = false } = {}) {
  const w = world(root);
  commitOnFeat(w, 'f.txt', 'feat\n');
  if (tests) {
    mkdirSync(join(w.b, '.worca'), { recursive: true });
    writeFileSync(join(w.b, '.worca', 'fix.json'), JSON.stringify({ version: 1, test: 'true', timeoutMs: 30000 }));
    g(w.b, 'add', '-A');
  }
  if (devDeletes) { g(w.b, 'rm', '-q', 'f.txt'); g(w.b, 'commit', '-qm', 'drop f.txt'); g(w.b, 'push', '-q', 'origin', 'dev'); } else teammatePush(w, 'f.txt', 'dev\n');
  g(w.a, 'push', '-q', 'origin', 'feat');
  const headSha = g(w.a, 'rev-parse', 'feat');
  g(w.a, 'push', '-q', 'origin', `${headSha}:refs/pull/7/head`);
  const work = join(root, `work${++n}`);
  mkdirSync(work);
  const into = join(work, 'merge');
  const prepared = await conflictPrepare({ dir: w.b, remote: 'origin', number: 7, base: 'dev', headSha, id: 'fix', into });
  assert.equal(prepared.status, 'yes');
  const preparedFile = join(work, 'prepare.json');
  writeFileSync(preparedFile, JSON.stringify(prepared));
  const event = join(work, 'event.json');
  writeFileSync(event, JSON.stringify({ issue: { title: 'My title' } }));
  return { w, work, into, prepared, preparedFile, event, headSha, baseSha: prepared.baseSha, output: join(work, 'out.txt') };
}

const parse = (file) => Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));

async function start(s, over = {}) {
  writeFileSync(s.output, '');
  const code = await main(['start', '--worca-app', APP, '--dir', s.into, '--prepared', s.preparedFile, '--prepare-exit', '0', '--event', s.event,
    '--tests-file', over.testsFile ?? '.worca/fix.json', '--repo-dir', s.w.b, '--out', s.work, '--output', s.output], { env: ENV });
  return { code, out: parse(s.output) };
}

function runTip(s, files, { links = {} } = {}) {
  const branch = `run${++n}`;
  g(s.into, 'checkout', '-q', '-b', branch);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(s.into, name), text);
  for (const [name, target] of Object.entries(links)) { rmSync(join(s.into, name), { force: true }); symlinkSync(target, join(s.into, name)); }
  g(s.into, 'add', '-A');
  g(s.into, 'commit', '-qm', 'run');
  const sha = g(s.into, 'rev-parse', 'HEAD');
  g(s.into, 'checkout', '-q', 'worca-resolve/fix');
  return sha;
}

async function finish(s, { tip, exit = '0', reviews = [{ cycle: 1, verdict: 'approve', summary: 'Resolved `f.txt`: kept both' }], log = 'Pipeline directory: /x/y\n', pause = null } = {}) {
  const logFile = join(s.work, `run${++n}.log`);
  writeFileSync(logFile, log);
  writeFileSync(s.output, '');
  const result = join(s.work, `result${n}`);
  const code = await main(['finish', '--worca-app', APP, '--dir', s.into, '--prepared', s.preparedFile, '--log', logFile, '--exit', exit, '--out', result, '--output', s.output],
    { env: ENV, deps: { reviewsOf: () => reviews, tipOf: () => tip, pauseOf: () => pause } });
  return { code, out: parse(s.output), result };
}

test('start: a clean worktree on the resolve branch holding the markers, and the task text', async () => {
  const s = await scenario();
  const r = await start(s);
  assert.equal(r.code, 0);
  assert.deepEqual(r.out, { stage: 'ready', 'tests-file': '.worca/fix.json' });
  assert.equal(g(s.into, 'rev-parse', 'refs/worca/prepared-merge'), g(s.into, 'rev-parse', 'worca-resolve/fix'));
  assert.equal(g(s.into, 'status', '--porcelain'), '');
  assert.equal(g(s.into, 'rev-parse', '--abbrev-ref', 'HEAD'), 'worca-resolve/fix');
  assert.equal(g(s.into, 'rev-parse', 'HEAD^'), s.headSha);
  assert.match(readFileSync(join(s.into, 'f.txt'), 'utf8'), /^<<<<<<< /m);
  const tests = { version: 1, test: 'true', timeoutMs: 30000 };
  const task = readFileSync(join(s.work, 'task.md'), 'utf8');
  assert.ok(task.includes(resolveTask({ pr: { title: 'My title' }, base: 'dev', ref: s.prepared.refs.base, conflicted: ['f.txt'], tests })));
  assert.ok(task.includes(EDIT_ONLY_NOTE));
});

test('start: a missing fix.json stops with no-tests and writes no task', async () => {
  const s = await scenario({ tests: false });
  const r = await start(s);
  assert.deepEqual(r.out, { stage: 'done', status: 'refused', reason: 'no-tests', 'tests-file': '.worca/fix.json' });
  assert.equal(existsSync(join(s.work, 'task.md')), false);
});

test('start: no-tests and bad-tests write the path and the error on one line', async () => {
  const s = await scenario({ tests: false });
  const bad = await start(s, { testsFile: '../x.json' });
  assert.equal(bad.out.reason, 'bad-tests');
  assert.equal(bad.out['tests-file'], '../x.json');
  assert.ok(bad.out.detail.length > 0 && bad.out.detail.length <= 300);
  const odd = await start(s, { testsFile: 'a\nb=c' });
  assert.equal(odd.out['tests-file'], '');
  assert.equal(Object.keys(odd.out).length, 5);
});

test('start: a prepare that refused stops with its status and reason', async () => {
  const s = await scenario();
  writeFileSync(s.preparedFile, JSON.stringify({ status: 'refused', reason: 'workflow-files' }));
  const r = await start(s);
  assert.deepEqual(r.out, { stage: 'done', status: 'refused', reason: 'workflow-files', 'tests-file': '.worca/fix.json' });
});

test('finish: builds a merge of head and base that verify accepts, and a bundle of one commit', async () => {
  const s = await scenario();
  await start(s);
  const tip = runTip(s, { 'f.txt': 'feat\ndev\n', 'g.txt': 'edited outside the conflict\n' });
  const r = await finish(s, { tip });
  assert.equal(r.out.status, 'yes');
  assert.equal(r.out.base, s.baseSha);
  assert.deepEqual(g(s.into, 'rev-list', '--parents', '-n1', r.out.commit).split(' ').slice(1), [s.headSha, s.baseSha]);
  assert.equal(g(s.into, 'show', `${r.out.commit}:f.txt`), 'feat\ndev');
  assert.equal(g(s.into, 'show', `${r.out.commit}:g.txt`), 'g');
  const heads = g(s.into, 'bundle', 'list-heads', join(r.result, 'fix.bundle'));
  assert.equal(heads, `${r.out.commit} refs/heads/worca-fix`);
  const doc = JSON.parse(readFileSync(join(r.result, 'result.json'), 'utf8'));
  assert.deepEqual(doc, { version: 1, commit: r.out.commit, head: s.headSha, base: s.baseSha, baseRef: 'dev', headRef: 'feat', conflicted: ['f.txt'], files: [{ path: 'f.txt', how: 'kept both' }] });
});

test('finish: a marker left behind gives markers', async () => {
  const s = await scenario();
  await start(s);
  const r = await finish(s, { tip: runTip(s, { 'f.txt': '<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n' }) });
  assert.deepEqual(r.out, { status: 'refused', reason: 'markers' });
  assert.equal(existsSync(join(r.result, 'fix.bundle')), false);
});

test('finish: a symlink in place of a conflicted file gives file-kind', async () => {
  const s = await scenario();
  await start(s);
  const r = await finish(s, { tip: runTip(s, {}, { links: { 'f.txt': 'g.txt' } }) });
  assert.deepEqual(r.out, { status: 'refused', reason: 'file-kind' });
});

test('finish: a run without a verdict, with a failed exit or with an unknown tip gives run-failed', async () => {
  const s = await scenario();
  await start(s);
  const tip = runTip(s, { 'f.txt': 'feat\ndev\n' });
  assert.deepEqual((await finish(s, { tip, reviews: [] })).out, { status: 'unknown', reason: 'run-failed', detail: 'the run wrote no verdict' });
  assert.deepEqual((await finish(s, { tip, exit: '1' })).out, { status: 'unknown', reason: 'run-failed' });
  assert.deepEqual((await finish(s, { tip: 'e'.repeat(40) })).out, { status: 'unknown', reason: 'run-failed' });
  assert.deepEqual((await finish(s, { tip, reviews: [{ cycle: 1, verdict: 'request_changes', summary: '' }] })).out, { status: 'unknown', reason: 'run-failed', detail: 'the run\'s reviewer asked for changes' });
});

test('finish: a run paused at the cost limit is cost-cap', async () => {
  const s = await scenario();
  await start(s);
  const tip = runTip(s, { 'f.txt': 'feat\ndev\n' });
  assert.deepEqual((await finish(s, { tip, exit: '3', pause: 'cost_pipeline' })).out, { status: 'unknown', reason: 'cost-cap' });
  assert.deepEqual((await finish(s, { tip, exit: '3', pause: 'other' })).out, { status: 'unknown', reason: 'run-failed' });
});

test('finish: no tip takes the prepared merge, so the markers are refused', async () => {
  const s = await scenario();
  await start(s);
  assert.deepEqual((await finish(s, { tip: undefined })).out, { status: 'refused', reason: 'markers' });
});

test('finish: no tip takes the prepared merge (modify/delete passes verify)', async () => {
  const s = await scenario({ devDeletes: true });
  await start(s);
  const r = await finish(s, { tip: undefined });
  assert.equal(r.out.status, 'yes');
});

test('finish: a conflicted file deleted in the result is allowed when the base deleted it', async () => {
  const s = await scenario({ devDeletes: true });
  await start(s);
  g(s.into, 'checkout', '-q', '-b', 'dropped');
  g(s.into, 'rm', '-q', 'f.txt');
  g(s.into, 'commit', '-qm', 'drop');
  const tip = g(s.into, 'rev-parse', 'HEAD');
  g(s.into, 'checkout', '-q', 'worca-resolve/fix');
  const r = await finish(s, { tip });
  assert.equal(r.out.status, 'yes');
  assert.throws(() => g(s.into, 'cat-file', '-e', `${r.out.commit}:f.txt`));
});

test('finish: a deleted file that head and base both have is refused', async () => {
  const s = await scenario();
  await start(s);
  g(s.into, 'checkout', '-q', '-b', 'dropped');
  g(s.into, 'rm', '-q', 'f.txt');
  g(s.into, 'commit', '-qm', 'drop');
  const tip = g(s.into, 'rev-parse', 'HEAD');
  g(s.into, 'checkout', '-q', 'worca-resolve/fix');
  const r = await finish(s, { tip });
  assert.equal(r.out.status, 'refused');
  assert.notEqual(r.out.reason, 'git-failed');
});

test('finish: a newline in the detail never splits the output line', async () => {
  const s = await scenario();
  await start(s);
  const tip = runTip(s, { 'f.txt': 'feat\ndev\n' });
  const r = await finish(s, { tip, reviews: [{ cycle: 1, verdict: 'request_changes', summary: '' }] });
  assert.ok(!/\n.*\n.*\n.*\n/.test(readFileSync(s.output, 'utf8')));
  assert.ok(r.out.detail.length <= 300);
});

async function logged(fn) {
  const real = process.stdout.write;
  let text = '';
  process.stdout.write = (chunk) => { text += String(chunk); return true; };
  try { await fn(); } finally { process.stdout.write = real; }
  return text;
}

test('start: a prepare.json with a detail puts it in the log line on one line, and not in the output', async () => {
  const s = await scenario();
  writeFileSync(s.preparedFile, JSON.stringify({ part: 'prepare', status: 'unknown', reason: 'git-failed', stage: 'merge', detail: 'Committer identity unknown\n\n*** Please tell me who you are.' }));
  let r;
  const text = await logged(async () => { r = await start(s); });
  assert.equal(text, 'fix-resolve start: unknown: git-failed: Committer identity unknown *** Please tell me who you are.\n');
  assert.deepEqual(r.out, { stage: 'done', status: 'unknown', reason: 'git-failed', 'tests-file': '.worca/fix.json' });
});

test('start: a long detail is cut as oneLine cuts it', async () => {
  const s = await scenario();
  writeFileSync(s.preparedFile, JSON.stringify({ status: 'unknown', reason: 'git-failed', detail: `${'x\n'.repeat(200)}` }));
  const text = await logged(() => start(s));
  const note = text.slice('fix-resolve start: unknown: git-failed: '.length, -1);
  assert.equal(note.length, 300);
  assert.ok(!note.includes('\n'));
});

test('start: bad-tests shows its error in the log line too', async () => {
  const s = await scenario({ tests: false });
  let r;
  const text = await logged(async () => { r = await start(s, { testsFile: '../x.json' }); });
  assert.ok(text.endsWith(`: ${r.out.detail}\n`), text);
});

test('finish: a refusal with a detail logs it; the output keeps its old lines', async () => {
  const s = await scenario();
  await start(s);
  const tip = runTip(s, { 'f.txt': 'feat\ndev\n' });
  const asked = await logged(() => finish(s, { tip, reviews: [{ cycle: 1, verdict: 'request_changes', summary: '' }] }));
  assert.equal(asked, "fix-resolve finish: unknown: run-failed: the run's reviewer asked for changes\n");
  const marked = runTip(s, { 'f.txt': '<<<<<<< a\nx\n=======\ny\n>>>>>>> b\n' });
  let r;
  const text = await logged(async () => { r = await finish(s, { tip: marked }); });
  assert.match(text, /^fix-resolve finish: refused: markers: .*f\.txt/);
  assert.deepEqual(r.out, { status: 'refused', reason: 'markers' });
});

test('usage errors exit 2', async () => {
  assert.equal(await main([]), 2);
  assert.equal(await main(['start', '--worca-app', APP]), 2);
});

async function realRun(devDeletes) {
  const { linkPlugin } = await import('../src/core/plugin-store.mjs');
  const { importPluginWorkflows } = await import('../src/core/plugin-workflows.mjs');
  await linkPlugin('pr-review', join(APP, 'plugins', 'pr-review'));
  await importPluginWorkflows('pr-review', join(APP, 'plugins', 'pr-review'));
  const s = await scenario({ devDeletes });
  await start(s);
  const env = { ...process.env, HOME: home, WORCA_HOME: home, WORCA_MOCK: '1', NO_COLOR: '1' };
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'FORCE_COLOR']) delete env[k];
  const run = spawnSync(process.execPath, ['src/cli/worca-cc.mjs', '--project', s.into, '--file', join(s.work, 'task.md'), '--workflow', 'wfp_pr-review_fix',
    '--no-human', '--yes', '--no-checkout-settings', '--guardrails', 'confined'], { cwd: APP, encoding: 'utf8', env });
  const logFile = join(s.work, 'real.log');
  writeFileSync(logFile, run.stdout);
  writeFileSync(s.output, '');
  const code = await main(['finish', '--worca-app', APP, '--dir', s.into, '--prepared', s.preparedFile, '--log', logFile, '--exit', String(run.status), '--out', join(s.work, 'real-result'), '--output', s.output], { env: ENV });
  assert.equal(code, 0, `${run.stdout}\n${run.stderr}`);
  return { s, r: parse(s.output) };
}

test('finish: realDeps reads a real mocked headless run (modify/delete)', { timeout: 300000 }, async () => {
  const { s, r } = await realRun(true);
  assert.equal(r.status, 'yes');
  assert.throws(() => g(s.into, 'cat-file', '-e', `${r.commit}:src/feature.mjs`));
});

test('finish: realDeps reads a real mocked headless run (content conflict)', { timeout: 300000 }, async () => {
  const { r } = await realRun(false);
  assert.deepEqual([r.status, r.reason], ['refused', 'markers']);
});
