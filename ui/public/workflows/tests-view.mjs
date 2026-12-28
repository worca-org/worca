import { el, btn, iconBtn, BUSY_HINT, runStatusBadge, refusedRun, mockNote, startInto } from './test-ui.mjs';
import { withButton } from '../feedback.mjs';
import { fmtUsd } from '../../../src/shared/workflow-tests/checks.mjs';
import { agoText, countsText } from '../../../src/shared/workflow-tests/compare.mjs';
import { NO_PROJECT_YET_TAIL, WITH_CHANGES_HINT, MOVED_BADGE, behindText, PICK_FIRST_TEXT, CANT_TRY_TEXT, LIST_FOOT_HINT, firstUseNoneText, RUN_IT_ONCE, WRITE_YOURSELF,
  refusedRunsCount }
  from '../../../src/shared/workflow-tests/project-text.mjs';
import { listTrustSentence, CHECKING_TEXT } from '../../../src/shared/workflow-tests/criteria-text.mjs';

export const HOW_HIDDEN_KEY = 'worca.workflowTests.howHidden';
const HOW = Object.freeze({
  collect: 'Real requests this workflow gets. Add one from a past run, or write one.',
  collectFirst: 'Real requests this workflow gets. Start below with past runs.',
  needs: 'In your own words, for example "names a goal with a number".',
  test: 'Worca tries every example 3 times and shows what got better or worse.',
});
const defaultDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};
const howHidden = (storage) => { try { return !!storage && storage.getItem(HOW_HIDDEN_KEY) === '1'; } catch { return false; } };
const holdFocus = (root, doc) => { if (!root.contains(doc.activeElement)) root.focus({ preventScroll: true }); };
const hideHow = (storage) => { try { if (storage) storage.setItem(HOW_HIDDEN_KEY, '1'); } catch {} };

function howCard(doc, { first, onHide }) {
  const c = el(doc, 'section', 'card wft-how');
  let head = null;
  if (first) c.setAttribute('aria-label', 'How testing works');
  else {
    head = el(doc, 'div', 'wft-how-head');
    const h = el(doc, 'h2', '', 'How testing works');
    h.id = 'wft-how-h';
    c.setAttribute('aria-labelledby', h.id);
    head.append(h);
    if (onHide) head.append(btn(doc, 'Hide', onHide));
  }
  const steps = el(doc, 'div', 'wft-steps');
  [['Collect examples', first ? HOW.collectFirst : HOW.collect], ['Say what a good result needs', HOW.needs], ['Test a new version', HOW.test]]
    .forEach(([bold, text], i) => {
      const st = el(doc, 'div', 'wft-step');
      const words = el(doc, 'div');
      words.append(el(doc, 'b', '', bold), el(doc, 'span', '', text));
      st.append(el(doc, 'span', 'wft-step-dot', String(i + 1)), words);
      steps.append(st);
    });
  if (head) c.append(head);
  c.append(steps);
  return c;
}

export const TESTS_ROUTE_RE = /^tests(?:\/(\d+)|\/run\/(\d+)|\/(\d+)\/checker\/(\d+)|\/(trust))?$/;
export function testsAddress({ workflowId, shown, view, runId, exampleId, roundId = null }) {
  if (!shown || !workflowId) return '#workflows';
  const base = `#workflows/${workflowId}/tests`;
  if (['progress', 'compare', 'detail'].includes(view) && Number.isInteger(runId)) return `${base}/run/${runId}`;
  if (view === 'checker' && Number.isInteger(exampleId) && Number.isInteger(roundId)) return `${base}/${exampleId}/checker/${roundId}`;
  if (view === 'checker' && Number.isInteger(exampleId)) return `${base}/${exampleId}`;
  if (view === 'trust') return `${base}/trust`;
  return view === 'editor' && Number.isInteger(exampleId) ? `${base}/${exampleId}` : base;
}

const hintTail = (e, dateText) => [e.hasRequest && e.fromAt ? `from a run on ${dateText(e.fromAt)}` : null, e.hasRequest && e.note ? e.note : null]
  .filter(Boolean).map((x) => ` · ${x}`).join('');

const hasText = (e) => (!e.hasRequest ? 'No request yet' : e.files && e.files.length ? `Request + ${e.files.join(', ')}` : 'Request only');
export function exampleHint(e, { dateText = defaultDate } = {}) {
  return `${hasText(e)}${hintTail(e, dateText)}`;
}

