// test/ui-shape-effort-line.test.mjs — the Effort line (R-ux-1): "Lean", a 4px track in three stretches, "Thorough".
// The fill is Worca's pick, the upper arrow the person's choice, the lower arrow the plain task word, the reasoning in
// the tooltip. One module (ui/public/shape/effort-line.mjs): a pure model, a read-only painter (role=img) and the
// Start card's picker (role=radiogroup, one tab stop).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { cssRules } from './helpers/css-rules.mjs';

// Loaded per test, so a missing module fails each test by name instead of the whole file at once.
const load = () => import('../ui/public/shape/effort-line.mjs');

const newDoc = () => new JSDOM('<!doctype html><body></body>').window.document;
const REASON = 'Worca picks Thorough: it touches payments';
const EST = { lean: { costUsd: 38 }, balanced: { costUsd: 52 }, thorough: { costUsd: 71 } };
const RUNS = { lean: 6, balanced: 6, thorough: 8 };
const NONE = ' No estimate: not enough history yet.';
/** Worca picked Thorough and the person chose Thorough, with history. */
const base = (over = {}) => ({ chosen: 'thorough', pick: 'thorough', reason: REASON, estimates: EST, runs: RUNS, ...over });
/** The acceptance example: Thorough picked, Balanced chosen, 8 requirements (3 runs under Balanced), no history. */
const EXAMPLE = { chosen: 'balanced', pick: 'thorough', reason: REASON, estimates: null, runs: { lean: 3, balanced: 3, thorough: 4 } };
const EXAMPLE_TIP = `Complex task: it touches payments. Worca suggested Thorough. You chose Balanced.${NONE}`;

