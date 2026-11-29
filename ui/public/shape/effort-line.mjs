// ui/public/shape/effort-line.mjs — the Effort line (R-ux-1): "Lean", a 4px track in three stretches, "Thorough".
// The fill is Worca's pick, the upper arrow the person's choice, the lower arrow the plain task word, and the reasoning
// sits in the tooltip. One pure model and one DOM builder serve both modes: the read-only line (role="img", its name
// the tooltip) and the Start card's picker (role="radiogroup", one tab stop).
import { CARE_LABELS, CARE_POSITIONS } from '../../../src/shared/shape/feature-record.mjs';

export const EFFORT_TASK_WORDS = Object.freeze({ lean: 'Simple task', balanced: 'Medium task', thorough: 'Complex task' });

/** Money on the Start card: 2 decimals below 10, else rounded. */
export const usd = (n) => (n < 10 ? n.toFixed(2) : String(Math.round(n)));

const NO_ESTIMATE = ' No estimate: not enough history yet.';
const valid = (p) => (CARE_POSITIONS.includes(p) ? p : null);
const countOf = (v) => (Number.isInteger(v) && v >= 1 ? v : null);
const costOf = (estimates, p) => {
  const e = estimates && typeof estimates === 'object' && !Array.isArray(estimates) ? estimates[p] : null;
  return e && Number.isFinite(e.costUsd) ? e.costUsd : null;
};
const runsAt = (runs, p) => (runs && typeof runs === 'object' && !Array.isArray(runs) ? countOf(runs[p]) : countOf(runs));
/** D9: Worca's reason without a leading "Worca picks {Level}: " and a trailing period. */
const trimReason = (reason) => (typeof reason === 'string' ? reason : '')
  .replace(/^Worca picks (?:Lean|Balanced|Thorough): /, '').replace(/\.\s*$/, '').trim();

/** The line's frozen model: what the track fills, what the labels and the tooltip read. Never throws. */
export function effortLineModel({ chosen, pick = null, reason = '', estimates = null, runs = null } = {}) {
  const p = valid(pick);
  const c = valid(chosen) ?? p ?? 'balanced';
  const price = (lvl) => { const x = costOf(estimates, lvl); return x === null ? '' : ` (≈ $${usd(x)})`; };
  const tails = Object.freeze(Object.fromEntries(CARE_POSITIONS.map((lvl) => {
    const cost = costOf(estimates, lvl);
    const n = runsAt(runs, lvl);
    return [lvl, [cost === null ? null : `≈ $${usd(cost)}`, n === null ? null : `${n} run${n === 1 ? '' : 's'}`].filter(Boolean).join(' · ')];
  })));
  const noEstimate = costOf(estimates, c) === null;
  let tooltip;
  if (p) {
    const why = trimReason(reason);
    const you = p === c ? 'You chose it.' : `You chose ${CARE_LABELS[c]}${price(c)}.`;
    tooltip = `${EFFORT_TASK_WORDS[p]}${why ? `: ${why}` : ''}. Worca suggested ${CARE_LABELS[p]}${price(p)}. ${you}`;
  } else tooltip = `Worca made no suggestion. You chose ${CARE_LABELS[c]}${price(c)}.`;
  if (noEstimate) tooltip += NO_ESTIMATE;
  return Object.freeze({
    chosen: c, pick: p, fill: p ? CARE_POSITIONS.indexOf(p) + 1 : 0, tails,
    upper: tails[c] ? `${CARE_LABELS[c]} · ${tails[c]}` : CARE_LABELS[c],
    lower: p ? EFFORT_TASK_WORDS[p] : null, tooltip, noEstimate,
  });
}

const node = (doc, tag, cls, text) => { const e = doc.createElement(tag); e.className = cls; if (text != null) e.textContent = text; return e; };

/** The one DOM builder: "Lean", the body (upper row, track, lower row), "Thorough". `paint(model)` repaints in place;
 *  the lower row is added or dropped (its height stays reserved by the body). */
