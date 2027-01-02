import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import YAML from 'yaml';
import { tmpDir } from './helpers/tmp.mjs';
import { useTempHome } from './helpers/temp-home.mjs';
import { g, GITCONFIG, commitOnFeat } from './helpers/base-world.mjs';
import { conflictScenario } from './helpers/conflict-scenario.mjs';
import { precheck, settingsOf } from '../plugins/pr-review/ci/review-decide.mjs';
import { main } from '../plugins/pr-review/ci/fix-decide.mjs';
import { createApi, monthState } from '../plugins/pr-review/ci/budget.mjs';
import { load as loadMerge } from '../plugins/pr-review/ci/conflict/merge.mjs';
import { load as loadPush } from '../plugins/pr-review/ci/conflict/push.mjs';
import { GraphOrchestrator } from '../src/core/orchestrator.mjs';
import { addLine } from '../src/core/memory/list.mjs';
import { normalizeAgentMeta } from '../src/shared/graph/agent-meta.mjs';

const APP = join(import.meta.dirname, '..');
const { conflictCheck, conflictGit } = await loadMerge(APP);
const { conflictPushFrom } = await loadPush(APP);
const flow = (file) => YAML.parse(readFileSync(join(APP, 'plugins/pr-review/ci/github', file), 'utf8'));

useTempHome(after, 'pr-safety-');
process.env.WORCA_GH_WRITE_TOKEN = 'dummy-write-token';
const scratch = tmpDir('pr-safety');
process.env.GIT_CONFIG_GLOBAL = join(scratch, 'cfg');
writeFileSync(process.env.GIT_CONFIG_GLOBAL, GITCONFIG);
const roots = [];
after(async () => Promise.all([scratch, ...roots].map((d) => rm(d, { recursive: true, force: true }))));

const REPO = 'o/r';
const prOf = (over = {}) => ({ number: 7, state: 'open', merged: false, mergeable: false, title: 'T', html_url: 'https://github.com/o/r/pull/7',
  head: { sha: 'a'.repeat(40), ref: 'feat', repo: { full_name: REPO } }, base: { ref: 'main', repo: { full_name: REPO } }, ...over });
const json = (body) => ({ status: 200, headers: new Headers(), json: async () => body });

test('a pull request from a fork gets no review when that is turned off, and never an answer or a conflict fix', async () => {
  const fork = prOf({ labels: [{ name: 'worca-review' }], head: { sha: 'a'.repeat(40), ref: 'feat', repo: { full_name: 'x/r' } } });
  const pre = precheck({ start: { kind: 'full', action: 'labeled' }, pr: fork, settings: settingsOf({ PR_REVIEW_FORKS: 'false' }), repo: REPO });
  assert.equal(pre.fork, true);
  assert.equal(pre.go, true);

  const review = flow('pr-review.yml').jobs;
  for (const name of ['budget', 'evidence', 'review']) assert.match(review[name].if, /needs\.decide\.outputs\.fork != 'true'/, name);
  for (const [name, job] of Object.entries(flow('pr-review-reply.yml').jobs)) {
    assert.match(job.if, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/, name);
  }

  const host = { permission: async () => ({ ok: true, role: 'write' }), getPr: async () => ({ ok: true, pr: fork }) };
  const check = await conflictCheck({ host, repo: REPO, number: 7, login: 'carol' });
  assert.deepEqual([check.status, check.reason], ['refused', 'fork']);
  const fix = flow('pr-review-fix.yml').jobs;
  assert.match(fix.resolve.if, /needs\.decide\.outputs\.go == 'true'/);
  assert.deepEqual(fix.test.needs, ['decide', 'resolve']);
  assert.deepEqual(fix.push.needs, ['decide', 'resolve', 'test']);
});

