// ui/public/shape/feature-actions.mjs — Shaper s3: the feature card's controls. One painter for the Chat feature card and
// the one feature card (Plans tab, group page): Pause · Stop on the run in flight, Resume · Re-plan the rest once the
// feature halted, and the ⋯ menu (Re-plan the rest · Cancel the rest · Ask before each run · Open the plan).
// Ask before each run is the approve-each switch (shape_features.approve_each); a run it holds shows one Needs you row with
// Start now (Run now on the held ticket).
import { toggleMenu } from '../workflows/menu.mjs';
import { icon } from '../icons.mjs';
import { paintStatusDot } from '../status-dot.mjs';
import { ACTION_LABEL, RUN_STATES } from '../../../src/shared/run-model.mjs';
import { resumeLabel, heldResumeNote, heldResumeTitle } from '../../../src/shared/shape/run-status.mjs';
import { describeStop, heldRunStop, stoppedRunStop } from '../../../src/shared/shape/stop-description.mjs';
import { verifierStoppedStop, verifierWhy } from '../../../src/shared/shape/verifier.mjs';
import { criteriaOn } from './effort-word.mjs';
import { stepHead } from './step-card.mjs';
import { renderStopActions } from './stop-anatomy.mjs';

const LIVE = new Set(['starting', 'running', 'pausing']);
export const FAILED = 'That did not work. Try again.';
export const REPLAN_CONFIRM = Object.freeze({ title: 'Re-plan the rest', confirmLabel: 'Re-plan',
  message: 'The waiting runs are canceled and Worca plans what is left from the last finished run.' });
export const CANCEL_CONFIRM = Object.freeze({ title: 'Cancel the rest', confirmLabel: 'Cancel the rest', danger: true,
  message: 'The runs that have not started are canceled. A running run keeps running.' });

/** Slice 8 (Decision 7): a marked feature with the flag on describes its held and stopped runs as stops. The server sets
 *  `asks` (possibly []) only then (features.mjs). */
export function describesRunStops(view) { return Array.isArray(view?.asks); }

/** Slice 8: a failed line's resume facts in the controls `c`: the halted run's resumeAfter / resumeHeld, {} for another
 *  run (stop-list.mjs `deps.resumeOf`). */
export function haltedResumeOf(c, index) {
  if (!c || !c.haltedRun || c.haltedRun.index !== index) return {};
  return { resumeAfter: Number.isInteger(c.resumeAfter) ? c.resumeAfter : null, resumeHeld: Number.isInteger(c.resumeHeld) ? c.resumeHeld : null };
}

/** Slice 8: the hosts that draw a described held or stopped stop, each with its repaint: a change of the lead's wording
 *  repaints them once (app.js repaintOpenStops). A host that leaves the page, or draws none, drops out. */
const STOP_HOSTS = new Map();
export function noteStopHost(host, repaint) {
  for (const h of STOP_HOSTS.keys()) if (!h.isConnected) STOP_HOSTS.delete(h);   // a host that left the page drops out
  if (repaint) STOP_HOSTS.set(host, repaint); else STOP_HOSTS.delete(host);
}
export function repaintStopHosts() {
  for (const [host, repaint] of [...STOP_HOSTS]) {
    if (host.isConnected) repaint(); else STOP_HOSTS.delete(host);
  }
}

/** Slice 8: the controls `c` draw their halted run as the described stopped stop (Resume and Re-plan the rest), so a
 *  host whose own footer offers Resume leaves it out there (app.js, the feature page). */
export function drawsStoppedStop(c) {
  return !!(c && c.describe && c.active && c.halted && stoppedRunStop(c.haltedRun, c));
}

/** Run 10 (D7): the controls `c` draw their halted Verifier check as the described Verifier stopped stop, so a host
 *  whose own footer offers Resume leaves it out there. */
export function drawsVerifierStop(c) {
  return !!(c && c.describe && c.active && c.verifyHalted);
}

/** The held run's, the stopped run's and the halted Verifier's description in the controls `c` (null: today's row or
 *  footer). */
