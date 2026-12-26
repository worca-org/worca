import { el, btn, seg, field, testDialog, runStatusBadge, refusedRun, startInto, noteField, NOTE_HINT_SUGGEST } from './test-ui.mjs';
import { icon, setRunButton } from '../icons.mjs';
import { fmtUsd, parseUsd } from '../../../src/shared/workflow-tests/checks.mjs';
import { estimateOf, fmtUsdRange, aboutUsd } from '../../../src/shared/workflow-tests/compare.mjs';
import { serverName } from '../../../src/shared/workflow-tests/connector-name.mjs';
import { ENDED_SET } from '../../../src/shared/run-status.mjs';
import { capabilitiesOf } from '../../../src/shared/workflow-capabilities.mjs';
import { andList } from '../../../src/shared/text.mjs';
import { allOnProject, leftOutText, leftOutBlockedText, NONE_READY_TEXT, LOCK_LEAD, LOCK_REST, REAL_BLOCKED_HINT, DISK_KEY, TIME_KEY, TIME_NOT_KNOWN, diskRow, aboutDuration, SETUP_TAKES_LEAD, setupTakesRest,
  pickerNoneText, RUN_IT_ONCE, WRITE_YOURSELF, fromRunIntro, WHERE_TITLE, STARTS_FROM_RUN, pastRunProjectNote, DEV_CAPTION, SETUP_LABEL, SETUP_HINT_PAST,
  PLUGINS_OFF_PERSONAL, PLUGINS_OFF_PROJECT, pluginsEngineNoteLine, engineNoteLine, fileServerOffLine, BEFORE_RUNS_LEAD, BEFORE_RUNS_SEVERAL, beforeRunsRest }
  from '../../../src/shared/workflow-tests/project-text.mjs';

export function canUseAsExample({ flag, noProject, projectRun = false, status, templateId, reserved }) {
  return !!flag && (!!noProject || !!projectRun) && ENDED_SET.has(String(status || '')) && !!templateId && !reserved
    && !capabilitiesOf(templateId).decidesTopology && !/^wfp_/.test(String(templateId));
}

const alreadyText = (r) => (r.alreadyExample ? `already an example: ${r.alreadyExample}` : null);

export function openPickRunDialog({ doc, win, workflowName, runs = [], dateText, onPick, needsProject = false, onRunOnce = null, onWrite = null }) {
  const body = [];
  let dlg = null;
  let footStart = null;
  if (!runs.length) {
    body.push(el(doc, 'p', 'hint', pickerNoneText(workflowName, { needsProject })));
    footStart = btn(doc, WRITE_YOURSELF, () => { dlg.close(); if (onWrite) onWrite(); }, 'wft-linkbtn');
  } else {
    body.push(el(doc, 'p', 'hint', `Pick a run of ${workflowName} to keep as an example.`));
    const list = el(doc, 'div', 'wft-pick-list');
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', 'Past runs');
    for (const r of runs) {
      const row = el(doc, 'label', 'wft-pick-row');
      const radio = el(doc, 'input');
      radio.type = 'radio'; radio.name = 'wft-pick-run'; radio.value = r.pipelineId;
      const text = el(doc, 'span', 'wft-pick-text');
      if (r.project || r.refusal) {
        const top = el(doc, 'span', 'wft-pick-top');
        top.append(el(doc, 'b', '', r.title), runStatusBadge(doc, r));
        text.append(top, el(doc, 'span', 'wft-pick-sub', [r.project, dateText(r.at), alreadyText(r)].filter(Boolean).join(' · ')));
      } else {
        text.append(el(doc, 'b', '', r.title), el(doc, 'span', 'hint', ` · ${dateText(r.at)} · ${alreadyText(r) ? `${alreadyText(r)} · ` : ''}`), runStatusBadge(doc, r));
      }
      row.append(radio, text);
      if (r.refusal) refusedRun(doc, { row, input: radio, text, reason: r.refusalText, id: `wft-pick-run-why-${list.children.length}` });
      list.append(row);
    }
    body.push(list);
  }
  dlg = testDialog({
    doc, win, title: 'Add from a past run', confirmLabel: runs.length ? 'Next' : RUN_IT_ONCE, body, footStart,
    onConfirm: () => {
      if (!runs.length) { if (onRunOnce) onRunOnce(); return { ok: true }; }
      const hit = [...doc.querySelectorAll('input[name="wft-pick-run"]')].find((x) => x.checked && !x.disabled);
      if (!hit) return { ok: false, error: 'Pick a run first.' };
      onPick(hit.value);
      return { ok: true };
    },
  });
  return dlg;
}

