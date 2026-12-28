import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { createRule, updateRule, issueEvent, listEvents, getEvent, isTriggerComment, commentActivity, settleFollowUp, latestRound, itemRanBefore, createAutomationEngine, AUTOMATION_MARKER } from '../src/core/automations.mjs';

useTempHome(after, 'automations-comments-');

const REPO = 'example-org/example-repo';
const T0 = Date.parse('2026-10-22T10:00:00Z');
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();

beforeEach(() => {
  getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events; DELETE FROM automation_cursors; DELETE FROM automation_deliveries');
});

const issue = (n, over = {}) => ({
  number: n, html_url: `https://github.com/${REPO}/issues/${n}`, title: `Crash ${n}`, body: 'It breaks', state: 'open',
  user: { login: 'alice', type: 'User' }, author_association: 'COLLABORATOR', labels: [], created_at: iso(T0 + MIN),
  updated_at: iso(T0 + MIN), ...over,
});
const comment = (n, at, over = {}) => ({
  id: Math.floor(Math.random() * 1e9), body: 'More detail: it also fails on Linux.', user: { login: 'carol', type: 'User' },
  author_association: 'MEMBER', issue_url: `https://api.github.com/repos/${REPO}/issues/${n}`, created_at: iso(at), updated_at: iso(at), ...over,
});
const rule = (over = {}) => createRule({ projectKey: 'proj-1', projectDir: '/repo', repo: REPO, event: 'issue.opened', action: 'run',
  workflowId: 'wf_default', options: { comments: true }, now: T0, ...over });

function harness({ clock = { t: T0 + MIN } } = {}) {
  const gh = { issues: new Map(), comments: [], posted: [] };
  const runs = new Map();
  const calls = { start: [], notify: [] };
  let seq = 0;
  const deps = {
    now: () => clock.t,
    host: {
      listIssues: async () => ({ ok: true, items: [] }),
      getIssue: async ({ number }) => (gh.issues.has(number) ? { ok: true, issue: gh.issues.get(number) } : { ok: false }),
      listComments: async ({ since }) => ({ ok: true, items: gh.comments.filter((c) => Date.parse(c.updated_at) >= Date.parse(since)) }),
      issueComments: async ({ number }) => ({ ok: true, items: gh.comments.filter((c) => c.issue_url.endsWith(`/${number}`)) }),
      comment: async (a) => { gh.posted.push(a); return { ok: true }; },
    },
    ownLogins: async () => ['worca-bot'],
    startRun: async (body, opts) => {
      const runId = `run-${++seq}`;
      calls.start.push({ body, opts });
      runs.set(runId, { pipelineId: `pipe-${seq}`, status: 'running', cost: 0 });
      return { status: 200, body: { runId } };
    },
    pipelineOfRun: (runId) => runs.get(runId)?.pipelineId || null,
    pipelineStatus: (id) => [...runs.values()].find((r) => r.pipelineId === id)?.status || null,
    pipelineCost: () => 0,
    notify: (n) => calls.notify.push(n),
  };
  const make = () => createAutomationEngine(deps);
  const engine = make();
  const finish = (n, status = 'done') => { for (const r of runs.values()) if (r.pipelineId === `pipe-${n}`) r.status = status; };
  return { engine, make, gh, runs, calls, clock, finish, deps };
}

test('several comments during a run owe exactly ONE follow-up round, never a parallel run', async () => {
  const h = harness();
  const r = rule();
  h.gh.issues.set(4, issue(4));
  await h.engine.handleEvent(issueEvent(REPO, issue(4)));
  h.clock.t = T0 + 4 * MIN;
  await h.engine.tick();
  assert.equal(h.calls.start.length, 1);
  for (const m of [5, 6, 7]) {
    h.clock.t = T0 + m * MIN;
    const c = comment(4, h.clock.t);
    await h.engine.handleComment({ repo: REPO, number: 4, comment: c }, { via: 'webhook' });
    await h.engine.handleComment({ repo: REPO, number: 4, comment: c }, { via: 'poll' });
    await h.engine.tick();
  }
  assert.equal(h.calls.start.length, 1, 'no second run while one is in progress');
  const first = latestRound(r.id, `issue:${REPO}#4`);
  assert.equal(first.followUp, true);
  h.finish(1);
  h.clock.t = T0 + 8 * MIN;
  await h.engine.tick();
  await h.engine.tick();
  const rounds = listEvents().filter((e) => e.number === 4);
  assert.equal(rounds.length, 2, 'one follow-up round');
  const next = latestRound(r.id, `issue:${REPO}#4`);
  assert.equal(next.round, 1);
  assert.equal(next.dueAt, iso(T0 + 10 * MIN), 'quiet from the last comment');
  assert.equal(getEvent(first.id).followUp, false);
  assert.equal(settleFollowUp(first.id), null, 'settled once');
  h.clock.t = T0 + 10 * MIN;
  await h.engine.tick();
  await h.engine.tick();
  assert.equal(h.calls.start.length, 2);
});