function describedOf(c, deps, { stopOpen, resumeListed, omit }) {
  if (!c || !c.describe || !c.active || stopOpen) return { held: null, stopped: null, verifier: null };
  // Slice 12 (D2): `describe` is set only on a marked feature: the live flag AND that marker.
  const criteria = criteriaOn(undefined, !!c.describe);
  const ctx = (index) => ({ plain: !!deps.plain, runTitle: typeof deps.runTitleOf === 'function' ? deps.runTitleOf(index) || '' : '', criteria });
  const heldStop = !c.halted && c.held ? heldRunStop(c.held) : null;
  // A host whose own footer draws Resume (`omit`) keeps it: the Resume shows once.
  const stoppedStop = c.halted && !omit.includes('resume') ? stoppedRunStop(c.haltedRun, c) : null;
  return {
    held: heldStop ? describeStop(heldStop, ctx(heldStop.run)) : null,
    // Decision 14: when the failed stop line holds the stop, neither block nor button shows here.
    stopped: stoppedStop ? (resumeListed ? false : describeStop(stoppedStop, ctx(stoppedStop.run))) : null,
    verifier: drawsVerifierStop(c) && !omit.includes('resume') ? describeStop(verifierStoppedStop({ state: 'halted' }), ctx(null)) : null,
  };
}

/** Slice 16 (D9): the halted run's Resume. Held for its turn (`resumeHeld`), it reads so and is disabled with its
 *  reason (`disabled` is the reason string): pressing it again would only hold it again. */
const resumeItem = (c, { primary = false } = {}) => (Number.isInteger(c.resumeHeld)
  ? { key: 'resume', label: resumeLabel(c.resumeAfter, { heldAfter: c.resumeHeld }), ...(primary ? { primary } : {}), disabled: heldResumeTitle(c.resumeHeld) }
  : { key: 'resume', label: resumeLabel(c.resumeAfter), ...(primary ? { primary } : {}) });

/**
 * Slice 16 (D10): the "More ways to resume" menu's saved-state note: `Waiting for its turn after run N` while the run is
 * held for its turn, else the shipped `Where it left off`. Writes only a changed text; a missing menu or item is a no-op.
 * @param {Element|null} menu
 * @param {unknown} heldAfter
 */
export function paintResumeMenuTurn(menu, heldAfter) {
  const small = menu && typeof menu.querySelector === 'function' ? menu.querySelector('.resume-on-saved small') : null;
  if (!small) return;
  const text = Number.isInteger(heldAfter) ? heldResumeNote(heldAfter) : 'Where it left off';
  if (small.textContent !== text) small.textContent = text;
}

/** The buttons beside ⋯, [{key, label, primary?, disabled?}]. `c` is featureCardModel(...).controls (null: none).
 *  `stopOpen` (item 10): a stop question is open and its own primary is the card's one primary, so at most Stop shows
 *  here (Resume moves into ⋯, Re-plan the rest is already there). */
export function featureButtons(c, { stopOpen = false, resumeListed = false } = {}) {
  if (stopOpen) return featureButtons(c).filter((b) => b.key === 'stop').map(({ key, label }) => ({ key, label }));
  if (!c || !c.active) return [];
  // Slice 6 (D14): `resumeListed`, the halted run's stop line holds its Resume, so the footer leaves it out.
  if (c.halted) return [...(resumeListed ? [] : [resumeItem(c, { primary: true })]), ...(c.rest ? [{ key: 'replan', label: 'Re-plan the rest' }] : [])];
  if (c.held) return [{ key: 'start', label: ACTION_LABEL['start-now'], primary: true }];
  const t = c.target;
  if (!t || !LIVE.has(t.status)) return [];
  const out = [];
  if (t.runId) out.push({ key: 'pause', label: t.status === 'pausing' ? 'Pausing…' : 'Pause', disabled: t.status !== 'running' || !!t.asks });
  if (t.runId || t.pipelineId) out.push({ key: 'stop', label: 'Stop' });
  return out;
}

/** The ⋯ items, the same on every host, [{key, label, checked?, disabled?}]. Item 10, while a stop is open: a halted
 *  feature's Resume (`stopOpen`), then `moved`, the model actions the footer gives up ([{id, label?, disabled?}], `disabled` the
 *  footer's reason), each `act:<id>` with its `label` (slice 11: the footer's own text), else its ACTION_LABEL; an id already in the menu shows once. */