function keepRow(doc, id, text, detail = null) {
  const l = el(doc, 'label', 'wft-chk');
  const box = el(doc, 'input', 'wft-keep-box');
  box.type = 'checkbox'; box.id = id; box.checked = true;
  const words = el(doc, 'span', 'wft-keep-text', text);
  if (detail) words.append(el(doc, 'span', 'hint', detail));
  l.append(box, words);
  return { row: l, box };
}

export function defaultExampleName(title, { when = null } = {}) {
  let t = String(title || '').trim();
  const stop = /[.!?](?:\s|$)/.exec(t);
  if (stop) t = t.slice(0, stop.index);
  if (t.length > 60) { const cut = t.slice(0, 61); const sp = cut.lastIndexOf(' '); t = sp > 0 ? cut.slice(0, sp) : t.slice(0, 60); }
  t = t.replace(/[\s,;:–-]+$/, '').trim();
  return /[\p{L}\p{N}]/u.test(t) ? t : `Example from ${when || 'a past run'}`;
}

function suggestionsBox(doc, note, onSuggest) {
  const box = el(doc, 'div', 'wft-sugg wft-sugg-box');
  box.hidden = true;
  box.setAttribute('aria-live', 'polite');
  const picked = [];
  let asked = '';
  let out = false;
  const show = (cls, nodes) => { box.className = `wft-sugg wft-sugg-box${cls}`; box.replaceChildren(...nodes); box.hidden = false; };
  const added = (b, text) => {
    b.disabled = true;
    b.classList.add('is-added');
    b.replaceChildren(icon(doc, 'check', 13), doc.createTextNode(text), el(doc, 'span', 'wft-sugg-added', '· Added'));
  };
  const paint = (list) => {
    const fresh = list.filter((t) => !picked.includes(t));
    if (!fresh.length && !picked.length) {
      show(' is-none', [doc.createTextNode('Worca found no criteria in your note. You can write your own in the example after you add it.')]);
      return;
    }
    const row = el(doc, 'div', 'wft-sugg-row');
    for (const t of picked) { const b = btn(doc, '', null, 'wft-sugg-tag wft-sugg-chip'); added(b, t); row.append(b); }
    for (const t of fresh) {
      const b = btn(doc, null, () => {
        if (b.disabled) return;
        picked.push(t);
        added(b, t);
        const open = [...row.querySelectorAll('button')].filter((x) => x === b || !x.disabled);
        const next = open[open.indexOf(b) + 1] || open.find((x) => x !== b);
        (next || note).focus();
      }, 'wft-sugg-tag wft-sugg-chip');
      b.append(icon(doc, 'plus', 13), doc.createTextNode(t));
      row.append(b);
    }
    show('', [el(doc, 'b', 'wft-sugg-title', 'Worca turned your note into criteria'), el(doc, 'span', 'hint', 'Click one to add it. You can change the words later.'), row]);
  };
  const ask = async () => {
    const text = note.value.trim();
    if (out || text.length < 20 || text === asked) return;
    asked = text;
    out = true;
    const wait = el(doc, 'span', 'wft-sugg-wait');
    wait.append(icon(doc, 'spinner', 16), doc.createTextNode('Worca is reading your note…'));
    show('', [wait]);
    let r;
    try { r = await onSuggest(text); } catch (e) { r = { error: e && e.message ? e.message : String(e) }; }
    out = false;
    if (r && Array.isArray(r.suggestions)) paint(r.suggestions);
    else {
      asked = '';
      show(' is-none', [doc.createTextNode((r && r.error) || 'Worca could not get suggestions this time. Try again.')]);
    }
    // Why: The answer can land after the dialog closed or during a press on it: asking then is a paid call.
    if (r && Array.isArray(r.suggestions) && note.value.trim() !== text && doc.activeElement !== note && !pressing && box.isConnected) void ask();
  };
  let pressing = false;
  const guard = (node) => node.addEventListener('pointerdown', () => {
    pressing = true;
    const win = doc.defaultView;
    const end = () => {
      win.removeEventListener('pointerup', end, true); win.removeEventListener('pointercancel', end, true);
      win.setTimeout(() => { pressing = false; }, 0);
    };
    win.addEventListener('pointerup', end, true); win.addEventListener('pointercancel', end, true);
  });
  guard(box);
  note.addEventListener('blur', (e) => {
    const to = e.relatedTarget;
    if (pressing || (to && typeof to.closest === 'function' && to.closest('.mk-dialog-foot'))) return;
    void ask();
  });
  return { box, picked, guard };
}

