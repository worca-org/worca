// Small runs C2 (Step 7): the run panel's Agents section (ui/public/shape/run-agents.mjs), one `.srows` list under the
// Overview's section head, painted from the run's snapshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { mountRunAgents } from '../ui/public/shape/run-agents.mjs';
// Slice 10: a namespace read, so a missing new export fails only its own test, not the whole file.
import * as UI from '../ui/public/shape/run-agents.mjs';
import { runState, snapOf, reviewFix } from './helpers/shape-working-states.mjs';
import { runShortWord } from '../src/shared/shape/run-agents.mjs';
import { careRunPlan } from '../src/shared/shape/feature-record.mjs';
import { snapshotFromState } from '../ui/public/ask-run-card.mjs';
import { bootApp, helloRun } from './helpers/run-page-boot.mjs';

const doc = new JSDOM('<!doctype html><body></body>').window.document;
const agent = (id, key) => ({ id, kind: 'agent', key, x: 0, y: 0, label: key, ports: { inputs: [], outputs: [] } });
const manifest = (careRun) => ({ version: 2, template: { id: 'wf_shape_slice_req' },
  graph: { nodes: [['n_clarify', 'clarify'], ['n_plan', 'planner'], ['n_refine', 'refiner'], ['n_impl', 'implementer'], ['n_review', 'reviewer'],
    ['n_roles', 'planReviewer'], ['n_tests', 'testWriter']].map(([id, key]) => agent(id, key)), wires: [] }, ...(careRun ? { careRun } : {}) });
const row = (nodeId, status = 'done') => ({ key: `x:${nodeId}:1`, executionId: `x:${nodeId}:1`, nodeId, ordinal: 1, cycle: 1, status, startedAt: '2026-11-21T10:00:00Z' });
const CARE = careRunPlan('balanced', { runRoles: ['product', 'architect'] });
const snapAt = (careRun = CARE) => snapshotFromState({ id: 'p2', status: 'running', stepper: manifest(careRun),
  steps: ['n_clarify', 'n_plan', 'n_roles', 'n_refine'].map((id) => row(id)).concat(row('n_tests', 'start')), active: [{ nodeId: 'n_tests', executionId: 'x:n_tests:1' }] });

test('a .srows list under h3.shape-cl-title "Agents", with the head count and no model names', () => {
  const host = doc.createElement('div');
  mountRunAgents(host, snapAt());
  const box = host.querySelector(':scope > .plan-body.srows.run-agents');
  assert.ok(box);
  assert.equal(box.querySelector('h3.shape-cl-title').textContent, 'Agents');
  const rows = box.querySelectorAll('.plan-check-row');
  assert.equal(rows.length, 9);
  assert.equal(box.querySelector('p.shape-cl-caption').textContent, '9 · no agent approves its own work');
  assert.deepEqual([...rows].map((r) => r.querySelector('.plan-check-label').textContent).slice(0, 5),
    ['Planner', 'Plan review · Product', 'Plan review · Architect', 'Test writer', 'Implementer']);
  assert.doesNotMatch(box.textContent, /claude|sonnet|opus|haiku/i);
  // The name and its word share one .plan-check-text (the .srows wrapper), with no id column.
  for (const r of rows) {
    assert.ok(r.querySelector(':scope > .plan-check-text > .plan-check-label + .plan-check-detail'), r.textContent);
    assert.equal(r.querySelector('.plan-check-id'), null);
  }
});

test('the live row carries the running dot and runShortWord; aria-label is the word', () => {
  const host = doc.createElement('div');
  const snap = snapAt();
  mountRunAgents(host, snap);
  const live = [...host.querySelectorAll('.plan-check-row')].find((r) => r.querySelector('.plan-check-label').textContent === 'Test writer');
  const mark = live.querySelector('.plan-check-mark');
  assert.ok(mark.classList.contains('is-live'));
  assert.equal(mark.querySelector('.status-dot').dataset.state, 'working');
  assert.ok(mark.querySelector('.status-dot').classList.contains('is-pulse'));
  assert.equal(mark.getAttribute('aria-label'), runShortWord(snap));
  assert.equal(live.querySelector('.plan-check-detail').textContent, 'writing tests');
  const done = [...host.querySelectorAll('.plan-check-row')][0];
  assert.ok(done.classList.contains('ok'));
  assert.equal(done.querySelector('.plan-check-mark').getAttribute('aria-label'), 'done');
});