export function featureMenu(c, { moved = [], stopOpen = false, resumeListed = false } = {}) {
  if (!c) return [];
  const items = [];
  if (c.rest) items.push({ key: 'replan', label: 'Re-plan the rest' }, { key: 'cancel', label: 'Cancel the rest' });
  if (c.active) items.push({ key: 'approve-each', label: 'Ask before each run', checked: !!c.approveEach });
  if (c.planPipelineId) items.push({ key: 'plan', label: 'Open the plan' });
  if (stopOpen && c.active && c.halted && !resumeListed) items.push(resumeItem(c));
  const has = new Set(items.map((i) => i.key));
  for (const { id, label, disabled } of moved) {
    if (has.has(id) || has.has(`act:${id}`)) continue;
    has.add(`act:${id}`);
    items.push({ key: `act:${id}`, label: label || ACTION_LABEL[id] || id, ...(disabled ? { disabled } : {}) });
  }
  return items;
}

/** The control a repaint gives the focus back to: the focused one inside `host`, else the one an action noted before it
 *  disabled its button (Chromium blurs a disabled button to <body>). A focus the person moved elsewhere wins. */
export function featureFocusOf(doc, host) {
  const a = doc.activeElement;
  if (a && host.contains(a) && a.dataset && a.dataset.act) return a.dataset.act;
  if (a && a !== doc.body) return null;
  const noted = host.dataset.focus ? host : host.querySelector('[data-focus]');
  return noted ? noted.dataset.focus : null;
}

/** Focus `act` in `host` when it is there and enabled, else ⋯ (a Pause that became Pausing…, a Resume that is gone),
 *  else `fallback` (the group page draws no ⋯ in the controls: its header's ⋯ takes the focus). */
export function focusFeatureControl(host, act, fallback = null) {
  if (!act) return;
  const el = [`[data-act="${act}"]`, '[data-act="feature-more"]'].map((q) => host.querySelector(q)).find((b) => b && !b.disabled)
    || (fallback && fallback.isConnected && !fallback.disabled ? fallback : null);
  if (el) el.focus();
}

/**
 * Paint the controls into `host`. It is rebuilt only when what it shows changes, so an open ⋯ menu survives the chat
 * card's once-a-second repaint.
 * deps: { act(action, body, {focus}) → Promise<{ok, error?}>, confirm(opts) → Promise<boolean>, openPlan(c),
 *         pause?(target, btn) → Promise<string|void> (a reason when refused), stop?(target), error?: string,
 *         focusFallback?() → Element|null (where the focus goes when the control it was on and ⋯ are both gone) }
 * omit: the button keys the host's run-model footer already shows (pause / stop / resume), so none shows twice. It never
 * drops Start now: no footer shows a held run's start.
 * stopOpen, moved (item 10): a stop question is open; the buttons shrink to Stop and ⋯ lists `moved` (featureMenu), whose
 * picks call deps.modelAct(id, ⋯). resumeListed (slice 6, D14): a stop line holds the halted run's Resume; none here.
 */