export function openFromRunDialog({ doc, win, past, onSubmit, onSuggest = null, dateText = (s) => s }) {
  const name = el(doc, 'input');
  name.type = 'text'; name.id = 'wft-fr-name'; name.maxLength = 120; name.value = defaultExampleName(past.title, { when: past.at ? dateText(past.at) : null });
  const nf = past.files.length;
  const nq = past.qa.length;
  const keep = el(doc, 'div', 'wft-keep');
  const keepLabel = el(doc, 'span', 'label', 'Keep from this run');
  keepLabel.id = 'wft-fr-keep-label';
  keep.setAttribute('role', 'group');
  keep.setAttribute('aria-labelledby', keepLabel.id);
  keep.append(keepLabel);
  const req = keepRow(doc, 'wft-fr-request', nf ? `The request and its ${nf === 1 ? 'file' : `${nf} files`} ` : 'The request',
    nf ? `(${past.files.join(', ')})` : null);
  keep.append(req.row);
  const ans = nq ? keepRow(doc, 'wft-fr-answers', nq === 1
    ? 'The question Worca asked and your answer, so the test can run without you'
    : `The ${nq} questions Worca asked and your answers, so the test can run without you`) : null;
  if (ans) keep.append(ans.row);
  const liked = past.hasResult ? keepRow(doc, 'wft-fr-liked', 'This result, as a result you liked') : null;
  if (liked) { liked.box.checked = false; keep.append(liked.row); }
  let verdict = null;
  const hint = el(doc, 'p', 'hint wft-fr-hint');
  hint.hidden = true;
  hint.setAttribute('aria-live', 'polite');
  const paintHint = () => {
    const v = past.useLabel;
    hint.textContent = verdict === 'not-good'
      ? `This result came from ${v} and was not good enough, so ${v} shows as not good on this example until it is tested.`
      : verdict === 'good' ? `This result came from ${v} and was good, so ${v} shows as good on this example until it is tested.` : '';
    hint.hidden = !verdict;
  };
  const how = seg(doc, 'How was this result', [['good', 'Good: keep it like this'], ['not-good', 'Not good enough']], null, (v) => { verdict = v; paintHint(); });
  const note = el(doc, 'textarea');
  note.id = 'wft-fr-note'; note.rows = 3; note.maxLength = 2000;
  const sugg = onSuggest ? suggestionsBox(doc, note, onSuggest) : null;
  let startBox = null;
  let setup = null;
  let devBox = null;
  if (past.project) {
    startBox = el(doc, 'div', 'wft-startbox');
    const where = el(doc, 'span');
    where.append(doc.createTextNode(STARTS_FROM_RUN));
    startInto(doc, where, { ref: past.project.startRef, short: past.project.short, at: past.project.startAt, subject: past.project.subject }, dateText, { bold: true });
    startBox.append(el(doc, 'span', 'label', WHERE_TITLE), where, el(doc, 'span', 'hint', pastRunProjectNote(past.project.name)));
    setup = el(doc, 'input');
    setup.type = 'text'; setup.id = 'wft-fr-setup'; setup.className = 'wft-mono'; setup.maxLength = 4000; setup.value = past.project.setupCmd || '';
    devBox = el(doc, 'div', 'wft-dev');
    devBox.append(el(doc, 'span', 'wft-dev-cap', DEV_CAPTION), field(doc, SETUP_LABEL, setup, { id: setup.id, hint: past.project.setupCmd ? SETUP_HINT_PAST : null }));
  }
  const dlg = testDialog({
    doc, win, kind: 'form', title: 'Use this run as a test example', confirmLabel: 'Add example',
    isDirty: () => dlg.changed() || !!(sugg && sugg.picked.length),
    body: [
      el(doc, 'p', 'wft-fr-intro', past.project ? fromRunIntro(past.workflowName)
        : `Worca keeps the request and files, so every new version of ${past.workflowName} can be tried on exactly the same thing.`),
      field(doc, 'Name of the example', name, { id: name.id }), ...(startBox ? [startBox] : []), keep, ...(devBox ? [devBox] : []),
      field(doc, 'How was this result?', how),
      noteField(doc, note, sugg ? { hint: NOTE_HINT_SUGGEST } : {}),
      ...(sugg ? [sugg.box] : []),
      hint,
    ],
    onConfirm: () => {
      if (!name.value.trim()) return { ok: false, error: 'Give the example a name.' };
      return onSubmit({ name: name.value.trim(), keepRequest: req.box.checked, keepAnswers: ans ? ans.box.checked : false, verdict,
        note: note.value.trim() || null, ...(setup ? { setupCmd: setup.value.trim() } : {}),
        ...(liked ? { liked: liked.box.checked } : {}), ...(sugg && sugg.picked.length ? { criteria: sugg.picked.map((text) => ({ text })) } : {}) });
    },
  });
  if (sugg && dlg.foot) sugg.guard(dlg.foot);
  return dlg;
}

const PREVIEW_ERROR_LINE = 'Worca could not list your connectors just now.';