test('idempotent: a second paint replaces the list in place; absent without careRun or stepper', () => {
  const host = doc.createElement('div');
  mountRunAgents(host, snapAt());
  const first = host.querySelector('.run-agents');
  mountRunAgents(host, snapAt());
  assert.equal(host.querySelectorAll('.run-agents').length, 1);
  assert.equal(host.querySelector('.run-agents'), first, 'the same element is repainted');
  mountRunAgents(host, snapAt(null));
  assert.equal(host.querySelector('.run-agents'), null);
  mountRunAgents(host, snapAt());
  mountRunAgents(host, { status: 'running', stepper: null });
  assert.equal(host.querySelector('.run-agents'), null);
  mountRunAgents(host, null);
  assert.equal(host.children.length, 0);
});

// Slice 7 (D9): a marked flag-on run's rows never read `building` once code review sent work back; without `working`
// (an unmarked run, or the flag off) they read today's word.
test('s7: mountRunAgents reads "fixing" on the review fix with working, "building" without it', () => {
  const snap = snapshotFromState({ id: 'p2', status: 'running', stepper: manifest(CARE),
    steps: ['n_clarify', 'n_plan', 'n_roles', 'n_refine', 'n_tests', 'n_impl', 'n_review'].map((id) => row(id))
      .concat({ ...row('n_impl', 'start'), key: 'x:n_impl:2', executionId: 'x:n_impl:2', ordinal: 2, cycle: 2 }),
    active: [{ nodeId: 'n_impl', executionId: 'x:n_impl:2' }] });
  const implementer = (opts) => {
    const host = doc.createElement('div');
    mountRunAgents(host, snap, opts);
    const r = [...host.querySelectorAll('.plan-check-row')].find((x) => x.querySelector('.plan-check-label').textContent === 'Implementer');
    return [r.querySelector('.plan-check-detail').textContent, r.querySelector('.plan-check-mark').getAttribute('aria-label')];
  };
  assert.deepEqual(implementer({ working: true }), ['fixing', 'fixing']);
  assert.deepEqual(implementer({ working: false }), ['building', 'building']);
  assert.deepEqual(implementer(), ['building', 'building']);
});

// Item 11: the Agents section is part of the run card's Overview (inside .rd-sheet-nav), not a list under the card.
test('a live Care run\'s Agents section is inside the card\'s .rd-sheet-nav, not in .hd-ov-below; a dev run shows no Agents host', async () => {
  const ok = (b) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  const ctx = await bootApp({ fetchHandler: (u) => (u.endsWith('/api/history') ? ok({ pipelines: [], ghAvailable: false }) : ok({})) });
  const steps = ['n_clarify', 'n_plan', 'n_roles', 'n_refine'].map((id) => row(id)).concat(row('n_tests', 'start'));
  helloRun(ctx, { runId: 'r-care', pipelineId: 'p2', stepper: manifest(CARE), steps, active: [{ nodeId: 'n_tests', executionId: 'x:n_tests:1' }] });
  ctx.go('running/r-care');
  await ctx.settle(6);
  const d = ctx.window.document;
  const box = d.querySelector('#run-detail .run-agents');
  assert.ok(box, 'the Agents section painted');
  assert.ok(box.closest('.rd-sheet-nav'), 'inside the card');
  assert.equal(box.closest('.hd-ov-below'), null, 'not under the card');
  assert.equal(box.closest('.rd-run-agents').hidden, false);
  // Run page restyle run 08 (D22): the Agents host is its own card shell, in the nav's .hd-ov under the Details strip.
  assert.ok(box.closest('.rd-run-agents').matches('.rov-card.rov-extra'));
  assert.ok(box.closest('.rd-sheet-nav > .hd-ov > .rd-run-agents'));
  const dev = await bootApp({ fetchHandler: (u) => (u.endsWith('/api/history') ? ok({ pipelines: [], ghAvailable: false }) : ok({})) });
  helloRun(dev, { runId: 'r-dev', pipelineId: 'p3', stepper: manifest(null), steps, active: [] });
  dev.go('running/r-dev');
  await dev.settle(6);
  const host = dev.window.document.querySelector('#run-detail .rd-run-agents');
  assert.equal(dev.window.document.querySelector('#run-detail .run-agents'), null);
  assert.ok(!host || host.hidden, 'a dev run shows no Agents host');
});

