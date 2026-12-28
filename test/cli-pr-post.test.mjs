import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve, dirname, join, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { writeReview } from '../src/core/artifacts.mjs';
import { normalizeReview } from '../src/core/protocol.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(__dirname, '..', 'src', 'cli', 'worca-cc.mjs');
const home = useTempHome(after);

function run(args, extraEnv = {}) {
  return new Promise((res) => {
    const env = { ...process.env, WORCA_HOME: home, HOME: home, USERPROFILE: home, WORCA_MOCK: '1', ...extraEnv };
    delete env.WORCA_FLAGS;
    Object.assign(env, extraEnv.WORCA_FLAGS === undefined ? {} : { WORCA_FLAGS: extraEnv.WORCA_FLAGS });
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (b) => (stdout += b.toString()));
    child.stderr.on('data', (b) => (stderr += b.toString()));
    child.on('exit', (code) => res({ code: code ?? 0, stdout, stderr }));
  });
}

const verdict = (name, obj) => { const p = join(home, name); writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj)); return p; };

function fakeGh(tag, { reviewStatus = '200 OK', pr = '{"state":"open","head":{"sha":"abc1234def5678abc1234def5678abc1234def56"}}', reviews = '[]', user = '{"login":"worca-bot"}', prStatus = '200 OK' } = {}) {
  const dir = join(home, `bin-${tag}`);
  mkdirSync(dir, { recursive: true });
  const log = join(dir, 'gh.log');
  const script = `#!/bin/sh
echo "$@" >> "${log}"
case "$*" in
  *"/files"*) printf 'HTTP/2.0 200 OK\\r\\n\\r\\n[{"filename":"src/a.js"}]'; exit 0;;
  *"-X GET"*"/reviews"*) printf 'HTTP/2.0 200 OK\\r\\n\\r\\n%s' '${reviews}'; exit 0;;
  *"-X GET"*"/pulls/7") case "${prStatus}" in 200*) printf 'HTTP/2.0 200 OK\\r\\n\\r\\n%s' '${pr}'; exit 0;; *) printf 'HTTP/2.0 ${prStatus}\\r\\n\\r\\n{}'; echo "HTTP ${prStatus}" >&2; exit 1;; esac;;
  *"-X GET"*" user") printf 'HTTP/2.0 200 OK\\r\\n\\r\\n%s' '${user}'; exit 0;;
  *"/reviews"*) case "${reviewStatus}" in 200*) printf 'HTTP/2.0 200 OK\\r\\n\\r\\n{"id":1}'; exit 0;; *) printf 'HTTP/2.0 ${reviewStatus}\\r\\n\\r\\n{"message":"refused"}'; echo "HTTP ${reviewStatus}" >&2; exit 1;; esac;;
esac
exit 0
`;
  const file = join(dir, 'gh');
  writeFileSync(file, script);
  chmodSync(file, 0o755);
  return { dir, log, path: `${dir}${delimiter}${process.env.PATH}`, calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim() : '') };
}

const GOOD = { verdict: 'pass', summary: 'Looks fine.', issues: [{ severity: 'major', title: 'Null deref in parser', detail: 'x', location: 'src/a.js:3' }] };