export function paintFeatureActions(doc, host, c, deps, { omit = [], menu: withMenu = true, stopOpen = false, moved = [], resumeListed = false } = {}) {
  const desc = describedOf(c, deps, { stopOpen, resumeListed, omit });
  // Slice 8: a described held run draws its stop for Start now; a described stopped run its stop for Resume and Re-plan.
  // Run 10: the Verifier stopped stop draws Resume only; Re-plan the rest stays where it is.
  const drawn = new Set([...(desc.held ? ['start'] : []), ...(desc.stopped !== null ? ['resume', 'replan'] : []), ...(desc.verifier ? ['resume'] : [])]);
  const buttons = featureButtons(c, { stopOpen, resumeListed }).filter((b) => !drawn.has(b.key) && (b.key === 'start' || !omit.includes(b.key))
    && (b.key === 'pause' ? !!deps.pause : b.key === 'stop' ? !!deps.stop : true));
  const held = c && c.active && !c.halted && c.held ? c.held : null;
  noteStopHost(host, desc.held || desc.stopped || desc.verifier ? () => paintFeatureActions(doc, host, c, deps, { omit, menu: withMenu, stopOpen, moved, resumeListed }) : null);
  const menu = withMenu ? featureMenu(c, { moved, stopOpen, resumeListed }) : [];
  // Set before the signature check: a host hidden by the caller (run-card.mjs, a non-feature paint) must reappear
  // even when the controls it shows did not change. An error (a Ship as failure on a finished feature) shows on its own.
  host.hidden = !buttons.length && !menu.length && !deps.error && !desc.held && !desc.stopped && !desc.verifier;
  // The held run's number is in the sig: run 3 held after run 2 started repaints with the same buttons.
  const sig = JSON.stringify([buttons, menu, held, deps.error || null, ...(desc.held || desc.stopped || desc.verifier ? [desc] : [])]);
  if (host.dataset.sig === sig) return;          // the handlers keep the deps of the last rebuild: hosts pass stable deps
  host.dataset.sig = sig;
  const had = featureFocusOf(doc, host);
  delete host.dataset.focus;
  host.replaceChildren();
  const err = doc.createElement('div'); err.className = 'shape-feature-err'; err.setAttribute('role', 'alert');
  const fail = (text) => { err.textContent = text || ''; err.hidden = !text; };
  fail(deps.error);
  // F39: name the control before disabling it (Chromium drops the focus from a disabled button). The note on the host
  // lets a repaint in the meantime give the focus back; the button takes it again if it is still here when it is done.
  const hold = (b) => { const had = doc.activeElement === b; if (had) host.dataset.focus = b.dataset.act; b.disabled = true; return had; };
  const release = (b, had) => {
    if (!b.isConnected) return;
    b.disabled = false;
    if (had && host.dataset.focus === b.dataset.act) { delete host.dataset.focus; b.focus(); }
  };
  const run = async (action, body, b) => {
    const focus = b.dataset.act;
    const had = hold(b); fail('');
    const r = await Promise.resolve().then(() => deps.act(action, body, { focus })).catch(() => ({ ok: false }));
    if (!r || !r.ok) fail((r && r.error) || FAILED);
    release(b, had);
  };
  // The confirm takes the focus and drops it to <body> when it closes: give it back to the control (⋯ for a menu pick,
  // which menu.mjs focused before the pick), or ⋯ when a repaint replaced it, on either answer. When the confirm
  // resolves, Chromium still reports its hidden button as activeElement (it moves to <body> a frame later), so a
  // focus that is detached or inside a hidden box counts as lost too.
  const lost = (a) => !a || a === doc.body || !a.isConnected || !!a.closest('[hidden], .hidden')
    || (typeof a.checkVisibility === 'function' && !a.checkVisibility());
  const confirmed = async (opts, action, b) => {
    const act = b.dataset.act;
    const had = doc.activeElement === b;
    const ok = await deps.confirm(opts);
    if (had && lost(doc.activeElement)) focusFeatureControl(host, act);
    if (ok) await run(action, null, b);
  };
  const pick = {
    resume: (b) => run('resume', null, b),
    start: (b) => run('start', null, b),
    replan: (b) => confirmed(REPLAN_CONFIRM, 'replan', b),
    cancel: (b) => confirmed(CANCEL_CONFIRM, 'cancel', b),
    'approve-each': (b) => run('approve-each', { on: !c.approveEach }, b),
    plan: () => deps.openPlan(c),
    // deps.pause is called synchronously (in the click), so a Stop clicked right after it is seen after it.
    pause: async (b) => {
      const had = hold(b);
      let why;
      try { why = await deps.pause(c.target, b); } catch (e) { why = (e && e.message) || 'failed'; }
      if (why) { fail(`Could not pause: ${why}`); release(b, had); }
    },
    stop: () => deps.stop(c.target),
  };
  const btn = (key, label, primary) => {
    const b = doc.createElement('button'); b.type = 'button';
    b.className = `btn btn-sm ${primary ? 'btn-primary' : 'btn-quiet'} shape-feature-act shape-feature-${key}`;
    if (label) b.textContent = label;
    b.dataset.act = `feature-${key}`;
    return b;
  };
  /** Slice 8: a described stop's block: its title, its body line, then its action row. Each button keeps today's path
   *  (the same `pick`, so the same post, confirm and in-flight guard) under today's data-act. */
  const line = (box, text) => { const why = doc.createElement('span'); why.className = 'shape-feature-held-why'; why.textContent = text; box.appendChild(why); };
  const stopBlock = (cls, d, acts, { verifier = false } = {}) => {
    const box = doc.createElement('div'); box.className = cls;
    box.appendChild(stepHead(doc, d.title, ''));
    if (verifier) line(box, verifierWhy(criteriaOn(doc, !!c.describe)));   // slice 11 of the small runs (D12): why the Verifier runs, first
    if (d.body) line(box, d.body);
    const actions = renderStopActions(doc, d, { onMain: () => pick[acts[0]](main), onOther: () => pick[acts[1]](other) });
    const main = actions.querySelector('.stopa-main');
    const other = actions.querySelector('.stopa-other');
    if (main) main.dataset.act = `feature-${acts[0]}`;
    if (other) other.dataset.act = `feature-${acts[1]}`;
    box.appendChild(actions);
    host.appendChild(box);
  };
  // A run "Ask me before each run" holds: Needs you, the reason once, then its Start now.
  let row = null;
  if (desc.held) stopBlock('shape-feature-held stopa-block', desc.held, ['start']);
  else if (desc.stopped) stopBlock('stopa-block', desc.stopped, ['resume', 'replan']);
  else if (desc.verifier) stopBlock('shape-feature-held stopa-block', desc.verifier, ['resume'], { verifier: true });
  else if (held) {
    row = doc.createElement('div'); row.className = 'shape-feature-held';
    const dot = doc.createElement('span');                        // paintStatusDot owns its className
    // QA 6: the "?" is only for while Worca asks; a held run waits on you, so a plain amber dot
    paintStatusDot(dot, { ...RUN_STATES['needs-you'], state: 'needs-you', symbol: null });
    const word = doc.createElement('span'); word.className = 'shape-feature-held-word'; word.textContent = RUN_STATES['needs-you'].word;
    const why = doc.createElement('span'); why.className = 'shape-feature-held-why'; why.textContent = held.reason ? `Run ${held.index} is held: ${held.reason}` : `Run ${held.index} waits for you to start`;
    row.append(dot, word, why);
    host.appendChild(row);
  }
  for (const x of buttons) {
    const b = btn(x.key, x.label, x.primary);
    b.disabled = !!x.disabled;
    if (typeof x.disabled === 'string') b.title = x.disabled;   // slice 16: a held Resume says why
    b.addEventListener('click', (e) => { if (e.detail > 1) return; pick[x.key](b); });
    (x.key === 'start' && row ? row : host).appendChild(b);
  }
  if (menu.length) {
    const more = btn('more', null);
    more.classList.add('btn-icon');
    more.appendChild(icon(doc, 'more', 16));
    more.title = 'More actions';
    more.setAttribute('aria-label', 'More actions');
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.addEventListener('click', () => toggleMenu({ doc, anchor: more, align: 'end', label: 'More actions',
      items: menu.map((i) => ({ label: i.label, ...(i.checked != null ? { checked: i.checked } : {}),
        ...(i.disabled ? { disabled: true, title: i.disabled } : {}),
        // Item 10: a moved footer action takes the footer's own path (deps.modelAct), as its button would have.
        onSelect: () => (i.key.startsWith('act:') ? deps.modelAct(i.key.slice(4), more) : pick[i.key](more)) })) }));
    host.appendChild(more);
  }
  host.appendChild(err);
  focusFeatureControl(host, had, typeof deps.focusFallback === 'function' ? deps.focusFallback() : null);
}

