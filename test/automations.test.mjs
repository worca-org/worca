import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { normalizeFilter, normalizeLimits, decide, issueEvent, isApproval, createRule, getEvent, listEvents, createAutomationEngine, trustOf, isTriggerComment, prEvent, hasUntrustedLabel, runsStartedSince, AUTOMATION_MARKER, MISSED_GRACE_MS } from '../src/core/automations.mjs';
import { WATCH_MARKER, countsAsRequest } from '../src/core/pr-watch.mjs';

useTempHome(after, 'automations-');

const REPO = 'o/r';
const T0 = Date.parse('2026-10-22T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();

beforeEach(() => {
  getDb().exec("DELETE FROM automation_rules; DELETE FROM automation_events; DELETE FROM automation_cursors; DELETE FROM automation_deliveries; DELETE FROM store_meta WHERE key = 'automations-graduated'");
});

const issue = (n, over = {}) => ({
  number: n, html_url: `https://github.com/${REPO}/issues/${n}`, title: `Bug ${n}`, body: 'It breaks', state: 'open',
  user: { login: 'alice', type: 'User' }, author_association: 'COLLABORATOR', labels: [], created_at: iso(T0 + 60_000),
  updated_at: iso(T0 + 60_000), ...over,
});
const rule = (over = {}) => createRule({ projectKey: 'proj-1', projectDir: '/repo', repo: REPO, event: 'issue.opened', action: 'run',
  workflowId: 'wf_default', now: T0, ...over });

test('decide: trusted authors act; outsiders wait for the trigger label; own, old and closed items never act', () => {
  const r = { enabledAt: iso(T0), filter: normalizeFilter(), action: 'run' };
  const ev = issueEvent(REPO, issue(1));
  assert.deepEqual(decide(r, ev, { now: T0 + 120_000 }), { act: true });
  const stranger = issueEvent(REPO, issue(2, { author_association: 'NONE' }));
  assert.deepEqual(decide(r, stranger, { now: T0 + 120_000 }), { act: false, reason: 'untrusted-author', retry: true });
  const labelled = issueEvent(REPO, issue(2, { author_association: 'NONE', labels: [{ name: 'Worca' }] }));
  assert.equal(decide(r, labelled, { now: T0 + 120_000 }).act, true);
  assert.equal(decide({ ...r, filter: normalizeFilter({ allowLogins: ['alice'] }) }, { ...stranger, author: 'alice' }, { now: T0 + 120_000 }).act, true);
  assert.equal(decide(r, { ...ev, body: `x ${WATCH_MARKER}` }, { now: T0 }).reason, 'own');
  assert.equal(decide(r, { ...ev, body: AUTOMATION_MARKER }, { now: T0 }).reason, 'own');
  assert.equal(decide(r, ev, { now: T0, ownLogins: ['ALICE'] }).reason, 'own');
  assert.equal(decide({ ...r, enabledAt: iso(T0 + 3_600_000) }, ev, { now: T0 }).reason, 'before-rule');
  assert.equal(decide(r, ev, { now: T0 + MISSED_GRACE_MS + 120_000 }).reason, 'missed');
  assert.equal(decide(r, ev, { now: T0 + MISSED_GRACE_MS + 120_000, seen: true }).act, true);
  assert.equal(decide(r, { ...ev, state: 'closed' }, { now: T0 }).reason, 'closed');
});

test('decide: an item with an untrusted label starts only with the trigger label, whoever opened it', () => {
  const r = { enabledAt: iso(T0), filter: normalizeFilter({ untrustedLabels: ['source: users'], excludeLabels: ['wontfix'], allowLogins: ['carol'] }), action: 'run' };
  const synced = issueEvent(REPO, issue(1, { labels: [{ name: 'Source: Users' }] }));
  const d = decide(r, synced, { now: T0 + 120_000 });
  assert.equal(d.reason, 'needs-label', 'a collaborator\'s issue with the label waits');
  assert.equal(d.retry, true);
  assert.equal(decide(r, { ...synced, author: 'carol', authorAssociation: 'NONE' }, { now: T0 + 120_000 }).reason, 'needs-label', 'the allow-list does not lift it');
  assert.equal(trustOf(synced, r.filter), null);
  assert.equal(hasUntrustedLabel(synced, r.filter), true);
  const go = { ...synced, labels: ['source: users', 'worca'] };
  assert.deepEqual(decide(r, go, { now: T0 + 120_000 }), { act: true });
  assert.equal(trustOf(go, r.filter), 'label');
  assert.equal(decide(r, synced, { now: T0 + 120_000, seen: true, round: true }).reason, 'needs-label');
  assert.equal(decide(r, go, { now: T0 + 120_000, seen: true, round: true }).act, true);
  assert.equal(decide(r, { ...go, labels: ['source: users', 'worca', 'wontfix'] }, { now: T0 + 120_000 }).reason, 'filtered');
  assert.equal(decide(r, issueEvent(REPO, issue(2)), { now: T0 + 120_000 }).act, true);
  assert.equal(hasUntrustedLabel(synced, normalizeFilter()), false);
});

test('only an owner, a member or a collaborator starts work, by an approval, a comment, an issue, a pull request or a review, and never Worca\'s own comment', () => {
  const c = (body, assoc = 'MEMBER', login = 'carol') => ({ body, author_association: assoc, user: { login } });
  const doors = {
    approval: (assoc) => isApproval(c('/worca approve', assoc)),
    comment: (assoc) => isTriggerComment(c('It also fails on Linux.', assoc)),
    issue: (assoc) => trustOf(issueEvent(REPO, issue(1, { author_association: assoc }))) !== null,
    'pull request': (assoc) => trustOf(prEvent(REPO, { ...issue(1, { author_association: assoc }), html_url: `https://github.com/${REPO}/pull/1`, head: { sha: 'a1' }, base: { ref: 'main' } })) !== null,
    review: (assoc) => countsAsRequest({ body: 'Please rename it', author: { login: 'carol' }, authorAssociation: assoc }, 'alice'),
  };
  for (const [door, opens] of Object.entries(doors)) {
    for (const assoc of ['OWNER', 'MEMBER', 'COLLABORATOR']) assert.equal(opens(assoc), true, `${door}: ${assoc}`);
    for (const assoc of ['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER', 'MANNEQUIN', 'NONE', 'SOMETHING_NEW', '', null]) assert.equal(opens(assoc), false, `${door}: ${assoc}`);
  }
  assert.equal(isApproval(c('please /worca approve')), false);
  assert.equal(isApproval(c(`${AUTOMATION_MARKER}\n/worca approve`)), false);
  assert.equal(isApproval({ ...c('/worca approve'), id: 7 }, { postedIds: new Set(['7']) }), false);
});

function harness({ clock = { t: T0 + 120_000 } } = {}) {
  const gh = { items: [], prs: new Map(), issues: new Map(), comments: [], posted: [], reviews: [], reviewStatus: [], files: ['src/a.js'] };
  const runs = new Map();
  const calls = { start: [], notify: [], stop: [], draft: [] };
  let seq = 0;
  const deps = {
    now: () => clock.t,
    host: {
      listIssues: async ({ since }) => ({ ok: true, items: gh.items.filter((i) => i.updated_at >= since), etag: 'e1' }),
      getPr: async ({ number }) => ({ ok: true, pr: gh.prs.get(number) || { state: 'open', head: { sha: 'abc1234def' } } }),
      getIssue: async ({ number }) => (gh.issues.has(number) ? { ok: true, issue: gh.issues.get(number) } : { ok: false }),
      listComments: async ({ since }) => ({ ok: true, items: gh.comments.filter((c) => c.updated_at >= since) }),
      comment: async (a) => { gh.posted.push(a); return { ok: true }; },
      review: async (a) => {
        const s = gh.reviewStatus.shift();
        if (s) return { ok: false, status: s };
        gh.reviews.push(a); return { ok: true };
      },
      prFiles: async () => ({ ok: true, files: gh.files }),
      reviewBodies: async () => ({ ok: true, items: [] }),
      fetchPrHead: async ({ number }) => ({ ok: true, ref: `origin/worca-pr-${number}`, remote: 'origin' }),
    },
    ownLogins: async () => ['worca-bot'],
    isOwnPr: async (url) => url.endsWith('/pull/99'),
    ensureTemplate: async (action, o = {}) => `wf_tpl_${action}${o.approved ? '_approved' : ''}`,
    startRun: async (body, opts) => {
      const runId = `run-${++seq}`;
      calls.start.push({ body, opts });
      runs.set(runId, { pipelineId: `pipe-${seq}`, status: 'running', cost: 0 });
      return { status: 200, body: { runId } };
    },
    pipelineOfRun: (runId) => runs.get(runId)?.pipelineId || null,
    pipelineStatus: (id) => [...runs.values()].find((r) => r.pipelineId === id)?.status || null,
    pipelineCost: (id) => [...runs.values()].find((r) => r.pipelineId === id)?.cost || 0,
    stopRun: async (id) => { calls.stop.push(id); },
    planText: async (id) => `## Root cause\nplan of ${id}`,
    reviews: () => [{ cycle: 1, summary: 'One issue', issues: [{ severity: 'major', title: 'Bad', location: 'src/a.js:3' }] }],
    openDraftPr: async (id) => { calls.draft.push(id); return { ok: true, url: `https://github.com/${REPO}/pull/77` }; },
    runUrl: () => null,
    notify: (n) => calls.notify.push(n),
  };
  const engine = createAutomationEngine(deps);
  const finish = (n, status = 'done') => { for (const r of runs.values()) if (r.pipelineId === `pipe-${n}`) r.status = status; };
  return { engine, gh, runs, calls, clock, finish, deps };
}

test('engine: the concurrency cap queues until a slot frees; the daily cap queues until the next day (UTC)', async () => {
  const h = harness();
  const capped = rule({ limits: normalizeLimits({ dailyRuns: 2, maxConcurrent: 1 }) });
  await h.engine.handleEvent(issueEvent(REPO, issue(1)));
  await h.engine.handleEvent(issueEvent(REPO, issue(2)));
  assert.equal(h.calls.start.length, 1);
  assert.equal(listEvents({ status: 'queued' })[0].reason, 'concurrency');
  h.finish(1);
  await h.engine.tick();
  assert.equal(h.calls.start.length, 1, 'a queued issue is re-read before it starts');
  h.gh.issues.set(2, issue(2));
  await h.engine.tick();
  assert.equal(h.calls.start.length, 2);
  h.finish(2);
  await h.engine.tick();
  await h.engine.handleEvent(issueEvent(REPO, issue(3)));
  assert.equal(h.calls.start.length, 2);
  const waiting = listEvents({ status: 'queued' });
  assert.deepEqual(waiting.map((e) => [e.number, e.reason]), [[3, 'daily-cap']]);
  h.gh.issues.set(3, issue(3));
  await h.engine.tick();
  assert.equal(h.calls.start.length, 2, 'still today');
  h.clock.t = Date.parse('2026-10-23T00:05:00Z');
  await h.engine.tick();
  assert.equal(h.calls.start.length, 3);
  assert.equal(getEvent(waiting[0].id).status, 'starting');
  assert.equal(runsStartedSince(capped.id, Date.parse('2026-10-23T00:00:00Z')), 1, 'an event of yesterday that starts today counts for today');
});

test('engine: the cost cap stops a run and fails the event', async () => {
  const h = harness();
  rule({ limits: normalizeLimits({ maxCostUsd: 1000 }) });
  await h.engine.handleEvent(issueEvent(REPO, issue(1)));
  await h.engine.tick();
  h.runs.get('run-1').cost = 1000.145;
  await h.engine.tick();
  assert.deepEqual(h.calls.stop, ['pipe-1']);
  assert.match(listEvents()[0].reason, /^cost-cap/);
  assert.equal(listEvents()[0].status, 'failed');
});

test('engine: propose a fix posts the plan, waits, and a collaborator\'s /worca approve starts the fix with it', async () => {
  const h = harness();
  rule({ action: 'propose', workflowId: null });
  await h.engine.handleEvent(issueEvent(REPO, issue(5)));
  assert.equal(h.calls.start[0].body.workflowId, 'wf_tpl_propose');
  h.finish(1);
  await h.engine.tick();
  const ev = listEvents()[0];
  assert.equal(ev.status, 'awaiting-approval');
  assert.match(h.gh.posted[0].body, /plan of pipe-1/);
  await h.engine.tick();
  assert.equal(h.calls.start.length, 1);
  h.gh.issues.set(5, issue(5));
  h.clock.t += 60_000;
  for (const assoc of ['NONE', 'CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR']) {
    const comment = { body: '/worca approve', author_association: assoc, user: { login: 'mallory' }, issue_url: `https://api.github.com/repos/${REPO}/issues/5`,
      created_at: iso(h.clock.t), updated_at: iso(h.clock.t) };
    h.gh.comments.push(comment);
    await h.engine.tick();
    await h.engine.handleWebhook('issue_comment', { action: 'created', repository: { full_name: REPO }, issue: { number: 5 }, comment });
    assert.equal(h.calls.start.length, 1, assoc);
    assert.equal(getEvent(ev.id).status, 'awaiting-approval', assoc);
  }
  h.gh.comments.push({ body: '/worca approve', author_association: 'MEMBER', user: { login: 'carol' }, issue_url: `https://api.github.com/repos/${REPO}/issues/5`,
    created_at: iso(h.clock.t), updated_at: iso(h.clock.t) });
  await h.engine.tick();
  assert.equal(h.calls.start.length, 2);
  assert.equal(h.calls.start[1].body.workflowId, 'wf_tpl_fix_approved', 'an approved plan goes straight to implement and review');
  assert.equal(getEvent(ev.id).approvedBy, 'github:carol');
  h.finish(2);
  await h.engine.tick();
  assert.deepEqual(h.calls.draft, ['pipe-2']);
  assert.equal(getEvent(ev.id).status, 'done');
  assert.equal(getEvent(ev.id).prUrl, `https://github.com/${REPO}/pull/77`);
  assert.match(h.gh.posted.at(-1).body, /pull\/77/);
});

test('engine: full fix opens a draft PR that closes the issue and comments its link', async () => {
  const h = harness();
  rule({ action: 'fix', workflowId: null });
  await h.engine.handleEvent(issueEvent(REPO, issue(8)));
  assert.equal(h.calls.start[0].body.workflowId, 'wf_tpl_fix');
  h.finish(1);
  await h.engine.tick();
  assert.deepEqual(h.calls.draft, ['pipe-1']);
  assert.equal(listEvents()[0].status, 'done');
  assert.ok(h.gh.posted[0].body.startsWith(AUTOMATION_MARKER));
});

test('engine: a webhook delivery and the poll share one decision', async () => {
  const h = harness();
  const r = rule();
  await h.engine.poll({ repo: REPO, projectKey: r.projectKey, projectDir: '/repo' });
  const payload = { action: 'opened', repository: { full_name: REPO }, issue: issue(11) };
  assert.equal(await h.engine.handleWebhook('issues', payload), 1);
  h.gh.items.push(issue(11));
  await h.engine.poll({ repo: REPO, projectKey: r.projectKey, projectDir: '/repo' });
  assert.equal(h.calls.start.length, 1);
  assert.equal(listEvents()[0].via, 'webhook');
});

test('engine: a stranger\'s pull request is reviewed once per trigger label; new commits wait for a maintainer to add the label again', async () => {
  const h = harness();
  const label = { at: null };
  h.deps.host.labeledAt = async () => ({ ok: true, at: label.at });
  rule({ event: 'pr.opened', action: 'review', workflowId: null });
  const pr = (sha, labels) => prEvent(REPO, { ...issue(4, { author_association: 'NONE', user: { login: 'mallory' }, labels }), html_url: `https://github.com/${REPO}/pull/4`,
    head: { sha, ref: 'fix', repo: { full_name: 'mallory/r' } }, base: { ref: 'main', repo: { full_name: REPO } } });
  const worca = [{ name: 'worca' }];
  const heads = () => listEvents().map((e) => [e.headSha, e.status, e.reason ?? null]).sort();
  const push = async (sha, labels) => { h.clock.t += 60_000; await h.engine.handleEvent(pr(sha, labels)); return h.calls.start.length; };

  assert.equal(await push('aaa1', []), 0);
  label.at = iso(h.clock.t);
  assert.equal(await push('aaa1', worca), 1);
  h.finish(1);
  await h.engine.tick();
  assert.equal(await push('bbb2', worca), 1);
  assert.deepEqual(heads(), [['aaa1', 'done', null], ['bbb2', 'skipped', 'label-stale']]);
  label.at = null;
  assert.equal(await push('ccc3', worca), 1, 'a label whose time cannot be read is not a go-ahead');
  label.at = iso(h.clock.t);
  assert.equal(await push('ccc3', worca), 2);
});
