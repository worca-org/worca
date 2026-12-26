import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { renderTestProgress } from '../ui/public/workflows/test-progress.mjs';
import { PAUSE_REFUSED_TEXT, PAUSE_REFUSED_OTHER } from '../src/core/workflow-tests/runner.mjs';
import { styleRules } from './helpers/css-rules.mjs';
import { lastToast } from './helpers/feedback.mjs';
import { useSharedApp } from './helpers/shared-app-boot.mjs';

const click = (el) => el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true }));
const progress = (over = {}, run = {}) => ({
  run: { id: 9, kind: 'compare', a: 4, b: 'draft', tries: 3, status: 'running', stopReason: null, stopDetail: null, exampleIds: [1, 2, 3], ...run },
  title: 'Your v5 draft compared with v4',
  rows: [
    { exampleId: 1, name: 'Offline mode for the field app', label: null, dots: ['passed', 'passed', 'passed'], summary: 'Done · 3 of 3 passed' },
    { exampleId: 2, name: 'Bulk invoice export', label: null, dots: ['passed', 'failed', 'running'], summary: 'Trying 3 of 3' },
    { exampleId: 3, name: 'Customer data export (GDPR)', label: null, dots: ['waiting', 'waiting', 'waiting'], summary: 'Waiting' },
  ],
  done: 7, total: 18, costUsd: 3.8, estimateUsd: 10, capUsd: 15, minutesLeft: 15, quick: { status: 'passed' }, ...over,
});
function boot(p, { window = new JSDOM('<!doctype html><body><section id="root" tabindex="-1"></section></body>').window } = {}) {
  const calls = [];
  const root = window.document.getElementById('root');
  const actions = { back: () => calls.push(['back']), stop: () => calls.push(['stop']), continue: (c) => calls.push(['continue', c]), open: () => calls.push(['open']) };
  renderTestProgress(root, p, actions, { doc: window.document });
  return { root, calls, window, again: (q) => renderTestProgress(root, q, actions, { doc: window.document }) };
}
const facts = (root) => [...root.querySelectorAll('.wft-fact')].map((f) => [...f.children].map((c) => c.textContent));
const stoppedLine = (stopReason, stopDetail = null) => boot(progress({}, { status: 'stopped', stopReason, stopDetail })).root.querySelector('.wft-stopped').textContent;