test('D2 (D13): a done row shows its stored detail in place of "done"; without stored data it reads done; the count is on one row', () => {
  const lean = careRunPlan('lean', { runRoles: ['product'] });
  assert.equal(lean.testWriter, false);
  const doneSnap = (careRun) => snapshotFromState({ id: 'p2', status: 'done', stepper: manifest(careRun),
    steps: ['n_clarify', 'n_plan', 'n_roles', 'n_refine', 'n_impl', 'n_review'].map((id) => row(id)), active: [] });
  const stored = { planVersion: 2, planReviewed: true, tests: { passed: 12, total: 12 } };
  const detailOf = (host, label) => [...host.querySelectorAll('.plan-check-row')]
    .find((r) => r.querySelector('.plan-check-label').textContent === label).querySelector('.plan-check-detail').textContent;
  const host = doc.createElement('div');
  mountRunAgents(host, doneSnap(CARE), { stored });
  assert.equal(detailOf(host, 'Planner'), 'plan v2 · after the plan review');
  const plain = doc.createElement('div');
  mountRunAgents(plain, doneSnap(CARE));
  assert.equal(detailOf(plain, 'Planner'), 'done');
  const noWriter = doc.createElement('div');
  mountRunAgents(noWriter, doneSnap(lean), { stored });
  const counts = [...noWriter.querySelectorAll('.plan-check-detail')].filter((d) => d.textContent === '12 of 12 tests pass');
  assert.equal(counts.length, 1);
  assert.equal(counts[0].closest('.plan-check-row').querySelector('.plan-check-label').textContent, 'Implementer');
  assert.equal(detailOf(noWriter, 'Tests · the Implementer'), 'done');
});

// ── Shaper small runs slice 10 (I2, I3, I6): the Agents tab's body, the tab's count and the one linking line ─────────
/** A fresh document with a URL, so focus and link clicks behave as on a page. */
function freshDoc() {
  const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
  const host = window.document.createElement('div');
  window.document.body.append(host);
  return { window, doc: window.document, host };
}
const ROWS_ALL = 9;   // balanced with Product and Architect: Planner, two plan reviewers, Test writer, Implementer, four code reviewers
const sessionsPainter = () => {
  const calls = [];
  const paint = (el) => {
    calls.push(el);
    const b = el.ownerDocument.createElement('button');
    b.className = 'session-row';
    b.textContent = `session ${calls.length}`;
    el.replaceChildren(b);
  };
  return { calls, paint };
};

test('R-qa-11 mountAgentsTab: the role rows, then an expert "Sub-agents" title, then an expert .rd-run-subagents; no other heading; returns the row count', () => {
  const { host } = freshDoc();
  const { calls, paint } = sessionsPainter();
  const n = UI.mountAgentsTab(host, snapOf(reviewFix()), { working: true, sessions: paint, sessionsSig: 'a1:running' });
  assert.equal(n, ROWS_ALL);
  const kids = [...host.children];
  assert.equal(kids.length, 3);
  const [rows, title, sessions] = kids;
  assert.ok(rows.classList.contains('run-agents'), 'the role rows first');
  assert.equal(rows.querySelectorAll('.plan-check-row').length, ROWS_ALL);
  assert.equal(rows.querySelector('.shape-cl-caption').textContent, '9 · no agent approves its own work', 'the rows keep their caption');
  assert.ok(title.matches('h3.shape-cl-title.run-agents-sessions-title'), title.outerHTML);
  assert.equal(title.textContent, 'Sub-agents');
  assert.equal(title.dataset.minLevel, 'expert');
  assert.ok(sessions.classList.contains('rd-run-subagents'));
  assert.equal(sessions.dataset.minLevel, 'expert');
  assert.equal(rows.dataset.minLevel, undefined, 'the role rows show at every level');
  assert.deepEqual([...host.querySelectorAll('h3')].map((h) => h.textContent), ['Agents', 'Sub-agents'],
    'the only headings are the rows\' own and "Sub-agents": the tab adds no "Agents" heading of its own');
  assert.equal(host.querySelectorAll(':scope > h3').length, 1);
  assert.deepEqual(calls, [sessions], 'dev\'s sub-agent body is painted into it');
  const word = (name) => [...rows.querySelectorAll('.plan-check-row')].find((r) => r.querySelector('.plan-check-label').textContent === name)
    .querySelector('.plan-check-detail').textContent;
  assert.equal(word('Implementer'), 'fixing', 'working words (slice 7)');
});

