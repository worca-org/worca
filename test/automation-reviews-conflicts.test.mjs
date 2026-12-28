import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { createRule, createAutomationEngine, listEvents, AUTOMATION_MARKER } from '../src/core/automations.mjs';
import { postReview, buildReview } from '../src/core/automation-reviews.mjs';

useTempHome(after, 'automation-reviews-conflicts-');

const REPO = 'example-org/example-repo';
const PR = 7;
const T0 = Date.parse('2026-10-22T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

beforeEach(() => {
  getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events; DELETE FROM automation_cursors');
});

const prRule = (options) => createRule({ projectKey: 'proj-1', projectDir: '/repo', repo: REPO, event: 'pr.opened', action: 'review',
  workflowId: 'wf_review', options, now: T0 });
const reviewedRow = (r) => getDb().prepare(`INSERT INTO automation_events (id, rule_id, project_key, repo, subject, kind, number, url, title,
    author, head_sha, action, via, status, started_at, run_id, activity_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pr', ?, ?, 'T', 'alice', 'abc', 'review',
    'poll', 'done', ?, 'run-x', ?, ?, ?)`).run(`aev_${r.id}`, r.id, r.projectKey, REPO, `pr:${REPO}#${PR}@abc`, PR, `https://github.com/${REPO}/pull/${PR}`,
  iso(T0), iso(T0), iso(T0), iso(T0));
const comment = (body, over = {}) => ({ id: Math.floor(Math.random() * 1e9), body, user: { login: 'carol', type: 'User' }, author_association: 'MEMBER',
  created_at: iso(T0 + 60_000), updated_at: iso(T0 + 60_000), ...over });
function engineWith(commands) {
  return createAutomationEngine({
    now: () => T0 + 120_000,
    host: {},
    ownLogins: async () => ['worca-bot'],
    fixConflictsCommand: async (a) => { commands.push(a); },
    notify: () => {},
  });
}
const openHost = (over = {}) => ({
  getPr: async () => ({ ok: true, pr: { state: 'open', head: { sha: 'a'.repeat(40) } } }),
  ownLogins: async () => ({ logins: ['worca-bot'], complete: true }),
  reviewBodies: async () => ({ ok: true, items: [] }),
  ...over,
});
const rounds = () => listEvents({ limit: 100 }).filter((e) => /~r\d+$/.test(e.subject));

test('the command goes to the first rule with the option and starts no round', async () => {
  const a = prRule({ comments: true, fixConflicts: true });
  const b = prRule({ comments: true, fixConflicts: true });
  reviewedRow(a); reviewedRow(b);
  const commands = [];
  const engine = engineWith(commands);
  await engine.handleComment({ repo: REPO, number: PR, comment: comment('/worca fix conflicts') }, { on: 'pr' });
  assert.equal(commands.length, 1);
  assert.equal(commands[0].rule.id, [a.id, b.id].sort()[0]);
  assert.equal(rounds().length, 0);
  assert.equal(listEvents({ limit: 100 }).filter((e) => e.status === 'debouncing').length, 0);
});

test('quoted, fenced, edited, bot, own-marked and plain comments never reach the command', async () => {
  const r = prRule({ comments: true, fixConflicts: true });
  reviewedRow(r);
  const commands = [];
  const engine = engineWith(commands);
  for (const c of [comment('> /worca fix conflicts'), comment('```\n/worca fix conflicts\n```'),
    comment('/worca fix conflicts', { updated_at: iso(T0 + 90_000) }),
    comment('/worca fix conflicts', { user: { login: 'bot', type: 'Bot' } }),
    comment(`${AUTOMATION_MARKER}\n/worca fix conflicts`)]) {
    await engine.handleComment({ repo: REPO, number: PR, comment: c }, { on: 'pr' });
  }
  assert.equal(commands.length, 0);
  await engine.handleComment({ repo: REPO, number: PR, comment: comment('/worca fix conflicts') }, { on: 'pr' });
  assert.equal(commands.length, 1);
});

test('option off: the command is an ordinary comment and starts a round as today', async () => {
  const r = prRule({ comments: true });
  reviewedRow(r);
  const commands = [];
  const engine = engineWith(commands);
  const n = await engine.handleComment({ repo: REPO, number: PR, comment: comment('/worca fix conflicts') }, { on: 'pr' });
  assert.equal(n, 1);
  assert.equal(commands.length, 0);
});

test('postReview: the tail is the last line in the built review, the folded review and the comment', async () => {
  const reviews = [{ cycle: 1, summary: 'S', verdict: 'request_changes', issues: [{ severity: 'major', title: 'T', location: 'a.js:1' }] }];
  const sent = [];
  const answers = [{ ok: false, status: 422 }, { ok: false, status: 422 }, { ok: true }];
  const host = openHost({ prFiles: async () => ({ ok: true, files: ['a.js'] }), review: async (a) => { sent.push(a.review); return answers.shift(); } });
  const out = await postReview({ host, repo: REPO, number: PR, reviews, verdictFields: true, tail: 'LAST LINE' });
  assert.equal(out.ok, true);
  assert.equal(sent.length, 3);
  for (const r of sent) assert.ok(r.body.endsWith('\n\nLAST LINE'), r.body);
  assert.equal(sent[0].comments.length, 1);
  assert.equal(sent[1].comments.length, 0);
  assert.equal(sent[2].event, 'COMMENT');
});

test('postReview: no tail is the built review with only the stamp line added', async () => {
  const reviews = [{ cycle: 1, summary: 'S', issues: [] }];
  const sent = [];
  const host = openHost({ review: async (a) => { sent.push(a.review); return { ok: true }; } });
  await postReview({ host, repo: REPO, number: PR, reviews });
  const built = buildReview(reviews, {});
  assert.equal(sent[0].body, built.body.replace('\n', `\n<!-- worca:review head=${'a'.repeat(40)} -->\n`));
  assert.deepEqual(sent[0].comments, built.comments);
});

test('an edit is what GitHub says, else more than 10 s between created and updated', async () => {
  const r = prRule({ comments: true, fixConflicts: true });
  reviewedRow(r);
  const commands = [];
  const engine = engineWith(commands);
  const run = (c, via = 'poll') => engine.handleComment({ repo: REPO, number: PR, comment: c }, { on: 'pr', via });
  await run(comment('/worca fix conflicts', { updated_at: iso(T0 + 63_000) }));
  assert.equal(commands.length, 1);
  await run(comment('/worca fix conflicts', { updated_at: iso(T0 + 71_000) }));
  assert.equal(commands.length, 1);
  await run(comment('/worca fix conflicts', { updated_at: iso(T0 + 71_000) }), 'webhook');
  assert.equal(commands.length, 2);
  await run(comment('/worca fix conflicts', { last_edited_at: iso(T0 + 61_000), updated_at: iso(T0 + 61_000) }));
  assert.equal(commands.length, 2);
  await run(comment('/worca fix conflicts', { last_edited_at: null, updated_at: iso(T0 + 600_000) }));
  assert.equal(commands.length, 3);
});

test('an edited command is recorded once as ignored', async () => {
  const r = prRule({ comments: true, fixConflicts: true });
  reviewedRow(r);
  const engine = engineWith([]);
  const edited = comment('/worca fix conflicts', { id: 4242, updated_at: iso(T0 + 120_000) });
  await engine.handleComment({ repo: REPO, number: PR, comment: edited }, { on: 'pr' });
  await engine.handleComment({ repo: REPO, number: PR, comment: edited }, { on: 'pr' });
  const rows = listEvents({ limit: 100 }).filter((e) => e.subject === `resolve:${REPO}#${PR}:c4242`);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].status, rows[0].reason], ['ignored', 'edited']);
});

test('the login Worca uses may give the command; marker or recorded id may not', async () => {
  const r = prRule({ comments: true, fixConflicts: true });
  reviewedRow(r);
  const commands = [];
  const engine = engineWith(commands);
  const own = { user: { login: 'worca-bot', type: 'User' } };
  await engine.handleComment({ repo: REPO, number: PR, comment: comment('/worca fix conflicts', own) }, { on: 'pr' });
  assert.equal(commands.length, 1);
  await engine.handleComment({ repo: REPO, number: PR, comment: comment(`${AUTOMATION_MARKER}\n/worca fix conflicts`, own) }, { on: 'pr' });
  assert.equal(commands.length, 1);
});