test('only a person with write access to the repository can start a conflict fix', async () => {
  const dir = scratch;
  const eventFile = join(dir, 'event.json');
  writeFileSync(eventFile, JSON.stringify({ action: 'created', issue: { number: 7, pull_request: {} },
    comment: { body: '/worca fix conflicts', created_at: 'x', updated_at: 'x', user: { login: 'carol', type: 'User' } } }));
  const env = { GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: '100', GITHUB_RUN_ATTEMPT: '1',
    GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/pr-review-fix.yml@refs/heads/main', GH_TOKEN: 't', GITHUB_API_URL: 'https://api.test' };
  const decide = async (permission) => {
    const fetch = async (url) => {
      const u = new URL(url);
      if (/\/permission$/.test(u.pathname)) return permission === null ? { status: 404, headers: new Headers(), json: async () => ({}) } : json({ role_name: permission, permission });
      return json({ total_count: 0, workflow_runs: [] });
    };
    const output = join(dir, `out-${permission}.txt`);
    writeFileSync(output, '');
    const calls = [];
    const spawn = async (args) => { calls.push(args); return { code: 0, stdout: JSON.stringify({ status: 'yes', pr: { head: { sha: 'a'.repeat(40), ref: 'feat' }, base: { ref: 'main' } } }) }; };
    await main(['--worca-app', APP, '--event', eventFile, '--output', output], { env, fetch, spawn, now: () => Date.parse('2026-12-15T12:00:00Z') });
    return { go: /^go=(.*)$/m.exec(readFileSync(output, 'utf8'))?.[1], calls };
  };
  for (const permission of ['read', 'triage', null]) {
    const r = await decide(permission);
    assert.deepEqual([r.go, r.calls.length], ['false', 0], String(permission));
  }
  for (const permission of ['write', 'admin']) {
    const r = await decide(permission);
    assert.equal(r.go, 'true', permission);
    assert.ok(r.calls[0].includes('check'));
  }
  let asked = false;
  const host = { permission: async () => ({ ok: true, role: 'read' }), getPr: async () => { asked = true; return { ok: true, pr: prOf() }; } };
  const refused = await conflictCheck({ host, repo: REPO, number: 7, login: 'carol' });
  assert.deepEqual([refused.status, refused.reason, asked], ['refused', 'not-allowed', false]);
});

test('the conflict fix pushes only the commit it built, and only when the branch has not moved', async () => {
  const s = conflictScenario(roots);
  const args = (commit) => ({ dir: s.w.b, remote: 'origin', branch: 'feat', headSha: s.headSha, baseSha: s.baseSha, commit });
  const sha = s.mergeCommit();
  const wrong = await conflictPushFrom(args(s.headSha));
  assert.deepEqual([wrong.status, wrong.reason, s.remoteFeat()], ['refused', 'commits', s.headSha]);
  const pushes = [];
  const git = (a, o) => { if (a[0] === 'push') pushes.push(a); return conflictGit(a, o); };
  const ok = await conflictPushFrom({ ...args(sha), git });
  assert.equal(pushes.length, 1);
  assert.ok(!pushes[0].some((a) => /^(-f|--force.*|\+.*)$/.test(a)), pushes[0].join(' '));
  assert.equal(pushes[0].at(-1), `${sha}:refs/heads/feat`);
  assert.equal(ok.status, 'yes', JSON.stringify(ok));
  assert.equal(s.remoteFeat(), sha);

  const m = conflictScenario(roots);
  const msha = m.mergeCommit();
  commitOnFeat(m.w, 'g.txt', 'l\n');
  g(m.w.a, 'push', '-q', 'origin', 'feat');
  const moved = m.remoteFeat();
  const late = await conflictPushFrom({ dir: m.w.b, remote: 'origin', branch: 'feat', headSha: m.headSha, baseSha: m.baseSha, commit: msha });
  assert.deepEqual([late.status, late.reason, m.remoteFeat()], ['refused', 'moved', moved]);

  const push = flow('pr-review-fix.yml').jobs.push;
  assert.equal(push.env.COMMIT, '${{ needs.resolve.outputs.commit }}');
  assert.equal(push.env.HEAD_SHA, '${{ needs.decide.outputs.head }}');
  const step = push.steps.find((x) => x.name === 'Push the merge');
  assert.match(step.run, /--commit "\$COMMIT"/);
  assert.match(step.run, /--head "\$HEAD_SHA"/);
});

test('no review starts when the monthly budget is used up', async () => {
  const run = { id: 100, created_at: '2026-12-05T00:00:00Z', status: 'completed', conclusion: 'success', run_attempt: 1 };
  const fetch = async (url) => {
    const u = new URL(url);
    const listed = /\/workflows\/pr-review\.yml\/runs$/.test(u.pathname) && u.searchParams.get('event') !== 'workflow_run';
    return json({ total_count: listed ? 1 : 0, workflow_runs: listed ? [run] : [] });
  };
  const tally = { version: 1, month: '2026-12', attempts: [{ workflow: 'pr-review.yml', runId: 100, attempt: 1, costUsd: 20 }] };
  const state = (budgetUsd) => monthState({ api: createApi({ fetch, base: 'https://api.test', token: 't' }), repo: REPO, runId: 200, runAttempt: 1, budgetUsd, capUsd: 5, nowMs: Date.parse('2026-12-10T00:00:00Z'), tally });
  const used = await state(20);
  assert.deepEqual([used.spentUsd, used.held], [20, true]);
  assert.equal((await state(20.01)).held, false);

  const jobs = flow('pr-review.yml').jobs;
  for (const name of ['evidence', 'review']) assert.match(jobs[name].if, /needs\.budget\.outputs\.allowed == 'true'/, name);
});

test('a reviewing agent gets no line of the memory and no way to correct one', async () => {
  const key = 'shop-1a2b3c4d';
  await addLine('everywhere', { text: 'Private note of the owner.' });
  await addLine(key, { text: 'Private note about the shop.' });
  const pipeline = tmpDir('pr-safety-run');
  roots.push(pipeline);
  const host = Object.assign(Object.create(GraphOrchestrator.prototype), {
    members: [{ projectKey: key }], memberByKey: new Map(), pipeline: { dir: pipeline }, execEnvKind: 'local', memoryOff: false, _memoryWarnings: new Set(), _log() {} });
  const given = (name, meta) => host._memoryFor({ kind: 'agent', key: name, meta }, `${name}-1`);

  const plain = given('implementer', {});
  assert.match(plain.memoryBlock, /Private note of the owner[\s\S]*Private note about the shop/);
  assert.match(plain.memoryBlock, /memory-fix/);

  const folder = join(APP, 'plugins/pr-review/agents');
  const metas = readdirSync(folder).filter((f) => f.endsWith('.meta.json')).map((f) => normalizeAgentMeta(JSON.parse(readFileSync(join(folder, f), 'utf8'))));
  const reviewers = metas.map((m) => m.meta ?? m).filter((m) => m.writes === 'outputs');
  assert.deepEqual(reviewers.map((m) => m.key).sort(), ['prReviewChallenge', 'prReviewCore', 'prReviewDesign', 'prReviewReply', 'prReviewSecurity', 'prReviewTests', 'prReviewUpdate']);
  for (const meta of reviewers) {
    assert.deepEqual(given(meta.key, meta), { memoryBlock: '', helperMemoryBlock: '', memoryGiven: { off: true } }, meta.key);
  }
});