const q = (el, sel) => el.querySelector(sel);
const all = (el, sel) => [...el.querySelectorAll(sel)];
const text = (el, sel) => q(el, sel)?.textContent ?? null;
const filled = (el) => all(el, '.effort-stretch').map((s) => s.classList.contains('is-filled'));
const radios = (el) => all(el, '[role="radio"]');
const checked = (el) => radios(el).map((r) => r.getAttribute('aria-checked'));
const tabs = (el) => radios(el).map((r) => r.getAttribute('tabindex'));
const click = (n) => n.dispatchEvent(new n.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
const key = (n, k) => {
  const e = new n.ownerDocument.defaultView.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  n.dispatchEvent(e);
  return e;
};
/** A picker in a document, hosted as the Start card hosts it: onPick records the position and repaints through update. */
async function picker(input = base()) {
  const { effortLineModel, renderEffortPicker } = await load();
  const d = newDoc();
  const label = d.body.appendChild(d.createElement('dt'));
  label.id = 'care-k-test';
  label.textContent = 'Effort';
  const picks = [];
  const p = renderEffortPicker(d, effortLineModel(input), {
    labelledBy: label.id,
    onPick: (value) => { picks.push(value); p.update(effortLineModel({ ...input, chosen: value })); },
  });
  d.body.appendChild(p.el);
  return { d, p, el: p.el, picks, effortLineModel };
}

// ---- the pure model ----

test('model: the task words are frozen: Simple, Medium, Complex', async () => {
  const { EFFORT_TASK_WORDS } = await load();
  assert.deepEqual({ ...EFFORT_TASK_WORDS }, { lean: 'Simple task', balanced: 'Medium task', thorough: 'Complex task' });
  assert.equal(Object.isFrozen(EFFORT_TASK_WORDS), true);
});

test('model: the acceptance example reads "Balanced · 3 runs", "Complex task", fill 3 and a tooltip ending "No estimate: not enough history yet."', async () => {
  const { effortLineModel } = await load();
  const m = effortLineModel(EXAMPLE);
  assert.equal(m.chosen, 'balanced');
  assert.equal(m.pick, 'thorough');
  assert.equal(m.fill, 3);
  assert.equal(m.upper, 'Balanced · 3 runs');
  assert.equal(m.lower, 'Complex task');
  assert.equal(m.noEstimate, true);
  assert.equal(m.tooltip, EXAMPLE_TIP);
  assert.equal(Object.isFrozen(m), true, 'the model is frozen');
});

test('model: the fill is Worca\'s pick (1, 2 or 3 stretches), whatever is chosen', async () => {
  const { effortLineModel } = await load();
  for (const [pick, fill] of [['lean', 1], ['balanced', 2], ['thorough', 3]]) {
    for (const chosen of ['lean', 'balanced', 'thorough']) {
      const m = effortLineModel(base({ pick, chosen, reason: '' }));
      assert.equal(m.fill, fill, `${pick} picked, ${chosen} chosen`);
    }
  }
});

test('model tooltip: pick and choice the same reads "Worca suggested {Pick} (≈ $x). You chose it."', async () => {
  const { effortLineModel } = await load();
  assert.equal(effortLineModel(base()).tooltip, 'Complex task: it touches payments. Worca suggested Thorough (≈ $71). You chose it.');
});

test('model tooltip: a different choice names it with its own estimate', async () => {
  const { effortLineModel } = await load();
  assert.equal(effortLineModel(base({ chosen: 'balanced' })).tooltip,
    'Complex task: it touches payments. Worca suggested Thorough (≈ $71). You chose Balanced (≈ $52).');
});

test('model tooltip: an empty reason drops the ": {reason}" part', async () => {
  const { effortLineModel } = await load();
  assert.equal(effortLineModel(base({ reason: '' })).tooltip, 'Complex task. Worca suggested Thorough (≈ $71). You chose it.');
});

test('model tooltip: no pick reads "Worca made no suggestion. You chose {Chosen} (≈ $y)."', async () => {
  const { effortLineModel } = await load();
  assert.equal(effortLineModel(base({ pick: null, chosen: 'balanced' })).tooltip, 'Worca made no suggestion. You chose Balanced (≈ $52).');
  assert.equal(effortLineModel({ chosen: 'balanced', pick: null }).tooltip, `Worca made no suggestion. You chose Balanced.${NONE}`);
});

test('model tooltip: a $ part shows only where that level has an estimate; a chosen level without one ends with "No estimate"', async () => {
  const { effortLineModel } = await load();
  const m = effortLineModel(base({ chosen: 'balanced', estimates: { ...EST, balanced: null } }));
  assert.equal(m.noEstimate, true);
  assert.equal(m.tooltip, `Complex task: it touches payments. Worca suggested Thorough (≈ $71). You chose Balanced.${NONE}`);
  const priced = effortLineModel(base({ chosen: 'balanced', estimates: { ...EST, thorough: null } }));
  assert.equal(priced.noEstimate, false);
  assert.equal(priced.tooltip, 'Complex task: it touches payments. Worca suggested Thorough. You chose Balanced (≈ $52).');
});

test('model: D9, the reason drops a leading "Worca picks {Level}: " and a trailing period; any other reason is kept whole', async () => {
  const { effortLineModel } = await load();
  const tip = (reason) => effortLineModel(base({ reason })).tooltip;
  const tail = 'Worca suggested Thorough (≈ $71). You chose it.';
  assert.equal(tip('Worca picks Thorough: it touches payments.'), `Complex task: it touches payments. ${tail}`);
  assert.equal(tip('It is risky.'), `Complex task: It is risky. ${tail}`);
  assert.equal(tip('Money moves here: check it twice'), `Complex task: Money moves here: check it twice. ${tail}`);
});

test('model: per-level tails read "≈ $52 · 6 runs", "6 runs", "≈ $52" or nothing, and the upper label carries the chosen one', async () => {
  const { effortLineModel } = await load();
  const both = effortLineModel(base({ chosen: 'balanced' }));
  assert.deepEqual({ ...both.tails }, { lean: '≈ $38 · 6 runs', balanced: '≈ $52 · 6 runs', thorough: '≈ $71 · 8 runs' });
  assert.equal(both.upper, 'Balanced · ≈ $52 · 6 runs');
  const noPrice = effortLineModel(base({ chosen: 'balanced', estimates: null }));
  assert.deepEqual({ ...noPrice.tails }, { lean: '6 runs', balanced: '6 runs', thorough: '8 runs' });
  const noRuns = effortLineModel(base({ chosen: 'balanced', runs: null }));
  assert.equal(noRuns.tails.balanced, '≈ $52');
  assert.equal(noRuns.upper, 'Balanced · ≈ $52');
  const bare = effortLineModel(base({ chosen: 'balanced', runs: null, estimates: null }));
  assert.deepEqual({ ...bare.tails }, { lean: '', balanced: '', thorough: '' });
  assert.equal(bare.upper, 'Balanced');
});

test('model: runs as one integer is the same for every level; a map may hold null; "1 run" is singular', async () => {
  const { effortLineModel } = await load();
  assert.deepEqual({ ...effortLineModel(base({ estimates: null, runs: 5 })).tails }, { lean: '5 runs', balanced: '5 runs', thorough: '5 runs' });
  assert.equal(effortLineModel(base({ estimates: null, runs: 1 })).upper, 'Thorough · 1 run');
  assert.deepEqual({ ...effortLineModel(base({ estimates: null, runs: { lean: 1, balanced: null, thorough: 2 } })).tails },
    { lean: '1 run', balanced: '', thorough: '2 runs' });
});

test('model: an unknown size (every run count null) leaves the runs part out', async () => {
  const { effortLineModel } = await load();
  const m = effortLineModel(base({ chosen: 'balanced', runs: { lean: null, balanced: null, thorough: null } }));
  assert.equal(m.upper, 'Balanced · ≈ $52');
});

test('model: no pick gives fill 0 and no lower word', async () => {
  const { effortLineModel } = await load();
  const m = effortLineModel(base({ pick: null, chosen: 'balanced' }));
  assert.equal(m.pick, null);
  assert.equal(m.fill, 0);
  assert.equal(m.lower, null);
});

test('model: invalid input falls back and never throws', async () => {
  const { effortLineModel } = await load();
  const bad = effortLineModel({ chosen: 'max', pick: 'huge', reason: null, estimates: 'none', runs: 'many' });
  assert.deepEqual([bad.chosen, bad.pick, bad.fill, bad.lower, bad.upper], ['balanced', null, 0, null, 'Balanced']);
  const fallback = effortLineModel({ chosen: undefined, pick: 'lean' });
  assert.equal(fallback.chosen, 'lean', 'an invalid choice falls back to the pick');
  for (const input of [{}, { chosen: null, pick: 7, reason: 42, estimates: [], runs: 1.5 }, { chosen: 'lean', runs: 0 }]) {
    assert.doesNotThrow(() => effortLineModel(input), JSON.stringify(input));
  }
  assert.equal(effortLineModel({ chosen: 'lean', runs: 0 }).upper, 'Lean', 'a run count below 1 is no count');
});

test('usd: 2 decimals below 10, else rounded', async () => {
  const { usd } = await load();
  assert.deepEqual([usd(3), usd(9.5), usd(10), usd(52.4), usd(70.6)], ['3.00', '9.50', '10', '52', '71']);
});

// ---- the DOM, read-only and per state ----

/** The read-only line for a fixture. */
async function readOnly(input) {
  const { effortLineModel, renderEffortLine } = await load();
  const m = effortLineModel(input);
  return { m, el: renderEffortLine(newDoc(), m) };
}
/** What one state shows: fill, upper label, lower word and the arrows' places. */
function shows(el) {
  return { fill: filled(el), upper: text(el, '.effort-upper .effort-label'), upperAt: q(el, '.effort-upper')?.dataset.at ?? null,
    lower: text(el, '.effort-lower .effort-word'), lowerAt: q(el, '.effort-lower')?.dataset.at ?? null };
}

test('DOM: "Lean", the body (upper arrow and label, three stretches, lower arrow and word), "Thorough"; the arrows carry no text', async () => {
  const { el } = await readOnly(base({ chosen: 'balanced' }));
  assert.ok(el.matches('div.effort-line'));
  assert.deepEqual([...el.children].map((c) => c.className.split(' ')[0]), ['effort-end', 'effort-body', 'effort-end']);
  assert.deepEqual(all(el, '.effort-end').map((e) => e.textContent), ['Lean', 'Thorough']);
  assert.deepEqual([...q(el, '.effort-body').children].map((c) => c.className.split(' ')[0]), ['effort-upper', 'effort-track', 'effort-lower']);
  assert.ok(q(el, '.effort-upper .effort-arrow.is-down'));
  assert.ok(q(el, '.effort-lower .effort-arrow.is-up'));
  assert.equal(q(el, '.effort-track').querySelectorAll('.effort-stretch').length, 3);
  assert.deepEqual(all(el, '.effort-arrow').map((a) => a.textContent), ['', ''], 'drawn with CSS, never a text glyph');
});

test('state: worca-pick', async () => {
  const { m, el } = await readOnly(base());
  assert.deepEqual(shows(el), { fill: [true, true, true], upper: 'Thorough · ≈ $71 · 8 runs', upperAt: 'thorough', lower: 'Complex task', lowerAt: 'thorough' });
  assert.equal(el.title, 'Complex task: it touches payments. Worca suggested Thorough (≈ $71). You chose it.');
  assert.equal(el.title, m.tooltip);
});

test('state: balanced', async () => {
  const { el } = await readOnly(base({ chosen: 'balanced' }));
  assert.deepEqual(shows(el), { fill: [true, true, true], upper: 'Balanced · ≈ $52 · 6 runs', upperAt: 'balanced', lower: 'Complex task', lowerAt: 'thorough' });
  assert.equal(el.title, 'Complex task: it touches payments. Worca suggested Thorough (≈ $71). You chose Balanced (≈ $52).');
});

test('state: lean', async () => {
  const { el } = await readOnly(base({ chosen: 'lean' }));
  assert.deepEqual(shows(el), { fill: [true, true, true], upper: 'Lean · ≈ $38 · 6 runs', upperAt: 'lean', lower: 'Complex task', lowerAt: 'thorough' });
  assert.equal(el.title, 'Complex task: it touches payments. Worca suggested Thorough (≈ $71). You chose Lean (≈ $38).');
});

test('state: no-estimate', async () => {
  const { el } = await readOnly(EXAMPLE);
  assert.deepEqual(shows(el), { fill: [true, true, true], upper: 'Balanced · 3 runs', upperAt: 'balanced', lower: 'Complex task', lowerAt: 'thorough' });
  assert.equal(el.title, EXAMPLE_TIP);
});

test('state: no-pick', async () => {
  const { el } = await readOnly(base({ pick: null, chosen: 'balanced' }));
  assert.deepEqual(shows(el), { fill: [false, false, false], upper: 'Balanced · ≈ $52 · 6 runs', upperAt: 'balanced', lower: null, lowerAt: null });
  assert.equal(el.querySelector('.effort-lower'), null, 'no lower arrow');
  assert.equal(el.querySelector('.effort-word'), null, 'no task word');
  assert.doesNotMatch(el.textContent, /\btask\b/);
  assert.equal(el.title, 'Worca made no suggestion. You chose Balanced (≈ $52).');
});

test('state: read-only', async () => {
  const { m, el } = await readOnly(EXAMPLE);
  assert.equal(el.getAttribute('role'), 'img');
  assert.equal(el.getAttribute('aria-label'), el.getAttribute('title'), 'read-only: role=img, name equals tooltip');
  assert.equal(el.getAttribute('aria-label'), m.tooltip);
  assert.deepEqual([...el.children].map((c) => c.getAttribute('aria-hidden')), ['true', 'true', 'true'], 'the parts are hidden from a screen reader');
  assert.equal(el.classList.contains('is-picker'), false);
  assert.equal(el.querySelector('[role="radio"], [role="radiogroup"], [tabindex], button'), null, 'nothing to operate');
  assert.deepEqual(shows(el).fill, [true, true, true]);
});

// ---- the picker ----

test('picker: a radiogroup named by the row label, three radios named Lean, Balanced and Thorough', async () => {
  const { el } = await picker(base());
  assert.ok(el.matches('div.effort-line.is-picker'));
  assert.equal(el.getAttribute('role'), null, 'the picker is not an img');
  const group = q(el, '.effort-track');
  assert.equal(group.getAttribute('role'), 'radiogroup');
  assert.equal(group.getAttribute('aria-labelledby'), 'care-k-test');
  const rs = radios(group);
  assert.equal(rs.length, 3);
  assert.ok(rs.every((r) => r.matches('span.effort-stretch') && r.querySelector('.effort-stop-dot')), 'three stretches, each with its stop dot, no bare button');
  assert.deepEqual(rs.map((r) => r.getAttribute('aria-label')), ['Lean', 'Balanced', 'Thorough']);
  assert.deepEqual(rs.map((r) => r.dataset.position), ['lean', 'balanced', 'thorough']);
  assert.equal(el.querySelector('[aria-hidden="true"] [role="radio"]'), null, 'no radio sits under aria-hidden');
  assert.equal(q(el, '.effort-body').getAttribute('aria-hidden'), null);
});

test('picker: the tooltip is the line\'s title and the radiogroup\'s description; each radio describes its own level', async () => {
  const { el, effortLineModel } = await picker(base({ chosen: 'balanced' }));
  const tip = effortLineModel(base({ chosen: 'balanced' })).tooltip;
  assert.equal(el.title, tip);
  assert.equal(q(el, '[role="radiogroup"]').getAttribute('aria-description'), tip);
  assert.deepEqual(radios(el).map((r) => r.getAttribute('aria-description')), ['≈ $38 · 6 runs', '≈ $52 · 6 runs', '≈ $71 · 8 runs']);
});

test('picker: a level with an empty tail has no aria-description', async () => {
  const { el } = await picker(base({ estimates: null, runs: { lean: 2, balanced: null, thorough: 3 } }));
  assert.deepEqual(radios(el).map((r) => r.getAttribute('aria-description')), ['2 runs', null, '3 runs']);
});

test('picker: one tab stop roves with aria-checked', async () => {
  const { el } = await picker(base({ chosen: 'balanced' }));
  assert.deepEqual(checked(el), ['false', 'true', 'false']);
  assert.deepEqual(tabs(el), ['-1', '0', '-1']);
  click(radios(el)[0]);
  assert.deepEqual(checked(el), ['true', 'false', 'false']);
  assert.deepEqual(tabs(el), ['0', '-1', '-1']);
});

test('picker: ArrowLeft and ArrowUp pick the level before, ArrowRight and ArrowDown the level after; focus follows', async () => {
  for (const [k, from, to] of [['ArrowLeft', 2, 1], ['ArrowUp', 1, 0], ['ArrowRight', 0, 1], ['ArrowDown', 1, 2]]) {
    const names = ['lean', 'balanced', 'thorough'];
    const { d, el, picks } = await picker(base({ chosen: names[from] }));
    radios(el)[from].focus();
    const e = key(radios(el)[from], k);
    assert.equal(e.defaultPrevented, true, `${k}: handled`);
    assert.deepEqual(picks, [names[to]], k);
    assert.deepEqual(checked(el), names.map((_, i) => String(i === to)), k);
    assert.deepEqual(tabs(el), names.map((_, i) => (i === to ? '0' : '-1')), k);
    assert.equal(d.activeElement, radios(el)[to], `${k}: focus on the picked radio`);
    assert.equal(text(el, '.effort-label').startsWith(['Lean', 'Balanced', 'Thorough'][to]), true, `${k}: the upper label follows`);
    assert.equal(q(el, '.effort-upper').dataset.at, names[to], `${k}: the upper arrow follows`);
  }
});

test('picker: at an end the key is ignored, with no wrap; another key is left alone', async () => {
  for (const [k, at] of [['ArrowLeft', 0], ['ArrowUp', 0], ['ArrowRight', 2], ['ArrowDown', 2]]) {
    const names = ['lean', 'balanced', 'thorough'];
    const { d, el, picks } = await picker(base({ chosen: names[at] }));
    radios(el)[at].focus();
    key(radios(el)[at], k);
    assert.deepEqual(picks, [], `${k} at the end`);
    assert.equal(radios(el)[at].getAttribute('aria-checked'), 'true');
    assert.equal(d.activeElement, radios(el)[at]);
  }
  const { el, picks } = await picker(base({ chosen: 'balanced' }));
  assert.equal(key(radios(el)[1], 'Tab').defaultPrevented, false, 'Tab leaves the group as usual');
  assert.deepEqual(picks, []);
});

test('picker: a click picks the stretch and focuses it; onPick fires once per change and never on a no-op', async () => {
  const { d, el, picks } = await picker(base());
  click(radios(el)[2]);
  assert.deepEqual(picks, [], 'the checked radio again: nothing changed');
  click(radios(el)[0]);
  assert.deepEqual(picks, ['lean']);
  assert.equal(d.activeElement, radios(el)[0]);
  click(radios(el)[0]);
  assert.deepEqual(picks, ['lean']);
  click(radios(el)[1].querySelector('.effort-stop-dot'));
  assert.deepEqual(picks, ['lean', 'balanced'], 'a click on the stop dot picks its stretch');
  assert.equal(d.activeElement, radios(el)[1]);
});

test('picker: the fill stays after every pick', async () => {
  const { el } = await picker(base({ pick: 'balanced', chosen: 'balanced' }));
  for (const i of [0, 2, 1, 2]) {
    click(radios(el)[i]);
    assert.deepEqual(filled(el), [true, true, false], `after a pick of stretch ${i + 1}`);
    assert.equal(text(el, '.effort-word'), 'Medium task');
    assert.equal(q(el, '.effort-lower').dataset.at, 'balanced', 'the lower arrow does not move');
  }
});

test('picker: with no pick the track is unfilled and has no lower arrow or word, and a pick adds none', async () => {
  const { el } = await picker(base({ pick: null, chosen: 'balanced' }));
  assert.deepEqual(filled(el), [false, false, false]);
  assert.equal(el.querySelector('.effort-lower'), null);
  click(radios(el)[0]);
  assert.deepEqual(filled(el), [false, false, false]);
  assert.equal(el.querySelector('.effort-lower'), null);
  assert.equal(el.title, 'Worca made no suggestion. You chose Lean (≈ $38).');
});

test('picker: update repaints labels, tooltip and descriptions and keeps the same nodes, so focus stays', async () => {
  const { d, el, p, effortLineModel } = await picker(base({ chosen: 'balanced' }));
  const before = radios(el);
  const group = q(el, '[role="radiogroup"]');
  before[1].focus();
  const next = effortLineModel(base({ chosen: 'lean', estimates: null, runs: 2 }));
  p.update(next);
  assert.deepEqual(radios(el).map((r, i) => r === before[i]), [true, true, true], 'no node is rebuilt');
  assert.equal(q(el, '[role="radiogroup"]'), group);
  assert.equal(d.activeElement, before[1]);
  assert.equal(text(el, '.effort-label'), 'Lean · 2 runs');
  assert.equal(q(el, '.effort-upper').dataset.at, 'lean');
  assert.equal(el.title, next.tooltip);
  assert.equal(group.getAttribute('aria-description'), next.tooltip);
  assert.deepEqual(radios(el).map((r) => r.getAttribute('aria-description')), ['2 runs', '2 runs', '2 runs']);
  assert.deepEqual(checked(el), ['true', 'false', 'false']);
  assert.deepEqual(tabs(el), ['0', '-1', '-1']);
});

test('picker: setBusy(true) marks the group and every radio aria-disabled and ignores keys and clicks; false clears it', async () => {
  const { el, p, picks } = await picker(base({ chosen: 'balanced' }));
  const group = q(el, '[role="radiogroup"]');
  p.setBusy(true);
  assert.equal(group.getAttribute('aria-disabled'), 'true');
  assert.deepEqual(radios(el).map((r) => r.getAttribute('aria-disabled')), ['true', 'true', 'true']);
  radios(el)[1].focus();
  key(radios(el)[1], 'ArrowLeft');
  key(radios(el)[1], 'ArrowRight');
  click(radios(el)[2]);
  assert.deepEqual(picks, []);
  assert.deepEqual(checked(el), ['false', 'true', 'false']);
  p.setBusy(false);
  assert.notEqual(group.getAttribute('aria-disabled'), 'true');
  assert.deepEqual(radios(el).map((r) => r.getAttribute('aria-disabled') === 'true'), [false, false, false]);
  key(radios(el)[1], 'ArrowLeft');
  assert.deepEqual(picks, ['lean']);
});

// ---- one module, the narrow layout, the guide ----

test('one Effort line module: the Start card imports it and builds no second line of its own', async () => {
  await load();
  const src = readFileSync(new URL('../ui/public/shape/proposal.mjs', import.meta.url), 'utf8');
  assert.match(src, /from '\.\/effort-line\.mjs'/);
  assert.doesNotMatch(src, /['"`]effort-(?:track|stretch|arrow|upper|lower)/, 'no Effort line class is put down there');
});

const shapeCss = () => cssRules(readFileSync(new URL('../ui/public/shape/shape-it.css', import.meta.url), 'utf8'));
const values = (rules, prop) => rules.flatMap((r) => [...r.body.matchAll(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'g'))].map((m) => m[1].trim()));
const of = (rules, cls) => rules.filter((r) => new RegExp(`\\.${cls}(?![-\\w])`).test(r.sel));

test('state: narrow', () => {
  const rules = shapeCss();
  for (const row of ['effort-upper', 'effort-lower']) {
    assert.ok(values(of(rules, row), 'grid-template-columns')
      .some((v) => /^(?:repeat\(\s*3\s*,\s*minmax\(0,\s*1fr\)\s*\)|(?:minmax\(0,\s*1fr\)\s*){3})$/.test(v)), `.${row}: three minmax(0,1fr) label columns`);
  }
  const end = of(rules, 'effort-end');
  assert.ok(values(end, 'flex-shrink').includes('0') || values(end, 'flex').some((v) => v === 'none' || /^0 0\b/.test(v)),
    '"Lean" and "Thorough" never shrink');
  assert.ok(values(of(rules, 'effort-body'), 'height').some((v) => /^(?:\d+(?:\.\d+)?(?:px|r?em)|calc\(.+\))$/.test(v)),
    '.effort-body has a fixed height, so a pick never shifts the card');
  // The 8px stop dot is the one part with a fixed width (D13); nothing else may hold the line wider than the card.
  const fixed = rules.filter((r) => /\.effort-/.test(r.sel) && !/\.effort-(?:stop-dot|arrow)/.test(r.sel))
    .filter((r) => values([r], 'width').some((v) => /^(?!0px$)\d+(?:\.\d+)?px$/.test(v))).map((r) => r.sel);
  assert.deepEqual(fixed, [], 'no fixed px width');
});

test('doc: "Effort and its record" names the Effort line, its tooltip and the upper label\'s runs at the chosen level', () => {
  const guide = readFileSync(new URL('../docs/shape-it-first.md', import.meta.url), 'utf8');
  const at = guide.indexOf('\n### Effort and its record\n');
  assert.ok(at >= 0);
  const part = guide.slice(at + 1).split(/\n##+ /)[0].replace(/\s+/g, ' ');
  assert.match(part, /Effort line/);
  assert.match(part, /tooltip/i);
  assert.match(part, /upper (?:label|arrow)/i);
});
