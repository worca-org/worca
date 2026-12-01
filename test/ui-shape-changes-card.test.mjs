// test/ui-shape-changes-card.test.mjs — one case per landing row: title, primary label, verb posted
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { renderChangesCard } from '../ui/public/shape/changes-card.mjs';
import { changesCard } from '../src/core/shape/changes.mjs';
import { readStyleCss } from '../src/core/read-style-css.mjs';

const RUN = { pipelineId: 'aaaa0002', title: 'Add a chart', label: 'Run 2', projectDir: '/p', finished: true,
  branch: { source: 'dev', feature: 'worca/charts-2' }, pr: { number: 41, url: 'https://x/pull/41', state: 'OPEN' }, rounds: 1 };
const S = (index, state, over = {}) => ({ index, state, pipelineId: `p${index}`, title: `Part ${index}`,
  branch: { source: 'dev', feature: `worca/c-${index}` }, pr: null, rounds: 1, ...over });
const F = (slices, over = {}) => ({ feature: { id: 'f1', title: 'Charts', base: 'dev', projectDir: '/p', shipPr: null, slices, ...over } });
const merged = { number: 52, url: 'https://x/pull/52', state: 'MERGED' };
const ROWS = [
  ['round', { run: RUN }, 'Changes to Run 2 · same branch, same PR', 'Start round 2', 'Branch worca/charts-2 · PR #41'],
  ['next-plan', F([S(1, 'done'), S(2, 'running'), S(3, 'planned')]), "Changes to Charts · into Run 3's plan", "Add to Run 3's plan", null],
  ['round', F([S(1, 'done'), S(2, 'done'), S(3, 'done', { pr: { number: 52, url: 'https://x/pull/52', state: 'OPEN' } })]),
    'Changes to Run 3 · same branch, before Ship', 'Start round 2', 'Branch worca/c-3 · PR #52'],
  ['follow-up', F([S(1, 'done'), S(2, 'done', { pr: merged })], { shipPr: merged }), 'Follow-up to Charts · Run 3 from dev, own PR', 'Start Run 3', null],
];

for (const [kind, facts, title, start, where] of ROWS) {
  test(`${kind}: "${title}" with primary "${start}"; Start posts {verb:'start'}`, async () => {
    const d = new JSDOM('<!doctype html><body></body>').window.document; const posted = [];
    const card = changesCard({ text: 'make it blue', facts });
    const el = renderChangesCard(d, { state: 'proposed', card }, { onStart: async () => posted.push('start'), onNotNow: async () => posted.push('not-now') });
    assert.equal(el.dataset.landing, kind);
    assert.equal(el.querySelector('.ask-mcard-title').textContent, title);
    assert.equal(el.querySelector('.btn-primary').textContent, start);
    assert.equal(el.querySelector('.ask-changescard-where')?.textContent ?? null, where);
    el.querySelector('.btn-primary').click(); await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(posted, ['start']);
  });
}

test('applied round names the PR to update; a 409 shows the error and unlocks', async () => {
  const d = new JSDOM('<!doctype html><body></body>').window.document;
  const card = changesCard({ text: 'make it blue', facts: { run: RUN } });
  const done = renderChangesCard(d, { state: 'applied', card: { ...card, result: { round: 2, pr: 41 } } }, { onStart: async () => {}, onNotNow: async () => {} });
  assert.equal(done.querySelector('.ask-changescard-done').textContent, 'Round 2 started · push it to update PR #41');
  const el = renderChangesCard(d, { state: 'proposed', card }, { onStart: async () => { throw { body: { error: 'branch in use' } }; }, onNotNow: async () => {} });
  el.querySelector('.btn-primary').click(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(el.querySelector('.ask-card-err').textContent, 'branch in use');
  assert.equal(el.querySelector('.btn-primary').disabled, false);
});

test('a long Changes or Route title ellipsizes instead of overflowing the card', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readStyleCss();
  const rule = css.split('\n').find((l) => l.includes('.ask-shipcard .ask-mcard-title') && l.includes('text-overflow:ellipsis'));
  assert.ok(rule, 'the shared title fix-up rule exists');
  for (const sel of ['.ask-changescard .ask-mcard-title', '.ask-routecard .ask-mcard-title']) assert.ok(rule.includes(sel), sel);
});