/** Run 4 (D18): the ⋯ items as entries for a menu outside the controls host (the group page's header ⋯), with the same
 *  confirms and posts. `anchor` gets the focus back after a confirm (Chromium drops it to <body> when the dialog closes).
 *  deps: { act(action, body) → Promise<{ok, error?}>, confirm(opts) → Promise<boolean>, openPlan(c), fail?(text),
 *          noReplan?: boolean (a stop is open on the page: Re-plan the rest is left out) } */
export function featureMenuItems(c, deps, anchor) {
  const fail = deps.fail || (() => {});
  const run = async (action, body) => {
    const r = await Promise.resolve().then(() => deps.act(action, body)).catch(() => ({ ok: false }));
    if (!r || !r.ok) fail((r && r.error) || FAILED);
  };
  const confirmed = async (opts, action) => {
    const ok = await deps.confirm(opts);
    if (anchor && anchor.isConnected) anchor.focus();
    if (ok) await run(action, null);
  };
  const pick = {
    replan: () => confirmed(REPLAN_CONFIRM, 'replan'),
    cancel: () => confirmed(CANCEL_CONFIRM, 'cancel'),
    'approve-each': () => run('approve-each', { on: !c.approveEach }),
    plan: () => deps.openPlan(c),
  };
  return featureMenu(c).filter((i) => !(deps.noReplan && i.key === 'replan')).map((i) => ({ label: i.label, ...(i.checked != null ? { checked: i.checked } : {}), onSelect: () => pick[i.key]() }));
}