export function exampleHintEl(doc, e, { dateText = defaultDate } = {}) {
  const h = el(doc, 'span', 'hint');
  if (e.reason === 'pick-project') { h.textContent = `${hasText(e)}${NO_PROJECT_YET_TAIL}`; return h; }
  if (!e.project) { h.textContent = exampleHint(e, { dateText }); return h; }
  const lead = !e.hasRequest ? 'No request yet' : e.files && e.files.length ? `Request + ${e.files.join(', ')}` : 'Request';
  h.append(doc.createTextNode(`${lead} · ${e.project.name} · from `));
  startInto(doc, h, { ref: e.project.startRef, at: e.project.startAt, subject: e.project.subject }, dateText);
  if (e.project.changes) h.append(doc.createTextNode(WITH_CHANGES_HINT));
  const tail = hintTail(e, dateText);
  if (tail) h.append(doc.createTextNode(tail));
  return h;
}

const PAST_GOOD_ASK = 'You marked a past run good: are the checks right?';

export function cellView(doc, cell) {
  const span = el(doc, 'span', 'wft-res');
  if (!cell) { span.classList.add('is-none'); span.textContent = 'Not tried'; return span; }
  const dot = (tone) => { const d = el(doc, 'span', `wft-dot ${tone}`); d.setAttribute('aria-hidden', 'true'); return d; };
  if (cell.past) {
    if (cell.past !== 'good') span.classList.add('is-bad');
    span.append(dot(cell.past === 'good' ? 'ok' : 'no'), doc.createTextNode(cell.past === 'good' ? 'Good · a past run' : 'Not good · a past run'));
    return span;
  }
  const tone = cell.passed === cell.total ? 'ok' : cell.passed === 0 ? 'no' : 'mix';
  if (tone === 'no') span.classList.add('is-bad');
  if (cell.stale) span.classList.add('is-stale');
  span.append(dot(tone), doc.createTextNode(`${cell.passed} of ${cell.total} passed${cell.stale ? ' · before a change' : ''}`));
  return span;
}

function latestCard(doc, l, actions, now) {
  const c = btn(doc, null, () => actions.openLatest(l.runId), 'card wft-latest');
  const main = el(doc, 'span', 'wft-latest-main');
  const meta = el(doc, 'span', 'hint', `${agoText(l.finishedAt, now)} · ${countsText(l.examples, l.tries)} · cost `);
  meta.append(el(doc, 'span', 'code', fmtUsd(l.costUsd)));
  main.append(el(doc, 'span', 'wft-latest-title', l.title), meta);
  const badges = el(doc, 'span', 'wft-badges');
  badges.append(el(doc, 'span', l.counts.better ? 'badge green' : 'badge', `${l.counts.better} better`),
    el(doc, 'span', l.counts.worse ? 'badge red' : 'badge', `${l.counts.worse} worse`),
    el(doc, 'span', 'badge', `${l.counts.same} same`));
  if (l.status === 'stopped') badges.append(el(doc, 'span', 'badge', 'Stopped early'));
  c.append(main, badges, el(doc, 'span', 'wft-link', 'See the comparison'));
  return c;
}

function table(doc, o0, actions, dateText) {
  const o = Number.isInteger(o0.draftSameAs) && o0.columns.length > 1 ? { ...o0, columns: o0.columns.filter((c) => c.use !== 'draft') } : o0;
  const sec = el(doc, 'section', 'card wft-table');
  sec.setAttribute('aria-label', 'Test examples');
  const scroll = el(doc, 'div', 'wft-scroll');
  const grid = el(doc, 'div', `wft-grid${o.columns.length === 1 ? ' is-one' : ''}`);
  const head = el(doc, 'div', 'wft-row wft-row-head');
  head.append(el(doc, 'span', '', 'Example'), el(doc, 'span', '', 'What is checked'), ...o.columns.map((c) => el(doc, 'span', '', c.label)), el(doc, 'span', ''));
  grid.append(head);
  for (const e of o.examples) {
    const row = el(doc, 'div', 'wft-row');
    const name = el(doc, 'span', 'wft-ex');
    name.append(btn(doc, e.name, () => actions.openExample(e.id), 'wft-ex-open'), exampleHintEl(doc, e, { dateText }));
    if (e.project && e.project.behind > 0 && e.project.startRef) {
      const moved = el(doc, 'span', 'wft-moved-line');
      moved.append(el(doc, 'span', 'badge amber', MOVED_BADGE), el(doc, 'span', '', behindText(e.project.behind, e.project.startRef)));
      name.append(moved);
    }
    const blocked = e.ready === false && e.reason !== 'pick-project';
    if (blocked && e.readyText) name.append(el(doc, 'span', 'hint wft-left-line', e.readyText));
    const kinds = el(doc, 'span', 'wft-kinds');
    kinds.append(el(doc, 'span', 'wft-kind', `Basics ${e.basics}`));
    if (e.checks) kinds.append(el(doc, 'span', 'wft-kind', `Automatic ${e.checks}`));
    if (e.criteria) kinds.append(el(doc, 'span', 'wft-kind', `Your criteria ${e.criteria}`));
    const more = iconBtn(doc, 'more', `More for ${e.name}`, null, 'btn btn-sm btn-quiet btn-icon wft-more');
    more.setAttribute('aria-haspopup', 'menu');
    more.addEventListener('click', () => actions.exampleMenu(more, e));
    const results = o.columns.map((c) => {
      const v = e.ready === false ? el(doc, 'span', 'wft-res is-none', blocked ? CANT_TRY_TEXT : PICK_FIRST_TEXT) : cellView(doc, e.cells[String(c.use)] || null);
      v.dataset.label = c.label;
      const cell = e.cells[String(c.use)];
      if (!(cell && cell.pastGood && cell.total && cell.passed < cell.total)) return v;
      const wrap = el(doc, 'span', 'wft-cell');
      wrap.append(v, el(doc, 'span', 'wft-ask', PAST_GOOD_ASK));
      return wrap;
    });
    row.append(name, kinds, ...results, more);
    grid.append(row);
  }
  scroll.append(grid);
  sec.append(scroll);
  return sec;
}