// Shaper requirements s3 (3.C, D12): a shipped feature with agreed requirements updates them before it plans.
const AGREED = [{ id: 'R-po-1', text: 'Export the report' }, { id: 'R-sec-2', text: 'Sign it' }, { id: 'R-ux-1', text: 'Dark' }, { id: 'R-ops-1', text: 'Alert' }];
const SHIPPED = (agreed, over = {}) => F([S(1, 'done'), S(2, 'done', { pr: { number: 52, url: 'https://x/pull/52', state: 'OPEN' } })],
  { shipPr: { number: 52, url: 'https://x/pull/52', state: 'OPEN' }, shipped: true, agreed, acceptance: [], perspectives: ['product', 'qa'], ...over });
test('requirements first: the line under the quote, plural and singular; the primary label is still the landing\'s', () => {
  const d = new JSDOM('<!doctype html><body></body>').window.document;
  for (const [agreed, line] of [[AGREED, 'Requirements first: the 4 agreed requirements are updated before the plan.'],
    [AGREED.slice(0, 1), 'Requirements first: the 1 agreed requirement is updated before the plan.']]) {
    const card = changesCard({ text: 'make it blue', facts: SHIPPED(agreed) });
    assert.equal(card.requirementsFirst.count, agreed.length);
    const el = renderChangesCard(d, { state: 'proposed', card }, { onStart: async () => {}, onNotNow: async () => {} });
    assert.equal(el.querySelector('.ask-changescard-first').textContent, line);
    assert.equal(el.querySelector('.btn-primary').textContent, 'Start round 2');
  }
});

test('requirements first does not apply: not shipped, or no agreed requirements draw today\'s card', () => {
  const d = new JSDOM('<!doctype html><body></body>').window.document;
  const render = (card) => renderChangesCard(d, { state: 'proposed', card }, { onStart: async () => {}, onNotNow: async () => {} }).outerHTML;
  const today = render(changesCard({ text: 'make it blue', facts: SHIPPED([]) }));
  for (const facts of [SHIPPED(AGREED, { shipped: false }), SHIPPED([])]) {
    const card = changesCard({ text: 'make it blue', facts });
    assert.equal('requirementsFirst' in card, false);
    if (facts.feature.shipped) assert.equal(render(card), today);
  }
});

// Small runs C4 (D13): the requirement-change card (type 'req-change').
const RC = { type: 'req-change', featureId: 'f1', featureTitle: 'Reset emails', requirement: 'R-po-3', from: 'send once',
  to: 'reset emails retry once', reason: 'one send is not enough', landsAs: 'running' };
test('C4 req-change card: proposed, applied and declined; Change it is the one primary; the new text once', async () => {
  const { renderReqChangeCard } = await import('../ui/public/shape/changes-card.mjs');
  const d = new JSDOM('<!doctype html><body></body>').window.document;
  const posted = [];
  const el = renderReqChangeCard(d, { state: 'proposed', card: RC }, { onStart: async () => posted.push('start'), onNotNow: async () => posted.push('not-now') });
  assert.equal(el.querySelector('.ask-mcard-kind').textContent, 'Change');
  assert.equal(el.querySelector('.ask-mcard-title').textContent, 'R-po-3');
  assert.equal(el.querySelector('.ask-changescard-quote').textContent, 'one send is not enough');
  assert.equal((el.textContent.match(/reset emails retry once/g) || []).length, 1, 'the new text once');
  assert.equal((el.textContent.match(/R-po-3/g) || []).length, 1, 'the id once');
  assert.deepEqual([...el.querySelectorAll('.btn-primary')].map((b) => b.textContent), ['Change it']);
  assert.equal(el.querySelector('.ask-card-not-now').textContent, 'Not now');
  const marked = [...el.querySelectorAll('.plan-check-row')].filter((r) => r.querySelector('[aria-label="this change"]'));
  assert.deepEqual(marked.map((r) => r.querySelector('.plan-check-id').textContent), ['Running']);
  el.querySelector('.btn-primary').click(); await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(posted, ['start']);
  const applied = renderReqChangeCard(d, { state: 'applied', card: { ...RC, result: { changes: [] } } }, { onStart: async () => {}, onNotNow: async () => {} });
  assert.equal(applied.querySelector('.ask-changescard-done').textContent, 'Changed: R-po-3');
  assert.doesNotMatch(applied.textContent, /retry once/);
  assert.equal(applied.querySelectorAll('button').length, 0);
  assert.equal(renderReqChangeCard(d, { state: 'declined', card: RC }, {}).textContent, 'Not now: R-po-3');
});