test('mountAgentsTab passes the stored facts to the rows', () => {
  const { host } = freshDoc();
  const done = runState({ done: ['n_clarify', 'n_plan', 'n_roles', 'n_refine', 'n_tests', 'n_impl', 'n_review'], status: 'done' });
  UI.mountAgentsTab(host, snapOf(done), { stored: { planVersion: 2, planReviewed: true, tests: null }, sessions: () => {} });
  const planner = [...host.querySelectorAll('.plan-check-row')].find((r) => r.querySelector('.plan-check-label').textContent === 'Planner');
  assert.equal(planner.querySelector('.plan-check-detail').textContent, 'plan v2 · after the plan review');
});

test('R-arch-10 mountAgentsTab is idempotent: one of each in order; sessions repaint only when sessionsSig changes, in place, keeping focus', () => {
  const { doc, host } = freshDoc();
  const { calls, paint } = sessionsPainter();
  const snap = snapOf(reviewFix());
  const mount = (sessionsSig) => UI.mountAgentsTab(host, snap, { working: true, sessions: paint, sessionsSig });
  mount('a1:running');
  const before = [...host.children];
  const focused = host.querySelector('.rd-run-subagents button');
  focused.focus();
  assert.equal(doc.activeElement, focused);
  assert.equal(mount('a1:running'), ROWS_ALL);
  assert.equal(calls.length, 1, 'the same sig paints the sessions once');
  assert.deepEqual([...host.children], before, 'the same three elements, in order');
  assert.equal(doc.activeElement, focused, 'focus inside the sessions stays');
  mount('a1:finished');
  assert.equal(calls.length, 2, 'a new sig repaints them');
  assert.equal(calls[1], calls[0], 'in the same element');
  for (const sel of ['.run-agents', '.run-agents-sessions-title', '.rd-run-subagents']) assert.equal(host.querySelectorAll(sel).length, 1, sel);
  assert.deepEqual([...host.children], before);
});

test('I6 markAgentsTab tags the Agents tab\'s count Expert for a flag-started run, on both pages; otherwise it touches nothing', () => {
  for (const { tabSel, badgeSel, cls } of [
    { tabSel: '.rd-tab[data-sec="agents"]', badgeSel: '.rd-tab-badge', cls: 'rd' },
    { tabSel: '.hd-tab[data-sec="agents"]', badgeSel: '.hd-tab-badge', cls: 'hd' },
  ]) {
    const { host } = freshDoc();
    host.innerHTML = `<button class="${cls}-tab" data-sec="logs" data-min-level="advanced"><span class="${cls}-tab-badge">7</span></button>`
      + `<button class="${cls}-tab" data-sec="agents" data-min-level="simple">Agents<span class="${cls}-tab-badge">2</span></button>`;
    const untouched = host.innerHTML;
    UI.markAgentsTab(host, { merged: false, tabSel, badgeSel });
    assert.equal(host.innerHTML, untouched, `${cls}: not flag-started, byte-identical`);
    UI.markAgentsTab(host, { merged: true, tabSel, badgeSel });
    const tab = host.querySelector(tabSel);
    assert.equal(tab.querySelector(badgeSel).dataset.minLevel, 'expert', `${cls}: the count shows at Expert only`);
    assert.equal(tab.dataset.minLevel, 'simple', `${cls}: the tab keeps its level`);
    assert.equal(tab.querySelector(badgeSel).textContent, '2', `${cls}: today's count`);
    assert.equal(host.querySelector(`[data-sec="logs"] ${badgeSel}`).dataset.minLevel, undefined, `${cls}: no other tab`);
    tab.querySelector(badgeSel).remove();
    assert.doesNotThrow(() => UI.markAgentsTab(host, { merged: true, tabSel, badgeSel }), `${cls}: no count`);
    assert.doesNotThrow(() => UI.markAgentsTab(doc.createElement('div'), { merged: true, tabSel, badgeSel }), `${cls}: no tab`);
  }
});

