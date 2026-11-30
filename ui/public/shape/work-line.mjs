// ui/public/shape/work-line.mjs — Shaper small runs, slice 7 (G6): the one split line of a working run. Lead (the run
// number, or its title in plain wording), stage, detail and tail (time or project) in one line; the detail is cut first
// (shape-it.css `.run-work-line`). The Runs list's feature row and the bar-less run rows paint through it. Pure DOM over
// the element's ownerDocument; it imports neither runs-list.mjs nor run-status-card.mjs (both use it).
import { STAGE_LABEL } from '../../../src/shared/run-progress.mjs';

const SEP = ' · ';
const STAGE_WORDS = new Set(Object.values(STAGE_LABEL));

/** A working run's line ("Review · fixing 1 finding", working-run.mjs `line`) as its stage and detail; null for any
 *  other word (done, waiting for you, after run 3…), which keeps its own text. */
export function splitWorkLine(line) {
  const s = typeof line === 'string' ? line : '';
  const at = s.indexOf(SEP);
  const stage = at < 0 ? s : s.slice(0, at);
  return STAGE_WORDS.has(stage) ? { stage, detail: at < 0 ? '' : s.slice(at + SEP.length) } : null;
}

/**
 * Paints `el` as the split line (idempotent: a repaint replaces the parts). Empty parts are left out. `textContent` is
 * the unsplit line and `title` the whole line (the detail may be cut). `plain`: the lead is a title, which may shrink
 * after the detail and the tail; a run number never does.
 * @param {HTMLElement} el
 * @param {{lead?: string, stage: string, detail?: string, tail?: string, plain?: boolean}} parts
 */
export function paintWorkLine(el, { lead = '', stage = '', detail = '', tail = '', plain = false } = {}) {
  if (!el) return el;
  const doc = el.ownerDocument;
  const span = (name, text) => { const e = doc.createElement('span'); e.className = `run-work-${name}`; e.textContent = text; return e; };
  const parts = [['lead', lead], ['stage', stage], ['detail', detail], ['tail', tail]].filter(([, t]) => t);
  // A separator belongs to the part it introduces, so a cut detail (or tail) takes its " · " with it; the stage's stays
  // between the lead and the stage, which are never cut together.
  const kids = parts.map(([name, text], i) => {
    const e = span(name, text);
    if (name === 'lead' && plain) e.classList.add('is-title');
    if (i) e.prepend(span('sep', SEP));
    return e;
  });
  el.classList.add('run-work-line');
  el.replaceChildren(...kids);
  el.title = parts.map(([, t]) => t).join(SEP);
  return el;
}