test('C4 req-change card: a refused apply stays proposed, its message in .ask-card-err, the primary enabled', async () => {
  const { renderReqChangeCard } = await import('../ui/public/shape/changes-card.mjs');
  const d = new JSDOM('<!doctype html><body></body>').window.document;
  const el = renderReqChangeCard(d, { state: 'proposed', card: RC }, { onStart: async () => { throw { body: { error: 'R-po-3 changed since: read it again' } }; }, onNotNow: async () => {} });
  el.querySelector('.btn-primary').click(); await new Promise((r) => setTimeout(r, 0));
  assert.equal(el.dataset.reqChangeCard, 'proposed');
  assert.equal(el.querySelector('.ask-card-err').textContent, 'R-po-3 changed since: read it again');
  assert.equal(el.querySelector('.btn-primary').disabled, false);
});

// Slice 12 (D18): a marked feature's "Requirements first" line reads in criteria, resolved at draw time from the landing.
const MERGED_FU = (agreed, over = {}) => F([S(1, 'done'), S(2, 'done', { pr: merged })],
  { shipPr: merged, shipped: true, agreed, acceptance: [], perspectives: ['product', 'qa'], ...over });
const MARKED_VIEW = { id: 'f1', ship: { smallRuns: { confirmed: [], owned: [] } } };
const UNMARKED_VIEW = { id: 'f1', ship: { smallRuns: null } };
const OLD_FIRST = 'Requirements first: the 4 agreed requirements are updated before the plan.';
const NEW_FIRST = 'Criteria first: the 4 agreed criteria are updated before the plan.';
const NEW_FIRST_ONE = 'Criteria first: the 1 agreed criterion is updated before the plan.';
const reply = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
/** A fetch answering D18's two GETs; records every url. */
const shapeFetch = ({ feature = MARKED_VIEW, slice = { featureId: 'f1' }, fail = false } = {}) => {
  const urls = [];
  const fetch = (url) => {
    urls.push(String(url));
    if (fail) return Promise.reject(new Error('offline'));
    if (/^\/api\/shape\/pipelines\/[^/]+\/slice$/.test(url)) return reply(200, slice);
    if (/^\/api\/shape\/features\/[^/]+$/.test(url)) return reply(feature ? 200 : 404, feature || { error: 'unknown feature' });
    return reply(404, { error: 'no route' });
  };
  return { fetch, urls };
};
const flagFn = (on) => (key) => on && key === 'shaperSmallRuns';
const drain = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };

test('D18 changesCriteriaOn: flag off answers false with no fetch; on, a follow-up reads its feature, a round its slice then its feature; marked = ship.smallRuns', async () => {
  const { changesCriteriaOn } = await import('../ui/public/shape/changes-card.mjs');
  assert.equal(typeof changesCriteriaOn, 'function');
  const follow = changesCard({ text: 'make it blue', facts: MERGED_FU(AGREED) });
  const round = changesCard({ text: 'make it blue', facts: SHIPPED(AGREED) });
  assert.deepEqual([follow.landing.kind, follow.landing.target.featureId], ['follow-up', 'f1'], 'fixture');
  assert.deepEqual([round.landing.kind, round.landing.target.roundOf], ['round', 'p2'], 'fixture');
  const off = shapeFetch();
  assert.equal(await changesCriteriaOn(round, { fetch: off.fetch, flagOn: flagFn(false) }), false);
  assert.equal(await changesCriteriaOn(follow, { fetch: off.fetch, flagOn: flagFn(false) }), false);
  assert.deepEqual(off.urls, [], 'flag off: nothing fetched');
  const fu = shapeFetch();
  assert.equal(await changesCriteriaOn(follow, { fetch: fu.fetch, flagOn: flagFn(true) }), true);
  assert.deepEqual(fu.urls, ['/api/shape/features/f1']);
  const rd = shapeFetch();
  assert.equal(await changesCriteriaOn(round, { fetch: rd.fetch, flagOn: flagFn(true) }), true);
  assert.deepEqual(rd.urls, ['/api/shape/pipelines/p2/slice', '/api/shape/features/f1']);
  for (const [name, o] of [['unmarked', { feature: UNMARKED_VIEW }], ['a 404 feature', { feature: null }],
    ['a slice with no feature', { slice: {} }], ['a failed fetch', { fail: true }]]) {
    assert.equal(await changesCriteriaOn(round, { fetch: shapeFetch(o).fetch, flagOn: flagFn(true) }), false, name);
  }
});