export function scriptCaution(names, quick = []) {
  if (!names || !names.length) return null;
  const inQuick = names.filter((n) => (quick || []).includes(n));
  const all = inQuick.length === names.length;
  const where = all ? 'every try and in the free quick check' : 'every try';
  const more = inQuick.length && !all ? { lead: ' The free quick check runs ', name: andList(inQuick), rest: ' as in a normal run too.' } : null;
  return names.length === 1
    ? { lead: 'The script step ', name: names[0], rest: ` runs as in a normal run. If it posts or sends something, it does it in ${where}.`, more }
    : { lead: 'The script steps ', name: andList(names), rest: ` run as in a normal run. If they post or send something, they do it in ${where}.`, more };
}
const startOfLine = (s) => (s.startsWith('your draft') ? `Y${s.slice(1)}` : s);
const useOfValue = (v) => (v === 'draft' ? 'draft' : Number(v));

function reuseWords(s, other, dateText) {
  const when = s.reusableAt ? dateText(s.reusableAt) : 'earlier';
  const saves = typeof s.savesUsd === 'number' && s.savesUsd > 0 ? ` This saves about ${aboutUsd(s.savesUsd)}.` : '';
  const otherShort = other ? other.short : 'the other version';
  const same = typeof s.sameAs === 'number';
  const name = same ? `v${s.sameAs}` : s.short;
  const results = (n) => {
    const word = n === 1 ? 'result' : 'results';
    const count = n === null || n === 1 ? '' : `${n} `;
    return same ? `the ${count}${word} of ${name} (your draft is the same)` : `${name}'s ${count}${word}`;
  };
  return s.reusable >= s.want
    ? { lead: `Use ${results(s.want === 1 ? 1 : null)} from ${when}. `, rest: `Nothing in ${name} or in the examples has changed since, so only ${otherShort} needs to be tried.${saves}` }
    : { lead: `Use ${results(s.reusable)} from ${when}. `, rest: `Nothing in ${name} or in those examples has changed since, so only the other tries are made.${saves}` };
}

function optInRow(doc, box, lead, rest) {
  const row = el(doc, 'label', 'wft-chk wft-tv-chk');
  const words = el(doc, 'span', 'wft-keep-text', lead);
  words.append(el(doc, 'span', 'hint', rest));
  row.append(box, words);
  return row;
}

export function defaultPicks({ nos = [], liveNo = null, sameAs = null }) {
  const sorted = [...nos].sort((x, y) => x - y);
  if (sameAs == null || !sorted.length) return { a: liveNo || sorted.at(-1) || null, b: 'draft' };
  const latest = sorted.at(-1);
  const before = sorted.filter((n) => n < latest).at(-1) ?? null;
  return { a: liveNo && liveNo !== latest && sorted.includes(liveNo) ? liveNo : before, b: latest };
}
const SAME_DRAFT_PICK = (n) => `Your draft is the same as v${n}. Pick another version.`;
const SAME_DRAFT_ONLY = (n) => `Your draft is the same as v${n}: change it on the canvas, then test it.`;

