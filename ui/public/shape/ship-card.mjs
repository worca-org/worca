// ui/public/shape/ship-card.mjs — Shaper s4: the Ship card. One renderer for the chat card (type 'ship') and the
// group page / Plans tab (feature-view.mjs shipBlock). Chrome: .ask-card .ask-mcard (style.css "Chat P2: Action cards").
import { CREATE_PR_LABEL, VIEW_PR_LABEL, VIEW_PRS_LABEL, createPrLabel } from '../ship-words.mjs';
import { icon } from '../icons.mjs';
import { careWord } from './effort-word.mjs';
import { renderAskChanges } from '../chat/ask-changes.mjs';
import { buildCheckFold, buildCheckRows, checkMark } from './check-row.mjs';
import { checkLine } from './plan-text.mjs';
import { ledgerCheck } from '../../../src/shared/shape/acceptance.mjs';
import { CONFIRM_REASON_MAX, MARK_WORDS, shippedGapLine, findingsReason, findingsState } from '../../../src/shared/shape/ship-ledger.mjs';
import { flagOn } from '../flags.mjs';
import { renderStopActions } from './stop-anatomy.mjs';
import { ROLE_ICONS, NO_ROLE_ICON } from '../chat/role-picker.mjs';
import { describeStop } from '../../../src/shared/shape/stop-description.mjs';
import { shipStop, shipCounts, shipCountLine, shipSectionCount } from '../../../src/shared/shape/ship-stops.mjs';
import { perspectiveOfRole } from '../../../src/shared/shape/feature-record.mjs';
import { NOTE_ANSWERS, noteResultWord, noteSettled, fixRunPending, answerGroupName, changeLabel, CHANGE_TIP, savingTip, fixRunTip, pendingFixNotes, FIX_TEXT } from '../../../src/shared/shape/note-answers.mjs';

const MINUS = '\u2212';
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** The card of feature `id` (matched on the dataset, never put into a selector). */
const shipCardOf = (doc, id) => [...doc.querySelectorAll('[data-ship-feature]')].find((e) => e.dataset.shipFeature === String(id)) || null;
const errorOf = (e) => String((e && e.body && e.body.error) || (e && e.message) || e || 'Something went wrong');

/** '3 runs · 12 files · +840 −120'; unknown counts are left out. */
export function shipSummaryLine({ runs, files = null, added = null, deleted = null }) {
  const parts = [count(runs, 'run', 'runs')];
  if (Number.isFinite(files)) parts.push(count(files, 'file', 'files'));
  if (Number.isFinite(added) || Number.isFinite(deleted)) parts.push(`+${added || 0} ${MINUS}${deleted || 0}`);
  return parts.join(' · ');
}
export function shipReason(suggested, added) {
  if (suggested === 'one') return `This feature adds ${added || 0} lines: one PR is easier to review.`;
  if (suggested === 'stacked') return `This feature adds ${added || 0} lines: stacked PRs keep each review small.`;
  return '';
}

// One ship flow: app.js registers the shared Create PR dialog on every boot (the last boot wins); every Ship card's
// Create PR opens it.
let openShipDialog = null;
/** One next step (D9): the control the status head's "Mark N requirements" / "Answer N notes" focuses on the
 *  small-runs Ship card: the first open mark's reason field while its reason is missing, else its pressed (else first)
 *  button; the first unanswered note's Accept, else the first Fix now note whose run is still to add. Null when nothing
 *  of that kind is open. */
export function firstOpenControl(card, what) {
  if (!card) return null;
  if (what === 'answer') {
    // Slice 22 (D9): flag on, the first unanswered note's Accept, else the first Fix before shipping note's Change, else
    // its pressed answer; flag off, its Acknowledge.
    const rows = [...card.querySelectorAll('.ask-shipcard-notes > [data-note]')];
    const open = rows.find((r) => r.__noteOpen === 'answer');
    if (open) return open.querySelector('[data-act$="-accept"]');
    const fix = rows.find((r) => r.__noteOpen === 'fix');
    if (fix) return fix.querySelector('[data-act$="-change"]') || fix.querySelector('[role="group"] [aria-pressed="true"]') || fix.querySelector('[data-act$="-accept"]');
    return card.querySelector('[data-act^="ship-ack-"]:not([disabled])');
  }
  if (what !== 'mark') return null;
  const row = [...card.querySelectorAll('.ask-shipcard-mark')].find((r) => r.__open) || null;
  if (!row) return null;
  const field = row.querySelector('input[data-act$="-text"]');
  if (row.__open === 'needs-reason' && field && !field.value.trim()) return field;
  return row.querySelector('button[aria-pressed="true"]') || row.querySelector('button');
}

export function setShipDialogOpener(fn) { openShipDialog = typeof fn === 'function' ? fn : null; }

/** Shaper requirements s3 (R-arch-7): the one save of the acceptance ledger, for the chat card and the feature page.
 *  → { ok:true, acceptance } | { ok:false, error } (never throws). */
export async function saveAcceptance(featureId, entries) {
  try {
    const r = await fetch(`/api/shape/features/${encodeURIComponent(featureId)}/acceptance`, { method: 'PUT',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ entries }) });
    const out = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, acceptance: out.acceptance || null } : { ok: false, error: out.error || `HTTP ${r.status}` };
  } catch (e) { return { ok: false, error: errorOf(e) }; }
}

/** Feature D1: a person's mark on a marked feature's Ship (POST …/confirm): met, not-met or dropped, the last two with a
 *  reason (owner direction da6198d8d). For the chat card and the feature page.
 *  → { ok:true, smallRuns, acceptance } | { ok:false, error } (never throws). */
export async function confirmRequirement(featureId, id, mark = 'met', reason = '') {
  try {
    const r = await fetch(`/api/shape/features/${encodeURIComponent(featureId)}/confirm`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, mark, ...(mark === 'met' ? {} : { reason }) }) });
    const out = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, smallRuns: out.smallRuns || null, acceptance: out.acceptance || null } : { ok: false, error: out.error || `HTTP ${r.status}` };
  } catch (e) { return { ok: false, error: errorOf(e) }; }
}

/** Slice 9 (D14): a person acknowledges one of the Verifier's notes on the check they read (POST …/acknowledge).
 *  → { ok:true, smallRuns } | { ok:false, error } (never throws). */
export async function acknowledgeNote(featureId, checkAt, note) {
  try {
    const r = await fetch(`/api/shape/features/${encodeURIComponent(featureId)}/acknowledge`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ checkAt, note }) });
    const out = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, smallRuns: out.smallRuns || null } : { ok: false, error: out.error || `HTTP ${r.status}` };
  } catch (e) { return { ok: false, error: errorOf(e) }; }
}

/** Slice 15: a person answers one of the Verifier's notes, Accept, Fix now or Later, on the check they read
 *  (POST …/note-answer). `onlyIfUnanswered` (Accept all) has the server refuse a note already answered (code ANSWERED).
 *  → { ok:true, smallRuns } | { ok:false, code?, error } (never throws). */
export async function answerNote(featureId, checkAt, note, answer, { onlyIfUnanswered = false } = {}) {
  try {
    const r = await fetch(`/api/shape/features/${encodeURIComponent(featureId)}/note-answer`, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ checkAt, note, answer, ...(onlyIfUnanswered ? { onlyIfUnanswered: true } : {}) }) });
    const out = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, smallRuns: out.smallRuns || null } : { ok: false, ...(out.code ? { code: out.code } : {}), error: out.error || `HTTP ${r.status}` };
  } catch (e) { return { ok: false, error: errorOf(e) }; }
}

/** Slice 16 (D12): a person adds the fix runs of the named Fix now notes of the check they read (POST …/note-fix-runs).
 *  → the reply `{smallRuns, added}`; throws the refusal's text. */
export async function postNoteFixRuns(featureId, checkAt, notes) {
  const r = await fetch(`/api/shape/features/${encodeURIComponent(featureId)}/note-fix-runs`, { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ checkAt, notes }) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.error || `HTTP ${r.status}`);
  return out;
}

/** Slice 16 (D12): the one action behind every "Add N fix runs" button: the pending Fix now notes of feature `f`'s
 *  ledger, on the check it read. → { ok:true, smallRuns, added } | { ok:false, error } (never throws). */
export async function addFixRunsOf(f) {
  try {
    const findings = f && f.ship && f.ship.smallRuns && f.ship.smallRuns.findings ? f.ship.smallRuns.findings : {};
    const out = await postNoteFixRuns(f.id, findings.checkAt, pendingFixNotes(findings.items));
    return { ok: true, smallRuns: out.smallRuns || null, added: Array.isArray(out.added) ? out.added : [] };
  } catch (e) { return { ok: false, error: errorOf(e) }; }
}

/** Slice 15: a listed note's answer: 'accept' once acknowledged, else its 'fix' or 'later', else null. */
const answerOf = (n) => (n.ack ? 'accept' : n.answer === 'fix' || n.answer === 'later' ? n.answer : null);
/** J8: an answered note's one quiet result word (noteResultWord), else null. */
const answerDone = (n) => (answerOf(n) ? noteResultWord(n) : null);
/** D15: a note mark's name says its state, never the result word (the row says that once). */
const noteMarkName = (n) => (noteSettled(n) ? 'answered' : fixRunPending(n) ? 'waiting for its fix run' : 'not answered yet');
/** D14: an added fix run's word carries the run's number in its tooltip only. */
const addedRun = (n) => (n && n.answer === 'fix' && Number.isInteger(n.run) ? n.run : null);
/** J2: a note's text is cut while it is taller than its two lines. */
const cutByHeight = (label) => !!label && label.scrollHeight > label.clientHeight;
const MARKS = [['met', 'Met'], ['not-met', 'Not met'], ['dropped', 'Dropped']];
const MARK_TEXT = { 'not-met': { key: 'target', hint: 'Where it moved' }, dropped: { key: 'reason', hint: 'Why it is dropped' } };
const ledgerOf = (m) => (m.acceptance && Array.isArray(m.acceptance.agreed) && m.acceptance.agreed.length ? m.acceptance : null);