test('dry run from a verdict file prints the review and calls no host', async () => {
  const gh = fakeGh('dry');
  const v = verdict('dry.json', GOOD);
  const r = await run(['pr', 'post', '--verdict', v, '--dry-run', '--json'], { PATH: gh.path });
  assert.equal(r.code, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.equal(o.posted, false);
  assert.equal(o.dryRun, true);
  assert.equal(o.pr, null);
  assert.match(o.review.body, /### Worca review/);
  assert.match(JSON.stringify(o.review), /Null deref in parser/);
  assert.equal(gh.calls(), '');
});

test('dry run with request_changes says so', async () => {
  const v = verdict('rc.json', { ...GOOD, verdict: 'request_changes', score: 42 });
  const j = await run(['pr', 'post', '--verdict', v, '--dry-run', '--json']);
  const o = JSON.parse(j.stdout);
  assert.equal(o.event, 'REQUEST_CHANGES');
  assert.equal(o.changesRequested, true);
  assert.equal(o.score, 42);
  const h = await run(['pr', 'post', '--verdict', v, '--dry-run']);
  assert.equal(h.code, 0, h.stderr);
  assert.match(h.stdout, /Request changes/);
  assert.match(h.stdout, /Score: 42/);
  assert.match(h.stdout, /no PR given/);
});

test('dry run from a run id reads the run\'s verdicts', async () => {
  const id = 'prpost0001abcdef';
  const iso = new Date().toISOString();
  getDb().prepare(`INSERT INTO pipelines (id, project_key, target, title, status, phase, cycle, started_at, updated_at)
    VALUES (?, 'proj-a', 'project', 'demo', 'done', 'plan', 1, ?, ?)`).run(id, iso, iso);
  await writeReview(id, 'impl', 1, normalizeReview({ verdict: 'pass', summary: 'Run review.', issues: [{ severity: 'minor', title: 'Run issue title' }] }));
  const r = await run(['pr', 'post', '--run', 'prpost0001', '--dry-run', '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).review.body, /Run issue title/);
  const none = 'prpost0002abcdef';
  getDb().prepare(`INSERT INTO pipelines (id, project_key, target, title, status, phase, cycle, started_at, updated_at)
    VALUES (?, 'proj-a', 'project', 'demo', 'done', 'plan', 1, ?, ?)`).run(none, iso, iso);
  const e = await run(['pr', 'post', '--run', 'prpost0002', '--dry-run']);
  assert.equal(e.code, 1);
  assert.match(e.stderr, /wrote no review/);
});

test('an invalid verdict file is refused with its reason', async () => {
  const bad = await run(['pr', 'post', '--verdict', verdict('arr.json', '[]'), '--dry-run']);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /the verdict file is not valid: the verdict must be a JSON object/);
  const missing = await run(['pr', 'post', '--verdict', join(home, 'nope.json'), '--dry-run']);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /cannot read the verdict file/);
});

test('a directory as the verdict file is refused and calls no host', async () => {
  const gh = fakeGh('dir');
  const r = await run(['pr', 'post', '--verdict', home, '--dry-run'], { PATH: gh.path });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /the verdict file is not a regular file/);
  assert.equal(existsSync(gh.log), false);
});

test('usage: --run and --verdict together, no --pr without --dry-run, a bad --head', async () => {
  const v = verdict('u.json', GOOD);
  const both = await run(['pr', 'post', '--run', 'abc', '--verdict', v, '--dry-run']);
  assert.equal(both.code, 2);
  assert.match(both.stderr, /give exactly one of --run <id> or --verdict <file>/);
  const nopr = await run(['pr', 'post', '--verdict', v]);
  assert.equal(nopr.code, 2);
  assert.match(nopr.stderr, /--pr <url> is required \(or use --dry-run\)/);
  const head = await run(['pr', 'post', '--verdict', v, '--dry-run', '--head', 'zzz']);
  assert.equal(head.code, 2);
  assert.match(head.stderr, /--head must be a commit SHA/);
  const verb = await run(['pr', 'bogus']);
  assert.equal(verb.code, 2);
  assert.match(verb.stderr, /unknown pr command "bogus"/);
  const conflict = await run(['pr', 'conflict', 'check']);
  assert.equal(conflict.code, 2);
  assert.match(conflict.stderr, /unknown pr command "conflict"/);
});

test('posts on GitHub through the existing host', async () => {
  const gh = fakeGh('ok');
  const v = verdict('ok.json', GOOD);
  const r = await run(['pr', 'post', '--pr', 'https://github.com/o/r/pull/7', '--verdict', v, '--head', 'abc1234'], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Review posted on https:\/\/github\.com\/o\/r\/pull\/7\./);
  const calls = gh.calls().split('\n');
  assert.equal(calls.filter((l) => /\/files/.test(l)).length, 1);
  assert.equal(calls.filter((l) => /-X POST .*repos\/o\/r\/pulls\/7\/reviews/.test(l)).length, 1);
});

const PR7 = 'https://github.com/o/r/pull/7';
const HEAD7 = 'abc1234def5678abc1234def5678abc1234def56';

test('a moved head exits 3 with skipped superseded and posts nothing', async () => {
  const gh = fakeGh('moved');
  const v = verdict('mv.json', GOOD);
  const r = await run(['pr', 'post', '--pr', PR7, '--verdict', v, '--head', 'ffffff0', '--json'], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(r.code, 3, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.equal(o.skipped, 'superseded'); assert.equal(o.posted, false);
  assert.doesNotMatch(gh.calls(), /-X POST/);
});

test('a closed pull request exits 3 with skipped closed', async () => {
  const gh = fakeGh('closed', { pr: '{"state":"closed","merged":true,"head":{"sha":"abc1234def5678abc1234def5678abc1234def56"}}' });
  const r = await run(['pr', 'post', '--pr', PR7, '--verdict', verdict('cl.json', GOOD), '--json'], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(r.code, 3);
  assert.equal(JSON.parse(r.stdout).skipped, 'closed');
  assert.match(r.stderr, /merged/);
});

test('an own review of this head and key: exit 0, alreadyPosted, no POST', async () => {
  const body = `<!-- worca:automation -->\n<!-- worca:review head=${HEAD7} key=k1 -->\nx`;
  const gh = fakeGh('own', { reviews: JSON.stringify([{ user: { login: 'worca-bot' }, body, commit_id: HEAD7 }]) });
  const r = await run(['pr', 'post', '--pr', PR7, '--verdict', verdict('own.json', GOOD), '--key', 'k1', '--json'], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(r.code, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.equal(o.alreadyPosted, true); assert.equal(o.posted, false);
  assert.doesNotMatch(gh.calls(), /-X POST/);
  const other = await run(['pr', 'post', '--pr', PR7, '--verdict', verdict('own.json', GOOD), '--key', 'k2', '--as', 'worca-bot'], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(other.code, 0, other.stderr);
  assert.match(other.stdout, /Review posted/);
});

test('already posted with --json: event is the posted review\'s state, not the new verdict\'s', async () => {
  const body = `<!-- worca:automation -->\n<!-- worca:review head=${HEAD7} key=k1 -->\nx`;
  const gh = fakeGh('ownstate', { reviews: JSON.stringify([{ user: { login: 'worca-bot' }, body, commit_id: HEAD7, state: 'CHANGES_REQUESTED' }]) });
  const r = await run(['pr', 'post', '--pr', PR7, '--verdict', verdict('os.json', GOOD), '--key', 'k1', '--json'], { PATH: gh.path, GH_TOKEN: 'test-token' });
  const o = JSON.parse(r.stdout);
  assert.equal(o.event, 'REQUEST_CHANGES');
  assert.equal(o.changesRequested, true);
});

test('an unreadable pull request exits 1 and says why', async () => {
  const gh = fakeGh('unread', { prStatus: '500 Server Error' });
  const r = await run(['pr', 'post', '--pr', PR7, '--verdict', verdict('un.json', GOOD)], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /the review was not posted: the pull request could not be read/);
  assert.doesNotMatch(gh.calls(), /-X POST/);
  const j = await run(['pr', 'post', '--pr', PR7, '--verdict', verdict('un.json', GOOD), '--json'], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(j.code, 1);
  assert.equal(JSON.parse(j.stdout).unread, true);
});

test('--verdict without --key: the same verdict is posted once, another one again', async () => {
  const text = JSON.stringify(GOOD);
  const key = `verdict-${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
  const body = `<!-- worca:automation -->\n<!-- worca:review head=${HEAD7} key=${key} -->\nx`;
  const gh = fakeGh('vkey', { reviews: JSON.stringify([{ user: { login: 'worca-bot' }, body, commit_id: HEAD7 }]) });
  const same = await run(['pr', 'post', '--pr', PR7, '--verdict', verdict('v1.json', text), '--json'], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(JSON.parse(same.stdout).alreadyPosted, true);
  const other = await run(['pr', 'post', '--pr', PR7, '--verdict', verdict('v2.json', { ...GOOD, summary: 'Different.' }), '--json'], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(JSON.parse(other.stdout).posted, true);
});

test('a refused /user without --as still posts', async () => {
  const gh = fakeGh('nouser', { user: '{}' });
  const r = await run(['pr', 'post', '--pr', PR7, '--verdict', verdict('nu.json', GOOD)], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(r.code, 0, r.stderr);
  assert.match(gh.calls(), /-X POST .*repos\/o\/r\/pulls\/7\/reviews/);
});

test('usage: a bad --key or --as exits 2', async () => {
  const v = verdict('ka.json', GOOD);
  assert.equal((await run(['pr', 'post', '--verdict', v, '--dry-run', '--key', 'a b'])).code, 2);
  assert.equal((await run(['pr', 'post', '--verdict', v, '--dry-run', '--as', '-x'])).code, 2);
});

test('a refused post exits 1', async () => {
  const gh = fakeGh('refused', { reviewStatus: '403 Forbidden' });
  const v = verdict('ref.json', GOOD);
  const r = await run(['pr', 'post', '--pr', 'https://github.com/o/r/pull/7', '--verdict', v], { PATH: gh.path, GH_TOKEN: 'test-token' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /the review was not posted/);
});

test('worca --help lists pr post', async () => {
  const h = await run(['--help']);
  assert.match(h.stdout, /^ {2}pr post --pr <url>/m);
  assert.doesNotMatch(h.stdout.split('\n').find((l) => /^ {2}pr post/.test(l)), /Labs/);
  const p = await run(['pr', 'help']);
  assert.equal(p.code, 0);
  assert.match(p.stdout, /--dry-run/);
});
