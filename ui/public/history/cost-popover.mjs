// ui/public/history/cost-popover.mjs — what a run cost, by step and model, in the small window its price opens.
import { fmtUsd } from '../../../src/shared/format.mjs';
import { engineLabel, engineList, engineReportsCost, runCostKnown } from '../../../src/shared/engine-switch.mjs';
import { costBreakdownEl } from '../cost-breakdown.mjs';

// Re-run only the IDEMPOTENT painters after the open detail's real list row
// arrives (deep-link case) or changes. NEVER re-runs setupHdActions — that would
// double-bind the Resume/Archive listeners.
//
// There is deliberately NO `row === histDetailState.record` early-out. The row and
// the detail's record are usually the SAME object (histRecordFor returns it), and
// the flows that matter mutate it in place before calling paintHistory():
// discardRetainedWorktree sets `p.retainedWork = null`, and the ship-it path
// sets `record.pr`. An identity guard would skip exactly those repaints and strand
// a cleared worktree behind a live banner + a disabled Archive. The painters are
// cheap and idempotent, and paintHistory() is not a hot path.
//
// Because this function REPLACES histDetailState.record, the bind-once handlers
// setupHdActions installed must resolve the record through hdCurrentRecord() at
// click time — do NOT "fix" a stale-record symptom by calling setupHdActions from
// here; that double-binds both buttons.

// ---- the header cost's breakdown (run page and History run page) -------------
// The run page's meta line is rebuilt whenever what it says changes, and History's on every
// paint, so a cost trigger can be replaced; the panel hangs off the header card (outside the
// meta line), so an open panel survives the repaint. Old runs (no
// Away mode, Auto workflow or run title share, no cut agent turns) keep the plain cost text and
// get no panel. Bound once, module-level. Escape is handled by the two
// capture-phase detail-screen arms (closeCostPop), which would otherwise navigate before a local
// listener ran.
export function costTriggerFocused(meta) {
  const a = document.activeElement;
  return !!(a && meta && meta.contains(a) && a.classList.contains('cost-bd-btn'));
}

function costPopFor(header) {
  let pop = header.querySelector(':scope > .cost-pop');
  if (!pop) {
    pop = document.createElement('div');
    pop.className = 'cost-pop';
    pop.id = header.classList.contains('hd-header') ? 'hd-cost-pop' : 'rd-cost-pop';
    pop.setAttribute('role', 'group');
    pop.setAttribute('aria-label', 'Cost breakdown');
    pop.hidden = true;
    header.appendChild(pop);
  }
  return pop;
}

/** Under the trigger, clamped inside the header card (a phone-width card included). */
function placeCostPop(header, btn, pop) {
  const hb = header.getBoundingClientRect();
  const bb = btn.getBoundingClientRect();
  const w = pop.offsetWidth || 240;
  pop.style.top = `${Math.round(bb.bottom - hb.top + 6)}px`;
  pop.style.left = `${Math.round(Math.max(8, Math.min(bb.left - hb.left, hb.width - w - 8)))}px`;
}

/** The glance tile's cost caption: today's share summary, else on a run whose cost is partly unknown, that. */
export function glanceCostNote(r, note) {
  return note || (runCostKnown(r?.runEngine, r?.runEngines) === 'part' ? 'cost partly unknown' : note);
}

/** A run on an engine that reports no cost (Cursor): its cost is unknown, never a $0.00 (fmtUsd(null) prints $0.00).
 *  `fallback`: what the site shows today when the total is not a number ('' or '—'); a reporting engine is unchanged. */