function list(doc, page, o, actions, { root, storage, dateText, now, mock }) {
  const head = el(doc, 'div', 'wft-head');
  const acts = el(doc, 'div', 'wft-acts');
  const testBtn = btn(doc, 'Test a version', () => actions.testVersion(), 'btn btn-primary');
  testBtn.dataset.focusKey = 'wft-test-version';
  const fromRun = btn(doc, 'Add from a past run', () => actions.addFromRun(), 'btn');
  fromRun.dataset.focusKey = 'wft-add-from-run';
  acts.append(fromRun, btn(doc, 'New example', () => actions.newExample(), 'btn'), testBtn);
  head.append(el(doc, 'p', 'subtitle', 'Test examples show what this workflow must do well. Before you share a change, try it on the examples and see what got better or worse.'), acts);
  if (o.running || o.checking) {
    testBtn.disabled = true;
    testBtn.setAttribute('aria-describedby', 'wft-busy');
    const busy = el(doc, 'p', 'hint wft-busy', o.running ? BUSY_HINT : CHECKING_TEXT);
    busy.id = 'wft-busy';
    head.append(busy);
  }
  page.append(head);
  if (mock) page.append(mockNote(doc));
  if (!howHidden(storage)) {
    const how = howCard(doc, { first: false, onHide: () => { hideHow(storage); how.remove(); holdFocus(root, doc); } });
    page.append(how);
  }
  if (o.running) {
    const r = btn(doc, null, () => actions.openRun(o.running.runId), 'card wft-latest wft-running');
    const main = el(doc, 'span', 'wft-latest-main');
    main.append(el(doc, 'span', 'wft-latest-title', `${o.running.title} · ${o.running.done} of ${o.running.total} ${o.running.total === 1 ? 'try' : 'tries'} done`),
      el(doc, 'span', 'hint', 'Worca tells you when the results are ready.'));
    const dot = el(doc, 'span', 'wft-run-dot');
    dot.setAttribute('aria-hidden', 'true');
    r.append(dot, main, el(doc, 'span', 'wft-link', 'See progress'));
    page.append(r);
  }
  if (o.latest) page.append(latestCard(doc, o.latest, actions, now));
  page.append(table(doc, o, actions, dateText));
  if (o.trust && o.trust.total > 0) {
    const cards = el(doc, 'div', 'wft-cards');
    const card = btn(doc, null, () => actions.openTrust(), 'card wft-trust-card');
    const title = "Can you trust Worca's checking?";
    card.append(el(doc, 'span', 'wft-trust-title', title), el(doc, 'span', 'hint', listTrustSentence(o.trust)));
    card.setAttribute('aria-label', `${title} ${listTrustSentence(o.trust)}`);
    cards.append(card);
    page.append(cards);
  }
  const foot = el(doc, 'p', 'hint wft-foot');
  foot.append(el(doc, 'b', '', 'Why 3 tries?'), doc.createTextNode(' AI can give a different answer each time, so one good try can be luck. A try passes when everything checked is met.'));
  page.append(foot);
  if (o.examples.some((e) => e.project)) page.append(el(doc, 'p', 'hint wft-foot-start', LIST_FOOT_HINT));
}