/**
 * Shaper requirements s3 (3.B): the acceptance ledger. The fold line and check rows (check-row.mjs); in the ready phase
 * (`editing`) a `.seg-sm` mark picker under each row. Met saves on pick; Not met and Dropped save once their field has
 * text (Enter or blur). The last saved entries (`committed`) are what the rows show; a refused save repaints from them.
 * → { els, unmarked(), saving(), adopt(acceptance) }; `changed()` runs after every repaint.
 */
function buildLedger(doc, h, a, { editing, onMark, err, root, changed }) {
  let committed = Array.isArray(a.entries) ? a.entries.slice() : [];
  const drafts = new Map();                         // id → { id, mark }: Not met / Dropped picked, its text not saved yet
  let saving = null;                                // the id whose mark is being saved
  const shown = () => committed.filter((e) => !drafts.has(e.id));
  const check = () => ledgerCheck(a.agreed, shown(), a.covered || [], { editing });
  const fold = buildCheckFold(doc, check(), 'Requirements');
  if (editing) { fold.rows.hidden = false; fold.line.setAttribute('aria-expanded', 'true'); }
  const pickers = new Map();
  if (editing) {
    for (const { id } of a.agreed) {
      const wrap = h('div', 'ask-shipcard-mark');
      const seg = h('div', 'seg seg-sm');
      seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', `${id} mark`);
      const buttons = new Map();
      for (const [mark, label] of MARKS) {
        const b = h('button', null, label); b.type = 'button'; b.dataset.act = `ship-mark-${id}-${mark}`;
        b.addEventListener('click', () => pick(id, mark, b));
        buttons.set(mark, b); seg.appendChild(b);
      }
      const input = h('input', 'input input-sm'); input.type = 'text'; input.hidden = true; input.dataset.act = `ship-mark-${id}-text`;
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commitText(id); } });
      input.addEventListener('blur', () => commitText(id));
      wrap.append(seg, input);
      pickers.set(id, { wrap, buttons, input });
    }
  }
  const markOf = (id) => (drafts.get(id) || committed.find((e) => e.id === id) || null);
  const paint = () => {
    const c = check();
    fold.line.querySelector('.plan-fold-text').textContent = checkLine(c, 'Requirements');
    const rows = buildCheckRows(doc, c);
    const out = [];
    c.items.forEach((it, i) => { out.push(rows[i]); if (pickers.has(it.id)) out.push(pickers.get(it.id).wrap); });
    // Only the check rows are swapped: the pickers stay in place, so a focused button keeps its focus.
    const old = [...fold.rows.children];
    if (old.length === out.length) out.forEach((el, i) => { if (old[i] !== el) old[i].replaceWith(el); });
    else fold.rows.replaceChildren(...out);
    for (const [id, p] of pickers) {
      const e = markOf(id);
      for (const [mark, b] of p.buttons) { b.setAttribute('aria-pressed', String(!!e && e.mark === mark)); b.disabled = !!saving; }
      const t = e && MARK_TEXT[e.mark];
      p.input.hidden = !t;
      p.input.disabled = !!saving;
      if (t) {
        p.input.placeholder = t.hint; p.input.setAttribute('aria-label', `${id}: ${t.hint.toLowerCase()}`);
        if (!drafts.has(id)) p.input.value = e[t.key] || '';
      }
      if (saving === id) p.wrap.setAttribute('aria-busy', 'true'); else p.wrap.removeAttribute('aria-busy');
    }
    changed();
  };
  const entriesWith = (id, entry) => [...committed.filter((e) => e.id !== id), entry];
  async function save(id, entry, act) {
    err.textContent = '';
    root.dataset.focus = act;                      // Chromium blurs a disabled button: a repaint gives the focus back here
    saving = id; paint();
    let r;
    // Only this row's entry: the server merges per id, so a stale copy of another row's mark is never sent back.
    try { r = await onMark([entry]); } catch (e) { r = { ok: false, error: errorOf(e) }; }
    saving = null;
    const back = () => { const prev = committed.find((e) => e.id === id); return `ship-mark-${id}-${prev ? prev.mark : MARKS[0][0]}`; };
    drafts.delete(id);
    let focus = act;
    if (r && r.ok) committed = r.acceptance && Array.isArray(r.acceptance.entries) ? r.acceptance.entries.slice() : entriesWith(id, entry);
    else { err.textContent = (r && r.error) || 'Something went wrong'; focus = back(); }
    paint();
    delete root.dataset.focus;
    const el = root.querySelector(`[data-act="${focus}"]`);
    if (el && el.isConnected) el.focus();
  }
  function pick(id, mark, b) {
    if (saving) return;
    const cur = committed.find((e) => e.id === id);
    if (mark === 'met') {
      drafts.delete(id);
      if (cur && cur.mark === 'met') { paint(); return; }
      save(id, { id, mark }, b.dataset.act);
      return;
    }
    if (cur && cur.mark === mark) { drafts.delete(id); paint(); return; }
    drafts.set(id, { id, mark });
    pickers.get(id).input.value = '';
    paint();
    b.focus();
  }
  function commitText(id) {
    const d = drafts.get(id);
    const p = pickers.get(id);
    if (saving || !p) return;
    const cur = committed.find((e) => e.id === id);
    const mark = d ? d.mark : cur && MARK_TEXT[cur.mark] ? cur.mark : null;
    if (!mark) return;
    const text = p.input.value.trim();
    const t = MARK_TEXT[mark];
    if (!text || (!d && cur && cur[t.key] === text)) return;
    save(id, { id, mark, [t.key]: text }, p.input.dataset.act);
  }
  paint();
  const unmarked = () => a.agreed.length - check().items.filter((i) => i.pass).length;
  return {
    els: [fold.line, fold.rows], unmarked, saving: () => !!saving,
    adopt(next) {
      if (saving || !next || !Array.isArray(next.entries)) return;
      committed = next.entries.slice();
      paint();
    },
  };
}

/**
 * model: { phase:'waiting'|'ready'|'applied'|'declined', featureId, title, runs, files, added, deleted, suggested, result,
 *          acceptance? } (acceptance: featureView's ship.acceptance, present only with agreed requirements)
 *          smallRuns? (Feature D1: featureView's ship.smallRuns; the small-runs Ship, phases ready and applied)
 * handlers: { onNotNow?() → Promise, onAskChanges?(text), onMark?(entries: the changed row's entry) → Promise<{ok, error?, acceptance?}>,
 *             onConfirm?(id, mark, reason) → Promise<{ok, error?, smallRuns?}> (Feature D1: a confirmed requirement's mark),
 *             countShown? (Feature D1: the host's state line already says "N PRs open": the done card does not repeat it),
 *             titleShown? (Feature D1: the host's head already shows the feature title: the small-runs card names only the step) }
 * (no onNotNow → no Not now button). The ready card's Create PR opens the dialog setShipDialogOpener registered, with
 * the button and the card (D20: focus after it closes).
 */
export function renderShipCard(doc, m, handlers = {}) {
  return shipCard(doc, m, handlers).root;
}

