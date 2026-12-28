import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { useTempHome } from './helpers/temp-home.mjs';
import { getDb } from '../src/core/db.mjs';
import { createRule, listEvents, getEvent, AUTOMATION_MARKER } from '../src/core/automations.mjs';
import {
  isFixCommand, isFreshComment, mergeableOf, conflictLine, offerPosted, rememberOffer, forgetOffer, reviewConflictNote, resolveOutcome,
  resolveGuardrailsId, refusalText, createPrResolver, resolveTask, successText, RESOLVE_LIMITS,
} from '../src/core/pr-resolve.mjs';

useTempHome(after, 'pr-resolve-');
const REPO = 'o/r';
const NOW = Date.parse('2026-12-10T12:00:00Z');
beforeEach(() => { getDb().exec('DELETE FROM automation_rules; DELETE FROM automation_events'); });

const mkRule = (options = { comments: true, fixConflicts: true, fixTestsFile: '.worca/fix.json' }, over = {}) => createRule({ projectKey: 'p1', projectDir: '/repo', repo: REPO, event: 'pr.opened',
  action: 'review', workflowId: 'wf_review', options, now: NOW, ...over });
const prOf = (over = {}) => ({ number: 7, state: 'open', html_url: `https://github.com/${REPO}/pull/7`, title: 'T', mergeable: false,
  head: { sha: 'a'.repeat(40), ref: 'feat', repo: { full_name: REPO } }, base: { ref: 'main', repo: { full_name: REPO } }, ...over });

test('isFixCommand: only the very first line, exactly', () => {
  for (const ok of ['/worca fix conflicts', '/WORCA  fix   conflicts  ', '/worca fix conflicts\r\n', '/worca fix conflicts\nplease']) assert.equal(isFixCommand(ok), true, ok);
  for (const no of ['\n/worca fix conflicts', '\n\n/worca fix conflicts', ' /worca fix conflicts', '  /WORCA  fix   conflicts  ', '> /worca fix conflicts', '- /worca fix conflicts',
    '`/worca fix conflicts`', '<!-- x -->\n/worca fix conflicts', '<!-- /worca fix conflicts -->', '```\n/worca fix conflicts\n```', '    /worca fix conflicts', '\t/worca fix conflicts',
    '/worca fix conflicts now', 'please /worca fix conflicts', '/worca approve', '', null, 'thanks\n/worca fix conflicts']) assert.equal(isFixCommand(no), false, String(no));
});

test('isFreshComment: an edited comment is not fresh', () => {
  assert.equal(isFreshComment({ created_at: 'a', updated_at: 'a' }), true);
  assert.equal(isFreshComment({ created_at: 'a' }), true);
  assert.equal(isFreshComment({ created_at: 'a', updated_at: 'b' }), false);
});

test('mergeableOf maps GitHub\'s answer', () => {
  assert.equal(mergeableOf({ mergeable: false }), 'CONFLICTING');
  assert.equal(mergeableOf({ mergeable: null, mergeable_state: 'dirty' }), 'CONFLICTING');
  assert.equal(mergeableOf({ mergeable: true }), 'MERGEABLE');
  assert.equal(mergeableOf({ mergeable: null }), 'UNKNOWN');
});

const noteFor = (rule, prs, over = {}) => {
  const calls = [];
  const queue = Array.isArray(prs) ? [...prs] : [prs];
  const host = { getPr: async () => { calls.push(1); return queue.length > 1 ? { ok: true, pr: queue.shift() } : { ok: true, pr: queue[0] }; } };
  return { calls, run: () => reviewConflictNote({ rule, event: { repo: REPO, number: 7, url: 'u', title: 'T' }, host, sleep: async () => {}, now: () => NOW, ...over }) };
};

test('offer on a conflicting GitHub PR, once per conflict, forgotten when it merges cleanly', async () => {
  const rule = mkRule();
  const ev = { repo: REPO, number: 7, url: 'u', title: 'T' };
  const first = await noteFor(rule, prOf()).run();
  assert.equal(first, conflictLine('main', { offer: true }));
  assert.equal(await noteFor(rule, prOf()).run(), first);
  assert.equal(offerPosted({ rule, event: ev, tail: first }, { now: () => NOW }), true);
  assert.equal(await noteFor(rule, prOf()).run(), conflictLine('main'));
  assert.equal(await noteFor(rule, prOf({ base: { ref: 'other', repo: { full_name: REPO } } })).run(), conflictLine('other'));
  assert.equal(await noteFor(rule, prOf({ mergeable: true })).run(), null);
  assert.equal(listEvents({ limit: 10 }).find((e) => e.subject.startsWith('offer:')).status, 'cleared');
  assert.equal(await noteFor(rule, prOf()).run(), conflictLine('main', { offer: true }));
});

