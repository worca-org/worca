import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, chmodSync, symlinkSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, delimiter } from 'node:path';
import { rm } from 'node:fs/promises';
import YAML from 'yaml';
import { tmpDir } from './helpers/tmp.mjs';
import { world, g, GITCONFIG, teammatePush, commitOnFeat } from './helpers/base-world.mjs';
import { WORCA_IDENTITY } from '../src/core/pr-resolve.mjs';

const text = readFileSync('.github/workflows/pr-review-fix.yml', 'utf8');
const wf = YAML.parse(text);
const review = YAML.parse(readFileSync('.github/workflows/pr-review.yml', 'utf8'));
const { decide, resolve, test: testJob, push, answer } = wf.jobs;
const jobs = { decide, resolve, test: testJob, push, answer };
const root = tmpDir('pr-review-fix-workflow');
after(() => rm(root, { recursive: true, force: true }));

const run = (s) => String(s.run || '');
const stepNamed = (job, re) => job.steps.find((s) => re.test(s.name || ''));
const bare = (expr) => expr.replace(/^\$\{\{ /, '').replace(/ \}\}$/, '');
const startCondition = () => bare(decide.if);
const BASH = ['--noprofile', '--norc', '-eo', 'pipefail', '-c'];

function evalExpr(expr, ctx) {
  const startsWith = (a, b) => String(a).startsWith(b);
  return new Function('github', 'vars', 'needs', 'startsWith', 'always', 'cancelled', `return (${expr});`)(ctx.github, ctx.vars, ctx.needs ?? {}, startsWith, () => true, () => false);
}
const ctxOf = ({ body = '/worca fix conflicts', pr = true, action = 'created', vars = {}, needs } = {}) => ({
  github: { event_name: 'issue_comment', run_id: 42, event: { action, issue: { number: 7, pull_request: pr ? {} : undefined }, comment: { body } } },
  vars: { PR_REVIEW_FIX_CONFLICTS: 'true', PR_REVIEW_IMAGE: 'img', PR_REVIEW_PLUGIN_REF: 'ref', ...vars },
  needs,
});

test('start condition: the command on a pull request with the variable on starts', () => {
  const cond = startCondition();
  assert.equal(evalExpr(cond, ctxOf()), true);
  assert.equal(evalExpr(cond, ctxOf({ body: '/worca fix conflicts please' })), true);
  assert.equal(evalExpr(cond, ctxOf({ body: 'hello' })), false);
  assert.equal(evalExpr(cond, ctxOf({ pr: false })), undefined);
  assert.equal(evalExpr(cond, ctxOf({ action: 'edited' })), false);
  for (const name of ['PR_REVIEW_FIX_CONFLICTS', 'PR_REVIEW_IMAGE', 'PR_REVIEW_PLUGIN_REF']) {
    assert.ok(!evalExpr(cond, ctxOf({ vars: { [name]: '' } })), name);
  }
});

test('start condition: the same text is in every job but Answer, which runs after go whatever the variable says', () => {
  const cond = startCondition();
  for (const [name, job] of Object.entries(jobs)) if (name !== 'answer') assert.ok(job.if.includes(cond), name);
});

test('run-name and triggers: only the number, one event, no concurrency group', () => {
  assert.equal(wf['run-name'], 'Fix conflicts of PR #${{ github.event.issue.number }}');
  assert.ok(!/comment/.test(wf['run-name']));
  assert.deepEqual(Object.keys(wf.on), ['issue_comment']);
  assert.deepEqual(wf.on.issue_comment.types, ['created']);
  assert.equal(wf.concurrency, undefined);
  assert.deepEqual(wf.permissions, {});
});

test('defaults: every step runs in bash with pipefail', () => {
  assert.deepEqual(wf.defaults, { run: { shell: 'bash' } });
  for (const job of Object.values(jobs)) for (const st of job.steps) assert.ok(!st.shell || st.shell === 'bash', st.name);
});

test('Resolve starts only on the decided attempt', () => {
  assert.ok(resolve.if.includes("needs.decide.outputs.attempt == github.run_attempt"));
  assert.equal(decide.outputs.attempt, '${{ steps.decide.outputs.attempt }}');
  assert.match(run(stepNamed(decide, /^Decide/)), /-e GITHUB_RUN_ATTEMPT/);
});

test('permissions per job: only Push writes contents', () => {
  assert.deepEqual(decide.permissions, { actions: 'read', contents: 'read', 'pull-requests': 'read' });
  assert.deepEqual(resolve.permissions, { contents: 'read' });
  assert.deepEqual(testJob.permissions, { contents: 'read' });
  assert.deepEqual(push.permissions, { contents: 'write', 'pull-requests': 'write' });
  assert.deepEqual(answer.permissions, { contents: 'read', 'pull-requests': 'write' });
  for (const [name, job] of Object.entries(jobs)) if (name !== 'push') assert.notEqual(job.permissions.contents, 'write', name);
});