function shipCard(doc, m, handlers) {
  const h = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  if (m.phase === 'waiting') {
    // Slice 7 (D10): a feature with no chat gets no chat card, so the card comes only on this page.
    const w = h('div', 'ask-shipcard-wait', `Ship card comes when all ${m.runs} runs are done, ${m.hasChat === false ? 'on this page.' : 'here and in the chat.'}`);
    w.setAttribute('data-ship-card', 'waiting');
    return { root: w, ledger: null };
  }
  if (m.phase === 'declined') {
    const s = h('div', 'ask-card-stub ask-actcard-stub ask-shipcard-stub', 'Not shipped yet · ship it from the feature page');
    s.setAttribute('data-ship-card', 'declined');
    return { root: s, ledger: null };
  }
  if (m.smallRuns && (m.phase === 'ready' || m.phase === 'applied')) {
    // The row grid (run 12) is the flag's: flag off, a marked feature's card stays as it was (the flag-off golden).
    const grid = flagOn('shaperSmallRuns', doc);
    return grid && m.phase === 'ready' ? gridShip(doc, h, m, handlers) : smallRunsShip(doc, h, m, handlers, grid);
  }
  const root = h('div', `ask-card ask-mcard ask-shipcard is-${m.phase}`);
  root.setAttribute('data-ship-card', m.phase);
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', `Ship: ${m.title || ''}`);
  if (m.featureId) root.dataset.shipFeature = m.featureId;   // D20: the dialog finds the card again after it re-renders
  const head = h('div', 'ask-mcard-head');
  const title = h('span', 'ask-mcard-title', m.title || ''); title.title = m.title || '';
  head.append(h('span', 'ask-mcard-kind', m.phase === 'applied' ? 'Shipped' : 'Ship'), title);
  const body = h('div', 'ask-mcard-body');
  root.append(head, body);
  if (m.phase === 'applied') {
    const r = m.result || {};
    // The kind chip says Shipped: the line says how.
    const done = h('div', 'ask-shipcard-done', r.mode === 'one' ? 'As one PR' : 'As stacked PRs');
    if (r.prUrl) {
      const a = h('a', 'ask-shipcard-pr', VIEW_PR_LABEL);
      a.href = r.prUrl; a.target = '_blank'; a.rel = 'noopener';
      done.append(' · ', a);
    }
    body.appendChild(done);
    if (r.closed > 0) body.appendChild(h('div', 'ask-shipcard-closed', `Closed ${count(r.closed, 'draft', 'drafts')}`));
    if (r.release) body.appendChild(releaseLine(h, r.release));
    const a = ledgerOf(m);
    const ledger = a ? buildLedger(doc, h, a, { editing: false, root, changed: () => {} }) : null;
    if (ledger) body.append(...ledger.els);
    if (handlers.onAskChanges) body.appendChild(renderAskChanges(doc, { onSend: handlers.onAskChanges }).el);   // Shaper s5
    return { root, ledger };
  }
  // ready: the kind chip says Ship; the line is the facts.
  body.appendChild(h('div', 'ask-shipcard-stats', shipSummaryLine(m)));
  const why = shipReason(m.suggested, m.added);
  if (why) body.appendChild(h('div', 'ask-shipcard-why', why));
  const err = h('div', 'ask-card-err'); err.setAttribute('aria-live', 'polite');
  const a = ledgerOf(m);
  let create = null;
  let opening = false;
  const left = a ? h('span', 'ask-shipcard-left') : null;
  // One rule sets Create PR (3.B): disabled while it opens the dialog, a mark is saving, or a row is unmarked.
  const syncCreate = () => {
    if (!create) return;
    const n = ledger ? ledger.unmarked() : 0;
    create.disabled = opening || (ledger ? ledger.saving() : false) || n > 0;
    create.classList.toggle('btn-primary', n === 0);
    if (left) { left.textContent = n ? `Mark every requirement before you create the PR · ${n} left` : ''; left.hidden = !n; }
  };
  const ledger = a ? buildLedger(doc, h, a, { editing: true, onMark: handlers.onMark || (async () => ({ ok: false, error: 'Open the feature page to mark the requirements' })),
    err, root, changed: syncCreate }) : null;
  if (ledger) body.append(...ledger.els);
  if (handlers.onAskChanges) body.appendChild(renderAskChanges(doc, { onSend: handlers.onAskChanges }).el);     // Shaper s5
  root.appendChild(err);
  const actions = h('div', 'ask-mcard-actions');
  if (left) actions.appendChild(left);
  actions.appendChild(h('span', 'ask-card-actions-spacer'));
  const buttons = [];
  const button = (cls, text, act) => { const b = h('button', cls, text); b.type = 'button'; b.dataset.act = act; buttons.push(b); actions.appendChild(b); return b; };
  const lock = (on) => { for (const b of buttons) b.disabled = on; };
  if (handlers.onNotNow) {
    const nn = button('btn btn-sm btn-quiet ask-card-not-now', 'Not now', 'ship-not-now');
    nn.addEventListener('click', async () => {
      lock(true); err.textContent = '';
      try { await handlers.onNotNow(); } catch (e) { err.textContent = errorOf(e); lock(false); }
    });
  }
  create = button('btn btn-sm btn-primary', null, 'ship-create');
  create.append(icon(doc, 'pr-create', 14), h('span', null, CREATE_PR_LABEL));
  create.addEventListener('click', () => {
    if (create.disabled) return;
    err.textContent = '';
    if (!openShipDialog) { err.textContent = 'Open the feature page to create its PR'; return; }
    // D20: busy until the dialog is open (or the load failed), so a double click opens one dialog.
    opening = true; syncCreate();
    create.setAttribute('aria-busy', 'true');
    Promise.resolve().then(() => openShipDialog(m.featureId, { opener: create, card: root }))
      .catch((e) => { err.textContent = errorOf(e); })
      .finally(() => { opening = false; syncCreate(); create.removeAttribute('aria-busy'); });
  });
  root.appendChild(actions);
  syncCreate();
  return { root, ledger };
}

const pad2 = (n) => String(n).padStart(2, '0');
/** Feature D1: what a small-runs Not met / Dropped reason field asks. */
const REASON_HINT = { 'not-met': 'Why it is not met', dropped: 'Why it is dropped' };
/** Feature D1: the reasons being written, per feature (id → {mark, text}). Module-level, so a page or chat repaint that
 *  rebuilds the card keeps a half-typed reason and its field. */