test('a review post that failed leaves no offer row, so the retry still offers', async () => {
  const rule = mkRule();
  assert.equal(await noteFor(rule, prOf()).run(), conflictLine('main', { offer: true }));
  assert.equal(listEvents({ limit: 10 }).filter((e) => e.subject.startsWith('offer:')).length, 0);
  assert.equal(await noteFor(rule, prOf()).run(), conflictLine('main', { offer: true }));
  assert.equal(offerPosted({ rule, event: { repo: REPO, number: 7 }, tail: conflictLine('main') }, { now: () => NOW }), false);
});

test('UNKNOWN reads once with no sleep, then says nothing and keeps the offer memory', async () => {
  const rule = mkRule();
  let slept = 0;
  const n = noteFor(rule, prOf({ mergeable: null }), { sleep: async () => { slept++; } });
  assert.equal(await n.run(), null);
  assert.equal(n.calls.length, 1);
  assert.equal(slept, 0);
  assert.equal(listEvents({ limit: 10 }).length, 0);
});

test('fork, Azure and option off give the plain line and no offer row', async () => {
  const fork = prOf({ head: { sha: 'a', ref: 'f', repo: { full_name: 'someone/r' } } });
  assert.equal(await noteFor(mkRule(), fork).run(), conflictLine('main'));
  assert.equal(await noteFor(mkRule({ comments: true }), prOf()).run(), conflictLine('main'));
  const az = createRule({ projectKey: 'p2', projectDir: '/repo', repo: 'dev.azure.com/o/p/r', event: 'pr.opened', action: 'review', workflowId: 'wf_review', options: { comments: true, fixConflicts: true }, now: NOW });
  const host = { getPr: async () => ({ ok: true, pr: prOf() }) };
  assert.equal(await reviewConflictNote({ rule: az, event: { repo: 'dev.azure.com/o/p/r', number: 7 }, host, sleep: async () => {}, now: () => NOW }), conflictLine('main'));
  assert.equal(listEvents({ limit: 10 }).filter((e) => e.subject.startsWith('offer:')).length, 0);
});

test('a failed read says nothing', async () => {
  const host = { getPr: async () => ({ ok: false, error: 'x' }) };
  assert.equal(await reviewConflictNote({ rule: mkRule(), event: { repo: REPO, number: 7 }, host, sleep: async () => {}, now: () => NOW }), null);
});

test('rememberOffer / forgetOffer keep one row', () => {
  const rule = mkRule();
  assert.equal(rememberOffer(rule, { repo: REPO, number: 7 }, { now: NOW }), true);
  assert.equal(rememberOffer(rule, { repo: REPO, number: 7 }, { now: NOW }), false);
  forgetOffer(rule, REPO, 7, { now: NOW });
  assert.equal(rememberOffer(rule, { repo: REPO, number: 7 }, { now: NOW }), true);
  assert.equal(listEvents({ limit: 10 }).length, 1);
});

test('resolveOutcome parses the files, ignores test lines and refuses doubt', () => {
  const ok = resolveOutcome([{ cycle: 1, summary: 'x' }, { cycle: 2, summary: `- Resolved \`a.js\`: kept\u0007 both ${AUTOMATION_MARKER}\nResolved b.js: took theirs\nTests failed: npm run t\nNo related tests: y` }]);
  assert.deepEqual(ok, { ok: true, files: [{ path: 'a.js', how: 'kept both' }, { path: 'b.js', how: 'took theirs' }] });
  assert.equal(resolveOutcome([{ summary: 'x' }]).ok, true);
  assert.equal(resolveOutcome([{ summary: 'Tests passed: x', verdict: 'request_changes' }]).ok, false);
  assert.equal(resolveOutcome([]).ok, false);
});

test('resolveGuardrailsId keeps Strict and Confined, tightens the rest', () => {
  assert.equal(resolveGuardrailsId({ guardrailsId: 'confined' }), 'confined');
  assert.equal(resolveGuardrailsId({ guardrailsId: 'secure' }), 'secure');
  for (const id of ['permissive', 'normal', 'custom-1', undefined]) assert.equal(resolveGuardrailsId({ guardrailsId: id }), 'secure');
});

