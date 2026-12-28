import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { rm } from 'node:fs/promises';
import { tmpDir } from './helpers/tmp.mjs';
import { gateOf, countAttempts, decisionOf, permissionOf, main } from '../plugins/pr-review/ci/fix-decide.mjs';
import { createApi, BudgetReadError } from '../plugins/pr-review/ci/budget.mjs';
import { isFixCommand, isFreshComment } from '../src/core/pr-resolve.mjs';

const APP = join(import.meta.dirname, '..');
const root = tmpDir('pr-review-ci-fix-decide');
after(() => rm(root, { recursive: true, force: true }));
const NOW = Date.parse('2026-12-15T12:00:00Z');
const lib = { isFixCommand, isFreshComment };
const SHA = 'a'.repeat(40);

const event = (over = {}) => ({
  action: 'created',
  issue: { number: 7, pull_request: {}, title: 'T' },
  comment: { body: '/worca fix conflicts', created_at: 'x', updated_at: 'x', user: { login: 'carol', type: 'User' } },
  ...over,
});

test('gateOf: the command from a person passes', () => {
  assert.deepEqual(gateOf(event(), lib), { ok: true, number: 7, login: 'carol' });
});

test('gateOf: edited, bot by type, bot by login, second-line command and plain issues are refused', () => {
  const comment = (over) => ({ ...event().comment, ...over });
  assert.equal(gateOf(event({ comment: comment({ updated_at: 'y' }) }), lib).why, 'edited');
  assert.equal(gateOf(event({ comment: comment({ user: { login: 'x', type: 'Bot' } }) }), lib).why, 'bot');
  assert.equal(gateOf(event({ comment: comment({ user: { login: 'x[bot]', type: 'User' } }) }), lib).why, 'bot');
  assert.equal(gateOf(event({ comment: comment({ body: 'hi\n/worca fix conflicts' }) }), lib).why, 'not-the-command');
  assert.equal(gateOf(event({ issue: { number: 7 } }), lib).why, 'not-a-pr');
  assert.equal(gateOf(event({ action: 'edited' }), lib).why, 'not-the-command');
  assert.equal(gateOf(event({ comment: comment({ user: { login: 'bad login', type: 'User' } }) }), lib).why, 'login');
});

function world() {
  const w = { runs: [], jobs: {}, fail: false, total: null, role: 'write', permissionStatus: 200, urls: [] };
  const json = (body) => ({ status: 200, headers: new Headers(), json: async () => body });
  w.fetch = async (url) => {
    const u = new URL(url);
    w.urls.push(`${u.pathname}${u.search}`);
    let m;
    if (/\/collaborators\/[^/]+\/permission$/.test(u.pathname)) {
      if (w.permissionStatus !== 200) return { status: w.permissionStatus, headers: new Headers(), json: async () => ({}) };
      return json({ role_name: w.role });
    }
    if (w.fail) return { status: 500, headers: new Headers(), json: async () => ({}) };
    if (/\/workflows\/[^/]+\/runs$/.test(u.pathname)) {
      const status = u.searchParams.get('status');
      const listed = w.runs.filter((r) => r.status === status || (status === 'success' && r.status === 'completed'));
      return json({ total_count: w.total ?? listed.length, workflow_runs: listed });
    }
    if ((m = /\/runs\/(\d+)\/jobs$/.exec(u.pathname))) return json({ total_count: 0, jobs: w.jobs[m[1]] || [] });
    return { status: 404, headers: new Headers(), json: async () => ({}) };
  };
  w.run = (id, over = {}, resolve = {}, push = null) => {
    w.runs.push({ id, created_at: '2026-12-15T01:00:00Z', status: 'completed', conclusion: 'success', run_attempt: 1, display_title: 'Fix conflicts of PR #7', ...over });
    if (resolve) (w.jobs[id] ||= []).push({ name: 'Resolve', run_attempt: 1, status: 'completed', conclusion: 'success', started_at: '2026-12-15T01:01:00Z', ...resolve });
    if (push) (w.jobs[id] ||= []).push({ name: 'Push', run_attempt: 1, status: 'completed', conclusion: 'success', ...push });
  };
  return w;
}
const count = (w, over = {}) => countAttempts({ api: createApi({ fetch: w.fetch, base: 'https://api.test', token: 't' }), repo: 'o/r', workflowFile: 'pr-review-fix.yml', number: 7, nowMs: NOW, ...over });

test('countAttempts: asks per status and never lists skipped runs', async () => {
  const w = world();
  w.run(1);
  await count(w);
  const statuses = w.urls.filter((u) => u.includes('/runs?')).map((u) => new URL(`https://x${u}`).searchParams.get('status'));
  assert.deepEqual(statuses, ['success', 'failure', 'cancelled', 'timed_out', 'in_progress', 'queued', 'waiting', 'pending', 'requested']);
  assert.ok(!statuses.includes('skipped'));
});