function buildLine(doc, model, stretchTag = 'span') {
  const root = node(doc, 'div', 'effort-line');
  const body = node(doc, 'div', 'effort-body');
  const upper = node(doc, 'div', 'effort-upper');
  const label = node(doc, 'span', 'effort-label');
  upper.append(node(doc, 'span', 'effort-arrow is-down'), label);
  const track = node(doc, 'div', 'effort-track');
  const stretches = CARE_POSITIONS.map((p) => {
    const s = node(doc, stretchTag, 'effort-stretch');
    s.dataset.position = p;
    s.appendChild(node(doc, 'span', 'effort-stop-dot'));
    return s;
  });
  track.append(...stretches);
  const lower = node(doc, 'div', 'effort-lower');
  const word = node(doc, 'span', 'effort-word');
  lower.append(node(doc, 'span', 'effort-arrow is-up'), word);
  body.append(upper, track);
  const ends = [node(doc, 'span', 'effort-end', CARE_LABELS.lean), node(doc, 'span', 'effort-end', CARE_LABELS.thorough)];
  root.append(ends[0], body, ends[1]);
  const paint = (m) => {
    root.title = m.tooltip;
    upper.dataset.at = m.chosen;
    label.textContent = m.upper;
    stretches.forEach((s, i) => s.classList.toggle('is-filled', i < m.fill));
    if (m.lower) {
      lower.dataset.at = m.pick;
      word.textContent = m.lower;
      if (lower.parentNode !== body) body.appendChild(lower);
    } else lower.remove();
  };
  paint(model);
  return { root, body, upper, track, stretches, lower, ends, paint };
}

/** The read-only line: `role="img"`, named by its tooltip; its parts are hidden from a screen reader. */
export function renderEffortLine(doc, model) {
  const { root } = buildLine(doc, model);
  root.setAttribute('role', 'img');
  root.setAttribute('aria-label', model.tooltip);
  for (const c of root.children) c.setAttribute('aria-hidden', 'true');
  return root;
}

/** The Start card's picker: the track is a radiogroup named by `labelledBy`, its stretches the radios. Left and Up pick
 *  the level before, Right and Down the one after, with no wrap; a click picks. `onPick` fires only on a change. */
export function renderEffortPicker(doc, model, { labelledBy, onPick } = {}) {
  const line = buildLine(doc, model);
  const { root, track, stretches } = line;
  root.classList.add('is-picker');
  // The radios carry the names; the ends and the label rows repeat them and are hidden from a screen reader.
  for (const e of [...line.ends, line.upper, line.lower]) e.setAttribute('aria-hidden', 'true');
  track.setAttribute('role', 'radiogroup');
  if (labelledBy) track.setAttribute('aria-labelledby', labelledBy);
  stretches.forEach((s) => {
    s.setAttribute('role', 'radio');
    s.setAttribute('aria-label', CARE_LABELS[s.dataset.position]);
    s.firstChild.setAttribute('aria-hidden', 'true');
  });
  let current = model;
  let busy = false;
  const update = (m) => {
    current = m;
    line.paint(m);
    track.setAttribute('aria-description', m.tooltip);
    stretches.forEach((s) => {
      const p = s.dataset.position;
      const on = p === m.chosen;
      s.setAttribute('aria-checked', String(on));
      s.setAttribute('tabindex', on ? '0' : '-1');
      if (m.tails[p]) s.setAttribute('aria-description', m.tails[p]); else s.removeAttribute('aria-description');
    });
  };
  const choose = (i) => {
    const s = stretches[i];
    s.focus();
    if (s.dataset.position !== current.chosen && onPick) onPick(s.dataset.position);
  };
  track.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
    if (!step) return;
    e.preventDefault();
    if (busy) return;
    const next = CARE_POSITIONS.indexOf(current.chosen) + step;
    if (next >= 0 && next < stretches.length) choose(next);
  });
  track.addEventListener('click', (e) => {
    const s = e.target && e.target.closest && e.target.closest('.effort-stretch');
    if (!s || busy) return;
    choose(stretches.indexOf(s));
  });
  const setBusy = (on) => {
    busy = !!on;
    for (const n of [track, ...stretches]) {
      if (busy) n.setAttribute('aria-disabled', 'true'); else n.removeAttribute('aria-disabled');
    }
  };
  update(model);
  return { el: root, update, setBusy };
}