function firstUse(doc, page, o, actions, { dateText }) {
  const head = el(doc, 'div', 'wft-first-head');
  head.append(el(doc, 'h2', 'wft-title', 'Test this workflow before you change it'),
    el(doc, 'p', 'subtitle', 'Test examples are real requests with a note on what a good result needs. Once you have a few, every change can be tried on them, so you see what got better or worse before your team does.'));
  page.append(head, howCard(doc, { first: true, onHide: null }));
  const pick = el(doc, 'section', 'card wft-pick');
  const h = el(doc, 'h2', '', 'Start with past runs');
  h.id = 'wft-pick-h';
  pick.setAttribute('aria-labelledby', h.id);
  const runs = o.pastRuns || [];
  const refused = runs.filter((r) => r.refusal).length;
  pick.append(h, el(doc, 'p', 'hint', runs.length
    ? `Worca found ${runs.length} recent ${runs.length === 1 ? 'run' : 'runs'} of ${o.name}${refused ? refusedRunsCount(refused) : ''}. Pick different kinds of requests, and include ones where the result was not good: they show what must improve.`
    : firstUseNoneText(o.name, { needsProject: !!o.needsProject })));
  const boxes = [];
  let ticked = 0;
  for (const r of runs) {
    const row = el(doc, 'label', 'wft-pick-row');
    const box = el(doc, 'input', 'wft-pick-box');
    box.type = 'checkbox';
    box.value = r.pipelineId;
    box.checked = !r.refusal && !r.sameAs && !r.alreadyExample && ticked < 3;
    if (box.checked) ticked += 1;
    const text = el(doc, 'span', 'wft-pick-text');
    const detail = [r.project, dateText(r.at), r.files ? (r.files === 1 ? '1 file' : `${r.files} files`) : null,
      r.sameAs ? `the same request as "${r.sameAs}"` : null, r.alreadyExample ? `already an example: ${r.alreadyExample}` : null].filter(Boolean).join(' · ');
    text.append(el(doc, 'b', '', r.title), el(doc, 'span', 'hint', ` · ${detail}`));
    if (r.refusal) refusedRun(doc, { row, input: box, text, reason: r.refusalText, id: `wft-pick-why-${boxes.length}` });
    row.append(box, text, runStatusBadge(doc, r));
    pick.append(row);
    boxes.push(box);
  }
  page.append(pick);
  if (!runs.length) {
    const once = el(doc, 'div', 'wft-first-once');
    once.append(btn(doc, RUN_IT_ONCE, () => actions.runOnce(), 'btn btn-primary wft-run-once'), btn(doc, WRITE_YOURSELF, () => actions.newExample(), 'wft-linkbtn'));
    pick.append(once);
    return;
  }
  const foot = el(doc, 'div', 'wft-first-foot');
  const hint = el(doc, 'span', 'hint');
  hint.append(doc.createTextNode('3 to 10 examples are a good start. You add what a good result needs in the next step. '),
    btn(doc, 'Or write an example yourself', () => actions.newExample(), 'wft-linkbtn'));
  const picked = () => boxes.filter((b) => b.checked && !b.disabled).map((b) => b.value);
  const add = btn(doc, '', async () => {
    await withButton(add, () => actions.addPastRuns(picked()), { busy: 'Adding…', done: 'Added', idleDisabled: () => !picked().length });
    paint();
  }, 'btn btn-primary');
  const paint = () => {
    if (add.dataset.fbState) return;
    const n = picked().length;
    add.textContent = n === 0 ? 'Pick past runs to add' : n === 1 ? 'Add 1 example' : `Add ${n} examples`;
    add.disabled = n === 0;
  };
  for (const b of boxes) b.addEventListener('change', paint);
  paint();
  foot.append(hint, add);
  page.append(foot);
}

export function renderTestsPage(root, o, actions, { doc, storage = null, loading = false, error = null, unsaved = false, mock = false, dateText = defaultDate, now = Date.now() } = {}) {
  const hadFocus = root.contains(doc.activeElement) && doc.activeElement !== root;
  root.replaceChildren();
  const page = el(doc, 'div', 'wft-page');
  if (!o && loading) {
    page.append(el(doc, 'p', 'hint', 'Reading the tests…'));
  } else if (!o) {
    const box = el(doc, 'div', 'card wft-empty');
    box.append(el(doc, 'h2', '', 'Tests are not available'), el(doc, 'p', 'hint', error || 'Worca did not answer.'));
    if (unsaved && actions.saveWorkflow) box.append(btn(doc, 'Save the workflow', () => actions.saveWorkflow(), 'btn btn-primary'));
    page.append(box);
  } else if (!o.examples.length) {
    firstUse(doc, page, o, actions, { dateText });
  } else {
    list(doc, page, o, actions, { root, storage, dateText, now, mock });
  }
  root.append(page);
  if (hadFocus) holdFocus(root, doc);
}