test('countAttempts: each started Resolve counts on its start day, earlier attempts of this run included', async () => {
  const w = world();
  w.run(1, { run_attempt: 2 }, { run_attempt: 1 });
  w.jobs[1].push({ name: 'Resolve', run_attempt: 2, status: 'completed', conclusion: 'success', started_at: '2026-12-14T23:00:00Z' });
  w.run(2, {}, { conclusion: 'skipped', started_at: null });
  w.run(100);
  assert.deepEqual(await count(w), { attemptsOnPr: 3, today: 2, running: 0 });
});

test('countAttempts: a Resolve listed again by a partial re-run with the same started_at counts once', async () => {
  const w = world();
  w.run(1, { run_attempt: 2, status: 'in_progress', conclusion: null }, { run_attempt: 1 });
  w.jobs[1].push({ name: 'Resolve', run_attempt: 2, status: 'completed', conclusion: 'success', started_at: '2026-12-15T01:01:00Z' });
  assert.deepEqual(await count(w), { attemptsOnPr: 1, today: 1, running: 1 });
});

test('countAttempts: a completed run is never running', async () => {
  const w = world();
  w.run(1);
  assert.equal((await count(w)).running, 0);
});

test('countAttempts: another PR counts for the day but not for the PR; older runs only for the PR', async () => {
  const w = world();
  w.run(1, { display_title: 'Fix conflicts of PR #8' }, {}, {});
  w.run(2, { created_at: '2026-12-10T01:00:00Z' }, { started_at: '2026-12-10T01:01:00Z' }, {});
  assert.deepEqual(await count(w), { attemptsOnPr: 1, today: 1, running: 0 });
});

test('countAttempts: running until Push ended or was skipped', async () => {
  const w = world();
  w.run(1, { status: 'in_progress', conclusion: null, display_title: 'Fix conflicts of PR #9' }, { status: 'in_progress', conclusion: null });
  assert.equal((await count(w)).running, 1);
  const done = world();
  done.run(1, {}, {}, { conclusion: 'skipped' });
  done.run(2, { status: 'in_progress', conclusion: null }, {}, { status: 'in_progress', conclusion: null });
  assert.equal((await count(done)).running, 1);
});

test('countAttempts: an unreadable or too long list throws', async () => {
  const w = world();
  w.fail = true;
  await assert.rejects(count(w), BudgetReadError);
});

test('countAttempts: more than 1000 of one status is refused', async () => {
  const big = world();
  big.total = 1001;
  await assert.rejects(count(big), BudgetReadError);
});

test('permissionOf: role_name, permission, 404 and errors', async () => {
  const w = world();
  const ask = () => permissionOf({ fetch: w.fetch, base: 'https://api.test', token: 't', repo: 'o/r', login: 'a b' });
  w.role = 'Write';
  assert.deepEqual(await ask(), { ok: true, role: 'write' });
  assert.ok(w.urls[0].endsWith('/collaborators/a%20b/permission'));
  assert.deepEqual(await permissionOf({ fetch: async () => ({ status: 200, json: async () => ({ permission: 'admin' }) }), base: 'https://api.test', token: 't', repo: 'o/r', login: 'x' }), { ok: true, role: 'admin' });
  w.permissionStatus = 404;
  assert.deepEqual(await ask(), { ok: true, role: '' });
  w.permissionStatus = 500;
  await assert.rejects(ask(), BudgetReadError);
  await assert.rejects(permissionOf({ fetch: async () => { throw new Error('down'); }, base: 'https://api.test', token: 't', repo: 'o/r', login: 'x' }), BudgetReadError);
  await assert.rejects(permissionOf({ fetch: async () => ({ status: 200, json: async () => { throw new Error('x'); } }), base: 'https://api.test', token: 't', repo: 'o/r', login: 'x' }), BudgetReadError);
});

test('fix-decide imports only createApi and BudgetReadError from budget.mjs', () => {
  const src = readFileSync(join(APP, 'plugins/pr-review/ci/fix-decide.mjs'), 'utf8');
  assert.match(src, /import \{ createApi, BudgetReadError \} from '\.\/budget\.mjs';/);
});

test('decisionOf: each check result maps to its answer', () => {
  const gate = { ok: true, number: 7, login: 'carol' };
  const pr = { head: { sha: SHA, ref: 'feat' }, base: { ref: 'dev' } };
  assert.equal(decisionOf({ gate: { ok: false, why: 'bot' } }).asker, '');
  assert.equal(decisionOf({ gate, check: { status: 'refused', reason: 'not-allowed' } }).answer, 'none');
  assert.deepEqual(['refusal', 'fork'], [decisionOf({ gate, check: { status: 'refused', reason: 'fork', pr } }).answer, decisionOf({ gate, check: { status: 'refused', reason: 'fork', pr } }).reason]);
  assert.equal(decisionOf({ gate, check: { status: 'unknown', reason: 'pr-unread' } }).answer, 'failure');
  const yes = decisionOf({ gate, check: { status: 'yes', pr } });
  assert.deepEqual([yes.go, yes.head, yes['base-ref'], yes['head-ref'], yes.base], ['true', SHA, 'dev', 'feat', '']);
});