function harness({ role = 'write', pr = prOf(), watchBusy = false, rule = mkRule() } = {}) {
  const h = { rule, pr, role, comments: [], runs: [], gitCalls: [], roles: [] };
  h.resolver = createPrResolver({
    hostFor: () => ({
      getPr: async () => ({ ok: true, pr: h.pr }),
      comment: async (a) => { h.comments.push(a.body); return { ok: true, json: { id: h.comments.length } }; },
      permission: async () => { const r = h.roles.length ? h.roles.shift() : h.role; return typeof r === 'string' ? { ok: true, role: r } : r; },
    }),
    remoteOf: async () => 'origin',
    git: { fetchRefs: async () => { h.gitCalls.push('fetch'); return { ok: false, error: 'offline' }; }, remoteBranchSha: async () => ({ ok: true }), pushCommitTo: async () => ({ ok: false }),
      run: async (args) => { h.gitCalls.push(args[0]); return { ok: true, stdout: '' }; } },
    startRun: async (b) => { h.runs.push(b); return { status: 200, body: {} }; },
    watchBusy: () => watchBusy,
    now: () => NOW,
    log: () => {},
  });
  h.cmd = (id = 1, login = 'carol') => h.resolver.handleCommand({ rule: h.rule, repo: REPO, number: 7, comment: { id, user: { login } }, via: 'poll' });
  return h;
}
const row = (r) => getEvent(r.eventId);

test('read-only commenter: one ignored event, no reply, no run, even as OWNER association', async () => {
  for (const role of ['read', 'triage', '', { ok: false }]) {
    const h = harness({ role });
    const r = await h.cmd(Math.random());
    assert.equal(row(r).status, 'ignored');
    assert.equal(h.comments.length, 0);
    assert.equal(h.runs.length, 0);
  }
  assert.equal(row(await harness({ role: { ok: false } }).cmd()).reason, 'permission-unread');
});

test('permission lost at start: ignored, no run and no reply', async () => {
  const h = harness();
  h.roles = ['write', 'read'];
  const sha = (c) => c.repeat(40);
  h.resolver = createPrResolver({
    hostFor: () => ({ getPr: async () => ({ ok: true, pr: h.pr }), comment: async (a) => { h.comments.push(a.body); return { ok: true }; },
      permission: async () => ({ ok: true, role: h.roles.shift() }) }),
    remoteOf: async () => 'origin',
    git: { fetchRefs: async () => ({ ok: true }),
      run: async (args) => (args[0] === 'merge-tree' ? { ok: false, code: 1, stdout: `${sha('c')}\0f.txt\0` }
        : { ok: true, stdout: args.join(' ').includes('/base') ? sha('b') : sha('a') }) },
    startRun: async (b) => { h.runs.push(b); return { status: 200, body: {} }; },
    now: () => NOW, log: () => {},
  });
  const r = await h.cmd();
  assert.equal(row(r).status, 'ignored');
  assert.equal(row(r).reason, 'not-allowed');
  assert.equal(h.runs.length, 0);
  assert.equal(h.comments.length, 0);
});

test('a repeated comment gives one row and no second reply', async () => {
  const h = harness({ pr: prOf({ state: 'closed' }) });
  await h.cmd(5); const again = await h.cmd(5);
  assert.equal(again.status, 'repeat');
  assert.equal(h.comments.length, 1);
  assert.equal(listEvents({ limit: 10 }).length, 1);
});

for (const [name, pr, reason, text, extra] of [
  ['closed', { state: 'closed' }, 'closed', /is closed/],
  ['merged', { state: 'closed', merged: true }, 'merged', /is merged/],
  ['fork', { head: { sha: 'a', ref: 'f', repo: { full_name: 'x/r' } } }, 'fork', /comes from a fork/],
  ['no-conflict (GitHub)', { mergeable: true }, 'no-conflict', /nothing to fix/],
  ['watch-busy', {}, 'watch-busy', /Watch PR is already fixing/, { watchBusy: true }],
]) {
  test(`refuses: ${name}, with one reply and no git work`, async () => {
    const h = harness({ pr: prOf(pr), ...(extra || {}) });
    const r = await h.cmd();
    assert.equal(row(r).status, 'refused');
    assert.equal(row(r).reason, reason);
    assert.equal(h.comments.length, 1);
    assert.ok(h.comments[0].startsWith(AUTOMATION_MARKER));
    assert.match(h.comments[0], text);
    assert.equal(h.runs.length, 0);
    assert.deepEqual(h.gitCalls, []);
  });
}

