// ui/public/shape/verifier-mark.mjs — slice 14 (R-ux-4): the Verifier mark, a shield in the check's state colour drawn
// in the mark column of every feature run list, and the run-list Verifier row: dev's member row (renderMemberRows) with
// the mark in its dot's place. Tones come from verifierMarkTone / verifierRunRowOf (src/shared/shape/verifier.mjs).
import { icon } from '../icons.mjs';
import { renderMemberRows } from '../run-status-card.mjs';
import { RUN_STATES } from '../../../src/shared/run-model.mjs';
import { VERIFIER_MARK_TONES, checkRowDot } from '../../../src/shared/shape/verifier.mjs';

/** Whether the document's window asks for reduced motion; a window without matchMedia does not. */
const reducedMotion = (doc) => {
  const win = doc.defaultView;
  return !!(win && typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
};

/** The shield in its tone (`span.vmark[data-tone]`). With a label it is an image with that name; without one it is
 *  hidden from a screen reader, because the row's word names the state. Small runs slice 9 (G9): with `pulse`, a
 *  checking shield takes `is-pulse` (the working dot's pulse), unless reduced motion is asked for. */
export function verifierMark(doc, tone, label = null, { pulse = false } = {}) {
  const mark = doc.createElement('span');
  mark.className = 'vmark';
  mark.dataset.tone = VERIFIER_MARK_TONES.includes(tone) ? tone : 'other';
  if (pulse && mark.dataset.tone === 'checking' && !reducedMotion(doc)) mark.classList.add('is-pulse');
  if (label) { mark.setAttribute('role', 'img'); mark.setAttribute('aria-label', label); }
  else mark.setAttribute('aria-hidden', 'true');
  mark.append(icon(doc, 'shield', 12));
  return mark;
}

/** Slice 11 of the small runs (D8): a fix run's cause after its title (`span.run-member-cause`), one line, its full text
 *  as its tooltip. */
export function fixCause(doc, text) {
  const el = doc.createElement('span');
  el.className = 'run-member-cause';
  el.textContent = text;
  el.title = text;
  return el;
}

const WORD_INK = Object.freeze({ asking: 'ask', failed: 'failed' });

/** The run-list Verifier row from verifierRunRowOf's `{state, word, tone}`: "Verifier" and the word, unnumbered, the
 *  mark in the dot's cell. Never a member of the group, so it is never counted. */
export function verifierRunRow(doc, row, { href = '#runs' } = {}) {
  const runState = checkRowDot(row.state).runState;
  const ol = renderMemberRows(doc, { groupKind: 'feature', members: [{ position: '', title: 'Verifier', href, model: { state: runState, ...RUN_STATES[runState] } }] },
    { oneLine: true, shortState: () => row.word });
  const li = ol.querySelector('li');
  li.querySelector('.status-dot').replaceWith(verifierMark(doc, row.tone, null, { pulse: true }));
  li.dataset.key = 'verifier';
  li.dataset.line = `Verifier · ${row.word}`;
  if (Object.hasOwn(WORD_INK, row.state)) li.dataset.mark = WORD_INK[row.state];
  return li;
}