test('a restart mid-wait or mid-run starts nothing twice: the state is in the store', async () => {
  const h = harness();
  const r = rule();
  h.gh.issues.set(7, issue(7));
  await h.engine.handleEvent(issueEvent(REPO, issue(7)));
  const second = h.make();
  h.clock.t = T0 + 4 * MIN;
  await Promise.all([h.engine.tick(), second.tick()]);
  await second.tick();
  assert.equal(h.calls.start.length, 1);
  h.clock.t = T0 + 5 * MIN;
  await second.handleComment({ repo: REPO, number: 7, comment: comment(7, h.clock.t) });
  const third = h.make();
  await third.handleComment({ repo: REPO, number: 7, comment: comment(7, h.clock.t - 1000) });
  h.finish(1);
  h.clock.t = T0 + 6 * MIN;
  await Promise.all([third.tick(), second.tick()]);
  await third.tick();
  assert.equal(listEvents().filter((e) => e.number === 7).length, 2, 'one follow-up round');
  h.clock.t = T0 + 9 * MIN;
  await Promise.all([third.tick(), second.tick(), h.engine.tick()]);
  assert.equal(h.calls.start.length, 2);
  assert.equal(latestRound(r.id, `issue:${REPO}#7`).status, 'starting');
});

test('security: a comment never turns an item the rule did not run into a run', async () => {
  const h = harness();
  const r = rule();
  const outsider = issue(20, { author_association: 'NONE', user: { login: 'mallory' } });
  h.gh.issues.set(20, outsider);
  await h.engine.handleEvent(issueEvent(REPO, outsider));
  assert.equal(listEvents()[0].reason, 'untrusted-author');
  h.clock.t = T0 + 5 * MIN;
  assert.equal(await h.engine.handleComment({ repo: REPO, number: 20, comment: comment(20, h.clock.t) }), 0);
  h.clock.t = T0 + 20 * MIN;
  await h.engine.tick();
  assert.equal(h.calls.start.length, 0);
  assert.equal(itemRanBefore(r.id, `issue:${REPO}#20`), false);
  h.gh.issues.set(20, { ...outsider, labels: [{ name: 'worca' }] });
  await h.engine.handleEvent(issueEvent(REPO, { ...outsider, labels: [{ name: 'worca' }] }));
  h.clock.t = T0 + 30 * MIN;
  await h.engine.tick();
  assert.equal(h.calls.start.length, 1);
  const old = issue(21, { created_at: iso(T0 - 60 * MIN), updated_at: iso(T0 - 60 * MIN) });
  h.gh.issues.set(21, old);
  await h.engine.handleEvent(issueEvent(REPO, old));
  assert.equal(await h.engine.handleComment({ repo: REPO, number: 21, comment: comment(21, h.clock.t) }), 0);
  h.clock.t = T0 + 900 * MIN;
  const missed = issue(22, { created_at: iso(T0 + 2 * MIN) });
  h.gh.issues.set(22, missed);
  await h.engine.handleEvent(issueEvent(REPO, missed));
  assert.equal(listEvents().find((e) => e.number === 22).reason, 'missed');
  assert.equal(await h.engine.handleComment({ repo: REPO, number: 22, comment: comment(22, h.clock.t + MIN) }), 0);
  const store = issue(23, { created_at: iso(h.clock.t), labels: [{ name: 'status: in progress' }] });
  updateRule(r.id, { filter: { excludeLabels: ['status: in progress'] } });
  await h.engine.handleEvent(issueEvent(REPO, store));
  assert.equal(listEvents().find((e) => e.number === 23).reason, 'filtered');
  assert.equal(await h.engine.handleComment({ repo: REPO, number: 23, comment: comment(23, h.clock.t + MIN) }), 0);
  const skippedRow = listEvents().find((e) => e.number === 20 && e.round === 0);
  assert.equal(skippedRow.status, 'starting');
  assert.equal(commentActivity(getRuleLike(r), `issue:${REPO}#22`, h.clock.t + 2 * MIN), null);
  assert.equal(h.calls.start.length, 1);
});