const KEYS = ['go', 'answer', 'reason', 'asker', 'head', 'base', 'base-ref', 'head-ref', 'login', 'attempt', 'pr-url'];
const baseEnv = { GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '100', GITHUB_RUN_ATTEMPT: '2', GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/pr-review-fix.yml@refs/heads/main', GH_TOKEN: 't', GITHUB_API_URL: 'https://api.test' };

async function run(ev, { env = {}, w = world(), spawn } = {}) {
  const dir = tmpDir('fix-decide-run');
  const eventFile = join(dir, 'event.json');
  const output = join(dir, 'out.txt');
  writeFileSync(eventFile, JSON.stringify(ev));
  writeFileSync(output, '');
  const calls = [];
  const code = await main(['--worca-app', APP, '--event', eventFile, '--output', output], {
    env: { ...baseEnv, ...env }, fetch: w.fetch, now: () => NOW,
    ...(spawn ? { spawn: async (args) => { calls.push(args); return spawn(args); } } : {}),
  });
  const out = Object.fromEntries(readFileSync(output, 'utf8').split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  return { code, out, calls };
}

test('main: a gate failure gives go=false, answer=none and only the allowed keys', async () => {
  const r = await run(event({ issue: { number: 7 } }));
  assert.equal(r.code, 0);
  assert.deepEqual(Object.keys(r.out), KEYS);
  assert.deepEqual([r.out.go, r.out.answer, r.out.asker], ['false', 'none', '']);
});

const yesCheck = { status: 'yes', pr: { head: { sha: SHA, ref: 'feat' }, base: { ref: 'dev' } } };

test('main: a yes passes the counts and the budget flag to check and goes', async () => {
  const w = world();
  w.run(1, {}, {}, {});
  const r = await run(event(), { w, env: { FIX_BUDGET_SET: 'true', FIX_BUDGET_ALLOWED: 'false' }, spawn: () => ({ code: 0, stdout: JSON.stringify(yesCheck) }) });
  assert.equal(r.out.go, 'true');
  assert.equal(r.out['pr-url'], 'https://github.com/o/r/pull/7');
  const args = r.calls[0];
  assert.deepEqual(args.slice(args.indexOf('--attempts'), args.indexOf('--attempts') + 6), ['--attempts', '1', '--today', '1', '--running', '0']);
  assert.equal(r.out.attempt, '2');
  assert.ok(args.includes('--budget-reached'));
});

test('main: an unreadable run list is a start-refused failure and check is not run', async () => {
  const w = world();
  w.fail = true;
  const r = await run(event(), { w, spawn: () => assert.fail('check must not run') });
  assert.deepEqual([r.out.go, r.out.answer, r.out.reason, r.out.asker], ['false', 'failure', 'start-refused', 'person']);
});

test('main: no write access answers nobody and counts nothing', async () => {
  const w = world();
  w.role = 'read';
  const r = await run(event(), { w, spawn: () => assert.fail('check must not run') });
  assert.equal(r.code, 0);
  assert.deepEqual([r.out.go, r.out.answer, r.out.asker], ['false', 'none', '']);
  assert.ok(w.urls.every((u) => u.includes('/permission')));
});

test('main: an unread permission fails the job and counts nothing', async () => {
  const w = world();
  w.permissionStatus = 500;
  const r = await run(event(), { w, spawn: () => assert.fail('check must not run') });
  assert.equal(r.code, 1);
  assert.deepEqual([r.out.go, r.out.answer, r.out.asker], ['false', 'none', '']);
  assert.equal(w.urls.length, 1);
});

test('main: an unparsable check answer is a failure', async () => {
  const r = await run(event(), { spawn: () => ({ code: 2, stdout: '' }) });
  assert.equal(r.out.answer, 'failure');
});

test('main: a real check on a fork is refused with answer=refusal, reason=fork', async () => {
  const pr = { number: 7, state: 'open', mergeable: false, head: { sha: SHA, ref: 'feat', repo: { full_name: 'x/r' } }, base: { ref: 'main', repo: { full_name: 'o/r' } } };
  const bin = join(root, 'bin'); mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
case "$*" in
  *"/permission"*) printf 'HTTP/2.0 200 OK\\r\\n\\r\\n{"role_name":"write"}'; exit 0;;
  *"/pulls/7") printf 'HTTP/2.0 200 OK\\r\\n\\r\\n%s' '${JSON.stringify(pr)}'; exit 0;;
esac
exit 1
`);
  chmodSync(join(bin, 'gh'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${saved}`;
  try {
    const w = world();
    const r = await run(event(), { w, env: { PATH: process.env.PATH, HOME: root, WORCA_HOME: root } });
    assert.deepEqual([r.out.go, r.out.answer, r.out.reason], ['false', 'refusal', 'fork']);
  } finally { process.env.PATH = saved; }
});

test('usage errors exit 2', async () => {
  assert.equal(await main([], { env: {} }), 2);
});