const REASON_DRAFTS = new Map();
const draftsOf = (featureId) => { const k = String(featureId || ''); if (!REASON_DRAFTS.has(k)) REASON_DRAFTS.set(k, new Map()); return REASON_DRAFTS.get(k); };
const clock = (at) => { const d = at ? new Date(at) : null; return d && !Number.isNaN(d.getTime()) ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}` : ''; };
let srSeq = 0;
/** The Ship card's Effort row (the .rd-kv fact row): the feature's level and its outcome. */
function careRowOf(doc, h, sr) {
  const kv = h('dl', 'rd-kv ask-shipcard-care');
  const r = h('div', 'rd-kv-row'); r.dataset.fact = 'care';
  r.append(h('dt', 'rd-kv-k', careWord(doc)), h('dd', 'rd-kv-v', [sr.care.choice, sr.care.outcome].filter(Boolean).join(' · ')));
  kv.appendChild(r);
  return kv;
}

/** Show / Hide on a cut note: the note's text wraps in place (no fold(): a cut note's text stays visible); the focus
 *  stays on it. `open` is the set of the keys Show opened. */
function noteMoreButton(h, key, row, open) {
  const b = h('button', 'btn btn-sm btn-quiet'); b.type = 'button'; b.dataset.act = `ship-note-${key}-more`;
  const word = h('span', null);
  const chev = h('span', 'plan-chev', '›'); chev.setAttribute('aria-hidden', 'true');
  b.append(word, chev);
  const set = () => { const on = open.has(key); word.textContent = on ? 'Hide' : 'Show'; b.setAttribute('aria-expanded', String(on)); row.classList.toggle('is-open', on); };
  b.addEventListener('click', () => { if (open.has(key)) open.delete(key); else open.add(key); set(); });
  set();
  return b;
}

/** Slice 17 (D15, D16): the shipped card's "Verifier notes", read-only: one row per note of the latest check with its
 *  result word (noteResultWord), then one per follow-up no latest note holds. A latest note whose text is a follow-up reads its
 *  outcome and "Follow-up". A cut note gets Show; nothing else is a control. No section when there is no row. */
function shippedNotes(doc, h, sr, body) {
  const items = sr.findings && Array.isArray(sr.findings.items) ? sr.findings.items : [];
  const followUps = Array.isArray(sr.followUps) ? sr.followUps.filter((t) => typeof t === 'string') : [];
  const later = NOTE_ANSWERS.later.done;
  const rows = items.map((n, i) => {
    const outcome = noteResultWord(n);
    const note = outcome && outcome !== later && followUps.includes(n.text) ? `${outcome} · ${later}` : outcome;
    return { key: `n${i + 1}`, text: n.text, note, pass: noteSettled(n), mark: noteMarkName(n), run: addedRun(n) };
  });
  const latest = new Set(items.map((n) => n.text));
  followUps.forEach((t, i) => { if (!latest.has(t)) rows.push({ key: `f${i + 1}`, text: t, note: later, pass: true, mark: 'answered', run: null }); });
  if (!rows.length) return;
  const id = `ask-shipcard-sect-shipped-notes-${++srSeq}`;
  const sect = h('div', 'ask-shipcard-sect'); sect.setAttribute('role', 'group'); sect.setAttribute('aria-labelledby', id);
  const sh = h('div', 'ask-shipcard-sect-head'); sh.id = id;
  sh.append(h('span', null, 'Verifier notes'), ' ', h('span', 'ask-shipcard-sect-count', String(rows.length)));
  const l = h('div', 'plan-checks srows ask-shipcard-grid ask-shipcard-notes');
  // The outcome ends the row's control cell, after a cut note's Show, as the ready card's answered words do.
  const els = buildCheckRows(doc, { items: rows.map((r) => ({ label: r.text, pass: r.pass, ariaLabel: r.mark,
    action: h('div', 'ask-shipcard-ctl'), data: { note: r.key } })) });
  els.forEach((row, i) => {
    row.classList.add('is-note');
    row.querySelector('.plan-check-label').title = rows[i].text;
    if (!rows[i].note) return;
    const word = h('span', 'plan-check-detail', rows[i].note);
    if (rows[i].run != null) { word.title = fixRunTip(rows[i].run); word.setAttribute('aria-description', fixRunTip(rows[i].run)); }
    row.querySelector(':scope > .ask-shipcard-ctl').appendChild(word);
  });
  l.append(...els);
  sect.append(sh, l);
  body.appendChild(sect);
  // Which notes are cut, measured once in place; a cut row gets Show.
  const open = new Set();
  const measure = () => {
    if (!l.isConnected) return;
    for (const row of els) {
      const label = row.querySelector('.plan-check-label');
      const ctl = row.querySelector(':scope > .ask-shipcard-ctl');
      if (!label || !ctl || ctl.querySelector('button') || !cutByHeight(label)) continue;
      ctl.prepend(noteMoreButton(h, row.dataset.note, row, open));
    }
  };
  const win = doc.defaultView || globalThis;
  if (typeof win.ResizeObserver === 'function') new win.ResizeObserver(() => measure()).observe(l);
  if (typeof win.requestAnimationFrame === 'function') win.requestAnimationFrame(() => measure());
}

/**
 * Feature D1: a marked feature's Ship. The model's `smallRuns` (featureView's ship.smallRuns) is read, never recomputed:
 * the confirmed rows, each with the classic `.seg-sm` Met / Not met / Dropped picker (Not met and Dropped save once their
 * reason field has text), the fold of the rows the runs own, the Care row and the block reason (ready), or the PRs in
 * finish order with the Not met / Dropped lines (applied). A mark goes through `handlers.onConfirm(id, mark, reason)`; a
 * success repaints from the answer's `smallRuns`.
 */
function smallRunsShip(doc, h, m, handlers, grid = false) {
  let sr = m.smallRuns;
  const applied = m.phase === 'applied';
  const root = h('div', `ask-card ask-mcard ask-shipcard is-${m.phase} is-small-runs`);
  root.setAttribute('data-ship-card', m.phase);
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', `Ship: ${m.title || ''}`);
  if (m.featureId) root.dataset.shipFeature = m.featureId;
  const head = h('div', 'ask-mcard-head');
  head.appendChild(h('span', 'ask-mcard-kind', applied ? 'Shipped' : 'Ship'));
  if (!handlers.titleShown) { const title = h('span', 'ask-mcard-title', m.title || ''); title.title = m.title || ''; head.appendChild(title); }
  const body = h('div', 'ask-mcard-body');
  root.append(head, body);
  const careRow = () => careRowOf(doc, h, sr);
  const list = (cls, items) => { const l = h('div', `plan-checks srows ${cls}`); l.append(...buildCheckRows(doc, { items })); return l; };
  if (applied) {
    // Shipped as One: every run holds the same PR, so it is one row (the first run of each url), named by its runs.
    const one = m.shipMode === 'one';
    const withPr = sr.order.filter((o) => o.pr);
    const prs = one ? withPr.filter((o, i) => withPr.findIndex((x) => x.pr.url === o.pr.url) === i) : withPr;
    const labelOf = (o) => {
      const runs = one ? withPr.filter((x) => x.pr.url === o.pr.url).map((x) => x.index) : [o.index];
      return runs.length > 1 ? `runs ${Math.min(...runs)}–${Math.max(...runs)}` : `run ${o.index} · ${o.title}`;   // the head names the feature
    };
    if (!handlers.countShown) body.appendChild(h('div', 'ask-shipcard-done', `${count(prs.length, 'PR', 'PRs')} open`));
    body.appendChild(h('div', 'ask-shipcard-stats', one ? 'one PR holding every run'
      : sr.along === true ? 'stacked along the real branches' : 'a PR per run, stacked in the order runs finished'));
    body.appendChild(careRow());
    if (grid) shippedNotes(doc, h, sr, body);
    const gridCls = grid ? ' ask-shipcard-grid' : '';
    body.appendChild(list(`ask-shipcard-prs${gridCls}`, prs.map((o) => ({ id: `#${o.pr.number ?? ''}`, idCol: true, pass: true,
      label: labelOf(o), note: o.onto ? `onto #${o.onto}` : `into ${sr.base || ''}`.trim(), ariaLabel: 'open' }))));
    // The Not met / Dropped requirements, as rows under the PRs (the PR descriptions carry the same lines: unmetLines).
    // Small runs D3 (D5): with the server's `shown` (on the confirmed entry of the same id), its text is the note.
    const unmet = Array.isArray(sr.unmet) ? sr.unmet : [];
    const shownOf = (id) => (sr.confirmed || []).find((c) => c.id === id)?.shown || null;
    if (unmet.length) body.appendChild(list(`ask-shipcard-unmet${gridCls}`, unmet.map((u) => ({ id: u.id, idCol: true, label: u.text, pass: true, state: u.mark,
      ariaLabel: MARK_WORDS[u.mark].toLowerCase(), note: shownOf(u.id) ? shownOf(u.id).text : `${MARK_WORDS[u.mark]} · ${u.reason}` }))));
    const actions = h('div', 'ask-mcard-actions');
    actions.appendChild(h('span', 'ask-card-actions-spacer'));
    const view = h('button', 'btn btn-sm btn-quiet', VIEW_PRS_LABEL); view.type = 'button'; view.dataset.act = 'ship-view-prs';
    view.addEventListener('click', () => { const u = prs[0] && prs[0].pr.url; if (u && /^https?:\/\//.test(u) && doc.defaultView) doc.defaultView.open(u, '_blank', 'noopener'); });
    actions.appendChild(view);
    root.appendChild(actions);
    return { root, ledger: null };
  }
  const stats = h('div', 'ask-shipcard-stats'); const seq = ++srSeq;
  body.appendChild(stats);
  // Slice 5 (D7): before shipping, the runs whose work ships inside a listed run's PR, in the server's words (carriedLine).
  const carried = Array.isArray(sr.carried) ? sr.carried : [];
  if (carried.length) {
    const ul = h('ul', 'ask-shipcard-carried');
    for (const c of carried) { const li = h('li'); li.append(icon(doc, 'merge', 14), h('span', null, c.line)); ul.appendChild(li); }
    body.appendChild(ul);
  }
  const err = h('div', 'ask-card-err'); err.setAttribute('aria-live', 'polite');
  const whyId = `ask-shipcard-why-${seq}`; const stateId = `ask-shipcard-state-${seq}`;
  /** A line of `cls` holding `text`. R-comp-4 never breaks at its hyphens on a narrow screen: each requirement id is one
   *  unbreakable span. */
  const idLine = (cls, text) => {
    const line = h('div', cls);
    for (const part of String(text).split(/(\bR-[A-Za-z0-9]+-\d+\b)/)) {
      if (/^R-[A-Za-z0-9]+-\d+$/.test(part)) line.appendChild(h('span', 'ask-shipcard-id', part));
      else if (part) line.appendChild(doc.createTextNode(part));
    }
    return line;
  };
  let confirming = null;                                  // the id whose mark is being sent
  const drafts = draftsOf(m.featureId);                   // id → {mark, text}: Not met / Dropped picked, its reason not saved yet
  const confirmedEl = h('div');
  const ownedEl = h('div', 'srows ask-shipcard-owned');
  // Slice 8 (D12): one line per gap shipped as is, with its reason (the owned row's note keeps "gap accepted" only).
  const gapLines = (Array.isArray(sr.shippedGaps) ? sr.shippedGaps : []).map((g) => idLine('ask-shipcard-why ask-shipcard-gap', shippedGapLine(g)));
  // Slice 9 (D13): the Verifier's notes, one Acknowledge each; in the card only while there are notes.
  const notesEl = h('div', 'plan-checks srows ask-shipcard-notes');
  const careEl = h('div');
  const whyEl = h('div');
  body.append(confirmedEl, ownedEl, ...gapLines, careEl, whyEl);
  const actions = h('div', 'ask-mcard-actions');
  actions.appendChild(h('span', 'ask-card-actions-spacer'));
  const create = h('button', 'btn btn-sm', null); create.type = 'button'; create.dataset.act = 'ship-create';
  create.append(icon(doc, 'pr-create', 14), h('span', null, createPrLabel(sr.newPrs ?? sr.order.length)));
  actions.appendChild(create);
  root.append(err, actions);
  let opening = false;
  const noteOf = (c) => {
    const at = clock(c.at) ? ` · ${clock(c.at)}` : '';
    // Small runs D3 (D5): the server's one status: a waiting row its text, a marked one its word and the time.
    // Slice 7 (D4): a met row names you and the role (`confirmed by you · Design`), then the time.
    if (c.shown) return c.state === 'waiting' ? c.shown.text : `${c.mark === 'met' ? c.shown.text : c.shown.word}${at}`;
    if (c.state === 'waiting') return `confirmed by a person · ${c.roleLabel}`;
    if (c.mark === 'met') return `confirmed by ${c.roleLabel}${at}`;
    return `Marked ${MARK_WORDS[c.mark]} by you${at}`;
  };
  /** The classic ledger's picker (buildLedger): a `.seg-sm` group under the row, and the reason field while one is due. */
  const picker = (c) => {
    const wrap = h('div', 'ask-shipcard-mark');
    // firstOpenControl (slice 11): the open state as a property, so the card's markup stays as it was (flag-off golden).
    if (c.state === 'waiting' || c.state === 'needs-reason') wrap.__open = c.state;
    if (c.reason && !drafts.has(c.id)) wrap.appendChild(h('div', 'ask-shipcard-reason', c.reason));
    const seg = h('div', 'seg seg-sm');
    seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', `Mark ${c.id} as ${c.roleLabel}: ${c.text}`);
    const shown = drafts.has(c.id) ? drafts.get(c.id).mark : c.mark;
    for (const [mk, label] of MARKS) {
      const b = h('button', null, label); b.type = 'button'; b.dataset.act = `ship-mark-${c.id}-${mk}`;
      b.setAttribute('aria-pressed', String(shown === mk));
      b.disabled = !!confirming;
      b.addEventListener('click', () => pick(c, mk));
      seg.appendChild(b);
    }
    wrap.appendChild(seg);
    const d = drafts.get(c.id);
    const due = d ? d.mark : c.state === 'needs-reason' ? c.mark : null;
    if (due) {
      const input = h('input', 'input input-sm'); input.type = 'text'; input.maxLength = CONFIRM_REASON_MAX;
      input.dataset.act = `ship-mark-${c.id}-text`; input.placeholder = REASON_HINT[due];
      input.setAttribute('aria-label', `${c.id}: ${REASON_HINT[due].toLowerCase()}`);
      input.value = d && d.text != null ? d.text : c.mark === due && c.reason ? c.reason : '';
      input.addEventListener('input', () => { const cur = drafts.get(c.id); if (cur) cur.text = input.value; });
      input.disabled = !!confirming;
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commit(c, due, input); } });
      // Chromium blurs a focused node a repaint removes, while it is still connected: only a blur that leaves the
      // field in the document commits (the repaint's card keeps the draft through REASON_DRAFTS).
      input.addEventListener('blur', () => { queueMicrotask(() => commit(c, due, input)); });
      wrap.appendChild(input);
    }
    if (confirming === c.id) wrap.setAttribute('aria-busy', 'true');
    return wrap;
  };
  const paint = () => {
    const rows = buildCheckRows(doc, { items: sr.confirmed.map((c) => ({ id: c.id, idCol: true, label: c.text,
      pass: c.state === 'confirmed', ...(c.state === 'confirmed' && c.mark !== 'met' ? { state: c.mark } : {}), ...(c.shown ? { mark: c.shown.mark } : {}),
      ariaLabel: c.state === 'waiting' ? 'waiting' : c.mark === 'met' ? 'confirmed' : MARK_WORDS[c.mark].toLowerCase(), note: noteOf(c) })) });
    const out = [];
    sr.confirmed.forEach((c, i) => {
      if (c.state === 'waiting') rows[i].replaceChild(checkMark(doc, 'wait'), rows[i].querySelector('.plan-check-mark'));
      out.push(rows[i], picker(c));
    });
    const l = h('div', 'plan-checks srows ask-shipcard-confirmed'); l.append(...out);
    confirmedEl.replaceChildren(...(rows.length ? [l] : []));
    if (!ownedEl.firstChild && sr.owned.length) {
      const items = sr.owned.map((o) => (o.shown
        ? { id: o.id, idCol: true, label: o.text, pass: o.shown.mark === 'check', mark: o.shown.mark, ariaLabel: o.shown.word, note: o.shown.text,
          tip: `${o.id} · ${o.text} · ${o.shown.text}` }
        : { id: o.id, idCol: true, label: o.text, pass: true,
          note: `${o.run ? `run ${o.run}` : 'a run'} · ${o.status === 'gap-accepted' ? 'gap accepted' : 'holds'}` }));
      const fold = buildCheckFold(doc, { items }, grid ? 'Criteria' : 'Requirements', { text: () => `${items.length} checked by the runs' reviews and the Verifier` });
      ownedEl.append(fold.line, fold.rows);
    }
    const notes = sr.findings && Array.isArray(sr.findings.items) ? sr.findings.items : [];
    const noteRows = buildCheckRows(doc, { items: notes.map((n) => {
      const act = `ship-ack-${n.id}`;
      let action = null;
      if (!n.ack) {
        action = h('button', 'btn btn-sm', 'Acknowledge'); action.type = 'button'; action.dataset.act = act;
        action.disabled = !!confirming;
        action.addEventListener('click', () => acknowledge(n.id, act));
      }
      return { label: n.text, pass: !!n.ack, ariaLabel: n.ack ? 'acknowledged' : 'waiting',
        note: n.ack ? `acknowledged${clock(n.ack.at) ? ` · ${clock(n.ack.at)}` : ''}` : 'from the Verifier', ...(action ? { action } : {}) };
    }) });
    notes.forEach((n, i) => { if (!n.ack) noteRows[i].replaceChild(checkMark(doc, 'wait'), noteRows[i].querySelector('.plan-check-mark')); });
    notesEl.replaceChildren(...noteRows);
    if (!noteRows.length) notesEl.remove();
    else if (notesEl.parentNode !== body) body.insertBefore(notesEl, careEl);
    careEl.replaceChildren(careRow());
    const open = sr.findings && sr.findings.open > 0 ? sr.findings.open : 0;
    // The notes are all that blocks: the state line says so once and describes Create; no reason line repeats it.
    const notesOnly = !(sr.unowned && sr.unowned.length) && !!(sr.blocked && open && sr.reason === findingsReason(open));
    stats.textContent = sr.unowned && sr.unowned.length ? 'Waiting' : sr.blocked
      ? notesOnly ? findingsState(open) : 'Your turn: mark what only a person can' : m.prUnknown ? 'PR status unknown' : 'Ready to ship';
    // The id is set only while the state line describes Create, so every other card's markup stays as it was.
    if (notesOnly) stats.id = stateId; else stats.removeAttribute('id');
    if (notesOnly) {
      whyEl.replaceChildren();
      create.setAttribute('aria-describedby', stateId);
    } else if (sr.blocked && sr.reason) {
      const why = idLine('ask-shipcard-why', sr.reason); why.id = whyId;
      whyEl.replaceChildren(why);
      create.setAttribute('aria-describedby', whyId);
    } else { whyEl.replaceChildren(); create.removeAttribute('aria-describedby'); }
    create.disabled = opening || !!confirming || sr.blocked;
    create.classList.toggle('btn-primary', !sr.blocked);
  };
  /** The control `act` of this card, or of the card that replaced it (a repaint of the page or the chat card rebuilds it). */
  const findAct = (act) => (root.isConnected ? root : doc.querySelector(`[data-ship-feature="${m.featureId}"]`) || root)
    .querySelector(`[data-act="${act}"]`);
  function focusAct(act) { const el = findAct(act); if (el && el.isConnected && !el.disabled) el.focus(); }
  function pick(c, mk) {
    if (confirming) return;
    const act = `ship-mark-${c.id}-${mk}`;
    if (mk === 'met') { drafts.delete(c.id); if (c.mark === 'met') { paint(); focusAct(act); return; } send(c.id, mk, '', act); return; }
    // Not met / Dropped: the reason field opens (prefilled when it is the stored mark, to edit it).
    drafts.set(c.id, { mark: mk, text: null });
    paint();
    focusAct(`ship-mark-${c.id}-text`);
  }
  function commit(c, mk, input) {
    if (confirming || !input.isConnected) return;
    const text = input.value.replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (c.mark === mk && c.reason === text) { drafts.delete(c.id); paint(); focusAct(`ship-mark-${c.id}-${mk}`); return; }
    send(c.id, mk, text, `ship-mark-${c.id}-${mk}`);
  }
  async function send(id, mk, reason, act) {
    err.textContent = '';
    // Chromium blurs a disabled button: a page or chat repaint during the post gives the focus back here (featureFocusOf).
    root.dataset.focus = act;
    confirming = id;
    paint();
    let r;
    try { r = handlers.onConfirm ? await handlers.onConfirm(id, mk, reason) : { ok: false, error: 'Open the feature page to mark it' }; }
    catch (e) { r = { ok: false, error: errorOf(e) }; }
    confirming = null;
    delete root.dataset.focus;
    if (r && r.ok) { drafts.delete(id); if (r.smallRuns) sr = r.smallRuns; }
    else err.textContent = (r && r.error) || 'Something went wrong';
    paint();
    focusAct(r && r.ok ? act : drafts.has(id) ? `ship-mark-${id}-text` : act);
  }
  async function acknowledge(note, act) {
    if (confirming) return;
    err.textContent = '';
    root.dataset.focus = act;                               // Chromium blurs a disabled button (as `send` above)
    confirming = note;
    paint();
    let r;
    try { r = handlers.onAcknowledge ? await handlers.onAcknowledge(note) : { ok: false, error: 'Open the feature page to acknowledge it' }; }
    catch (e) { r = { ok: false, error: errorOf(e) }; }
    confirming = null;
    delete root.dataset.focus;
    if (r && r.ok) { if (r.smallRuns) sr = r.smallRuns; }
    else err.textContent = (r && r.error) || 'Something went wrong';
    paint();
    focusAct(act);
  }
  create.addEventListener('click', () => {
    if (create.disabled) return;
    err.textContent = '';
    if (!openShipDialog) { err.textContent = 'Open the feature page to create its PR'; return; }
    opening = true; paint();
    create.setAttribute('aria-busy', 'true');
    Promise.resolve().then(() => openShipDialog(m.featureId, { opener: create, card: root }))
      .catch((e) => { err.textContent = errorOf(e); })
      .finally(() => { opening = false; paint(); create.removeAttribute('aria-busy'); });
  });
  paint();
  return { root, ledger: null };
}