test('security: a trusted comment on an item that ran opens a round; an untrusted one does nothing', async () => {
  const h = harness();
  const r = rule();
  h.gh.issues.set(24, issue(24));
  await h.engine.handleEvent(issueEvent(REPO, issue(24)));
  h.clock.t = T0 + 4 * MIN;
  await h.engine.tick();
  h.finish(1);
  h.clock.t = T0 + 5 * MIN;
  await h.engine.tick();
  assert.equal(itemRanBefore(r.id, `issue:${REPO}#24`), true);
  h.clock.t = T0 + 6 * MIN;
  assert.equal(await h.engine.handleComment({ repo: REPO, number: 24,
    comment: comment(24, h.clock.t, { author_association: 'NONE', user: { login: 'mallory' } }) }), 0);
  assert.equal(await h.engine.handleComment({ repo: REPO, number: 24,
    comment: comment(24, h.clock.t, { author_association: 'CONTRIBUTOR', user: { login: 'eve' } }) }), 0);
  assert.equal(listEvents().length, 1);
  assert.equal(await h.engine.handleComment({ repo: REPO, number: 24, comment: comment(24, h.clock.t) }), 1);
  assert.equal(latestRound(r.id, `issue:${REPO}#24`).round, 1);
  getDb().prepare(`INSERT INTO automation_events (id, rule_id, project_key, repo, subject, kind, number, url, title, author, action, via, status,
      reason, due_at, activity_at, created_at, updated_at) VALUES ('aev_planted', ?, ?, ?, ?, 'issue', 25, '', '', 'mallory', 'run', 'poll',
      'debouncing', 'comment', ?, ?, ?, ?)`).run(r.id, r.projectKey, REPO, `issue:${REPO}#25~r1`, iso(T0), iso(T0), iso(T0), iso(T0));
  h.gh.issues.set(25, issue(25));
  h.clock.t = T0 + 20 * MIN;
  await h.engine.tick();
  assert.equal(getEvent('aev_planted').status, 'skipped');
  assert.equal(h.calls.start.filter((c) => c.body.source.number === 25).length, 0);
});

const getRuleLike = (r) => ({ ...r, options: { comments: true } });

test('security: the trigger fails closed — bots, Apps, a partial own set and an unknown one never start a round from a marked comment', async () => {
  const known = { ownLogins: ['worca-bot'], ownComplete: true };
  const partial = { ownLogins: ['worca-reader'], ownComplete: false };
  const unknown = { ownLogins: [], ownComplete: false };
  const marked = (over = {}) => comment(1, T0, { body: `${AUTOMATION_MARKER}\nTriage: ready`, ...over });
  assert.equal(isTriggerComment(marked({ user: { login: 'worca-writer', type: 'User' }, author_association: 'COLLABORATOR' }), {}, partial), false);
  assert.equal(isTriggerComment(comment(1, T0, { user: { login: 'helper', type: 'Bot' }, author_association: 'MEMBER' }), {}, known), false);
  assert.equal(isTriggerComment(comment(1, T0, { user: { login: 'some-app[bot]', type: 'User' } }), {}, known), false);
  assert.equal(isTriggerComment(comment(1, T0, { performed_via_github_app: { slug: 'x' } }), {}, known), false);
  assert.equal(isTriggerComment(marked(), {}, known), true);
  assert.equal(isTriggerComment(marked(), {}, unknown), false);
  assert.equal(isTriggerComment(comment(1, T0), {}, unknown), true);
  assert.equal(isTriggerComment(marked(), {}, partial), false);

  const h = harness();
  h.deps.ownLogins = async () => ({ logins: ['worca-reader'], complete: false });
  const r = rule();
  const engine = h.make();
  h.gh.issues.set(40, issue(40));
  await engine.handleEvent(issueEvent(REPO, issue(40)));
  h.clock.t = T0 + 4 * MIN;
  await engine.tick();
  h.finish(1);
  h.clock.t = T0 + 5 * MIN;
  await engine.tick();
  h.clock.t = T0 + 6 * MIN;
  assert.equal(await engine.handleComment({ repo: REPO, number: 40,
    comment: comment(40, h.clock.t, { body: `${AUTOMATION_MARKER}\nTriage: ready`, user: { login: 'worca-writer' }, author_association: 'COLLABORATOR' }) }), 0);
  assert.equal(listEvents().length, 1, 'no loop: Worca\'s own reply started nothing');
  h.deps.ownLogins = async () => ({ logins: ['worca-reader', 'worca-writer'], complete: true });
  const engine2 = h.make();
  assert.equal(await engine2.handleComment({ repo: REPO, number: 40,
    comment: comment(40, h.clock.t, { body: `${AUTOMATION_MARKER}\nTriage: ready`, user: { login: 'worca-writer' } }) }), 0);
  assert.equal(await engine2.handleComment({ repo: REPO, number: 40, comment: comment(40, h.clock.t, { body: `quoting ${AUTOMATION_MARKER}` }) }), 1);
  assert.equal(latestRound(r.id, `issue:${REPO}#40`).round, 1);
});