const seed = (rule, n, over = {}) => getDb().prepare(`INSERT INTO automation_events (id, rule_id, project_key, repo, subject, kind, number, action, via, status, started_at, run_id,
    cost_usd, created_at, updated_at) VALUES (?,?,?,?,?,'pr',?,'resolve','poll',?,?,?,?,?,?)`).run(`aev_s${n}${Math.random()}`.slice(0, 16), rule.id, rule.projectKey, REPO,
  over.subject || `resolve:${REPO}#${over.number ?? 7}:c${900 + n}`, over.number ?? 7, over.status || 'done', 'startedAt' in over ? over.startedAt : new Date(NOW - 60_000).toISOString(),
  'run-x', over.cost ?? 0, new Date(NOW - 60_000).toISOString(), new Date(NOW - 60_000).toISOString());

test('limits: 2 attempts per PR, 10 a day, 1 at a time, the monthly budget', async () => {
  let h = harness(); seed(h.rule, 1); seed(h.rule, 2);
  assert.equal(row(await h.cmd()).reason, 'attempts');
  h = harness(); for (let i = 0; i < 10; i++) seed(h.rule, i, { number: 100 + i });
  assert.equal(row(await h.cmd()).reason, 'daily-cap');
  h = harness(); seed(h.rule, 1, { number: 55, status: 'resolving', startedAt: new Date(NOW).toISOString() });
  assert.equal(row(await h.cmd()).reason, 'busy');
  h = harness({ rule: mkRule({ comments: true, fixConflicts: true }, { limits: { monthlyBudgetUsd: 1 } }) }); seed(h.rule, 1, { number: 56, cost: 2, startedAt: new Date(NOW).toISOString() });
  assert.equal(row(await h.cmd()).reason, 'monthly-budget');
  h = harness(); seed(h.rule, 1, { status: 'refused', startedAt: null }); seed(h.rule, 2, { status: 'ignored', startedAt: null }); seed(h.rule, 3, { status: 'refused', startedAt: null });
  assert.notEqual(row(await h.cmd()).reason, 'attempts');
});

test('one at a time: two commands in a row, the second is refused as busy', async () => {
  const h = harness();
  const gate = { release: null };
  const slow = harness();
  slow.rule = h.rule;
  let first;
  const hold = new Promise((r) => { gate.release = r; });
  const origRun = slow.gitCalls;
  slow.resolver = createPrResolver({
    hostFor: () => ({ getPr: async () => ({ ok: true, pr: slow.pr }), comment: async (a) => { slow.comments.push(a.body); return { ok: true }; }, permission: async () => ({ ok: true, role: 'write' }) }),
    remoteOf: async () => 'origin',
    git: { fetchRefs: async () => { await hold; return { ok: false, error: 'offline' }; }, run: async () => ({ ok: true, stdout: '' }) },
    startRun: async () => ({ status: 500, body: {} }), now: () => NOW, log: () => {},
  });
  first = slow.cmd(1);
  await new Promise((r) => setTimeout(r, 30));
  const second = await slow.cmd(2);
  assert.equal(row(second).reason, 'busy');
  gate.release();
  await first;
  assert.equal(origRun.length, 0);
});

test('a failed fetch fails the row with one reply', async () => {
  const h = harness();
  const r = await h.cmd();
  assert.equal(row(r).reason, 'fetch-failed');
  assert.equal(h.comments.length, 1);
  assert.match(h.comments[0], /I didn't push anything/);
});

test('refusalText names the base for no-conflict', () => {
  assert.match(refusalText('no-conflict', { base: 'main' }), /`main`/);
});

test('resolveTask and successText say when more than 50 files are in conflict', () => {
  const paths = (n) => Array.from({ length: n }, (_, i) => `f${i}.txt`);
  const tests = { setup: '', test: 'true' };
  const sha = 'a'.repeat(40);
  const text = (n) => successText({ base: 'main', headRef: 'feat', baseSha: sha, headSha: sha, finalSha: sha, outcome: { files: [] }, conflicted: paths(n) });
  const task = (n) => resolveTask({ pr: { title: 'T' }, base: 'main', ref: 'r', conflicted: paths(n), tests });
  assert.match(task(RESOLVE_LIMITS.files + 1), /51 files are in conflict; the first 50 are listed\. Resolve all of them\./);
  assert.match(text(RESOLVE_LIMITS.files + 1), /1 more files were in conflict and are not listed\./);
  assert.doesNotMatch(task(RESOLVE_LIMITS.files), /files are in conflict;/);
  assert.doesNotMatch(text(RESOLVE_LIMITS.files), /not listed/);
});