/**
 * Run 12 (brief F1–F4, F7–F10): a marked feature's ready Ship with the flag on, on one row grid. The title and Create PR
 * come from the shared stop description (describeStop(shipStop(shipCounts(sr)))); the count line and the section counts
 * from ship-stops.mjs. Three sections: To mark (each row's control in the row: Met / Not met / Dropped while open, "Met by
 * you" with a quiet Change once marked), Verifier notes (Acknowledge; Show / Hide while a note's one line is cut), and the
 * fold of the rows the runs and the Verifier check. Create PR is drawn by renderStopActions: off through aria-disabled,
 * with its reason as tooltip and aria-description, never `disabled`. Who marked and when lives in the row's tooltip only.
 */
function gridShip(doc, h, m, handlers) {
  let sr = m.smallRuns;
  const plain = m.plain === true;
  const root = h('div', 'ask-card ask-mcard ask-shipcard ask-shipcard-gridcard is-ready is-small-runs');
  root.setAttribute('data-ship-card', 'ready');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', `Ship: ${m.title || ''}`);
  if (m.featureId) root.dataset.shipFeature = m.featureId;
  const head = h('div', 'ask-mcard-head');
  head.appendChild(h('span', 'ask-mcard-kind', 'Ship'));
  if (!handlers.titleShown) { const title = h('span', 'ask-mcard-title', m.title || ''); title.title = m.title || ''; head.appendChild(title); }
  const body = h('div', 'ask-mcard-body');
  root.append(head, body);
  const seq = ++srSeq;
  const stats = h('div', 'ask-shipcard-stats');
  const countEl = h('div', 'ask-shipcard-count'); countEl.setAttribute('aria-live', 'polite');
  const section = (key, label) => {
    const sect = h('div', 'ask-shipcard-sect'); sect.setAttribute('role', 'group');
    const id = `ask-shipcard-sect-${key}-${seq}`;
    const sh = h('div', 'ask-shipcard-sect-head'); sh.id = id;
    const n = h('span', 'ask-shipcard-sect-count');
    sh.append(h('span', null, label), ' ', n);
    sect.setAttribute('aria-labelledby', id);
    const l = h('div', `plan-checks srows ask-shipcard-grid ask-shipcard-${key}`);
    sect.append(sh, l);
    return { sect, n, l };
  };
  const marks = section('confirmed', 'To mark');
  if (plain) marks.l.classList.add('is-plain');
  const notes = section('notes', 'Verifier notes');
  // J1: the sentence under the label, then J6's "Accept all {k}" before the count.
  const notesLead = h('p', 'ask-shipcard-sect-lead');
  notes.sect.insertBefore(notesLead, notes.l);
  const ownedEl = h('div', 'srows ask-shipcard-owned');
  const carried = Array.isArray(sr.carried) ? sr.carried : [];
  const carriedEl = carried.length ? h('ul', 'ask-shipcard-carried') : null;
  for (const c of carried) { const li = h('li'); li.append(icon(doc, 'merge', 14), h('span', null, c.line)); carriedEl.appendChild(li); }
  // Slice 8 (D12): one row per gap shipped as is, its sentence on the text column and "Your answer" in the control cell.
  const gaps = Array.isArray(sr.shippedGaps) ? sr.shippedGaps : [];
  const gapsEl = gaps.length ? h('div', 'plan-checks srows ask-shipcard-grid') : null;
  const gapRows = buildCheckRows(doc, { items: gaps.map(() => ({ label: '', pass: true, textWrap: true, action: h('span', 'ask-shipcard-ctl', 'Your answer') })) });
  gaps.forEach((g, i) => {
    const row = gapRows[i];
    row.classList.add('ask-shipcard-gap');
    row.querySelector('.plan-check-mark').remove();             // a sentence, not a check: no mark
    // R-comp-4 never breaks at its hyphens on a narrow screen: each requirement id is one unbreakable span.
    const label = row.querySelector('.plan-check-label');
    for (const part of String(shippedGapLine(g)).split(/(\bR-[A-Za-z0-9]+-\d+\b)/)) {
      if (/^R-[A-Za-z0-9]+-\d+$/.test(part)) label.appendChild(h('span', 'ask-shipcard-id', part));
      else if (part) label.appendChild(doc.createTextNode(part));
    }
    gapsEl.appendChild(row);
  });
  const careEl = h('div');
  const err = h('div', 'ask-card-err'); err.setAttribute('aria-live', 'polite');
  const actionsEl = h('div');
  body.append(stats, countEl, marks.sect, notes.sect, ownedEl, ...(carriedEl ? [carriedEl] : []), ...(gapsEl ? [gapsEl] : []), careEl);
  root.append(err, actionsEl);

  let confirming = null;                                  // the id (requirement or note) whose answer is being sent
  let opening = false;                                    // the Create PR dialog is opening
  const drafts = draftsOf(m.featureId);                   // id → {mark, text}: Not met / Dropped picked, its reason not saved yet
  const changing = new Set();                             // marked rows whose group Change reopened
  const cut = new Set();                                  // notes whose one line is cut (measured)
  const openNotes = new Set();                            // notes Show opened
  const reopened = new Set();                             // answered notes whose Change reopened the group
  let savingAt = 0;                                       // the position of the note whose answer is being sent
  let adding = false;                                     // slice 16: the fix runs are being added
  let working = false;                                    // slice 16 (D15): fix runs were added; off until the next repaint
  let acceptingAll = false;                               // J6: while Accept all sends its accepts, the count of its click
  const nameOf = (c) => (plain ? c.text : c.id);
  /** The hollow wait mark in place of the row's ✕, keeping the mark's name. */
  const waitMark = (row) => {
    const old = row.querySelector('.plan-check-mark'); const w = checkMark(doc, 'wait');
    w.setAttribute('aria-label', old.getAttribute('aria-label'));
    row.replaceChild(w, old);
  };
  let create = null; let actSig = null;

  const markRow = (c, row) => {
    row.classList.add('ask-shipcard-mark');
    // firstOpenControl (slice 11): the open state as a property of the row.
    if (c.state === 'waiting' || c.state === 'needs-reason') { row.__open = c.state; row.title = c.text || ''; }
    if (c.state === 'confirmed' && c.mark) row.title = `${c.text} · ${MARK_WORDS[c.mark]} by you${clock(c.at) ? ` · ${clock(c.at)}` : ''}`;
    const ctl = row.querySelector(':scope > .ask-shipcard-ctl');
    const d = drafts.get(c.id);
    const open = c.state !== 'confirmed' || !!d || changing.has(c.id);
    if (open) {
      const seg = h('div', 'seg seg-sm');
      seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', `Mark ${nameOf(c)}`);
      const shown = d ? d.mark : c.mark;
      for (const [mk, label] of MARKS) {
        const b = h('button', null, label); b.type = 'button'; b.dataset.act = `ship-mark-${c.id}-${mk}`;
        b.setAttribute('aria-pressed', String(shown === mk));
        b.disabled = !!confirming;
        b.addEventListener('click', () => pick(c, mk));
        seg.appendChild(b);
      }
      seg.addEventListener('keydown', (e) => { if (e.key === 'Escape' && c.state === 'confirmed') { e.preventDefault(); e.stopPropagation(); close(c); } });
      ctl.appendChild(seg);
    } else {
      const change = h('button', 'btn btn-sm btn-quiet', 'Change'); change.type = 'button';
      change.dataset.act = `ship-mark-${c.id}-change`;
      change.setAttribute('aria-label', `Change the mark of ${nameOf(c)}`);
      change.disabled = !!confirming;
      change.addEventListener('click', () => reopen(c));
      ctl.append(h('span', 'ask-shipcard-by', `${MARK_WORDS[c.mark]} by you`), change);
    }
    const due = d ? d.mark : c.state === 'needs-reason' ? c.mark : null;
    if (due) {
      const input = h('input', 'input input-sm'); input.type = 'text'; input.maxLength = CONFIRM_REASON_MAX;
      input.dataset.act = `ship-mark-${c.id}-text`; input.placeholder = REASON_HINT[due];
      input.setAttribute('aria-label', `${nameOf(c)}: ${REASON_HINT[due].toLowerCase()}`);
      input.value = d && d.text != null ? d.text : c.mark === due && c.reason ? c.reason : '';
      input.disabled = !!confirming;
      input.addEventListener('input', () => { const cur = drafts.get(c.id); if (cur) cur.text = input.value; });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); commit(c, due, input); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); input.__dropped = true; dropDraft(c, due); }
      });
      // Chromium blurs a focused node a repaint removes, while it is still connected: only a blur that leaves the
      // field in the document commits (the repaint's card keeps the draft through REASON_DRAFTS).
      input.addEventListener('blur', () => { queueMicrotask(() => commit(c, due, input)); });
      row.appendChild(input);
    } else if (c.reason) row.appendChild(h('div', 'ask-shipcard-reason', c.reason));
    if (confirming === c.id) row.setAttribute('aria-busy', 'true');
  };

  /** Slice 15 (D9) and J3–J7: a note's row. Its three answers sit in their own pick cell, the pick pressed, while no fix
   *  run of the check is added (D8); once one is added, an answered row shows its result word and a quiet Change, and a
   *  note whose run is added shows its word only. The result word ends the control cell, after Show. `i` is the note's
   *  1-based position. */
  const noteRow = (n, row, i, anyAdded) => {
    row.classList.add('is-note');
    if (openNotes.has(n.id)) row.classList.add('is-open');
    row.querySelector('.plan-check-label').title = n.text;
    const answer = answerOf(n);
    const done = answerDone(n);
    const run = addedRun(n);                                         // slice 16: its run is added, so the answer stays
    if (answer) row.title = `${n.text} · ${done}${run != null ? ` · ${fixRunTip(run)}` : ''}${n.ack && clock(n.ack.at) ? ` · ${clock(n.ack.at)}` : ''}`;
    if (!noteSettled(n)) { waitMark(row); row.__noteOpen = answer === 'fix' ? 'fix' : 'answer'; }   // slice 22 (D8)
    const ctl = row.querySelector(':scope > .ask-shipcard-ctl');
    if (cut.has(n.id) || openNotes.has(n.id)) ctl.appendChild(moreButton(n, row));
    const word = done ? h('span', 'ask-shipcard-by', done) : null;
    if (word && run != null) { word.title = fixRunTip(run); word.setAttribute('aria-description', fixRunTip(run)); }
    if (word) ctl.appendChild(word);
    if (run != null) return;
    if (!answer || !anyAdded || reopened.has(n.id)) {
      const pick = h('div', 'ask-shipcard-pick');
      const seg = h('div', 'seg seg-sm');
      seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', answerGroupName(i));
      for (const [value, a] of Object.entries(NOTE_ANSWERS)) {
        const b = h('button', null, a.label); b.type = 'button'; b.dataset.act = answerAct(n.id, value);
        b.setAttribute('aria-pressed', String(answer === value));
        // D10: one Tab stop per group, the pressed answer, else the first.
        b.tabIndex = (answer ? answer === value : value === 'accept') ? 0 : -1;
        const tip = confirming ? savingTip(savingAt) : a.tip;
        b.title = tip; b.setAttribute('aria-description', tip);
        if (confirming) b.setAttribute('aria-disabled', 'true');
        b.addEventListener('click', () => answerPick(n, value, i));
        seg.appendChild(b);
      }
      seg.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          if (!reopened.has(n.id)) return;
          e.preventDefault(); e.stopPropagation(); closeAnswer(n.id); return;
        }
        rove(seg, e);
      });
      pick.appendChild(seg);
      row.appendChild(pick);
    } else {
      const change = h('button', 'btn btn-sm btn-quiet', 'Change'); change.type = 'button';
      change.dataset.act = answerAct(n.id, 'change');
      change.setAttribute('aria-label', changeLabel(i));
      change.title = CHANGE_TIP; change.setAttribute('aria-description', CHANGE_TIP);
      if (confirming) change.setAttribute('aria-disabled', 'true');
      change.addEventListener('click', () => reopenAnswer(n, answer));
      ctl.appendChild(change);
    }
    if (confirming === n.id) row.setAttribute('aria-busy', 'true');
  };
  /** D10: the arrow keys move the focus inside a group, wrapping (Right and Down next, Left and Up back); Home and End jump
   *  to the ends. The same keys at every width. Moving the focus picks nothing. */
  function rove(seg, e) {
    const buttons = [...seg.querySelectorAll('button')];
    const at = buttons.indexOf(e.target);
    if (at < 0) return;
    const last = buttons.length - 1;
    const to = { ArrowRight: at === last ? 0 : at + 1, ArrowDown: at === last ? 0 : at + 1,
      ArrowLeft: at === 0 ? last : at - 1, ArrowUp: at === 0 ? last : at - 1, Home: 0, End: last }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    buttons.forEach((b, j) => { b.tabIndex = j === to ? 0 : -1; });
    buttons[to].focus();
  }
  /** Show / Hide: the note's text wraps in place (no fold(): a cut note's text stays visible); the focus stays on it. */
  function moreButton(n, row) { return noteMoreButton(h, n.id, row, openNotes); }
  /** Which notes are cut (J2: taller than their two lines): measured after insertion and whenever the notes list changes
   *  width. An open note keeps Show. */
  function measure() {
    if (!notes.l.isConnected) return;
    let changed = false;
    for (const row of notes.l.querySelectorAll(':scope > [data-note]')) {
      const id = row.dataset.note;
      if (!id || openNotes.has(id)) continue;
      const isCut = cutByHeight(row.querySelector('.plan-check-label'));
      if (isCut !== cut.has(id)) { changed = true; if (isCut) cut.add(id); else cut.delete(id); }
    }
    if (changed) { const a = doc.activeElement; const act = a && notes.l.contains(a) ? a.dataset.act : null; paintNotes(); if (act) focusAct(act); }
  }
  const win = doc.defaultView || globalThis;
  const raf = typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null;
  if (typeof win.ResizeObserver === 'function') new win.ResizeObserver(() => measure()).observe(notes.l);
  if (raf) raf(() => measure());

  const noteItems = () => (sr.findings && Array.isArray(sr.findings.items) ? sr.findings.items : []);
  /** J6: the notes with no answer yet, in list order. */
  const unansweredNotes = () => noteItems().filter((n) => n && !answerOf(n));
  const paintNotes = () => {
    const items = noteItems();
    const anyAdded = items.some((n) => addedRun(n) != null);
    const rows = buildCheckRows(doc, { items: items.map((n) => ({ label: n.text, pass: noteSettled(n),
      ariaLabel: noteMarkName(n), action: h('div', 'ask-shipcard-ctl'), data: { note: n.id } })) });
    items.forEach((n, i) => noteRow(n, rows[i], i + 1, anyAdded));
    notes.l.replaceChildren(...rows);
    notes.sect.hidden = !rows.length;
    if (!rows.length) notes.sect.remove();
    else if (notes.sect.parentNode !== body) body.insertBefore(notes.sect, ownedEl);
    notesLead.textContent = `The Verifier left ${count(items.length, 'note', 'notes')}. Say what happens to each before you ship.`;
    const had = doc.activeElement;
    const hadAll = !!had && had.dataset && had.dataset.act === ACCEPT_ALL;
    const old = notes.sect.querySelector(`[data-act="${ACCEPT_ALL}"]`);
    const k = unansweredNotes().length;
    if (k > 1 || (acceptingAll && k > 0)) {
      const b = h('button', 'btn btn-sm btn-quiet', `Accept all ${acceptingAll || k}`); b.type = 'button'; b.dataset.act = ACCEPT_ALL;
      b.title = ACCEPT_ALL_TIP;
      if (acceptingAll || confirming) b.setAttribute('aria-disabled', 'true');
      b.addEventListener('click', () => acceptAllNotes());
      if (old) old.replaceWith(b); else notes.n.before(b);
      if (hadAll) b.focus();
    } else if (old) old.remove();
    notes.n.textContent = shipSectionCount('note', shipCounts(sr).notes, items.length);
  };

  const describe = () => {
    const counts = shipCounts(sr);
    // J5 (D12): the Then line names the notes that go into the pull request.
    const followUps = noteItems().filter((n) => n && answerOf(n) === 'later').length;
    // Slice 12 (H9): the grid Ship is a marked feature's with the flag on, so its marks are counted as criteria.
    const d = describeStop(shipStop({ ...counts, followUps }), { plain, criteria: true });
    // Decision 4: Create is never on while the server says blocked; the case the description does not know (an
    // unowned requirement) keeps "Waiting" with the server's reason.
    // Slice 16 (D9): the notes reason of a ledger whose only open notes are fix runs to add does not turn the add off.
    const fixOnly = counts.fixToAdd > 0 && sr.reason === findingsReason(sr.findings?.open);
    const held = sr.blocked && !fixOnly;
    const off = d.offReason || (held ? sr.reason || 'Waiting' : null);
    return { counts, d: { ...d, title: d.offReason || !held ? d.title : 'Waiting', offReason: off } };
  };

  const paint = () => {
    const { counts, d } = describe();
    stats.textContent = d.title;
    const line = shipCountLine({ marks: counts.marks, notes: counts.notes, fixToAdd: counts.fixToAdd, fixAdded: counts.fixAdded,
      followUps: sr.followUps?.length || 0 });
    if (countEl.textContent !== line) countEl.textContent = line;   // set only when it changes: a repaint announces nothing
    const confirmed = Array.isArray(sr.confirmed) ? sr.confirmed : [];
    const rows = buildCheckRows(doc, { items: confirmed.map((c) => ({
      ...(plain ? { textWrap: true } : { id: c.id, idCol: true }), label: c.text,
      icon: { name: ROLE_ICONS[perspectiveOfRole(c.role)] || NO_ROLE_ICON, label: c.roleLabel || 'No role' },
      pass: c.state === 'confirmed', ...(c.state === 'confirmed' && c.mark !== 'met' ? { state: c.mark } : {}), ...(c.shown ? { mark: c.shown.mark } : {}),
      ariaLabel: c.state === 'waiting' ? 'waiting' : c.mark === 'met' ? 'confirmed' : MARK_WORDS[c.mark].toLowerCase(),
      action: h('div', 'ask-shipcard-ctl') })) });
    confirmed.forEach((c, i) => {
      if (c.state === 'waiting') waitMark(rows[i]);
      markRow(c, rows[i]);
    });
    marks.l.replaceChildren(...rows);
    if (!rows.length) marks.sect.remove();
    marks.n.textContent = shipSectionCount('mark', counts.marks, confirmed.length);
    paintNotes();
    if (!ownedEl.firstChild && sr.owned.length) {
      const items = sr.owned.map((o) => (o.shown
        ? { id: o.id, idCol: true, label: o.text, pass: o.shown.mark === 'check', mark: o.shown.mark, ariaLabel: o.shown.word, note: o.shown.text,
          tip: `${o.id} · ${o.text} · ${o.shown.text}` }
        : { id: o.id, idCol: true, label: o.text, pass: true,
          note: `${o.run ? `run ${o.run}` : 'a run'} · ${o.status === 'gap-accepted' ? 'gap accepted' : 'holds'}` }));
      const fold = buildCheckFold(doc, { items }, 'Criteria', { text: () => 'Checked by the runs and the Verifier' });
      fold.rows.classList.add('ask-shipcard-grid');
      fold.line.appendChild(h('span', 'ask-shipcard-sect-count', shipSectionCount('checked', 0, items.length)));
      ownedEl.append(fold.line, fold.rows);
    }
    careEl.replaceChildren(careRowOf(doc, h, sr));
    paintActions(d);
  };
  /** The actions row, rebuilt only when its words change; a focused Create keeps the focus on the new one. */
  function paintActions(d0) {
    // Slice 16 (D11, D15): busy while the fix runs are added, then off while they are built.
    const busy = adding ? FIX_TEXT.adding : working ? FIX_TEXT.working : null;
    const d = busy ? { ...d0, offReason: busy } : d0;
    const fix = !!d.main && d.main.value === 'fix-runs';
    const sig = JSON.stringify([d.title, d.main && d.main.label, d.then, d.offReason]);
    if (sig === actSig) return;
    actSig = sig;
    const had = !!create && doc.activeElement === create;
    const row = renderStopActions(doc, d, { onMain: () => (fix ? addFixRuns() : openCreate()) });
    create = row.querySelector('.stopa-main');
    create.dataset.act = fix ? 'ship-fix-runs' : 'ship-create';
    if (!fix) create.prepend(icon(doc, 'pr-create', 14));
    // One primary per page: an off Create is not it (the state line's button is).
    if (d.offReason) create.classList.remove('btn-primary');
    actionsEl.replaceChildren(row);
    if (had) create.focus();
  }
  /** Slice 16 (D11): the add of the fix runs, busy through aria-disabled with the focus kept on the main button; then the
   *  card repaints from the reply (off while a fresh add's runs are built), or shows the refusal in the error line. */
  async function addFixRuns() {
    if (!create || create.getAttribute('aria-disabled') === 'true' || confirming || opening || adding) return;
    err.textContent = '';
    adding = true;
    paint();
    let r;
    try { r = handlers.onAddFixRuns ? await handlers.onAddFixRuns() : { ok: false, error: 'Open the feature page to add the fix runs' }; }
    catch (e) { r = { ok: false, error: errorOf(e) }; }
    adding = false;
    if (r && r.ok) {
      if (r.smallRuns) sr = r.smallRuns;
      if (Array.isArray(r.added) && r.added.length) working = true;
    } else err.textContent = (r && r.error) || 'Something went wrong';
    paint();
  }
  function openCreate() {
    if (!create || create.getAttribute('aria-disabled') === 'true' || confirming || opening) return;
    err.textContent = '';
    if (!openShipDialog) { err.textContent = 'Open the feature page to create its PR'; return; }
    // D20: busy until the dialog is open (or the load failed), so a double click opens one dialog; never disabled.
    const b = create;
    opening = true; b.setAttribute('aria-busy', 'true');
    Promise.resolve().then(() => openShipDialog(m.featureId, { opener: b, card: root }))
      .catch((e) => { err.textContent = errorOf(e); })
      .finally(() => { opening = false; b.removeAttribute('aria-busy'); });
  }

  /** The control `act` of this card, or of the card that replaced it (a repaint of the page or the chat card rebuilds it). */
  const findAct = (act) => [...(root.isConnected ? root : shipCardOf(doc, m.featureId) || root)
    .querySelectorAll('[data-act]')].find((e) => e.dataset.act === act) || null;
  const focusAct = (...acts) => {
    for (const act of acts) { const el = act && findAct(act); if (el && el.isConnected && !el.disabled) { el.focus(); return true; } }
    return false;
  };
  const changeAct = (id) => `ship-mark-${id}-change`;
  const answerAct = (id, value) => `ship-answer-${id}-${value}`;
  const markAct = (id, mk) => `ship-mark-${id}-${mk}`;
  function reopen(c) {
    if (confirming) return;
    changing.add(c.id);
    paint();
    focusAct(markAct(c.id, c.mark || 'met'), markAct(c.id, 'met'));
  }
  /** Leave an open Change with nothing saved: the row returns to its saved state, the focus to Change. */
  function close(c) {
    changing.delete(c.id); drafts.delete(c.id);
    paint();
    focusAct(changeAct(c.id));
  }
  /** Escape in the reason field: the draft goes; the focus goes to the picked mark, or to Change on a row marked before. */
  function dropDraft(c, mk) {
    drafts.delete(c.id);
    if (c.state === 'confirmed') { close(c); return; }
    paint();
    focusAct(markAct(c.id, mk));
  }
  function pick(c, mk) {
    if (confirming) return;
    const d = drafts.get(c.id);
    if (c.state === 'confirmed' && c.mark === mk && !d) { close(c); return; }
    if (mk === 'met') { drafts.delete(c.id); send(c.id, mk, '', markAct(c.id, mk)); return; }
    if (d && d.mark === mk) { focusAct(`ship-mark-${c.id}-text`); return; }
    // Not met / Dropped: the reason field opens (prefilled when it is the stored mark, to edit it).
    drafts.set(c.id, { mark: mk, text: null });
    paint();
    focusAct(`ship-mark-${c.id}-text`);
  }
  function commit(c, mk, input) {
    if (confirming || !input.isConnected || input.__dropped) return;
    const text = input.value.replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (c.state === 'confirmed' && c.mark === mk && c.reason === text) { close(c); return; }
    send(c.id, mk, text, markAct(c.id, mk));
  }
  async function send(id, mk, reason, act) {
    err.textContent = '';
    // Chromium blurs a disabled button: a page or chat repaint during the post gives the focus back here (featureFocusOf).
    root.dataset.focus = changeAct(id);
    confirming = id;
    paint();
    let r;
    try { r = handlers.onConfirm ? await handlers.onConfirm(id, mk, reason) : { ok: false, error: 'Open the feature page to mark it' }; }
    catch (e) { r = { ok: false, error: errorOf(e) }; }
    confirming = null;
    delete root.dataset.focus;
    const ok = !!(r && r.ok);
    if (ok) { drafts.delete(id); changing.delete(id); if (r.smallRuns) sr = r.smallRuns; }
    else err.textContent = (r && r.error) || 'Something went wrong';
    paint();
    if (ok) focusAct(changeAct(id), act);
    else focusAct(drafts.has(id) ? `ship-mark-${id}-text` : act, act, changeAct(id));
  }
  /** Change: the group opens again with the current answer pressed and focused. */
  function reopenAnswer(n, answer) {
    if (confirming) return;
    reopened.add(n.id);
    paint();
    focusAct(answerAct(n.id, answer));
  }
  /** Escape on a reopened group: back to the answered row, nothing sent, the focus on Change. */
  function closeAnswer(note) {
    reopened.delete(note);
    paint();
    focusAct(answerAct(note, 'change'));
  }
  /** D8: picking the pressed answer posts nothing (on a group Change reopened, it closes it). */
  function answerPick(n, value, i) {
    if (confirming || acceptingAll) return;
    if (answerOf(n) === value) { if (reopened.has(n.id)) closeAnswer(n.id); return; }
    sendAnswer(n.id, value, i);
  }
  /** The Tab stop of the first group drawn among `rows` (note rows), or null. */
  const groupStop = (rows) => {
    for (const r of rows) { const b = r && r.querySelector('[role="group"] button[tabindex="0"]'); if (b) return b; }
    return null;
  };
  /** J6 (D7): one accept per note that had no answer at the click, in list order, one at a time; each is re-checked
   *  against the latest card before it is sent. The first refusal stops the rest and shows in the error line. Then the
   *  focus goes to the first row's group, or after a refusal stays on Accept all (else the first unanswered group). */
  async function acceptAllNotes() {
    if (confirming || acceptingAll || adding || opening) return;
    const ids = unansweredNotes().map((n) => n.id);
    if (ids.length < 2) return;
    err.textContent = '';
    acceptingAll = ids.length;                              // the label keeps the click's count while it runs
    root.dataset.focus = ACCEPT_ALL;
    let error = null;
    for (const id of ids) {
      const at = noteItems().findIndex((n) => n && n.id === id);
      if (at < 0 || answerOf(noteItems()[at])) continue;
      confirming = id; savingAt = at + 1;
      paint();
      let r;
      try { r = handlers.onAnswer ? await handlers.onAnswer(id, 'accept', { onlyIfUnanswered: true }) : { ok: false, error: 'Open the feature page to answer it' }; }
      catch (e) { r = { ok: false, error: errorOf(e) }; }
      confirming = null;
      if (r && r.ok) { if (r.smallRuns) sr = r.smallRuns; continue; }
      if (r && r.code === 'ANSWERED') continue;   // answered elsewhere since this card last heard: that answer stays
      error = (r && r.error) || 'Something went wrong';
      break;
    }
    acceptingAll = false;
    delete root.dataset.focus;
    if (error) err.textContent = error;
    paint();
    const rows = [...notes.l.querySelectorAll(':scope > [data-note]')];
    if (!error) { const b = groupStop(rows.slice(0, 1)) || groupStop(rows); if (b) b.focus(); return; }
    if (focusAct(ACCEPT_ALL)) return;
    const open = new Set(unansweredNotes().map((n) => n.id));
    const b = groupStop(rows.filter((r) => open.has(r.dataset.note)));
    if (b) b.focus();
  }
  /** Busy through aria-disabled (still focusable, never `disabled`), the focus kept on the pressed answer; then the
   *  answered row's Change, or the pressed answer again with the refusal in the error line. */
  async function sendAnswer(note, value, i) {
    err.textContent = '';
    const act = answerAct(note, value);
    root.dataset.focus = act;                               // a page or chat repaint during the post gives the focus back here
    confirming = note; savingAt = i;
    paint();
    focusAct(act);
    let r;
    try { r = handlers.onAnswer ? await handlers.onAnswer(note, value) : { ok: false, error: 'Open the feature page to answer it' }; }
    catch (e) { r = { ok: false, error: errorOf(e) }; }
    confirming = null;
    delete root.dataset.focus;
    const ok = !!(r && r.ok);
    if (ok) { reopened.delete(note); if (r.smallRuns) sr = r.smallRuns; }
    else err.textContent = (r && r.error) || 'Something went wrong';
    paint();
    if (ok) focusAct(answerAct(note, 'change'), act, `ship-note-${note}-more`);
    else focusAct(act, answerAct(note, 'change'));
  }
  paint();
  return { root, ledger: null };
}