test('D18 the chat card: flag off draws today\'s line at once with no fetch; marked follow-up and round read "Criteria first" in the same place; unmarked or a failed fetch keep today\'s', async () => {
  const { buildChangesChatCard } = await import('../ui/public/shape/changes-card.mjs');
  const paint = async (facts, { flag, ...o } = {}) => {
    const d = new JSDOM('<!doctype html><body></body>').window.document;
    if (flag) d.documentElement.dataset.flags = 'shaperSmallRuns';
    const sf = shapeFetch(o);
    const card = changesCard({ text: 'make it blue', facts });
    const { el } = buildChangesChatCard({ kind: 'card', id: 'card_ch1', state: 'proposed', card }, { doc: d, fetch: sf.fetch, postCard: async () => ({}) });
    d.body.appendChild(el);
    const sync = el.querySelector('.ask-changescard-first')?.textContent ?? null;
    const syncHtml = el.outerHTML;
    await drain();
    const firsts = [...el.querySelectorAll('.ask-changescard-first')];
    const f = firsts[0] || null;
    return { card, sync, syncHtml, urls: sf.urls, texts: firsts.map((n) => n.textContent),
      after: f?.previousElementSibling?.className || null, before: f?.nextElementSibling?.className || null };
  };
  const today = (card) => renderChangesCard(new JSDOM('<!doctype html><body></body>').window.document, { state: 'proposed', card },
    { onStart: async () => {}, onNotNow: async () => {} }).outerHTML;
  for (const facts of [MERGED_FU(AGREED), SHIPPED(AGREED)]) {
    const off = await paint(facts, { flag: false });
    assert.equal(off.sync, OLD_FIRST, 'flag off: today\'s line, drawn at once');
    assert.equal(off.syncHtml, today(off.card), 'flag off: today\'s card byte for byte');
    assert.deepEqual(off.urls, [], 'flag off: nothing fetched');
  }
  const fu = await paint(MERGED_FU(AGREED), { flag: true });
  assert.deepEqual(fu.texts, [NEW_FIRST]);
  assert.equal(fu.after, 'ask-changescard-quote', 'under the quote');
  const rd = await paint(SHIPPED(AGREED), { flag: true });
  assert.deepEqual(rd.texts, [NEW_FIRST]);
  assert.deepEqual([rd.after, rd.before], ['ask-changescard-quote', 'ask-changescard-where'], 'before the Branch line');
  assert.deepEqual((await paint(SHIPPED(AGREED.slice(0, 1)), { flag: true })).texts, [NEW_FIRST_ONE]);
  assert.deepEqual((await paint(MERGED_FU(AGREED.slice(0, 1)), { flag: true })).texts, [NEW_FIRST_ONE]);
  for (const [name, o] of [['unmarked', { feature: UNMARKED_VIEW }], ['failed fetch', { fail: true }]]) {
    const r = await paint(SHIPPED(AGREED), { flag: true, ...o });
    assert.deepEqual(r.texts, [OLD_FIRST], name);
    assert.deepEqual([r.after, r.before], ['ask-changescard-quote', 'ask-changescard-where'], name);
  }
  // Flag on, the line waits for the marker and is inserted once, in its final words: it never reads one way, then the other.
  for (const o of [{}, { feature: UNMARKED_VIEW }]) assert.equal((await paint(SHIPPED(AGREED), { flag: true, ...o })).sync, null, 'flag on: no line before it resolves');
});
