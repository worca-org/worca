import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { useDomRelease } from './helpers/jsdom-release.mjs';
import { assertRunIcon, assertNoRunIcon } from './helpers/run-icon.mjs';
import { prControl, waitLine, limitsLine, budgetLine, budgetTip, budgetEditField, BUDGET_ADD_FIELD, budgetLimits, BUDGET_WAIT_TIP, renderAutomations, eventStatus, ruleSummary, ruleGuardrailField, ruleGuardrailsId, FIX_CONFLICTS_FIELD, FIX_TESTS_FIELD, reviewOptions } from '../ui/public/automations-view.mjs';

const trackDom = useDomRelease(afterEach);
const domOf = () => trackDom(new JSDOM('<!doctype html><body></body>'));

test('prControl: one PR is a secondary small View PR link led by the pull-request glyph', () => {
  const doc = domOf().window.document;
  const a = prControl(doc, { prUrl: 'https://github.com/o/r/pull/7' });
  assert.equal(a.tagName, 'A');
  assert.equal(a.className, 'btn btn-sm');
  assert.equal(a.textContent.trim(), 'View PR');
  assert.equal(a.getAttribute('href'), 'https://github.com/o/r/pull/7');
  assert.ok(a.firstChild.matches('span.ic'), 'the glyph leads');
  assert.equal(a.firstChild.style.width, '14px');
});

test('prControl: several PRs are one View PRs ▾ whose menu names each repository', () => {
  const dom = domOf();
  const doc = dom.window.document;
  const opened = [];
  dom.window.open = (url) => { opened.push(url); return null; };
  const b = prControl(doc, { prs: [{ name: 'api', url: 'https://github.com/o/api/pull/1' }, { name: 'web', url: 'https://github.com/o/web/pull/2' },
    { name: 'bad', url: 'javascript:alert(1)' }, { name: 'none' }] });
  doc.body.append(b);
  assert.equal(b.tagName, 'BUTTON');
  assert.equal(b.className, 'btn btn-sm automations-prs');
  assert.equal(b.textContent.trim(), 'View PRs');
  assert.equal(b.querySelectorAll('span.ic svg').length, 2, 'the PR glyph and the chevron, no typed ▾');
  b.click();
  const items = [...doc.querySelectorAll('.menu [role="menuitem"]')];
  assert.deepEqual(items.map((i) => i.textContent.trim()), ['View PR · api', 'View PR · web']);
  items[1].click();
  assert.deepEqual(opened, ['https://github.com/o/web/pull/2']);
});

test('prControl: no https PR, no control', () => {
  const doc = domOf().window.document;
  assert.equal(prControl(doc, {}), null);
  assert.equal(prControl(doc, { prUrl: 'http://x/pull/1' }), null);
});

test('waitLine: "Waiting · detail", no colon forms', () => {
  const now = Date.UTC(2026, 9, 24, 19, 0, 0);
  assert.equal(waitLine({ reason: 'daily-cap' }, now), 'Waiting · daily limit · starts 00:00 UTC (in about 5 hours)');
  assert.equal(waitLine({ reason: 'daily-cap' }, Date.UTC(2026, 9, 24, 23, 30)), 'Waiting · daily limit · starts 00:00 UTC (in about 1 hour)');
  assert.equal(waitLine({ reason: 'concurrency' }, now), 'Waiting · starts when a run ends');
});