export function openTestVersionDialog({ doc, win, options = [], a = null, b = 'draft', examples = [], exampleIds = null, tries: wantTries = null, connectors = 'pretend',
  dateText, loadPlan, onStart }) {
  const versions = options.filter((o) => o.use !== 'draft');
  const draftOpt = options.find((o) => o.use === 'draft');
  const sameAs = draftOpt && Number.isInteger(draftOpt.sameAs) ? draftOpt.sameAs : null;
  const onlySame = sameAs !== null && versions.length === 1;
  const noVersion = () => !versions.length || onlySame;
  const sameDraft = () => sameAs !== null && selB.value === 'draft' && selA.value === String(sameAs);
  const selA = el(doc, 'select');
  selA.id = 'wft-tv-a';
  if (!versions.length) { const o = el(doc, 'option', '', 'No saved version yet'); o.value = ''; selA.append(o); selA.disabled = true; }
  for (const o of versions) { const x = el(doc, 'option', '', o.label); x.value = String(o.use); selA.append(x); }
  if (a != null && versions.some((o) => o.use === a)) selA.value = String(a);
  const selB = el(doc, 'select');
  selB.id = 'wft-tv-b';
  selB.setAttribute('aria-label', 'Second version');
  for (const o of options) { const x = el(doc, 'option', '', o.use === 'draft' && sameAs !== null ? `Your draft (same as v${sameAs})` : o.label); x.value = String(o.use); selB.append(x); }
  selB.value = String(b);
  const pickEx = el(doc, 'select');
  pickEx.id = 'wft-tv-examples';
  const ready = examples.filter((e) => e.ready !== false);
  const oneProject = ready.length && ready.every((e) => e.projectName && e.projectName === ready[0].projectName) ? ready[0].projectName : null;
  const allOpt = el(doc, 'option', '', oneProject ? allOnProject(ready.length, oneProject) : `All ${ready.length}`);
  allOpt.value = 'all';
  pickEx.append(allOpt);
  for (const e of examples) { const x = el(doc, 'option', '', e.name); x.value = String(e.id); x.disabled = e.ready === false; pickEx.append(x); }
  if (Array.isArray(exampleIds) && exampleIds.length === 1 && ready.some((e) => e.id === exampleIds[0])) pickEx.value = String(exampleIds[0]);
  const chosen = () => (pickEx.value === 'all' ? ready : ready.filter((e) => String(e.id) === pickEx.value));
  const leftHint = el(doc, 'p', 'hint wft-tv-left');
  leftHint.setAttribute('aria-live', 'polite');
  leftHint.hidden = true;
  const startTries = () => { const t = Math.max(1, ...chosen().map((e) => e.tries || 3)); return [1, 3, 5].includes(t) ? t : 3; };
  let tries = [1, 3, 5].includes(wantTries) ? wantTries : startTries();
  let triesTouched = tries === wantTries;
  const triesSeg = seg(doc, 'Tries per example', [[1, '1 · quick look'], [3, '3'], [5, '5']], tries, (v) => { tries = Number(v); triesTouched = true; void refresh(); });
  const setTries = (v) => { for (const x of triesSeg.children) { const on = x.dataset.value === String(v); x.classList.toggle('on', on); x.setAttribute('aria-checked', on ? 'true' : 'false'); } };
  const boxA = el(doc, 'input', 'wft-tv-optin'); boxA.type = 'checkbox'; boxA.id = 'wft-tv-reuse-a'; boxA.checked = true;
  const boxB = el(doc, 'input', 'wft-tv-optin'); boxB.type = 'checkbox'; boxB.id = 'wft-tv-reuse-b'; boxB.checked = false;
  const pickReuse = () => {
    const [x, y] = [useOfValue(selA.value), useOfValue(selB.value)];
    const older = x === 'draft' ? 'b' : y === 'draft' ? 'a' : x <= y ? 'a' : 'b';
    boxA.checked = older === 'a';
    boxB.checked = older === 'b';
  };
  pickReuse();
  const reuse = el(doc, 'div', 'wft-reuse');
  const quick = el(doc, 'input', 'wft-tv-optin'); quick.type = 'checkbox'; quick.id = 'wft-tv-quick'; quick.checked = true;
  quick.addEventListener('change', () => paintConnectors(estimate));
  const quickRow = optInRow(doc, quick, 'Do a free quick check first.', ' Worca makes sure every step of the workflow is connected, without using AI.');
  const safe = el(doc, 'div', 'wft-safe');
  safe.append(icon(doc, 'shield', 16), el(doc, 'b', '', 'With Pretend, this test never touches real work through your connectors.'));
  const lock = el(doc, 'div', 'wft-lock');
  const lockWords = el(doc, 'span');
  lockWords.append(el(doc, 'b', '', LOCK_LEAD), doc.createTextNode(LOCK_REST));
  lock.append(icon(doc, 'lock', 16), lockWords);
  lock.hidden = true;
  const refuse = el(doc, 'p', 'wft-refuse');
  refuse.id = 'wft-tv-refuse';
  refuse.setAttribute('role', 'alert');
  refuse.hidden = true;

  let mode = connectors === 'real' ? 'real' : 'pretend';
  const conn = el(doc, 'fieldset', 'wft-conn');
  conn.append(el(doc, 'legend', '', 'Connectors'));
  const option = (value, title) => {
    const l = el(doc, 'label', 'radio-card');
    const r = el(doc, 'input');
    r.type = 'radio'; r.name = 'wft-tv-conn'; r.value = value; r.id = `wft-tv-conn-${value}`; r.checked = mode === value;
    const words = el(doc, 'span', 'radio-card-text');
    const hint = el(doc, 'span', 'hint');
    words.append(el(doc, 'b', '', title), hint);
    l.append(r, words);
    r.addEventListener('change', () => { if (r.checked) { mode = value; void refresh(); } });
    return { l, hint };
  };
  const pretendOpt = option('pretend', 'Pretend');
  pretendOpt.hint.textContent = 'Your connectors are replaced by stand-ins. Nothing is posted or sent, and Worca shows what would have been sent. Anything the workflow reads from them comes back empty.';
  const realOpt = option('real', 'Real');
  const notes = el(doc, 'ul', 'wft-conn-notes');
  notes.setAttribute('aria-label', 'Connectors in this workflow');
  const caution = el(doc, 'p', 'wft-caution');
  caution.setAttribute('role', 'note');
  conn.append(pretendOpt.l, notes, realOpt.l, caution);
  const est = el(doc, 'div', 'wft-est');
  est.setAttribute('aria-live', 'polite');
  const cap = el(doc, 'input');
  cap.type = 'text'; cap.inputMode = 'decimal'; cap.id = 'wft-tv-cap'; cap.className = 'wft-cap';
  let capTouched = false;
  const planCap = () => (estimate ? `$${estimate.capUsd}` : '');
  cap.addEventListener('input', () => { capTouched = cap.value !== planCap(); });
  const note = el(doc, 'p', 'hint wft-tv-note');
  note.id = 'wft-tv-note';
  note.setAttribute('aria-live', 'polite');
  let plan = null;
  let estimate = null;
  let seq = 0;
  let posting = false;
  const vs = el(doc, 'div', 'wft-vs');
  const second = field(doc, 'Second version', selB, { id: selB.id });
  second.classList.add('wft-vs-second');
  vs.append(field(doc, 'Compare', selA, { id: selA.id }), el(doc, 'span', 'wft-vs-with', 'with'), second);
  const triesField = field(doc, 'Tries per example', triesSeg);
  triesField.classList.add('wft-tv-tries');
  const row2 = el(doc, 'div', 'wft-row2');
  row2.append(field(doc, 'Examples', pickEx, { id: pickEx.id }), triesField);
  row2.firstChild.append(leftHint);
  const reused = (side) => !!(plan && plan[side] && plan[side].reusable) && (side === 'a' ? boxA : boxB).checked;
  const projectTest = () => !!(plan && plan.project && plan.project.names && plan.project.names.length);
  const projectChosen = () => chosen().some((e) => e.projectName);

  const capField = field(doc, 'Stop if the cost goes over', cap, { id: cap.id, hint: 'Tests count in your spending limit. You can close this page: Worca tells you when the results are ready.' });
  const capErr = el(doc, 'p', 'hint err wft-cap-err');
  capErr.id = 'wft-tv-cap-err';
  capErr.setAttribute('aria-live', 'polite');
  capField.append(capErr);
  const CAP_ERROR = 'Give the cost limit in dollars, such as $15.';
  const markCap = (bad) => {
    capErr.textContent = bad ? CAP_ERROR : '';
    if (bad) { cap.setAttribute('aria-invalid', 'true'); cap.setAttribute('aria-describedby', capErr.id); } else { cap.removeAttribute('aria-invalid'); cap.removeAttribute('aria-describedby'); }
  };
  cap.addEventListener('input', () => markCap(cap.value.trim() !== '' && !(parseUsd(cap.value) > 0)));
  const ownCap = () => capTouched && cap.value !== planCap() && cap.value;
  const picks = () => JSON.stringify([selA.value, selB.value, pickEx.value, tries, mode, quick.checked, boxA.checked, boxB.checked, ownCap()]);
  const picksAtOpen = picks();
  const dlg = testDialog({
    doc, win, kind: 'form', isDirty: () => picks() !== picksAtOpen, title: 'Test a version', confirmLabel: 'Start',
    body: [vs, reuse, row2, conn, quickRow, safe, lock, est, refuse, capField, note],
    onConfirm: async () => {
      // Why: testDialog enables Start after a refusal, so a newer pick without an estimate could start here.
      if (!estimate || !estimate.total || noVersion() || selA.value === selB.value || sameDraft()) return { ok: false, error: note.textContent || 'Wait for the estimate, then start.' };
      const capUsd = parseUsd(cap.value);
      if (!(capUsd > 0)) { markCap(true); cap.focus(); return { ok: false, error: CAP_ERROR }; }
      posting = true;
      try {
        return await onStart({ a: useOfValue(selA.value), b: useOfValue(selB.value), exampleIds: chosen().map((e) => e.id), tries,
          reuseA: reused('a'), reuseB: reused('b'), quickCheck: quick.checked, capUsd, connectors: mode });
      } finally { posting = false; }
    },
  });
  setRunButton(dlg.okButton, 'Start');

  function paint() {
    const held = [boxA, boxB].find((x) => x === doc.activeElement) || null;
    reuse.replaceChildren();
    est.replaceChildren();
    const noA = noVersion();
    const same = !noA && (selA.value === selB.value || sameDraft());
    if (plan) {
      for (const [side, box, other] of [['a', boxA, 'b'], ['b', boxB, 'a']]) {
        const s = plan[side];
        if (!s || !s.reusable) continue;
        const words = reuseWords(s, plan[other], dateText);
        reuse.append(optInRow(doc, box, words.lead, words.rest));
      }
    }
    if (held && held.isConnected && doc.activeElement !== held) held.focus();
    const e = plan && !same ? estimateOf(plan, { reuseA: reused('a'), reuseB: reused('b') }) : null;
    estimate = e;
    let timeShown = false;
    if (e) {
      const pj = projectTest() ? plan.project : null;
      if (pj && pj.disk) {
        const r = el(doc, 'div', 'wft-est-row is-disk');
        r.append(el(doc, 'span', 'wft-est-k', DISK_KEY), el(doc, 'span', '', diskRow(pj.disk.needBytes, pj.disk.freeBytes)));
        est.append(r);
      }
      timeShown = !!(pj && e.total);
      if (timeShown) {
        const r = el(doc, 'div', 'wft-est-row is-time');
        const bf = pj.before && pj.before.runs ? pj.before : null;
        const v = el(doc, 'span', '', e.minutes ? aboutDuration(e.minutes * 60000 + (bf && typeof bf.ms === 'number' ? bf.ms : 0)) : TIME_NOT_KNOWN);
        if (pj.setupCmd && pj.setupMs) v.append(doc.createTextNode(SETUP_TAKES_LEAD), el(doc, 'span', 'code', pj.setupCmd), doc.createTextNode(setupTakesRest(pj.setupMs)));
        r.append(el(doc, 'span', 'wft-est-k', TIME_KEY), v);
        est.append(r);
        if (bf) {
          const sub = el(doc, 'div', 'wft-est-row wft-est-sub');
          const w = el(doc, 'span');
          w.append(doc.createTextNode(BEFORE_RUNS_LEAD), bf.cmd ? el(doc, 'span', 'code', bf.cmd) : doc.createTextNode(BEFORE_RUNS_SEVERAL), doc.createTextNode(beforeRunsRest(bf)));
          sub.append(w);
          est.append(sub);
        }
      }
      const line = (left, right, cls = '') => {
        const r = el(doc, 'div', `wft-est-row${cls ? ` ${cls}` : ''}`);
        r.append(el(doc, 'span', '', left), el(doc, 'span', 'wft-est-usd', right));
        est.append(r);
      };
      const priced = (s, n) => (s && typeof s.perTryUsd === 'number' && Number.isFinite(s.perTryUsd) ? `about ${fmtUsd(n * s.perTryUsd)}` : 'cost not known yet');
      const triesN = (n) => `${n} ${n === 1 ? 'try' : 'tries'}`;
      if (e.toRun.b) line(`${triesN(e.toRun.b)} of ${plan.b.short}`, priced(plan.b, e.toRun.b));
      if (plan.a && e.toRun.a) line(`${triesN(e.toRun.a)} of ${plan.a.short}`, priced(plan.a, e.toRun.a));
      for (const side of ['a', 'b']) {
        if (reused(side)) line(`${startOfLine(plan[side].short)} ${plan[side].reusable === 1 ? 'result' : 'results'} from ${plan[side].reusableAt ? dateText(plan[side].reusableAt) : 'earlier'}`, '$0.00');
      }
      if (plan.criteria && (e.toRun.a || e.toRun.b || e.criteriaUsd !== 0)) line('Checking your criteria', e.criteriaUsd === null ? 'cost not known yet' : `about ${fmtUsd(e.criteriaUsd)}`);
      line(timeShown ? 'Total' : e.minutes ? `Total · ready in about ${e.minutes} ${e.minutes === 1 ? 'minute' : 'minutes'}` : 'Total', e.usd === null ? 'cost not known yet' : fmtUsdRange(e.low, e.high), 'is-total');
      if (!capTouched && cap.value !== planCap()) {
        cap.value = planCap();
        if (doc.activeElement === cap) cap.select();
      }
    }
    const total = e ? e.total : 0;
    setRunButton(dlg.okButton, noA || same || !e ? 'Start' : `Start ${total} ${total === 1 ? 'try' : 'tries'}`);
    dlg.okButton.disabled = posting || noA || same || !e || total === 0;
    const disk = !noA && !same && projectTest() && plan.project.disk ? plan.project.disk : null;
    refuse.replaceChildren();
    refuse.hidden = !(disk && disk.enough === false && disk.text);
    if (!refuse.hidden) {
      refuse.append(icon(doc, 'alert', 14), el(doc, 'span', '', disk.text));
      dlg.okButton.disabled = true;
    }
    const why = new Map();
    if (pickEx.value === 'all') for (const x of examples) if (x.ready === false) why.set(x.name, x.reason || null);
    const fromPlan = plan && plan.project ? (plan.project.leftOutWhy || (plan.project.leftOut || []).map((name) => ({ name, reason: null }))) : [];
    for (const x of fromPlan) if (!why.has(x.name)) why.set(x.name, x.reason || null);
    const pickFirst = [...why].filter(([, r]) => r === 'pick-project').map(([n]) => n);
    const blocked = [...why].filter(([, r]) => r !== 'pick-project').map(([n]) => n);
    const leftText = [pickFirst.length ? leftOutText(pickFirst) : '', blocked.length ? leftOutBlockedText(blocked) : ''].filter(Boolean).join(' ');
    if (leftHint.textContent !== leftText) leftHint.textContent = leftText;
    leftHint.hidden = !leftText || noA;
    paintConnectors(e);
    for (const n of [reuse, row2, conn, quickRow, est, capField]) n.hidden = noA;
    if (noA) { safe.hidden = true; lock.hidden = true; }
    const noneReady = !noA && !ready.length;
    triesField.hidden = noneReady;
    if (noneReady) { for (const n of [reuse, conn, quickRow, est, capField, safe, lock]) n.hidden = true; }
    const text = onlySame ? SAME_DRAFT_ONLY(sameAs) : noA ? 'Save a version first: a test compares two versions. Try your draft once now tries it on one example.'
      : noneReady ? NONE_READY_TEXT : sameDraft() ? SAME_DRAFT_PICK(sameAs) : same ? 'Pick two different versions.' : e && total === 0 ? 'Nothing to try: both versions have results for these examples.' : '';
    if (note.textContent !== text) note.textContent = text;
    const why2 = !refuse.hidden ? refuse.id : dlg.okButton.disabled && text ? note.id : null;
    if (why2) dlg.okButton.setAttribute('aria-describedby', why2); else dlg.okButton.removeAttribute('aria-describedby');
  }

  function paintConnectors(e) {
    const n = e ? e.total : null;
    realOpt.hint.textContent = `Tries use your real connectors. If the workflow posts or sends something, it does it in every try${!n ? '' : n === 1 ? ': once in this test' : `: ${n} times in this test`}.${projectChosen() ? REAL_BLOCKED_HINT : ''}`;
    const c = plan && plan.connectors;
    notes.replaceChildren();
    const line = (name, parts) => {
      const li = el(doc, 'li');
      const words = el(doc, 'span');
      words.append(...parts.map((p) => (typeof p === 'string' ? doc.createTextNode(p) : p)));
      li.append(icon(doc, name, 13), words);
      notes.append(li);
    };
    if (c && mode === 'pretend') {
      if (c.previewError) line('alert', [PREVIEW_ERROR_LINE]);
      if (c.pretend && c.pretend.length) line('check', [`${c.pretend.map(serverName).join(', ')}: pretend`]);
      for (const off of c.off || []) {
        const o = { ...off, name: serverName(off.name) };
        if (o.reason === 'claude-ai') line('x', [`${o.name} is switched off: Worca can't pretend for claude.ai connectors.`]);
        else if (o.reason === 'own-settings') line('x', [`${o.name} is switched off: Worca can't pretend for servers in your own Claude Code settings.`]);
        else if (o.reason === 'file-server') line('x', [fileServerOffLine(o.name)]);
        else if (o.reason === 'no-tools') {
          const link = el(doc, 'a', '', 'test it once in Connectors');
          link.href = '#connectors';
          line('x', [`${o.name} is switched off: `, link, ' so Worca knows its tools.']);
        } else line('x', [`${o.name} is switched off for this test.`]);
      }
      if (c.personalOff) {
        line('off', [PLUGINS_OFF_PERSONAL]);
        if (projectChosen()) line('off', [PLUGINS_OFF_PROJECT]);
      }
      for (const label of c.engines || []) { line('alert', [engineNoteLine(label)]); line('alert', [pluginsEngineNoteLine(label)]); }
    }
    notes.hidden = !notes.children.length;
    const sc = scriptCaution(c ? c.scripts : [], c && quick.checked ? c.quickScripts : []);
    caution.replaceChildren();
    caution.hidden = !sc;
    if (sc) {
      const words = el(doc, 'span');
      words.append(doc.createTextNode(sc.lead), el(doc, 'b', '', sc.name), doc.createTextNode(sc.rest));
      if (sc.more) words.append(doc.createTextNode(sc.more.lead), el(doc, 'b', '', sc.more.name), doc.createTextNode(sc.more.rest));
      caution.append(icon(doc, 'alert', 14), words);
    }
    lock.hidden = !projectChosen();
    safe.hidden = mode !== 'pretend' || projectChosen();
  }

  async function refresh() {
    const my = (seq += 1);
    plan = null;
    paint();
    if (!selA.value || selA.value === selB.value || sameDraft() || onlySame || !ready.length) return;
    let p = null;
    try {
      p = await loadPlan({ a: selA.value, b: selB.value, examples: chosen().map((e) => e.id).join(','), tries: String(tries), connectors: mode });
    } catch { p = null; }
    if (my !== seq) return;
    plan = p;
    paint();
    if (!p) note.textContent = 'Worca could not work out this test just now. Change a choice to try again.';
  }

  selA.addEventListener('change', () => { pickReuse(); void refresh(); });
  selB.addEventListener('change', () => { pickReuse(); void refresh(); });
  pickEx.addEventListener('change', () => { if (!triesTouched) { tries = startTries(); setTries(tries); } void refresh(); });
  boxA.addEventListener('change', paint);
  boxB.addEventListener('change', paint);
  void refresh();
  return dlg;
}