test('board 20 while it runs: title, pill, Stop testing, the bar, the facts, the rows', () => {
  const { root, calls } = boot(progress());
  assert.equal(root.querySelector('.wft-title').textContent, 'Your v5 draft compared with v4');
  assert.equal(root.querySelector('.wft-pill').textContent, 'Running · 7 of 18 tries done');
  assert.equal(root.querySelector('.wft-pill').className, 'pill-run peach wft-pill');
  const stop = root.querySelector('.wft-acts .btn-danger');
  assert.equal(stop.textContent, 'Stop testing');
  const bar = root.querySelector('.wft-bar');
  assert.deepEqual([bar.getAttribute('role'), bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax'), bar.firstElementChild.style.width], ['progressbar', '7', '18', '39%']);
  assert.deepEqual(facts(root), [['Time left', 'about 15 min'], ['Cost so far', '$3.80', 'of about $10 · stops at $15.00'], ['Free quick check', 'Passed', 'every step is connected']]);
  assert.equal(root.querySelector('.wft-prog > .hint').textContent, 'You can close this page or keep working. Worca tells you when the results are ready. Results so far are not final: wait for all 3 tries of an example.');
  assert.deepEqual([...root.querySelectorAll('.wft-prow.is-head > span')].map((s) => s.textContent), ['Example', 'Tries', 'So far']);
  const rows = [...root.querySelectorAll('.wft-prow:not(.is-head)')];
  assert.deepEqual(rows.map((r) => [...r.querySelectorAll('.wft-try-dot')].map((t) => t.className)), [
    ['wft-try-dot ok', 'wft-try-dot ok', 'wft-try-dot ok'], ['wft-try-dot ok', 'wft-try-dot no', 'wft-try-dot run'], ['wft-try-dot', 'wft-try-dot', 'wft-try-dot']]);
  assert.deepEqual(rows.map((r) => r.querySelector('.wft-tries').getAttribute('aria-label')), ['3 passed', '1 passed, 1 not passed, 1 trying', 'Waiting']);
  assert.deepEqual(rows.map((r) => r.lastElementChild.textContent), ['Done · 3 of 3 passed', 'Trying 3 of 3', 'Waiting']);
  assert.equal(root.querySelector('.wft-page > .hint').textContent, 'Stop testing keeps the tries that are done. You can finish the rest later without paying for them twice.');
  click(stop);
  click(root.querySelector('.wft-crumb'));
  assert.deepEqual(calls, [['stop'], ['back']]);
});

test('stopped by the cap: why, a higher cap and Finish the rest (C7); by a person: its own cap beside it (board 27)', () => {
  const capped = boot(progress({ costUsd: 15.4, minutesLeft: null, takenMs: 35 * 60000 + 12000 }, { status: 'stopped', stopReason: 'cap' }));
  assert.equal(capped.root.querySelector('.wft-pill').textContent, 'Stopped · 7 of 18 tries done');
  assert.equal(capped.root.querySelector('.wft-pill').className, 'pill-run wft-pill is-stopped is-parked', 'D39: the status pill, not a badge');
  assert.ok(capped.root.querySelector('.wft-pill .pdot'));
  assert.equal(capped.root.querySelector('.wft-stopped').textContent, 'Stopped: the cost went over $15.00.');
  assert.equal(capped.root.querySelector('#wft-pg-cap').value, '$25');
  assert.equal(capped.root.querySelector('label[for="wft-pg-cap"]').textContent, 'Stop if the cost goes over');
  assert.deepEqual(facts(capped.root)[0], ['Time taken', '35 min 12 s'], 'board 27; U-T8 (F29): fmtDuration');
  click([...capped.root.querySelectorAll('.wft-acts button')].find((b) => b.textContent === 'Finish the rest'));
  assert.deepEqual(capped.calls, [['continue', 25]]);
  const person = boot(progress({}, { status: 'stopped', stopReason: 'person' }));
  assert.equal(person.root.querySelector('#wft-pg-cap').value, '$15', 'M2: the cap the test started with');
  assert.equal(person.root.querySelector('label[for="wft-pg-cap"]').textContent, 'Stop if the cost goes over');
  assert.equal(person.root.querySelector('.wft-stopped').textContent, 'You stopped the test.');
  const finish = (b) => click([...b.root.querySelectorAll('.wft-acts button')].find((x) => x.textContent === 'Finish the rest'));
  finish(person);
  assert.deepEqual(person.calls, [['continue', 15]]);
  const odd = boot(progress({ capUsd: 15.5 }, { status: 'stopped', stopReason: 'person' }));
  assert.equal(odd.root.querySelector('#wft-pg-cap').value, '$15.50');
  for (const [typed, sent] of [['15,50', 15.5], ['$1.234,50', 1234.5], ['-2', Number.NaN], ['2e3', Number.NaN], ['', Number.NaN]]) {
    const b = boot(progress({}, { status: 'stopped', stopReason: 'person' }));
    b.root.querySelector('#wft-pg-cap').value = typed;
    finish(b);
    assert.deepEqual(b.calls, [['continue', sent]], JSON.stringify(typed));
  }
  const once = boot(progress({ capUsd: null }, { kind: 'once', status: 'stopped', stopReason: 'person' }));
  assert.equal(once.root.querySelector('#wft-pg-cap'), null, 'Try it once now has no cost limit to change');
  finish(once);
  assert.deepEqual(once.calls, [['continue', null]]);
  const quick = boot(progress({ quick: { status: 'failed', detail: 'the quick check ended as error' } }, { status: 'stopped', stopReason: 'quick-check', stopDetail: 'the quick check ended as error' }));
  assert.deepEqual(facts(quick.root)[2], ['Free quick check', 'Not passed', 'the quick check ended as error']);
  assert.equal(quick.root.querySelector('.wft-stopped').textContent, 'The free quick check did not pass: the quick check ended as error.');
});

test('C7: every stop line is one sentence; a stored detail gets its full stop only when it has none (the runner stores none)', () => {
  assert.equal(stoppedLine('refused', PAUSE_REFUSED_TEXT[Object.keys(PAUSE_REFUSED_TEXT)[0]]), `Stopped: ${PAUSE_REFUSED_TEXT[Object.keys(PAUSE_REFUSED_TEXT)[0]]}.`);
  for (const t of [...Object.values(PAUSE_REFUSED_TEXT), PAUSE_REFUSED_OTHER]) {
    assert.doesNotMatch(t, /[.!?]$/, 'the runner stores no full stop');
    assert.equal(stoppedLine('refused', t), `Stopped: ${t}.`);
  }
  assert.equal(stoppedLine('refused', 'the AI account reached its usage limit'), 'Stopped: the AI account reached its usage limit.');
  assert.equal(stoppedLine('refused', "Away mode's safety limit paused it"), "Stopped: Away mode's safety limit paused it.");
  assert.equal(stoppedLine('refused', 'This workflow needs a project.'), 'Stopped: This workflow needs a project.', 'a server refusal keeps its own full stop');
  assert.equal(stoppedLine('refused'), 'Stopped: a try did not start.');
  assert.equal(stoppedLine('error', 'a step hit an error that Worca could retry'), 'Stopped: a step hit an error that Worca could retry.');
  assert.equal(stoppedLine('error', 'Is the disk full?'), 'Stopped: Is the disk full?');
  assert.equal(stoppedLine('error'), 'Stopped: something went wrong.');
  assert.equal(stoppedLine('quick-check', 'a step failed: the agent was not found'), 'The free quick check did not pass: a step failed: the agent was not found.');
  assert.equal(stoppedLine('quick-check'), 'The free quick check did not pass: a step is not connected.');
  assert.equal(stoppedLine('drain', 'Worca is restarting.'), 'Stopped: Worca is shutting down.', 'drain: the fixed sentence, whatever the detail');
  assert.equal(stoppedLine('budget'), 'Stopped: the spending limit is reached.');
  assert.equal(stoppedLine('restart'), 'Stopped when Worca restarted.');
  assert.equal(stoppedLine('person'), 'You stopped the test.');
  assert.equal(stoppedLine('something-new', 'the try could not go on'), 'Stopped: the try could not go on.', 'an unknown reason reads as an error');
});

test('done: See the comparison (or See the result after Try it once now); two rows per example when both versions are tried (G8)', () => {
  const done = boot(progress({ done: 18, minutesLeft: null, quick: null, takenMs: 26 * 60000 - 20000 }, { status: 'done' }));
  assert.deepEqual([done.root.querySelector('.wft-pill').textContent, done.root.querySelector('.wft-pill').className], ['Done · 18 of 18 tries done', 'pill-run green wft-pill is-parked']);
  assert.deepEqual(facts(done.root)[0], ['Time taken', '25 min 40 s'], 'board 28; U-T8 (F29): fmtDuration');
  const short = (takenMs) => facts(boot(progress({ takenMs }, { status: 'done' })).root)[0];
  assert.deepEqual([short(3000), short(20000), short(60000), short(null)], [['Time taken', '3 s'], ['Time taken', '20 s'], ['Time taken', '1 min'], ['Time taken', 'not known']],
    'U-T8 (F29): seconds under a minute, never "1 min" for 3 s; no times at all');
  assert.deepEqual(facts(boot(progress({ takenMs: 9 * 60000 })).root)[0], ['Time left', 'about 15 min'], 'while it runs, the time left');
  assert.deepEqual(facts(done.root)[2], ['Free quick check', 'Off']);
  assert.deepEqual([...done.root.querySelectorAll('.wft-prow.is-head > span')].map((s) => s.textContent), ['Example', 'Tries', 'Result'], 'board 28');
  assert.equal(done.root.querySelector('.wft-page > .hint'), null, 'nothing left to stop or finish');
  assert.ok(done.root.querySelector('.wft-bar').classList.contains('is-done'), 'board 28: a green bar');
  click(done.root.querySelector('.wft-acts .btn-primary'));
  assert.deepEqual([done.root.querySelector('.wft-acts .btn-primary').textContent, done.calls], ['See the comparison', [['open']]], 'U-T8 (F20): never "See what changed", the version diff\'s words');
  const once = boot(progress({ done: 1, total: 1, rows: [{ exampleId: 1, name: 'Bulk', label: null, dots: ['passed'], summary: 'Done · 1 of 1 passed' }] }, { kind: 'once', status: 'done', tries: 1 }));
  assert.equal(once.root.querySelector('.wft-acts .btn-primary').textContent, 'See the result');
  assert.equal(once.root.querySelector('.wft-pill').textContent, 'Done · 1 of 1 try done');
  const two = boot(progress({ rows: [
    { exampleId: 1, name: 'Bulk', label: 'v4', dots: ['passed'], summary: 'Done · 1 of 1 passed' },
    { exampleId: 1, name: 'Bulk', label: 'v5 draft', dots: ['running'], summary: 'Trying 1 of 1' }] }, { tries: 1 }));
  assert.deepEqual([...two.root.querySelectorAll('.wft-prow:not(.is-head)')].map((r) => r.firstElementChild.textContent), ['Bulk · v4', 'Bulk · v5 draft']);
  assert.equal(two.root.querySelector('.wft-prog > .hint').textContent, 'You can close this page or keep working. Worca tells you when the results are ready.');
});

test('board 27: a stopped test\'s grey bar, and tries never made read as not tried', () => {
  const st = boot(progress({ rows: [
    { exampleId: 1, name: 'Pricing', label: null, dots: ['passed', 'stopped', 'waiting'], summary: 'Not finished · 1 of 3 tried' },
    { exampleId: 2, name: 'GDPR', label: null, dots: ['waiting', 'waiting', 'waiting'], summary: 'Not finished · 0 of 3 tried' }] }, { status: 'stopped', stopReason: 'person' }));
  assert.ok(st.root.querySelector('.wft-bar').classList.contains('is-stopped'));
  assert.deepEqual([...st.root.querySelectorAll('.wft-tries')].map((t) => t.getAttribute('aria-label')), ['1 passed, 2 not tried', 'Not tried']);
});

test('U-T2: stopped as worca says Worca could not run a try, twice, and offers Finish the rest; tries made again are not counted', () => {
  const reasons = ['it could not prepare its copy of the project', 'the try did not start', 'it could not answer a question for the try', 'it could not run a check'];
  for (const r of reasons) {
    assert.equal(stoppedLine('worca', r), `Stopped: Worca could not run a try, twice: ${r}. Nothing in your workflow failed, and these tries are not counted. Choose Finish the rest to try again.`);
  }
  const w = boot(progress({ madeAgain: 1, rows: [{ exampleId: 1, name: 'Bulk', label: null, dots: ['passed', 'stopped'], summary: 'Not finished · 1 of 2 tried' }] },
    { status: 'stopped', stopReason: 'worca', stopDetail: reasons[0] }));
  assert.ok([...w.root.querySelectorAll('.wft-acts button')].some((b) => b.textContent === 'Finish the rest'), 'Finish the rest, as after any other stop');
  assert.deepEqual([...w.root.querySelectorAll('.wft-try-dot')].map((d) => d.className), ['wft-try-dot ok', 'wft-try-dot'], 'a set-aside try is the plain grey dot');
  assert.equal(w.root.querySelector('.wft-page > .hint').textContent,
    'Stop testing keeps the tries that are done. You can finish the rest later without paying for them twice. 1 try was made again after a problem in Worca. It is not counted.');
  const many = boot(progress({ madeAgain: 3 }));
  assert.equal(many.root.querySelector('.wft-page > .hint').textContent,
    'Stop testing keeps the tries that are done. You can finish the rest later without paying for them twice. 3 tries were made again after a problem in Worca. They are not counted.');
  const done = boot(progress({ madeAgain: 2, done: 18, minutesLeft: null }, { status: 'done' }));
  assert.equal(done.root.querySelector('.wft-page > .hint').textContent, '2 tries were made again after a problem in Worca. They are not counted.');
  assert.equal(boot(progress({ madeAgain: 0 }, { status: 'done' })).root.querySelector('.wft-page > .hint'), null, 'none: no line');
});

test('stopped by a change during the test (D27): the C18 sentence, and no Finish the rest', () => {
  const ch = boot(progress({}, { status: 'stopped', stopReason: 'changed', stopDetail: 'Your draft changed since this test started: start a new test.' }));
  assert.equal(ch.root.querySelector('.wft-stopped').textContent, 'Your draft changed since this test started: start a new test.');
  assert.equal([...ch.root.querySelectorAll('.wft-acts button')].some((b) => b.textContent === 'Finish the rest'), false);
  assert.equal(ch.root.querySelector('#wft-pg-cap'), null);
});

test('a repaint keeps the focus on the same control and announces the new state once (frames repaint the page)', () => {
  const b = boot(progress());
  const live = b.root.querySelector('.wft-pg-live');
  assert.deepEqual([live.getAttribute('aria-live'), live.textContent], ['polite', 'Running · 7 of 18 tries done']);
  b.root.querySelector('.wft-acts .btn-danger').focus();
  b.again(progress({ done: 8 }));
  const doc = b.window.document;
  assert.equal(doc.activeElement, b.root.querySelector('.wft-acts .btn-danger'), 'Stop testing keeps the focus');
  assert.equal(b.root.querySelector('.wft-pg-live'), live, 'one live line across repaints');
  assert.equal(live.textContent, 'Running · 8 of 18 tries done');
  b.root.querySelector('.wft-crumb').focus();
  b.again(progress({ done: 18 }, { status: 'stopped', stopReason: 'cap' }));
  assert.equal(doc.activeElement, b.root.querySelector('.wft-crumb'));
  assert.equal(live.textContent, 'Stopped · 18 of 18 tries done. Stopped: the cost went over $15.00.');
  b.root.querySelector('#wft-pg-cap').focus();
  b.root.querySelector('#wft-pg-cap').value = '$40';
  b.again(progress({ done: 18 }, { status: 'stopped', stopReason: 'cap' }));
  assert.deepEqual([doc.activeElement.id, doc.activeElement.value], ['wft-pg-cap', '$40'], 'a typed limit survives a repaint of the same test');
  b.root.querySelector('.wft-acts .btn-primary').focus();
  b.again(progress({ done: 18 }, { status: 'done' }));
  assert.equal(doc.activeElement, b.root, 'the button went away: the page holds the focus, never <body>');
});

test('the cost limit is exact (never rounded like an estimate); Try it once now shows a bare cost, as board 28\'s one-try panel', () => {
  const capped = boot(progress({ costUsd: 12.9, capUsd: 12.5, estimateUsd: 9.4 }, { status: 'stopped', stopReason: 'cap' }));
  assert.equal(capped.root.querySelector('.wft-stopped').textContent, 'Stopped: the cost went over $12.50.');
  assert.deepEqual(facts(capped.root)[1], ['Cost', '$12.90', 'of about $9 · stops at $12.50'], 'the estimate keeps its "about"');
  const once = boot(progress({ done: 1, total: 1, costUsd: 0.55, estimateUsd: 0.52, capUsd: null, quick: null, takenMs: 300000,
    rows: [{ exampleId: 1, name: 'Bulk', label: null, dots: ['passed'], summary: 'Done · 1 of 1 passed' }] }, { kind: 'once', status: 'done', tries: 1 }));
  assert.deepEqual(facts(once.root), [['Time taken', '5 min'], ['Cost', '$0.55'], ['Free quick check', 'Off']]);
  const cheap = boot(progress({ done: 1, total: 1, costUsd: 0.0131, estimateUsd: null, capUsd: null, quick: null, takenMs: 300000,
    rows: [{ exampleId: 1, name: 'Bulk', label: null, dots: ['passed'], summary: 'Done · 1 of 1 passed' }] }, { kind: 'once', status: 'done', tries: 1 }));
  assert.equal(facts(cheap.root)[1][1], '$0.0131', 'U-T5: under $0.10 the progress cost keeps three significant digits');
});

test('Stop testing and Finish the rest stay busy across repaints until their action answers (one post per click)', async () => {
  const { window } = new JSDOM('<!doctype html><body><section id="root" tabindex="-1"></section></body>');
  const doc = window.document;
  const root = doc.getElementById('root');
  const pending = [];
  let stops = 0;
  const actions = { back() {}, open() {}, continue: () => new Promise((r) => pending.push(r)),
    stop: () => { stops += 1; return new Promise((r) => pending.push(r)); } };
  const paint = (p) => renderTestProgress(root, p, actions, { doc });
  paint(progress());
  click(root.querySelector('.wft-acts .btn-danger'));
  paint(progress({ done: 8 }));
  const stop = root.querySelector('.wft-acts .btn-danger');
  assert.equal(stop.disabled, true, 'the repainted Stop testing is still busy');
  click(stop);
  assert.equal(stops, 1, 'a click on the repainted button sends nothing');
  pending.shift()();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(root.querySelector('.wft-acts .btn-danger').disabled, false, 'the answer gives the button back');
  paint(progress({}, { status: 'stopped', stopReason: 'person' }));
  const finish = () => [...root.querySelectorAll('.wft-acts button')].find((b) => b.textContent === 'Finish the rest');
  click(finish());
  paint(progress({}, { status: 'stopped', stopReason: 'person' }));
  assert.equal(finish().disabled, true);
  pending.shift()();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(finish().disabled, false);
  paint(progress({}, { id: 10, status: 'stopped', stopReason: 'person' }));
  assert.equal(finish().disabled, false, 'another test is never busy with this one\'s action');
});

test('U-T8 (F17): stopped by a change, the page offers Start a new test (and still no Finish the rest)', () => {
  const { window } = new JSDOM('<!doctype html><body><section id="root" tabindex="-1"></section></body>');
  const root = window.document.getElementById('root');
  const calls = [];
  const actions = { back() {}, open() {}, stop() {}, continue: () => calls.push('continue'), startNew: () => calls.push('startNew') };
  renderTestProgress(root, progress({}, { status: 'stopped', stopReason: 'changed', stopDetail: 'Your draft changed since this test started: start a new test.' }), actions, { doc: window.document });
  const buttons = [...root.querySelectorAll('.wft-acts button')];
  assert.deepEqual(buttons.map((b) => [b.textContent, b.className]), [['Start a new test', 'btn btn-primary']]);
  click(buttons[0]);
  assert.deepEqual(calls, ['startNew']);
});

test('U-T8 (F24): one try never says "Stop testing keeps the tries…", running or stopped', () => {
  const once = (run) => boot(progress({ done: 0, total: 1, rows: [{ exampleId: 1, name: 'Bulk', label: null, dots: ['running'], summary: 'Trying 1 of 1' }] },
    { kind: 'once', tries: 1, exampleIds: [1], ...run })).root;
  const hint = (root) => [...root.querySelectorAll('.wft-page > p.hint')].map((n) => n.textContent).join(' ');
  assert.doesNotMatch(hint(once({})), /Stop testing keeps/);
  assert.doesNotMatch(hint(once({ status: 'stopped', stopReason: 'person' })), /Stop testing keeps/);
  assert.match(hint(boot(progress()).root), /^Stop testing keeps the tries that are done\./, 'a test of several tries still says it');
});

test('U-T8 (F20): "Cost so far" while the test runs, "Cost" once it is over', () => {
  const label = (p) => facts(boot(p).root).find((f) => f[0].startsWith('Cost'))[0];
  assert.deepEqual([label(progress()), label(progress({ stopping: true })), label(progress({}, { status: 'done' })),
    label(progress({}, { status: 'stopped', stopReason: 'person' }))], ['Cost so far', 'Cost so far', 'Cost', 'Cost']);
});

test('U-T8 (F19): "Stopping…" in the pill and on the button, disabled, from the click until the server says stopped', async () => {
  const { window } = new JSDOM('<!doctype html><body><section id="root" tabindex="-1"></section></body>');
  const doc = window.document;
  const root = doc.getElementById('root');
  const pending = [];
  let stops = 0;
  const actions = { back() {}, open() {}, continue() {}, stop: () => { stops += 1; return new Promise((r) => pending.push(r)); } };
  const paint = (p) => renderTestProgress(root, p, actions, { doc });
  const pill = () => root.querySelector('.wft-pill').textContent;
  const stop = () => root.querySelector('.wft-acts .btn-danger');
  paint(progress());
  click(stop());
  assert.deepEqual([pill(), stop().textContent, stop().disabled], ['Stopping…', 'Stopping…', true], 'optimistic on the click');
  assert.equal(root.querySelector('.wft-pg-live').textContent, 'Stopping…');
  paint(progress({ done: 8 }));
  assert.deepEqual([pill(), stop().textContent, stop().disabled], ['Stopping…', 'Stopping…', true], 'a repaint keeps it');
  paint(progress({ done: 8, stopping: true }));
  assert.deepEqual([pill(), stop().textContent, stop().disabled], ['Stopping…', 'Stopping…', true]);
  pending.shift()();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual([pill(), stop().textContent, stop().disabled], ['Stopping…', 'Stopping…', true], 'the server still says stopping');
  paint(progress({ done: 8 }));
  assert.deepEqual([pill(), stop().textContent, stop().disabled], ['Running · 8 of 18 tries done', 'Stop testing', false], 'not stopping: given back');
  click(stop());
  paint(progress({ done: 8 }, { status: 'stopped', stopReason: 'person' }));
  assert.equal(pill(), 'Stopped · 8 of 18 tries done', 'the server says stopped');
  pending.shift()();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(stops, 2);
  const other = boot(progress({ stopping: true }));
  assert.deepEqual([other.root.querySelector('.wft-pill').textContent, other.root.querySelector('.wft-acts .btn-danger').textContent,
    other.root.querySelector('.wft-acts .btn-danger').disabled], ['Stopping…', 'Stopping…', true]);
  click(other.root.querySelector('.wft-acts .btn-danger'));
  assert.deepEqual(other.calls, [], 'nothing to send twice');
});

test('U-T8 (F19): a stop that answers while the page still runs gives the button and the pill back', async () => {
  const { window } = new JSDOM('<!doctype html><body><section id="root" tabindex="-1"></section></body>');
  const doc = window.document;
  const root = doc.getElementById('root');
  const pending = [];
  const actions = { back() {}, open() {}, continue() {}, stop: () => new Promise((r) => pending.push(r)) };
  renderTestProgress(root, progress(), actions, { doc });
  click(root.querySelector('.wft-acts .btn-danger'));
  renderTestProgress(root, progress({ done: 9 }), actions, { doc });
  pending.shift()();
  await new Promise((r) => setTimeout(r, 0));
  const stop = root.querySelector('.wft-acts .btn-danger');
  assert.deepEqual([root.querySelector('.wft-pill').textContent, stop.textContent, stop.disabled], ['Running · 9 of 18 tries done', 'Stop testing', false],
    'the latest data, not the click\'s');
});

test('a cost limit typed for one stopped test is not carried over to the next one', () => {
  const stopped = (id) => progress({}, { id, status: 'stopped', stopReason: 'person' });
  const b = boot(stopped(9));
  const limit = () => b.root.querySelector('#wft-pg-cap');
  limit().value = '$400';
  b.again(stopped(10));
  assert.equal(limit().value, '$15');
});

test('Stop testing answered after another page took its place leaves that page and the text typed there', async () => {
  let stopped;
  const { window } = new JSDOM('<!doctype html><body><section id="root" tabindex="-1"></section></body>');
  const doc = window.document;
  const root = doc.getElementById('root');
  renderTestProgress(root, progress(), { back() {}, open() {}, continue() {}, stop: () => new Promise((r) => { stopped = r; }) }, { doc });
  click(root.querySelector('.wft-acts .btn-danger'));
  const field = doc.createElement('input');
  root.replaceChildren(field);
  field.value = 'typed by hand';
  stopped();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual([field.isConnected, field.value], [true, 'typed by hand']);
});

test('a page painted while a try works keeps no process running', () => {
  const timers = () => process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length;
  const before = timers();
  const b = boot(progress({ rows: [{ exampleId: 1, name: 'Bulk invoice export', label: null, dots: ['running'], summary: 'Trying 1 of 1',
    now: { tryNo: 1, phase: 'working', checking: null, setupCmd: null, startedMs: Date.now() - 60000 } }] }));
  const during = timers();
  b.again(progress({}, { status: 'done' }));
  assert.equal(during, before);
});

test('the stopped page\'s cost limit sits inline beside Finish the rest, at the board\'s width (M2)', () => {
  const cap = styleRules().find((r) => r.sel === '.wft-acts .wft-cap' && /width:96px/.test(r.body));
  assert.ok(cap && !cap.media, 'beats input[type="text"]{width:100%}');
});

test('U-T14 (F52, board UfMockNote): the progress page has the mock-mode note under the title only in mock mode, also after a tick repaint', () => {
  const NOTE = 'Mock mode: the results are canned answers, not a real verdict.';
  const { window } = new JSDOM('<!doctype html><body><section id="root" tabindex="-1"></section></body>');
  const root = window.document.getElementById('root');
  const actions = { back() {}, stop() {}, continue() {}, open() {} };
  renderTestProgress(root, progress(), actions, { doc: window.document, mock: true });
  assert.equal(root.querySelector('.wft-mock-note').textContent, NOTE);
  assert.equal(root.querySelectorAll('.wft-mock-note').length, 1);
  assert.equal(boot(progress()).root.querySelector('.wft-mock-note'), null);
});

test('final review UI 1: the once-a-minute repaint keeps the mock-mode note', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const NOTE = 'Mock mode: the results are canned answers, not a real verdict.';
  const { window } = new JSDOM('<!doctype html><body><section id="root" tabindex="-1"></section></body>');
  const root = window.document.getElementById('root');
  const working = progress({ rows: [{ exampleId: 1, name: 'Ticket 482', label: null, dots: ['running'], summary: 'Trying 1 of 1',
    now: { tryNo: 1, phase: 'working', checking: null, setupCmd: null, startedMs: Date.now() - 60000 } }] });
  renderTestProgress(root, working, { back() {}, stop() {}, continue() {}, open() {} }, { doc: window.document, mock: true });
  const page = root.querySelector('.wft-progress');
  t.mock.timers.tick(60000);
  assert.notEqual(root.querySelector('.wft-progress'), page, 'the tick repainted the page');
  assert.equal(root.querySelector('.wft-mock-note').textContent, NOTE);
});

test('final review UI 2: a test stopped as changed never says "You can finish the rest later…"', () => {
  const ch = boot(progress({}, { status: 'stopped', stopReason: 'changed', stopDetail: 'Your draft changed since this test started: start a new test.' }));
  assert.equal(ch.root.querySelector('.wft-page > .hint'), null);
  const many = boot(progress({ madeAgain: 2 }, { status: 'stopped', stopReason: 'changed', stopDetail: 'Your draft changed since this test started: start a new test.' }));
  assert.equal(many.root.querySelector('.wft-page > .hint').textContent, '2 tries were made again after a problem in Worca. They are not counted.');
});

test('final review M1: stopped because Worca could not run the command before the change; Finish the rest is offered', () => {
  const none = boot(progress({ done: 0 }, { status: 'stopped', stopReason: 'worca-before', stopDetail: "fatal: Unable to create '/w/.git/index.lock': File exists." }));
  assert.equal(none.root.querySelector('.wft-stopped').textContent,
    "Worca could not run the command before the change: fatal: Unable to create '/w/.git/index.lock': File exists. No tries were made.");
  assert.ok([...none.root.querySelectorAll('.wft-acts button')].some((b) => b.textContent === 'Finish the rest'));
  assert.equal(stoppedLine('worca-before', 'EBUSY: resource busy'), 'Worca could not run the command before the change: EBUSY: resource busy. No more tries were made.');
  assert.equal(boot(progress({ done: 0 }, { status: 'stopped', stopReason: 'worca-before', stopDetail: null })).root.querySelector('.wft-stopped').textContent,
    'Worca could not run the command before the change. No tries were made.');
});

const WF = { id: 'wf_g', name: 'Graph one', version: 2, domain: 'coding', wires: [],
  nodes: [{ id: 'n_task', kind: 'task', x: 60, y: 200, config: {} }, { id: 'n_end', kind: 'end', x: 960, y: 200, config: {} }] };
const TESTS = '/api/workflows/wf_g/tests';
const RUN = `GET ${TESTS}/runs/9`;
const json = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });
let answers = {};