test('Waiting row: the status line leads, the caveat sits in the tooltip', () => {
  const doc = domOf().window.document;
  const root = renderAutomations(doc, { scope: 'project', repo: 'o/r', forge: 'github', rules: [], events: [], switches: [],
    queue: [{ id: 'e1', number: 3, title: 'Crash', kind: 'issue', action: 'propose', reason: 'daily-cap' }] });
  const line = root.querySelector('.automations-waiting .hint');
  assert.match(line.textContent, /^Waiting · daily limit · starts 00:00 UTC .* · Triage and propose$/);
  assert.ok(!line.textContent.includes(': '), 'no colon form');
  assert.match(line.title, /next day's limit/);
});

test('eventStatus and the Recent meta line: reasons and triage carry no colon forms', () => {
  for (const reason of ['daily-cap', 'question', 'needs-info', 'concurrency', 'queue-full', 'untrusted-author'])
    assert.ok(!eventStatus({ status: 'skipped', reason }).reason.includes(': '), reason);
  const doc = domOf().window.document;
  const root = renderAutomations(doc, { scope: 'project', repo: 'o/r', forge: 'github', rules: [], switches: [], queue: [],
    events: [{ id: 'e1', number: 4, title: 'How do I export?', kind: 'issue', action: 'propose', phase: 'question', status: 'skipped', reason: 'question' }] });
  assert.equal(root.querySelector('.automations-event .hint').textContent, 'Triage and propose · triaged as question · a question · commented, no run');
});

test('#1706: a waiting event\'s Start now shows the run icon and still starts it; Remove does not', () => {
  const doc = domOf().window.document;
  const started = [];
  const root = renderAutomations(doc, { scope: 'project', repo: 'o/r', forge: 'github', rules: [], events: [], switches: [],
    queue: [{ id: 'e1', number: 3, title: 'Crash', kind: 'issue', action: 'propose', reason: 'daily-cap' }] },
  { onStartNow: (e) => started.push(e.id), onRemoveQueued() {} });
  const [startNow, remove] = root.querySelectorAll('.automations-waiting .pl-actions button');
  assertRunIcon(startNow, 'Start now');
  assertNoRunIcon(remove);
  assert.equal(startNow.type, 'button');
  startNow.click();
  assert.deepEqual(started, ['e1']);
});

test('a triage comment not posted yet shows as pending, not as triaged', () => {
  const owed = { id: 'e1', number: 4, title: 'How?', kind: 'issue', action: 'propose', phase: 'question', status: 'skipped', reason: 'question', posted: false };
  const st = eventStatus(owed);
  assert.equal(st.word, 'Comment pending');
  assert.equal(st.family, 'amber');
  const render = (e) => renderAutomations(domOf().window.document, { scope: 'project', repo: 'o/r', forge: 'github', rules: [], switches: [], queue: [], events: [e] })
    .querySelector('.automations-event .hint').textContent;
  const line = render(owed);
  assert.ok(!line.includes('triaged as') && !line.includes(': '), line);
  assert.equal(line, 'Triage and propose · a question · the comment is not posted yet, Worca tries again later');
  assert.equal(render({ ...owed, posted: true }), 'Triage and propose · triaged as question · a question · commented, no run');
});

test('a triage comment that gave up shows Comment not posted and the reason', () => {
  const base = { id: 'e1', number: 4, title: 'How?', kind: 'issue', action: 'propose', phase: 'question', status: 'skipped', reason: 'question', posted: false };
  const render = (e) => renderAutomations(domOf().window.document, { scope: 'project', repo: e.repo, forge: 'github', rules: [], switches: [], queue: [], events: [e] })
    .querySelector('.automations-event .hint').textContent;
  const gh = { ...base, repo: 'o/r', commentStopped: '403' };
  const st = eventStatus(gh);
  assert.deepEqual([st.word, st.family], ['Comment not posted', 'red']);
  assert.equal(render(gh), 'Triage and propose · a question · GitHub refused it: no permission to comment (403)');
  const az = { ...base, phase: 'unclear', reason: 'needs-info', repo: 'dev.azure.com/o/p', commentStopped: '404' };
  assert.equal(render(az), 'Triage and propose · unclear · Azure DevOps could not find the work item (404)');
  assert.equal(render({ ...gh, commentStopped: 'attempts' }), 'Triage and propose · a question · the comment could not be posted after 10 tries, Worca stopped trying');
  assert.equal(render({ ...gh, commentStopped: '451' }), 'Triage and propose · a question · GitHub refused it (HTTP 451)');
  assert.ok(!render(gh).includes('triaged as'));
});

test('markup in an issue\'s title or its author\'s login is shown as text', () => {
  const BAD = '<img src=x onerror=alert(1)>';
  const e = { id: 'e1', number: 3, title: BAD, author: BAD, kind: 'issue', action: 'propose', repo: 'o/r' };
  const root = renderAutomations(domOf().window.document, { scope: 'project', repo: 'o/r', forge: 'github', rules: [], switches: [],
    events: [{ ...e, status: 'done' }], queue: [{ ...e, id: 'e2', reason: 'daily-cap' }] });
  assert.ok(root.querySelector('.automations-event .pl-head').textContent.includes(BAD));
  assert.ok(root.querySelector('.automations-event .hint').textContent.startsWith(`by @${BAD} · `));
  assert.ok(root.querySelector('.automations-waiting .pl-head').textContent.includes(BAD));
  assert.equal(root.querySelector('[onerror]'), null);
});

test('ruleSummary: a review rule with a workflow names it; one without reads Review the PR', () => {
  const rule = { action: 'review', workflowId: 'wf_x', filter: {}, limits: {} };
  assert.equal(ruleSummary(rule, { wf_x: 'My review' }).title.endsWith('→ Review the PR with My review'), true);
  assert.equal(ruleSummary({ ...rule, workflowId: null }, {}).title.endsWith('→ Review the PR'), true);
});

test('ruleSummary: a review rule with replyWorkflowId names it; one without has no reply text', () => {
  const rule = { action: 'review', filter: {}, limits: {}, options: { comments: true, replyWorkflowId: 'wf_r' } };
  const on = ruleSummary(rule, { wf_r: 'Reply flow' }).detail;
  assert.equal(on, 're-runs on comments · starts after 3 min quiet · answers review threads with Reply flow');
  assert.equal(ruleSummary(rule, {}).detail.endsWith('answers review threads with wf_r'), true);
  assert.equal(ruleSummary({ ...rule, options: { comments: true } }, {}).detail.includes('answers review threads'), false);
});

test('rule form: the guardrail set field lists the sets, preselects Confined, and is sent only for a review rule that names a workflow', () => {
  const f = ruleGuardrailField([{ id: 'secure', name: 'Strict' }, { id: 'confined', name: 'Confined' }, { id: 'mine', name: 'Mine' }]);
  assert.equal(f.id, 'guardrailsId');
  assert.equal(f.value, 'confined');
  assert.deepEqual(f.options, [{ value: 'secure', text: 'Strict' }, { value: 'confined', text: 'Confined' }, { value: 'mine', text: 'Mine' }]);
  assert.match(f.label, /review it/);
  assert.equal(ruleGuardrailField(null), null);
  assert.equal(ruleGuardrailField([{ id: 'secure', name: 'Strict' }]), null);
  const v = { when: 'pr.opened:review', workflowId: 'wfp_pr-review_default', guardrailsId: 'confined' };
  assert.equal(ruleGuardrailsId(v), 'confined');
  assert.equal(ruleGuardrailsId({ ...v, workflowId: 'wf_default' }), undefined);
  assert.equal(ruleGuardrailsId({ ...v, when: 'pr.opened:run' }), undefined);
  assert.equal(ruleGuardrailsId({ ...v, guardrailsId: '' }), undefined);
  assert.match(f.label, /reply workflow/);
  const rv = { when: 'pr.opened:review', workflowId: 'wf_default', guardrailsId: 'confined', comments: 'yes' };
  assert.equal(ruleGuardrailsId({ ...rv, replyWorkflowId: 'wfp_pr-review_reply' }), 'confined');
  assert.equal(ruleGuardrailsId({ ...rv, replyWorkflowId: 'wf_default' }), 'confined');
  assert.equal(ruleGuardrailsId({ ...rv, replyWorkflowId: 'none' }), undefined);
  assert.equal(ruleGuardrailsId({ ...rv, comments: 'no', replyWorkflowId: 'wfp_pr-review_reply' }), undefined);
});

test('eventStatus: a paused review reads Paused in amber with the run\'s reason', () => {
  assert.deepEqual(eventStatus({ status: 'paused', reason: 'script_failed: gate' }), { word: 'Paused', family: 'amber', reason: 'script_failed: gate' });
});

const reachedBudget = { spentUsd: 52.1, limitUsd: 50, unknown: 1, reached: true, resetsAt: '2027-01-01T00:00:00.000Z' };
const openBudget = { spentUsd: 12.4, limitUsd: 50, unknown: 2, reached: false, resetsAt: '2027-01-01T00:00:00.000Z' };

test('limitsLine: a monthly budget adds "$50 a month"', () => {
  const l = { dailyRuns: 10, maxCostUsd: 5, maxConcurrent: 1 };
  assert.equal(limitsLine(l), 'Max 10 runs/day · $5 per run · 1 at a time');
  assert.equal(limitsLine({ ...l, monthlyBudgetUsd: 50 }), 'Max 10 runs/day · $5 per run · 1 at a time · $50 a month');
});

test('budgetLine: under, reached, cost not known, no colon forms', () => {
  assert.equal(budgetLine(null), '');
  assert.equal(budgetLine(openBudget), 'This month $12.40 of $50.00 · cost not known for 2 runs');
  assert.equal(budgetLine({ ...openBudget, unknown: 0 }), 'This month $12.40 of $50.00');
  assert.equal(budgetLine(reachedBudget), 'Monthly review budget reached · $52.10 of $50.00 · starts 1 Jan 00:00 UTC · cost not known for 1 run');
  assert.ok(!budgetLine(reachedBudget).includes(': '));
});

test('waitLine: monthly budget names spent, limit and the next month', () => {
  assert.equal(waitLine({ reason: 'monthly-budget' }, Date.now(), reachedBudget), 'Waiting · Monthly review budget reached · $52.10 of $50.00 · starts 1 Jan 00:00 UTC');
  assert.equal(waitLine({ reason: 'monthly-budget' }), 'Waiting · Monthly review budget reached');
});

test('Waiting row: a monthly-budget row carries the budget tooltip; the rule card shows the badge and the budget line', () => {
  const doc = domOf().window.document;
  const rule = { id: 'r1', origin: 'rule', event: 'pr.opened', action: 'review', enabled: true, filter: {}, options: {}, budget: reachedBudget,
    limits: { dailyRuns: 10, maxCostUsd: 5, maxConcurrent: 1, monthlyBudgetUsd: 50 } };
  const root = renderAutomations(doc, { scope: 'project', repo: 'o/r', forge: 'github', rules: [rule], events: [], switches: [],
    queue: [{ id: 'e1', ruleId: 'r1', number: 3, title: 'PR', kind: 'pr', action: 'review', reason: 'monthly-budget' }] });
  const line = root.querySelector('.automations-waiting .hint');
  assert.match(line.textContent, /^Waiting · Monthly review budget reached · \$52\.10 of \$50\.00 · starts 1 Jan 00:00 UTC/);
  assert.equal(line.title, BUDGET_WAIT_TIP);
  const card = root.querySelector('.automations-rule');
  assert.doesNotMatch(card.textContent, /a month/);
  assert.equal(card.querySelector('.badge.amber').textContent, 'Budget reached');
  assert.match(card.textContent, /Monthly review budget reached · \$52\.10 of \$50\.00/);
});

const heldBudget = { spentUsd: 40, heldUsd: 10, running: 2, limitUsd: 35, unknown: 1, reached: true, resetsAt: '2027-01-01T00:00:00.000Z' };
const HELD = 'Monthly review budget held · $30.00 spent · $10.00 held for 2 running reviews · limit $35.00 · starts when a review ends';

test('budgetLine, waitLine, budgetTip, eventStatus and the badge: the held case', () => {
  assert.equal(budgetLine(heldBudget), `${HELD} · cost not known for 1 run`);
  assert.equal(budgetLine({ ...heldBudget, spentUsd: 38, heldUsd: 5, running: 1, unknown: 0 }), 'Monthly review budget held · $33.00 spent · $5.00 held for 1 running review · limit $35.00 · starts when a review ends');
  assert.ok(!budgetLine(heldBudget).includes(': '));
  assert.equal(waitLine({ reason: 'monthly-budget' }, Date.now(), heldBudget), `Waiting · ${HELD}`);
  assert.equal(budgetTip(heldBudget), 'It starts when a running review ends and its cost leaves room, or when the budget is raised.');
  assert.equal(budgetTip(reachedBudget), BUDGET_WAIT_TIP);
  assert.equal(budgetTip(null), BUDGET_WAIT_TIP);
  assert.equal(eventStatus({ status: 'queued', reason: 'monthly-budget' }, heldBudget).reason, 'monthly review budget held by running reviews · starts when a review ends');
  assert.equal(eventStatus({ status: 'queued', reason: 'monthly-budget' }, reachedBudget).reason, 'monthly review budget reached · starts next month');
  assert.equal(eventStatus({ status: 'queued', reason: 'monthly-budget' }).reason, 'monthly review budget reached · starts next month');
});

test('a held rule card shows the Budget held badge, the Waiting row its tooltip, Recent its reason', () => {
  const doc = domOf().window.document;
  const rule = { id: 'r1', origin: 'rule', event: 'pr.opened', action: 'review', enabled: true, filter: {}, options: {}, budget: heldBudget,
    limits: { dailyRuns: 10, maxCostUsd: 5, maxConcurrent: 1, monthlyBudgetUsd: 35 } };
  const root = renderAutomations(doc, { scope: 'project', repo: 'o/r', forge: 'github', rules: [rule], switches: [],
    events: [{ id: 'e2', ruleId: 'r1', number: 4, title: 'PR', kind: 'pr', action: 'review', status: 'queued', reason: 'monthly-budget' }],
    queue: [{ id: 'e1', ruleId: 'r1', number: 3, title: 'PR', kind: 'pr', action: 'review', reason: 'monthly-budget' }] });
  assert.equal(root.querySelector('.automations-rule .badge.amber').textContent, 'Budget held');
  assert.match(root.querySelector('.automations-rule').textContent, /Monthly review budget held · \$30\.00 spent/);
  const line = root.querySelector('.automations-waiting .hint');
  assert.equal(line.title, budgetTip(heldBudget));
  assert.match(root.textContent, /monthly review budget held by running reviews · starts when a review ends/);
});

test('budgetEditField, BUDGET_ADD_FIELD and budgetLimits', () => {
  assert.deepEqual(budgetEditField({ action: 'propose', limits: {} }), []);
  const [f] = budgetEditField({ action: 'review', limits: { monthlyBudgetUsd: 50 } });
  assert.deepEqual([f.id, f.label, f.value, f.placeholder], ['monthlyBudgetUsd', 'Monthly review budget (USD)', '50', 'none']);
  assert.match(f.hint, /^0\.1 to 100000, empty for none\./);
  assert.equal(budgetEditField({ action: 'review', limits: {} })[0].value, '');
  assert.deepEqual([BUDGET_ADD_FIELD.id, BUDGET_ADD_FIELD.placeholder], ['monthlyBudgetUsd', 'none']);
  assert.deepEqual(budgetLimits('propose', { monthlyBudgetUsd: '5' }, { keepEmpty: true }), {});
  assert.deepEqual(budgetLimits('review', { monthlyBudgetUsd: '' }, { keepEmpty: true }), { monthlyBudgetUsd: '' });
  assert.deepEqual(budgetLimits('review', { monthlyBudgetUsd: '' }), {});
  assert.deepEqual(budgetLimits('review', { monthlyBudgetUsd: '  ' }), {});
  assert.deepEqual(budgetLimits('review', { monthlyBudgetUsd: '7' }), { monthlyBudgetUsd: '7' });
});

test('reviewOptions: the switch is stored only when on, and only with comments', () => {
  assert.deepEqual(reviewOptions({ comments: 'no', fixConflicts: 'yes' }), {});
  assert.deepEqual(reviewOptions({ comments: 'yes', replyWorkflowId: 'none', fixConflicts: '' }), { comments: true });
  assert.deepEqual(reviewOptions({ comments: 'yes', replyWorkflowId: 'wf_r', fixConflicts: 'yes' }), { comments: true, replyWorkflowId: 'wf_r', fixConflicts: true });
  assert.equal(FIX_CONFLICTS_FIELD.switch, true);
  assert.match(FIX_CONFLICTS_FIELD.hint, /runs the pull request's tests on this machine/);
  assert.deepEqual(reviewOptions({ comments: 'yes', fixConflicts: 'yes', fixTestsFile: ' .worca/fix.json ' }), { comments: true, fixConflicts: true, fixTestsFile: '.worca/fix.json' });
  assert.deepEqual(reviewOptions({ comments: 'yes', fixConflicts: 'yes', fixTestsFile: '  ' }), { comments: true, fixConflicts: true });
  assert.deepEqual(reviewOptions({ comments: 'yes', fixConflicts: '', fixTestsFile: 'x.json' }), { comments: true });
  assert.equal(FIX_TESTS_FIELD.id, 'fixTestsFile');
  assert.match(FIX_TESTS_FIELD.hint, /empty home and no key or token.*rights of the user who runs Worca.*reach what this user can reach.*people you trust.*the GitHub way/);
  assert.doesNotMatch(FIX_TESTS_FIELD.placeholder, /pr-review/);
  for (const reason of ['no-tests', 'bad-tests', 'workflow-files', 'binary', 'setup-failed', 'tests-failed', 'tests-timeout'])
    assert.notEqual(eventStatus({ status: 'refused', reason }).reason, reason, reason);
});

test('ruleSummary names the fix-conflicts offer once; eventStatus has words for attempts', () => {
  const rule = { event: 'pr.opened', action: 'review', options: { comments: true, fixConflicts: true } };
  assert.equal(ruleSummary(rule).detail.split('offers to fix conflicts').length, 2);
  assert.equal(ruleSummary({ ...rule, options: { comments: true } }).detail.includes('offers to fix'), false);
  assert.deepEqual(eventStatus({ status: 'resolving' }), { word: 'Fixing conflicts', family: 'blue', reason: '' });
  assert.equal(eventStatus({ status: 'ignored', reason: 'not-allowed' }).reason, 'no write access · no answer posted');
  assert.equal(eventStatus({ status: 'offered' }).word, 'Offered a fix');
});

test('eventStatus has words for already-posted, pr-unread, pr-unread-stopped and edited', () => {
  for (const reason of ['already-posted', 'pr-unread', 'pr-unread-stopped', 'edited']) {
    const words = eventStatus({ status: 'done', reason }).reason;
    assert.notEqual(words, reason);
    assert.ok(!words.includes(': '), reason);
  }
});