export function runCostText(r, total, fallback = null) {
  const known = runCostKnown(r?.runEngine, r?.runEngines);
  if (known === 'none') return { text: 'cost unknown', title: `${engineLabel(r.runEngine)} reports no cost${Number(total) > 0 ? ` (worca's own calls so far: ${fmtUsd(total)})` : ''}` };
  if (fallback !== null && typeof total !== 'number') return { text: fallback, title: '' };
  // A run whose steps used a harness that reports no cost beside one that does: the known part, said so.
  if (known === 'part') {
    return { text: `${fmtUsd(Number(total) || 0)} (cost partly unknown)`,
      title: `Steps on ${engineList(r.runEngines.filter((e) => !engineReportsCost(e)))} report no cost, so this total leaves them out` };
  }
  return { text: fmtUsd(Number(total) || 0), title: '' };
}

/** Turn the meta line's cost segment into the panel's trigger when the run has a share or a cut-off
 *  lower bound to show. `agentsUnknown`: the run's engine reports no cost (the Agents row reads "cost unknown"). */
export function paintCostBreakdown(header, seg, b, refocus = false, { agentsUnknown = false } = {}) {
  if (!header) return;
  const pop = costPopFor(header);
  if (!seg || (!b.lines.length && !b.cut.turns)) {
    pop.hidden = true;
    pop.replaceChildren();
    delete pop.dataset.sig;
    // A trigger the meta line kept, with nothing left to open: the plain cost again.
    if (seg && seg.classList.contains('cost-bd-btn')) {
      const span = document.createElement('span');
      span.className = seg.className;
      span.classList.remove('cost-bd-btn');
      span.textContent = seg.textContent;
      if (seg.title) span.title = seg.title;
      seg.replaceWith(span);
    }
    return;
  }
  // A trigger the meta line kept (nothing it says changed) is reused as it is: a <button>
  // replaced between a press and its release loses the click.
  let btn = seg;
  if (!seg.classList.contains('cost-bd-btn')) {
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `${seg.className} cost-bd-btn`;
    btn.textContent = seg.textContent;
    if (seg.title) btn.title = seg.title;
    seg.replaceWith(btn);
  }
  btn.setAttribute('aria-controls', pop.id);
  btn.setAttribute('aria-expanded', String(!pop.hidden));
  // Rebuilt only when the numbers change, so an open panel does not flicker on every frame.
  const sig = JSON.stringify([b, agentsUnknown]);
  if (pop.dataset.sig !== sig) {
    pop.dataset.sig = sig;
    pop.replaceChildren(costBreakdownEl(document, b, { fmtUsd, agentsUnknown }));
  }
  if (!pop.hidden) placeCostPop(header, btn, pop);
  // preventScroll: a browser focuses a clicked button, so a plain focus() after a rebuild scrolled
  // the page back to the header while the user read further down.
  if (refocus && document.activeElement !== btn) btn.focus({ preventScroll: true });
}

/** Close any open cost panel. @returns whether one was open. */
export function closeCostPop({ focusTrigger = false } = {}) {
  let closed = false;
  for (const pop of document.querySelectorAll('.cost-pop:not([hidden])')) {
    pop.hidden = true;
    closed = true;
    const btn = pop.parentElement && pop.parentElement.querySelector('.cost-bd-btn');
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      if (focusTrigger) btn.focus();
    }
  }
  return closed;
}

export function createCostPopover() {

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    document.addEventListener('click', (e) => {
      const t = e.target;
      const btn = t && typeof t.closest === 'function' ? t.closest('.cost-bd-btn') : null;
      if (!btn) return;
      const header = btn.closest('.rd-header, .hd-header');
      const pop = header && header.querySelector(':scope > .cost-pop');
      if (!pop) return;
      pop.hidden = !pop.hidden;
      btn.setAttribute('aria-expanded', String(!pop.hidden));
      if (!pop.hidden) placeCostPop(header, btn, pop);
    });
    // A click anywhere else closes it (capture phase, like the ⋯ menu's closer); the trigger toggles itself.
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (t && typeof t.closest === 'function' && (t.closest('.cost-bd-btn') || t.closest('.cost-pop'))) return;
      closeCostPop();
    }, true);
    // Back and Forward change the route with no click, so the outside closer never runs: close the panel
    // here, or one left open on a screen the route hid would eat the next Escape (closeCostPop looks
    // through the whole document). A route change through replaceState fires no hashchange; the one that
    // leaves Details that way (the finished-run hand-off) empties the screen, the panel with it.
    window.addEventListener('hashchange', () => { closeCostPop(); });
  }

  return {
    wire,
  };
}