const app = useSharedApp({ before, beforeEach, after }, {
  flags: { workflowTests: true },
  fetchHandler: (url, opts) => {
    const path = url.split('?')[0];
    const answer = answers[`${opts.method || 'GET'} ${path}`];
    if (answer) return answer();
    if (path === '/api/workflows/wf_g') return json(WF);
    if (path === '/api/workflows') return json({ workflows: path === url ? [WF] : [] });
    if (path === '/api/agents') return json({ agents: [] });
    if (path === '/api/scripts') return json({ scripts: [] });
    return path.startsWith(TESTS) ? json({ error: 'not here' }, 404) : null;
  },
});
const sent = (key) => app.calls.filter((c) => `${c.opts.method || 'GET'} ${c.url.split('?')[0]}` === key);
const page = () => app.document.getElementById('wfv-tests');
const button = (text) => [...page().querySelectorAll('.wft-acts button')].find((b) => b.textContent === text);
const said = () => { const { tone, title, detail } = lastToast(app.document) || {}; return [tone, title, detail]; };
async function openPage(shown, over = {}) {
  answers = { [RUN]: () => json(shown), ...over };
  app.go('workflows/wf_g/tests/run/9');
  await app.settle(12);
  assert.equal(page().querySelector('.wft-title').textContent, 'Your v5 draft compared with v4');
}
const STOPPED = progress({}, { status: 'stopped', stopReason: 'person' });