const ACCEPT_ALL = 'ship-notes-accept-all';
const ACCEPT_ALL_TIP = `Sets every note without an answer to ${NOTE_ANSWERS.accept.label}`;

function releaseLine(h, rel) {
  if (rel.url) {
    const d = h('div', 'ask-shipcard-rel', `Draft release ${rel.version} · `);
    const a = h('a', null, 'open it'); a.href = rel.url; a.target = '_blank'; a.rel = 'noopener';
    d.appendChild(a);
    return d;
  }
  if (rel.error) return h('div', 'ask-shipcard-rel is-failed', `Draft release ${rel.version} failed: ${rel.error}`);
  return h('div', 'ask-shipcard-rel', `Release ${rel.version} · draft after merge`);
}

/** The chat card (registerChatCard('ship', …)): verbs go to POST /api/ask/threads/:id/cards/:cardId. Marks are saved
 *  through saveAcceptance; the server writes them into this block, which `blockChanged` takes in place. */
export function buildShipChatCard(block, ctx) {
  const c = block.card || {};
  const phase = block.state === 'applied' ? 'applied' : block.state === 'declined' ? 'declined' : 'ready';
  const say = (t) => { if (ctx && typeof ctx.announce === 'function') ctx.announce(t); };
  const save = typeof ctx.saveAcceptance === 'function' ? ctx.saveAcceptance : saveAcceptance;
  const ledgerOn = !!c.acceptance;
  const { root, ledger } = shipCard(ctx.doc, { phase, featureId: c.featureId, title: c.title, runs: c.runs, files: c.files, added: c.added,
    deleted: c.deleted, suggested: c.suggested, result: c.result || null, ...(ledgerOn ? { acceptance: c.acceptance } : {}) }, {
    onNotNow: async () => { await ctx.postCard(block, { verb: 'not-now' }); say('Ship card dismissed'); },
    ...(typeof ctx.postChanges === 'function' ? { onAskChanges: (t) => ctx.postChanges({ featureId: c.featureId }, t) } : {}),
    onMark: (entries) => save(c.featureId, entries),
  });
  const rest = (card) => JSON.stringify({ ...(card || {}), acceptance: undefined });
  const handle = ledger ? {
    // Only a new ledger is taken in place (the card keeps its focus); any other change rebuilds the card.
    blockChanged(next) {
      if (next.state !== block.state || rest(next.card) !== rest(c)) throw new Error('the ship card changed');
      ledger.adopt(next.card && next.card.acceptance);
    },
  } : null;
  return { el: root, ...(handle ? { handle } : {}) };
}