const NOW_LINE = Object.freeze({ line: 'Review · fixing 1 finding · Correctness reviewer', who: 'Correctness reviewer', stageLabel: 'Review',
  detail: 'fixing 1 finding', tip: 'Run 9 · Review · fixing 1 finding · Correctness reviewer' });
const HREF = '#running/r9/details/agents';

test('R-qa-8 mountAgentsNow paints one link to the Agents tab: the split work line, the tooltip and "Agents: " name', () => {
  const { host } = freshDoc();
  host.hidden = true;
  const link = UI.mountAgentsNow(host, NOW_LINE, { href: HREF });
  assert.equal(host.hidden, false);
  assert.deepEqual([...host.querySelectorAll('.run-agents-now')], [link]);
  assert.equal(link.tagName, 'A');
  assert.equal(link.getAttribute('href'), HREF);
  assert.equal(link.textContent, NOW_LINE.line);
  assert.ok(link.classList.contains('run-work-line'), 'the shared split line');
  assert.equal(link.querySelector('.run-work-stage').textContent, 'Review');
  assert.match(link.querySelector('.run-work-detail').textContent, /fixing 1 finding$/);
  assert.match(link.querySelector('.run-work-tail').textContent, /Correctness reviewer$/);
  assert.equal(link.getAttribute('title'), NOW_LINE.tip);
  assert.equal(link.getAttribute('aria-label'), `Agents: ${NOW_LINE.tip}`);
});

test('R-arch-10 mountAgentsNow repaints the same focused link; null removes it and hides the host', () => {
  const { doc, host } = freshDoc();
  const link = UI.mountAgentsNow(host, NOW_LINE, { href: HREF });
  link.focus();
  const next = { ...NOW_LINE, line: 'Review · Correctness reviewer and 3 more', who: 'Correctness reviewer and 3 more', detail: '',
    tip: 'Run 9 · Review · Correctness reviewer and 3 more' };
  assert.equal(UI.mountAgentsNow(host, next, { href: HREF }), link, 'the same element');
  assert.equal(doc.activeElement, link, 'still focused');
  assert.equal(host.querySelectorAll('.run-agents-now').length, 1);
  assert.equal(link.textContent, next.line);
  assert.equal(link.getAttribute('title'), next.tip);
  assert.equal(link.getAttribute('aria-label'), `Agents: ${next.tip}`);
  assert.equal(UI.mountAgentsNow(host, null, { href: HREF }), null);
  assert.equal(host.hidden, true);
  assert.equal(host.querySelector('.run-agents-now'), null);
  UI.mountAgentsNow(host, NOW_LINE, { href: HREF });
  assert.equal(host.hidden, false);
  assert.equal(host.querySelectorAll('.run-agents-now').length, 1);
});

test('D11 mountAgentsNow with onOpen claims a plain click once, never a modified one; without onOpen the click is the browser\'s own', () => {
  const click = (window, el, init = {}) => {
    const e = new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
    let claimed = null;
    const read = (ev) => { claimed = ev.defaultPrevented; ev.preventDefault(); };
    window.addEventListener('click', read);
    el.dispatchEvent(e);
    window.removeEventListener('click', read);
    return claimed;
  };
  const page = freshDoc();
  let opened = 0;
  const onOpen = () => { opened += 1; };
  UI.mountAgentsNow(page.host, NOW_LINE, { href: HREF, onOpen });
  const link = UI.mountAgentsNow(page.host, NOW_LINE, { href: HREF, onOpen });   // a live repaint adds no second handler
  for (const key of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) assert.equal(click(page.window, link, { [key]: true }), false, key);
  assert.equal(opened, 0);
  assert.equal(click(page.window, link), true, 'a plain click is handled');
  assert.equal(opened, 1, 'once, after two paints');
  const panel = freshDoc();
  const own = UI.mountAgentsNow(panel.host, NOW_LINE, { href: HREF });
  assert.equal(click(panel.window, own), false);
});