test('in the app: a frame repaints the page while it shows; behind another view it only says the test ended, and the page catches up on the way back', async () => {
  await openPage(progress());
  const reads = () => sent(RUN).length;
  const frame = async (over = {}) => {
    app.recv({ type: 'workflow-tests-changed', workflowId: 'wf_g', testRunId: 9, ...over });
    await app.settle(6);
  };
  const first = reads();
  await frame();
  assert.deepEqual([reads(), lastToast(app.document)], [first + 1, null]);
  await frame({ testRunId: 8 });
  await frame({ workflowId: 'wf_b' });
  assert.equal(reads(), first + 1, 'another test, another workflow: not this page');

  app.go('history');
  await app.settle(6);
  await frame({ finished: true, status: 'done', title: 'Your v5 draft compared with v4' });
  assert.deepEqual(said(), ['ok', 'Test results are ready', 'Your v5 draft compared with v4']);
  await frame({ testRunId: 8, finished: true, status: 'stopped', title: 'Another test' });
  assert.deepEqual(said(), ['info', 'Test stopped', 'Another test']);
  assert.equal(reads(), first + 1, 'nothing is read behind another view');
  app.window.location.hash = 'workflows/agents';
  await app.settle(12);
  assert.equal(reads(), first + 2, 'one read on the way back');

  page().ownerDocument.querySelector('#wfv-pages [data-page="canvas"]').click();
  await app.settle(6);
  await frame();
  app.go('history');
  await app.settle(6);
  app.go('workflows/agents');
  await app.settle(12);
  assert.equal(reads(), first + 2, 'the canvas shows: the Tests page is not read');
});