test('the key and write token reach only Resolve\'s run step and Push', () => {
  const holders = Object.entries(jobs).flatMap(([name, job]) => job.steps.filter((s) => JSON.stringify(s).includes('PR_REVIEW_ANTHROPIC_API_KEY')).map((s) => `${name}:${s.name}`));
  assert.deepEqual(holders, ['resolve:Resolve the conflicts']);
  assert.ok(!JSON.stringify(testJob).match(/secrets\.|GH_TOKEN|github\.token/));
  assert.ok(!JSON.stringify(resolve).includes('contents: write'));
  const resolveToken = resolve.steps.filter((s) => JSON.stringify(s).includes('github.token')).map((s) => s.name);
  assert.deepEqual(resolveToken, ['Prepare the merge']);
});

test('no step of Resolve or Push runs the pull request\'s code', () => {
  for (const job of [resolve, push]) {
    for (const s of job.steps) assert.doesNotMatch(run(s), /npm (ci|install|test|run)\b|npx |node [^\n]*\/work\/repo\//, `${job.name}: ${s.name}`);
  }
});

test('no expression inside any run:', () => {
  for (const [name, job] of Object.entries(jobs)) for (const s of job.steps) assert.ok(!run(s).includes('${{'), `${name}: ${s.name}`);
});

test('every checkout persists no credentials, and actions are pinned like pr-review.yml', () => {
  const pins = new Set([...readFileSync('.github/workflows/pr-review.yml', 'utf8').matchAll(/uses: (\S+@[0-9a-f]{40}) # (v[\d.]+)/g)].map((m) => `${m[1]} # ${m[2]}`));
  for (const [name, job] of Object.entries(jobs)) {
    for (const s of job.steps) {
      if (!s.uses) continue;
      assert.ok(pins.has(`${s.uses} # ${(text.match(new RegExp(`${s.uses.replace(/[/.]/g, '\\$&')} # (v[\\d.]+)`)) || [])[1]}`), `${name}: ${s.uses}`);
      if (/actions\/checkout/.test(s.uses)) assert.equal(s.with['persist-credentials'], false, `${name}: ${s.name}`);
      if (/setup-node/.test(s.uses)) assert.deepEqual(s.with, { 'node-version-file': '.nvmrc' });
    }
  }
  assert.ok(review.jobs.review);
});

test('downloads only by artifact-ids from Resolve', () => {
  for (const [name, job] of Object.entries(jobs)) {
    for (const s of job.steps.filter((x) => /download-artifact/.test(x.uses || ''))) {
      assert.equal(s.with['artifact-ids'], '${{ needs.resolve.outputs.bundle-id }}', name);
      assert.ok(!('name' in s.with), name);
    }
  }
});

test('push needs a passed test', () => {
  const pushCtx = (result) => ctxOf({ needs: { test: { outputs: { result } } } });
  assert.equal(evalExpr(bare(push.if), pushCtx('passed')), true);
  assert.equal(evalExpr(bare(push.if), pushCtx('tests-failed')), false);
});

const evalAnswer = (c) => new Function('github', 'vars', 'needs', 'startsWith', 'always', `return (${bare(answer.if)});`)(c.github, c.vars, c.needs, (a, b) => String(a).startsWith(b), () => true);
const answerCtx = ({ go = '', asker = '', result = 'success', answered = '', vars = {} }) => ctxOf({ vars, needs: { decide: { result, outputs: { go, asker } }, push: { outputs: { answered } } } });

test('Answer: a failed Decide answers only a confirmed writer', () => {
  assert.doesNotMatch(answer.if, /author_association/);
  const who = stepNamed(answer, /^Check who asked/);
  assert.equal(who.id, 'who');
  assert.match(who.if, /needs\.decide\.result != 'success'/);
  assert.doesNotMatch(run(who), /\$\{\{/);
  assert.equal(evalAnswer(answerCtx({ result: 'failure' })), true);
  assert.equal(evalAnswer(answerCtx({})), false);
  assert.equal(evalAnswer(answerCtx({ asker: 'person' })), true);
  assert.equal(evalAnswer(answerCtx({ asker: 'person', answered: 'true' })), false);
  const gated = ["Write the answer", "Post the comment"].map((n) => stepNamed(answer, new RegExp(`^${n}`)).if);
  for (const cond of gated) assert.match(cond, /steps\.who\.outputs\.writer == 'true'/);
});

test('who: only a write, maintain or admin role gives writer, and a bad login never reaches gh', () => {
  const who = stepNamed(answer, /^Check who asked/);
  const runWho = (login, ghBody) => {
    const dir = join(root, `who${Math.random().toString(36).slice(2)}`);
    mkdirSync(dir, { recursive: true });
    const out = join(dir, 'out');
    const calls = join(dir, 'calls');
    writeFileSync(out, '');
    writeFileSync(calls, '');
    writeFileSync(join(dir, 'gh'), `#!/bin/sh\necho called >> "${calls}"\n${ghBody}\n`);
    chmodSync(join(dir, 'gh'), 0o755);
    bash(run(who), { PATH: `${dir}${delimiter}${process.env.PATH}`, GITHUB_OUTPUT: out, LOGIN: login, REPO: 'o/r', GH_TOKEN: 't' });
    return { out: readFileSync(out, 'utf8'), called: readFileSync(calls, 'utf8') !== '' };
  };
  assert.equal(runWho('alice', 'echo write').out, 'writer=true\n');
  assert.equal(runWho('alice', 'echo admin').out, 'writer=true\n');
  assert.equal(runWho('alice', 'echo read').out, '');
  assert.equal(runWho('alice', 'true').out, '');
  assert.equal(runWho('alice', 'exit 1').out, '');
  for (const bad of ['bot[bot]', 'a/b', '']) {
    const r = runWho(bad, 'echo admin');
    assert.equal(r.out, '');
    assert.equal(r.called, false);
  }
});

test('Answer runs after go whatever the variable says, and never without the variable before go', () => {
  const off = { PR_REVIEW_FIX_CONFLICTS: 'false' };
  assert.equal(evalAnswer(answerCtx({ go: 'true', result: 'success', asker: 'person', vars: off })), true);
  assert.equal(evalAnswer(answerCtx({ asker: 'person', vars: off })), false);
  assert.equal(evalAnswer(answerCtx({ go: 'true', vars: { PR_REVIEW_IMAGE: '' } })), false);
  assert.ok(answer.if.includes('always()'));
});

test('Answer: the fallback comment follows the same rule and is true about a Push that ran', () => {
  const post = stepNamed(answer, /^Post the comment/);
  assert.match(post.if, /steps\.who\.outputs\.writer == 'true'/);
  const body = (pushResult) => {
    const temp = join(root, `fb${Math.random().toString(36).slice(2)}`);
    mkdirSync(temp, { recursive: true });
    const bin = join(temp, 'bin'); mkdirSync(bin);
    writeFileSync(join(bin, 'gh'), '#!/bin/sh\nexit 0\n'); chmodSync(join(bin, 'gh'), 0o755);
    const out = join(temp, 'out'); writeFileSync(out, '');
    spawnSync('bash', [...BASH, run(post)], { env: { PATH: `${bin}${delimiter}${process.env.PATH}`, RUNNER_TEMP: temp, GITHUB_OUTPUT: out, WRITE_OUTCOME: 'failure', PUSH_RESULT: pushResult, ACTIONS_TOKEN: 't', REPO: 'o/r', NUMBER: '7' } });
    return readFileSync(join(temp, 'answer.md'), 'utf8');
  };
  assert.match(body('failure'), /I can't tell whether the merge was pushed/);
  assert.match(body('skipped'), /I didn't push anything/);
  assert.match(body(''), /I didn't push anything/);
});

const bash = (script, env) => spawnSync('bash', [...BASH, script], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });

test('settings step refuses a bad image, ref or cost', () => {
  const script = run(resolve.steps[0]);
  const good = { PR_REVIEW_IMAGE: `ghcr.io/o/r@sha256:${'a'.repeat(64)}`, PR_REVIEW_PLUGIN_REF: 'b'.repeat(40), PR_REVIEW_PLUGIN_REPO: 'o/r', PR_REVIEW_COST_LIMIT_USD: '5', PR_REVIEW_CRITERIA_DIR: '.worca/pr-review' };
  assert.equal(bash(script, good).status, 0);
  for (const bad of [{ PR_REVIEW_IMAGE: 'img' }, { PR_REVIEW_PLUGIN_REF: 'main' }, { PR_REVIEW_COST_LIMIT_USD: 'x' }, { PR_REVIEW_CRITERIA_DIR: '../x' }]) {
    assert.equal(bash(script, { ...good, ...bad }).status, 1, JSON.stringify(bad));
  }
});

test('cost limit is min(5, var)', () => {
  const script = run(stepNamed(resolve, /^Set the cost limit/));
  for (const [limit, want] of [['3', '3'], ['9', '5']]) {
    const file = join(root, `env${limit}`);
    writeFileSync(file, '');
    assert.equal(bash(script, { PR_REVIEW_COST_LIMIT_USD: limit, GITHUB_ENV: file }).status, 0);
    assert.equal(readFileSync(file, 'utf8').trim(), `FIX_COST_LIMIT_USD=${want}`);
  }
});

test('cost artifact is named by the run attempt', () => {
  assert.equal(stepNamed(resolve, /^Upload the cost/).with.name, 'pr-review-cost-${{ github.run_attempt }}');
});

function commentRun({ appTokenFails = false, withAnswer = true, appToken = 'apptok', writeOutcome = 'success' }) {
  const bin = join(root, `bin${Math.random().toString(36).slice(2)}`);
  mkdirSync(bin, { recursive: true });
  const log = join(bin, 'calls');
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$GH_TOKEN" >> "${log}"\n${appTokenFails ? '[ "$GH_TOKEN" = apptok ] && exit 1\n' : ''}exit 0\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  const temp = join(bin, 'tmp');
  mkdirSync(temp);
  if (withAnswer) writeFileSync(join(temp, 'answer.md'), 'hello\n');
  const out = join(bin, 'out');
  writeFileSync(out, '');
  const step = stepNamed(answer, /^Post the comment/);
  const r = spawnSync('bash', [...BASH, run(step)], {
    env: { PATH: `${bin}${delimiter}${process.env.PATH}`, RUNNER_TEMP: temp, GITHUB_OUTPUT: out, PUSH_RESULT: '', WRITE_OUTCOME: writeOutcome, APP_TOKEN: appToken, ACTIONS_TOKEN: 'acttok', REPO: 'o/r', NUMBER: '7' }, encoding: 'utf8',
  });
  let calls = '';
  try { calls = readFileSync(log, 'utf8').trim(); } catch {}
  return { status: r.status, calls, out: readFileSync(out, 'utf8'), body: withAnswer || writeOutcome !== 'success' ? readFileSync(join(temp, 'answer.md'), 'utf8') : '' };
}

test('comment step posts with the app token, falls back to github.token, and posts nothing without answer.md', () => {
  const hello = 'hello\n';
  assert.deepEqual(commentRun({}), { status: 0, calls: 'apptok', out: 'answered=true\n', body: hello });
  assert.deepEqual(commentRun({ appTokenFails: true }), { status: 0, calls: 'apptok\nacttok', out: 'answered=true\n', body: hello });
  assert.deepEqual(commentRun({ appToken: '' }), { status: 0, calls: 'acttok', out: 'answered=true\n', body: hello });
  assert.deepEqual(commentRun({ withAnswer: false }), { status: 0, calls: '', out: '', body: '' });
});

test('comment step: when the answer could not be written, a fixed sentence is posted', () => {
  const r = commentRun({ withAnswer: false, writeOutcome: 'failure' });
  assert.equal(r.calls, 'apptok');
  assert.equal(r.out, 'answered=true\n');
  assert.equal(r.body, "<!-- worca:automation -->\nI didn't push anything: the run did not finish.\n");
  assert.match(stepNamed(answer, /^Post the comment/).if, /^\$\{\{ always\(\)/);
});

test('the push is made with github.token only', () => {
  const step = stepNamed(push, /^Push the merge/);
  assert.equal(step.env.GH_TOKEN, '${{ github.token }}');
  assert.match(run(step), /fix-bundle\.mjs push/);
});

test('resolve runs the plugin fix workflow edit-only', () => {
  const r = run(stepNamed(resolve, /^Resolve the conflicts/));
  for (const flag of ['--workflow wfp_pr-review_fix', '--no-human', '--yes', '--no-checkout-settings', '--guardrails confined', '--project /work/merge']) assert.ok(r.includes(flag), flag);
  assert.equal(stepNamed(resolve, /^Resolve the conflicts/).env.WORCA_EGRESS_MODE, 'allow');
});


const ROOT = join(import.meta.dirname, '..');
const gitconfig = join(root, 'gitconfig');
writeFileSync(gitconfig, GITCONFIG);
process.env.GIT_CONFIG_GLOBAL = gitconfig;

const STAND_IN = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const mounts = [];
const envs = [];
let i = 1;
for (; i < args.length; i++) {
  const a = args[i];
  if (a === '--rm') continue;
  if (a === '--user') { i++; continue; }
  if (a === '-v') { mounts.push(args[++i]); continue; }
  if (a === '-e') { envs.push(args[++i]); continue; }
  break;
}
const script = args[i + 3];
fs.appendFileSync(process.env.STAND_IN_LOG, JSON.stringify({ mounts }) + '\\n');
const callDir = fs.mkdtempSync(path.join(process.env.STAND_IN_DIR, 'call-'));
fs.mkdirSync(path.join(callDir, 'tmp', 'home'), { recursive: true });
if (process.env.STAND_IN_GITCONFIG) fs.copyFileSync(process.env.STAND_IN_GITCONFIG, path.join(callDir, 'tmp', 'home', '.gitconfig'));
const map = mounts.map((m) => { const [src, dst] = m.split(':'); return [dst, src]; }).sort((x, y) => y[0].length - x[0].length);
const parts = [...map.map(([d]) => d.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&')), '/tmp'];
const re = new RegExp('(' + parts.join('|') + ')(?![\\\\w.-])', 'g');
const rewrite = (text) => text.replace(re, (hit) => (hit === '/tmp' ? path.join(callDir, 'tmp') : map.find(([d]) => d === hit)[1]));
if (process.env.STAND_IN_OVERSIZED && script.includes('conflict.mjs verify')) { process.stdout.write('x'.repeat(Number(process.env.STAND_IN_OVERSIZED))); process.exit(0); }
const env = { PATH: process.env.PATH };
for (const e of envs) { const k = e.split('=')[0]; env[k] = e.includes('=') ? rewrite(e.slice(k.length + 1)) : process.env[k]; }
const r = spawnSync('sh', ['-c', rewrite(script)], { env, stdio: ['ignore', 'inherit', 'inherit'] });
process.exit(r.status ?? 1);
`;

function standIn() {
  const dir = join(root, `si${Math.random().toString(36).slice(2)}`);
  const bin = join(dir, 'bin');
  const global = join(dir, 'global');
  mkdirSync(join(global, '@worca'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  symlinkSync(ROOT, join(global, '@worca', 'app'));
  writeFileSync(join(bin, 'docker'), STAND_IN.replace('#!/usr/bin/env node', `#!${process.execPath}`));
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho "${global}"\n`);
  chmodSync(join(bin, 'docker'), 0o755);
  chmodSync(join(bin, 'npm'), 0o755);
  const log = join(dir, 'calls');
  writeFileSync(log, '');
  const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { dir, env: { PATH: `${bin}${delimiter}${process.env.PATH}`, STAND_IN_LOG: log, STAND_IN_DIR: dir }, calls };
}

let worlds = 0;
function mergeWorld() {
  const w = world(root);
  commitOnFeat(w, 'f.txt', 'feat\n');
  mkdirSync(join(w.b, '.worca'), { recursive: true });
  writeFileSync(join(w.b, '.worca', 'fix.json'), JSON.stringify({ version: 1, test: 'true', timeoutMs: 30000 }));
  g(w.b, 'add', '-A');
  teammatePush(w, 'f.txt', 'dev\n');
  g(w.a, 'push', '-q', 'origin', 'feat');
  g(w.a, 'fetch', '-q', 'origin');
  const head = g(w.a, 'rev-parse', 'feat');
  const base = g(w.a, 'rev-parse', 'origin/dev');
  g(w.a, 'checkout', '-q', '-B', 'worca-fix', head);
  spawnSync('git', ['merge', '--no-ff', '--no-commit', base], { cwd: w.a });
  writeFileSync(join(w.a, 'f.txt'), 'feat\ndev\n');
  g(w.a, 'add', '-A'); g(w.a, 'commit', '-qm', 'merge');
  const commit = g(w.a, 'rev-parse', 'HEAD');
  const ws = join(root, `ws${++worlds}`);
  const bundle = join(ws, 'temp', 'bundle');
  mkdirSync(bundle, { recursive: true });
  g(w.a, 'bundle', 'create', join(bundle, 'fix.bundle'), 'refs/heads/worca-fix', `^${head}`, `^${base}`);
  writeFileSync(join(bundle, 'result.json'), JSON.stringify({ version: 1, commit, head, base, baseRef: 'dev', headRef: 'feat', conflicted: ['f.txt'], files: [{ path: 'f.txt', how: 'both' }] }));
  g(w.b, 'fetch', '-q', 'origin', 'feat');
  cpSync(w.b, join(ws, 'repo'), { recursive: true });
  mkdirSync(join(ws, 'pr-review-plugin', 'plugins'), { recursive: true });
  symlinkSync(join(ROOT, 'plugins', 'pr-review'), join(ws, 'pr-review-plugin', 'plugins', 'pr-review'));
  return { w, ws, head, base, commit, temp: join(ws, 'temp') };
}

function hostStep(step, sandbox, env) {
  const out = join(sandbox.dir, `out${Math.random().toString(36).slice(2)}`);
  writeFileSync(out, '');
  const r = spawnSync('bash', [...BASH, run(step)], { cwd: env.GITHUB_WORKSPACE, env: { ...sandbox.env, GIT_CONFIG_GLOBAL: gitconfig, PR_REVIEW_IMAGE: 'img', GITHUB_OUTPUT: out, ...env }, encoding: 'utf8' });
  return { status: r.status, out: readFileSync(out, 'utf8'), stderr: r.stderr, stdout: r.stdout };
}

const testEnv = (m) => ({ RUNNER_TEMP: m.temp, GITHUB_WORKSPACE: m.ws, HEAD_SHA: m.head, BASE_SHA: m.base, COMMIT: m.commit, PR_REVIEW_CRITERIA_DIR: '.worca' });

test('Test: every mount is read-only and the repository is copied', () => {
  const step = stepNamed(testJob, /^Test the merge/);
  const m = mergeWorld();
  const sandbox = standIn();
  const r = hostStep(step, sandbox, testEnv(m));
  assert.equal(r.out, 'result=passed\n', r.stderr);
  const mounts = sandbox.calls().flatMap((c) => c.mounts);
  assert.ok(mounts.length >= 4);
  for (const mount of mounts) assert.match(mount, /:ro$/, mount);
  assert.match(run(step), /cp -a \/src\/repo \/tmp\/fix\/repo/);
});

test('Test step: the result comes from the container output, files in the work folder are ignored', () => {
  const step = stepNamed(testJob, /^Test the merge/);
  const m = mergeWorld();
  const sandbox = standIn();
  writeFileSync(join(m.temp, 'bundle', 'extra.txt'), 'x');
  for (const dir of ['work', 'test']) {
    mkdirSync(join(m.temp, dir), { recursive: true });
    writeFileSync(join(m.temp, dir, 'result.txt'), 'result=passed\n');
  }
  writeFileSync(join(m.temp, 'work', 'verify.json'), '{"status":"yes"}');
  assert.equal(hostStep(step, sandbox, testEnv(m)).out, 'result=bundle\n');
});

test('Test step: a bundle that is not valid gives bundle', () => {
  const step = stepNamed(testJob, /^Test the merge/);
  const m = mergeWorld();
  writeFileSync(join(m.temp, 'bundle', 'extra.txt'), 'x');
  assert.equal(hostStep(step, standIn(), testEnv(m)).out, 'result=bundle\n');
});

test('Test step: oversized output is cut and gives git-failed', () => {
  const step = stepNamed(testJob, /^Test the merge/);
  const m = mergeWorld();
  const sandbox = standIn();
  sandbox.env.STAND_IN_OVERSIZED = '600000';
  assert.equal(hostStep(step, sandbox, testEnv(m)).out, 'result=git-failed\n');
});

test('Push step: the real fix-bundle push puts the commit on the branch', () => {
  const m = mergeWorld();
  g(m.ws + '/repo', 'fetch', '-q', join(m.temp, 'bundle', 'fix.bundle'), 'refs/heads/worca-fix:refs/worca-fix/commit');
  const r = hostStep(stepNamed(push, /^Push the merge/), standIn(), { RUNNER_TEMP: m.temp, GITHUB_WORKSPACE: m.ws, HEAD_REF: 'feat', HEAD_SHA: m.head, BASE_SHA: m.base, COMMIT: m.commit, NUMBER: '7', GH_TOKEN: 't' });
  assert.equal(r.out, `status=yes\nreason=\npushed=${m.commit}\n`, r.stdout + r.stderr);
  assert.equal(g(m.w.a, 'ls-remote', 'origin', 'refs/heads/feat').split('\t')[0], m.commit);
});

function pushFake({ json, code = 0 }) {
  const dir = join(root, `p${Math.random().toString(36).slice(2)}`);
  const temp = join(dir, 'tmp');
  mkdirSync(temp, { recursive: true });
  const out = join(dir, 'out');
  writeFileSync(out, '');
  const fake = `docker() { printf '%s' '${json}'; return ${code}; }\n`;
  const r = spawnSync('bash', [...BASH, `${fake}${run(stepNamed(push, /^Push the merge/))}`], { env: { PATH: process.env.PATH, RUNNER_TEMP: temp, GITHUB_OUTPUT: out, GITHUB_WORKSPACE: dir, PR_REVIEW_IMAGE: 'img', COMMIT: 'abc' }, encoding: 'utf8' });
  return { status: r.status, out: readFileSync(out, 'utf8') };
}

test('Push step: unparsable output is push-unknown, a refusal keeps its reason', () => {
  assert.deepEqual(pushFake({ json: '{"status":"yes"}' }), { status: 0, out: 'status=yes\nreason=\npushed=abc\n' });
  assert.deepEqual(pushFake({ json: '{"status":"refused","reason":"moved"}', code: 3 }), { status: 0, out: 'status=refused\nreason=moved\n' });
  assert.deepEqual(pushFake({ json: 'garbage', code: 1 }), { status: 0, out: 'status=unknown\nreason=push-unknown\n' });
  assert.deepEqual(pushFake({ json: '{"status":"unknown","reason":"bad reason!"}' }), { status: 0, out: 'status=unknown\nreason=push-unknown\n' });
});

test('Push re-check gives its reason', () => {
  const step = stepNamed(push, /^Check the pull request again/);
  assert.equal(step.id, 'recheck');
  const dir = join(root, `rc${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(dir, 'tmp'), { recursive: true });
  const check = (json) => {
    const out = join(dir, 'out'); writeFileSync(out, '');
    const r = spawnSync('bash', [...BASH, `docker() { printf '%s' '${json}'; }\n${run(step)}`], { env: { PATH: process.env.PATH, RUNNER_TEMP: join(dir, 'tmp'), GITHUB_OUTPUT: out, GITHUB_WORKSPACE: dir, PR_REVIEW_IMAGE: 'img' }, encoding: 'utf8' });
    return { status: r.status, out: readFileSync(out, 'utf8') };
  };
  assert.deepEqual(check('{"status":"refused","reason":"closed"}'), { status: 1, out: 'status=refused\nreason=closed\n' });
  assert.deepEqual(check('nope'), { status: 1, out: 'status=unknown\nreason=pr-unread\n' });
  assert.deepEqual(check('{"status":"yes"}'), { status: 0, out: '' });
  assert.equal(push.outputs.status, '${{ steps.push.outputs.status || steps.recheck.outputs.status }}');
});

test('Record the cost: no run.log writes a cost of 0', () => {
  const step = stepNamed(resolve, /^Record the cost/);
  const temp = join(root, `cost${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(temp, 'worca'), { recursive: true });
  const r = spawnSync('bash', [...BASH, `docker() { echo docker-was-called; exit 9; }\n${run(step)}`], { env: { PATH: process.env.PATH, RUNNER_TEMP: temp, GITHUB_WORKSPACE: temp }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(readFileSync(join(temp, 'worca', 'cost', 'cost.json'), 'utf8')), { version: 1, costUsd: 0 });
  assert.ok(!r.stdout.includes('docker-was-called'));
});

test('Resolve sets the git identity of WORCA_IDENTITY in the checkout only, right before Prepare the merge', () => {
  const at = resolve.steps.findIndex((s) => /^Prepare the merge/.test(s.name));
  const step = resolve.steps[at - 1];
  assert.equal(step.name, 'Set the git identity');
  assert.doesNotMatch(run(step), /--global|--system/);
  const dir = join(root, `id${Math.random().toString(36).slice(2)}`);
  mkdirSync(join(dir, 'home'), { recursive: true });
  g(dir, 'init', '-q', 'repo');
  const globalFile = join(dir, 'global');
  writeFileSync(globalFile, '');
  const r = spawnSync('bash', [...BASH, run(step)], { cwd: dir, env: { PATH: process.env.PATH, HOME: join(dir, 'home'), GIT_CONFIG_GLOBAL: globalFile, GITHUB_WORKSPACE: dir }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(g(join(dir, 'repo'), 'config', '--local', 'user.name'), WORCA_IDENTITY.name);
  assert.equal(g(join(dir, 'repo'), 'config', '--local', 'user.email'), WORCA_IDENTITY.email);
  assert.equal(readFileSync(globalFile, 'utf8'), '');
});

test('Prepare the merge prints prepare.json whatever the exit code', () => {
  const step = stepNamed(resolve, /^Prepare the merge/);
  const prepare = (writes) => {
    const temp = join(root, `pm${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(temp, 'worca'), { recursive: true });
    const fake = `docker() { ${writes ? `printf '%s' '{"status":"unknown","detail":"who are you"}' > "$RUNNER_TEMP/worca/prepare.json"; ` : ''}return 1; }\n`;
    const r = spawnSync('bash', [...BASH, `${fake}${run(step)}`], { env: { PATH: process.env.PATH, RUNNER_TEMP: temp, GITHUB_WORKSPACE: temp, PR_REVIEW_IMAGE: 'img' }, encoding: 'utf8' });
    return { r, exit: readFileSync(join(temp, 'worca', 'prepare.exit'), 'utf8').trim() };
  };
  const shown = prepare(true);
  assert.equal(shown.r.status, 0);
  assert.ok(shown.r.stdout.includes('{"status":"unknown","detail":"who are you"}'));
  assert.equal(shown.exit, '1');
  const missing = prepare(false);
  assert.equal(missing.r.status, 0);
  assert.equal(missing.exit, '1');
});

test('Resolve and Test run end to end with a home that has no git identity', () => {
  const w = world(root);
  commitOnFeat(w, 'f.txt', 'feat\n');
  mkdirSync(join(w.b, '.worca'), { recursive: true });
  writeFileSync(join(w.b, '.worca', 'fix.json'), JSON.stringify({ version: 1, test: 'true', timeoutMs: 30000 }));
  g(w.b, 'add', '-A');
  teammatePush(w, 'f.txt', 'dev\n');
  g(w.a, 'push', '-q', 'origin', 'feat');
  const head = g(w.a, 'rev-parse', 'feat');
  g(w.a, 'push', '-q', 'origin', `${head}:refs/pull/7/head`);
  const strict = '[user]\n\tuseConfigOnly = true\n';
  const hostHome = join(root, `host${++worlds}`);
  mkdirSync(hostHome, { recursive: true });
  writeFileSync(join(hostHome, '.gitconfig'), strict);
  const ws = join(root, `ws${++worlds}`);
  const temp = join(ws, 'temp');
  mkdirSync(join(temp, 'worca', 'home'), { recursive: true });
  writeFileSync(join(temp, 'worca', 'home', '.gitconfig'), strict);
  cpSync(w.b, join(ws, 'repo'), { recursive: true });
  mkdirSync(join(ws, 'pr-review-plugin', 'plugins'), { recursive: true });
  symlinkSync(join(ROOT, 'plugins', 'pr-review'), join(ws, 'pr-review-plugin', 'plugins', 'pr-review'));
  const event = join(ws, 'event.json');
  writeFileSync(event, JSON.stringify({ issue: { title: 't' } }));
  assert.equal(spawnSync('git', ['-C', join(ws, 'repo'), 'config', '--local', '--get', 'user.name']).status, 1);
  const sandbox = standIn();
  const env = { HOME: hostHome, GIT_CONFIG_GLOBAL: join(hostHome, '.gitconfig'), RUNNER_TEMP: temp, GITHUB_WORKSPACE: ws, GITHUB_EVENT_PATH: event, PR_URL: 'https://github.com/o/r/pull/7', BASE_REF: 'dev', HEAD_REF: 'feat', HEAD_SHA: head, PR_REVIEW_CRITERIA_DIR: '.worca', GH_TOKEN: 't' };
  for (const k of Object.keys(env)) assert.ok(!/^(GIT_AUTHOR|GIT_COMMITTER|EMAIL)/.test(k), k);
  const step = (name) => hostStep(stepNamed(resolve, new RegExp(`^${name}`)), sandbox, env);
  assert.equal(step('Set the git identity').status, 0);
  const prepared = step('Prepare the merge');
  assert.equal(prepared.status, 0, prepared.stderr);
  const started = step('Start the merge');
  assert.equal(started.out.split('\n')[0], 'stage=ready', `${prepared.stdout}${started.stdout}${started.stderr}`);
  const merge = join(temp, 'worca', 'merge');
  writeFileSync(join(merge, 'f.txt'), 'feat\ndev\n');
  g(merge, 'commit', '-qam', 'resolved');
  writeFileSync(join(temp, 'worca', 'run.log'), 'Pipeline directory: /x/y\n');
  const finishOut = join(ws, 'finish.out');
  writeFileSync(finishOut, '');
  const code = `import { main } from ${JSON.stringify(join(ROOT, 'plugins/pr-review/ci/fix-resolve.mjs'))};
const deps = { reviewsOf: () => [{ cycle: 1, verdict: 'approve', summary: 'Resolved \`f.txt\`: kept both' }], tipOf: () => null, pauseOf: () => null };
process.exit(await main(['finish', '--worca-app', ${JSON.stringify(ROOT)}, '--dir', ${JSON.stringify(merge)}, '--prepared', ${JSON.stringify(join(temp, 'worca', 'prepare.json'))}, '--log', ${JSON.stringify(join(temp, 'worca', 'run.log'))}, '--exit', '0', '--out', ${JSON.stringify(join(temp, 'worca', 'result'))}, '--output', ${JSON.stringify(finishOut)}], { env: process.env, deps }));
`;
  const fin = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: { PATH: process.env.PATH, HOME: join(temp, 'worca', 'home'), WORCA_HOME: join(temp, 'worca', 'home'), WORCA_GIT: '1', BASE_REF: 'dev', HEAD_REF: 'feat' }, encoding: 'utf8' });
  const done = readFileSync(finishOut, 'utf8');
  assert.match(done, /^status=yes\ncommit=[0-9a-f]{40}\n/, `${fin.stdout}${fin.stderr}`);
  const commit = /commit=([0-9a-f]{40})/.exec(done)[1];
  const base = /base=([0-9a-f]{40})/.exec(done)[1];
  const tws = join(root, `ws${++worlds}`);
  const ttemp = join(tws, 'temp');
  mkdirSync(ttemp, { recursive: true });
  cpSync(join(temp, 'worca', 'result'), join(ttemp, 'bundle'), { recursive: true });
  g(w.b, 'fetch', '-q', 'origin', 'feat');
  cpSync(w.b, join(tws, 'repo'), { recursive: true });
  mkdirSync(join(tws, 'pr-review-plugin', 'plugins'), { recursive: true });
  symlinkSync(join(ROOT, 'plugins', 'pr-review'), join(tws, 'pr-review-plugin', 'plugins', 'pr-review'));
  const tsandbox = standIn();
  tsandbox.env.STAND_IN_GITCONFIG = join(hostHome, '.gitconfig');
  const tested = hostStep(stepNamed(testJob, /^Test the merge/), tsandbox, { HOME: hostHome, RUNNER_TEMP: ttemp, GITHUB_WORKSPACE: tws, HEAD_SHA: head, BASE_SHA: base, COMMIT: commit, PR_REVIEW_CRITERIA_DIR: '.worca' });
  assert.equal(tested.out, 'result=passed\n', tested.stderr);
});
