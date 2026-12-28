import { fmtUsd } from '../../../src/shared/format.mjs';
import { engineLabel, engineList, engineReportsCost, runCostKnown } from '../../../src/shared/engine-switch.mjs';
import { costBreakdownEl } from '../cost-breakdown.mjs';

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

function placeCostPop(header, btn, pop) {
  const hb = header.getBoundingClientRect();
  const bb = btn.getBoundingClientRect();
  const w = pop.offsetWidth || 240;
  pop.style.top = `${Math.round(bb.bottom - hb.top + 6)}px`;
  pop.style.left = `${Math.round(Math.max(8, Math.min(bb.left - hb.left, hb.width - w - 8)))}px`;
}

export function glanceCostNote(r, note) {
  return note || (runCostKnown(r?.runEngine, r?.runEngines) === 'part' ? 'cost partly unknown' : note);
}

export function runCostText(r, total, fallback = null) {
  const known = runCostKnown(r?.runEngine, r?.runEngines);
  if (known === 'none') return { text: 'cost unknown', title: `${engineLabel(r.runEngine)} reports no cost${Number(total) > 0 ? ` (worca's own calls so far: ${fmtUsd(total)})` : ''}` };
  if (fallback !== null && typeof total !== 'number') return { text: fallback, title: '' };
  if (known === 'part') {
    return { text: `${fmtUsd(Number(total) || 0)} (cost partly unknown)`,
      title: `Steps on ${engineList(r.runEngines.filter((e) => !engineReportsCost(e)))} report no cost, so this total leaves them out` };
  }
  return { text: fmtUsd(Number(total) || 0), title: '' };
}

export function paintCostBreakdown(header, seg, b, refocus = false, { agentsUnknown = false } = {}) {
  if (!header) return;
  const pop = costPopFor(header);
  if (!seg || (!b.lines.length && !b.cut.turns)) {
    pop.hidden = true;
    pop.replaceChildren();
    delete pop.dataset.sig;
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
  // Why: A button replaced between press and release loses the click, so a kept trigger is reused.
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
  const sig = JSON.stringify([b, agentsUnknown]);
  if (pop.dataset.sig !== sig) {
    pop.dataset.sig = sig;
    pop.replaceChildren(costBreakdownEl(document, b, { fmtUsd, agentsUnknown }));
  }
  if (!pop.hidden) placeCostPop(header, btn, pop);
  if (refocus && document.activeElement !== btn) btn.focus({ preventScroll: true });
}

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
    document.addEventListener('click', (e) => {
      const t = e.target;
      if (t && typeof t.closest === 'function' && (t.closest('.cost-bd-btn') || t.closest('.cost-pop'))) return;
      closeCostPop();
    }, true);
    window.addEventListener('hashchange', () => { closeCostPop(); });
  }

  return {
    wire,
  };
}