test('in the app: a cost limit that is not a number is refused before anything is sent', async () => {
  const POST = `POST ${TESTS}/runs/9/continue`;
  await openPage(STOPPED, { [POST]: () => json({ run: {} }) });
  for (const typed of ['abc', '-2', '0', '']) {
    app.document.getElementById('wft-pg-cap').value = typed;
    button('Finish the rest').click();
    await app.settle(6);
    assert.deepEqual(said(), ['err', 'The rest did not start', 'Give the cost limit in dollars, such as $15.'], `"${typed}"`);
    app.document.querySelectorAll('#toasts > .toast').forEach((n) => n.remove());
  }
  assert.equal(sent(POST).length, 0);
  app.document.getElementById('wft-pg-cap').value = '$25';
  button('Finish the rest').click();
  await app.settle(6);
  assert.deepEqual(sent(POST).map((c) => JSON.parse(c.opts.body)), [{ capUsd: 25 }]);
});

test('in the app: Stop testing reads the stopped page before it gives the button back; a refused stop says why', async () => {
  const POST = `POST ${TESTS}/runs/9/stop`;
  const actions = () => [...page().querySelectorAll('.wft-acts button')].map((b) => [b.textContent, b.disabled]);
  await openPage(progress(), { [POST]: () => json({ run: {} }) });
  let release;
  answers[RUN] = () => new Promise((r) => { release = () => r({ ok: true, status: 200, json: async () => STOPPED }); });
  button('Stop testing').click();
  await app.settle(6);
  assert.deepEqual(actions(), [['Stopping…', true]], 'the stop answered, the page is still being read: no "Stop testing" again');
  release();
  await app.settle(6);
  assert.ok(button('Finish the rest'));

  await openPage(progress(), { [POST]: () => json({ error: 'the test ended' }, 409) });
  const reads = sent(RUN).length;
  button('Stop testing').click();
  await app.settle(6);
  assert.deepEqual(said(), ['err', 'Not stopped', 'The test ended.']);
  assert.equal(sent(RUN).length, reads + 1, 'the page is read again all the same');
});

test('in the app: a failed read of the versions is said, never shown as "No saved version yet"', async () => {
  await openPage(progress({}, { status: 'stopped', stopReason: 'changed', stopDetail: 'Your draft changed.' }), {
    [`GET ${TESTS}`]: () => json({ workflowId: 'wf_g', name: 'Graph one', ctx: { liveVersionNo: 1, latestVersionNo: 1 }, columns: [], examples: [], pastRuns: [] }),
    'GET /api/workflows/wf_g/versions': () => json({ error: 'the file is locked' }, 500),
  });
  button('Start a new test').click();
  await app.settle(8);
  assert.deepEqual(said(), ['err', 'Could not open Test a version', 'The file is locked.']);
  assert.equal(app.document.querySelector('#mk-dialog'), null);
});
