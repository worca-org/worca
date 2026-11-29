// ui/public/shape/story-fold.mjs — the Story on a feature's first step (flag shaperSmallRuns): the one fold, its head
// counted by storyHead, one fact row per part Refiner filled in (label, the proposal on two lines, a pencil and an X),
// the once-only sentence, and the 520px card rule (shut and label above at 520 or less). Read-only: the pencil and the
// X act from a later step. Every story text is set through textContent and title only.
import { buildCheckFold } from './check-row.mjs';
import { buildFacts, syncFacts } from '../run-page-head.mjs';
import { icon } from '../icons.mjs';
import { storyHead } from '../../../src/shared/shape/story.mjs';

/** The sentence a person's first story shows, once (`story.intro`). The same in plain and technical wording. */
export const STORY_INTRO = 'Refiner fills in what your message leaves open; the Refiner switch in the chat composer turns it off.';

/** A card of this width or less shuts the Story at first and puts each label above its proposal. */
const NARROW_MAX = 520;

function iconButton(doc, name, label, title) {
  const b = doc.createElement('button');
  b.type = 'button';
  b.className = 'btn btn-sm btn-quiet btn-icon';
  b.setAttribute('aria-label', label);
  b.title = title;
  b.append(icon(doc, name));
  return b;
}

function partRows(doc, story) {
  const kv = buildFacts(doc, story.parts.map((p) => [p.id, p.label]));
  for (const p of story.parts) {
    const dd = kv.querySelector(`:scope > .rd-kv-row[data-fact="${p.id}"] .rd-kv-v`);
    const text = doc.createElement('span');
    text.className = 'care-story-text';
    text.textContent = p.text;
    text.title = p.text;
    dd.append(text,
      iconButton(doc, 'pencil', `Change: ${p.label}`, `Change: ${p.label}`),
      iconButton(doc, 'x', `Remove: ${p.label}`, 'Remove · the roles will ask about it'));
  }
  syncFacts(kv);
  return kv;
}

/** `{ el, fit(card) }` for a normalized story. `fit` measures the card once it is attached (its clientWidth): the first
 *  width above 0 sets the open default unless the person has toggled the head, and every width sets `is-narrow`. */
export function renderStoryFold(doc, story) {
  const el = doc.createElement('section');
  el.className = 'care-story';
  const head = storyHead(story);
  let line = null;
  let rows = null;
  if (story.parts.length) {
    ({ line, rows } = buildCheckFold(doc, story, 'Story', { open: true, text: () => head, rows: (d, s) => [partRows(d, s)] }));
    el.append(line);
  } else {
    const p = doc.createElement('p');
    p.className = 'plan-fold-text';
    p.textContent = head;
    el.append(p);
  }
  if (story.intro === true) {
    const note = doc.createElement('p');
    note.className = 'cap care-story-intro';
    note.textContent = STORY_INTRO;
    el.append(note);
  }
  if (rows) el.append(rows);

  let toggled = false;
  let measured = false;
  if (line) line.addEventListener('click', () => { toggled = true; });
  const apply = (width) => {
    if (!(width > 0)) return;
    const narrow = width <= NARROW_MAX;
    el.classList.toggle('is-narrow', narrow);
    if (measured) return;
    measured = true;
    if (!line || toggled) return;
    rows.hidden = narrow;
    line.setAttribute('aria-expanded', String(!narrow));
  };
  const fit = (card) => {
    if (!card) return;
    apply(card.clientWidth);
    const Observer = doc.defaultView?.ResizeObserver || globalThis.ResizeObserver;
    if (typeof Observer !== 'function') return;
    new Observer(() => apply(card.clientWidth)).observe(card);
  };
  return { el, fit };
}