test('D15 shape-it.css styles a.run-agents-now: underlined on hover and focus-visible, token colours only, no animation', () => {
  const css = readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), body }))
    .filter((r) => r.sel.includes('.run-agents-now'));
  assert.ok(rules.some((r) => /a\.run-agents-now(?![\w:-])/.test(r.sel)), 'a rule for a.run-agents-now');
  for (const state of [':hover', ':focus-visible']) {
    assert.ok(rules.some((r) => r.sel.includes(`run-agents-now${state}`) && /text-decoration(-line)?\s*:[^;]*underline/.test(r.body)), `underlined on ${state}`);
  }
  for (const { sel, body } of rules) {
    for (const [, value] of body.matchAll(/(?:^|;)\s*(?:color|background(?:-color)?|outline-color|border-color)\s*:\s*([^;]+)/g)) {
      assert.match(value.trim(), /^(var\(--[\w-]+\)|inherit|currentColor|transparent|none)/i, `${sel}: ${value}`);
    }
    assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|(^|;)\s*(animation|transition)\s*:/i, sel);
  }
});

test('D5 subAgentsSig changes with what the sub-agent body reads, and only then', () => {
  const run = () => ({ subAgents: [{ id: 'a1', status: 'running' }], runEngine: 'claude', artifacts: [],
    steps: [{ nodeId: 'n_tests', executionId: 'x:n_tests:1', cycle: 1, status: 'start', startedAt: 'a' }],
    stepper: { graph: { nodes: [{ id: 'n_tests' }] } } });
  const base = UI.subAgentsSig(run());
  assert.equal(UI.subAgentsSig(run()), base, 'the same run, the same key');
  assert.equal(UI.subAgentsSig({ ...run(), elapsedMs: 9, pendingQuestion: { id: 'q' } }), base, 'fields the body never reads');
  const changes = {
    'a step finishes': (r) => { r.steps[0].status = 'done'; },
    'a step is added': (r) => { r.steps.push({ nodeId: 'n_impl', executionId: 'x:n_impl:1', cycle: 1, status: 'start' }); },
    'a sub-agent cost': (r) => { r.subAgents[0].costUsd = 0.01; },
    'a sub-agent finishes': (r) => { r.subAgents[0].finishedAt = 'b'; },
    'the run\'s tool': (r) => { r.runEngine = 'codex'; },
    'a model seen': (r) => { r.steps[0].modelUsed = 'm'; },
    'an artifact': (r) => { r.artifacts.push({ kind: 'plan' }); },
  };
  for (const [name, change] of Object.entries(changes)) {
    const r = run();
    change(r);
    assert.notEqual(UI.subAgentsSig(r), base, name);
  }
  assert.doesNotThrow(() => UI.subAgentsSig(null));
});

// Slice 12 (H, D12): `working` (a marked run, the flag on) also renames the coverage reviewer at its draw site.
test('slice 12 (H): a working run names the coverage reviewer "Code review · Story criteria" on the section and the Agents tab; otherwise "Code review · Requirements"', () => {
  const names = (opts) => { const host = doc.createElement('div'); mountRunAgents(host, snapAt(), opts); return [...host.querySelectorAll('.plan-check-label')].map((l) => l.textContent); };
  const on = names({ working: true });
  assert.equal(on.length, 9);
  assert.equal(on.at(-1), 'Code review · Story criteria');
  assert.doesNotMatch(on.join(' | '), /requirement/i);
  assert.equal(names({ working: false }).at(-1), 'Code review · Requirements');
  assert.equal(names().at(-1), 'Code review · Requirements');
  const { host } = freshDoc();
  UI.mountAgentsTab(host, snapOf(reviewFix()), { working: true, sessions: () => {} });
  assert.equal([...host.querySelectorAll('.run-agents .plan-check-label')].at(-1).textContent, 'Code review · Story criteria');
});
