// ui/public/shape/story-fold.mjs — the Story on a feature's first step (flag shaperSmallRuns): the one fold, its head
// counted by storyHead, one fact row per part Refiner filled in (label, the proposal on two lines, a pencil and an X),
// the once-only sentence, "Fill in again" at the end of the head line while a part is open, the status line, and the
// 520px card rule (shut and label above at 520 or less). The pencil, the X and "Fill in again" act through story-edit.mjs, which also keeps the fold's
// open state across the repaint an edit causes. Every story text is set through textContent and title only.
import { buildCheckFold } from './check-row.mjs';
import { buildFacts, syncFacts } from '../run-page-head.mjs';
import { icon } from '../icons.mjs';
import { storyHead } from '../../../src/shared/shape/story.mjs';
import { NARROW_CARD_MAX, watchCardWidth } from './card-width.mjs';
import { FILL_LABEL, FILL_TITLE, storyViewState, wireStoryEdits } from './story-edit.mjs';

/** The sentence a person's first story shows, once (`story.intro`). The same in plain and technical wording. */
export const STORY_INTRO = 'Refiner fills in what your message leaves open; the Refiner switch in the chat composer turns it off.';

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

/** `{ el, fit(card), flushOpen() }` for a normalized story. `edit` = `{ pipelineId, send, seen }` (story-edit.mjs;
 *  `seen` is the frame version the card was drawn from). `fit`
 *  measures the card once it is attached (its clientWidth): the first width above 0 sets the open default unless the
 *  person has toggled the head, and every width sets `is-narrow`; then a pending edit result takes the focus. */
export function renderStoryFold(doc, story, { edit = {} } = {}) {
  const view = storyViewState(edit.pipelineId);
  const el = doc.createElement('section');
  el.className = 'care-story';
  const head = storyHead(story);
  let line = null;
  let rows = null;
  let fill = null;
  if (story.removed.length > 0) {
    fill = doc.createElement('button');
    fill.type = 'button';
    fill.className = 'btn btn-sm btn-quiet care-story-fill';
    fill.textContent = FILL_LABEL;
    fill.title = FILL_TITLE;
  }
  if (story.parts.length) {
    ({ line, rows } = buildCheckFold(doc, story, 'Story', { open: true, text: () => head, rows: (d, s) => [partRows(d, s)] }));
    // The head line: the fold's head button, then "Fill in again" beside it (a sibling, never inside the button).
    const headLine = doc.createElement('div');
    headLine.className = 'care-story-head';
    headLine.append(line);
    if (fill) headLine.append(fill);
    el.append(headLine);
  } else {
    const headText = doc.createElement('p');
    headText.className = 'plan-fold-text';
    headText.textContent = head;
    el.append(headText);
    if (fill) el.append(fill);
  }
  if (story.intro === true) {
    const note = doc.createElement('p');
    note.className = 'cap care-story-intro';
    note.textContent = STORY_INTRO;
    el.append(note);
  }
  if (rows) el.append(rows);
  const status = doc.createElement('p');
  status.className = 'cap care-story-status';
  status.setAttribute('role', 'status');
  el.append(status);

  let toggled = typeof view.storyOpen === 'boolean';
  if (line && toggled) {
    rows.hidden = !view.storyOpen;
    line.setAttribute('aria-expanded', String(view.storyOpen));
  }
  let measured = false;
  if (line) line.addEventListener('click', () => { toggled = true; view.storyOpen = line.getAttribute('aria-expanded') === 'true'; });
  const edits = wireStoryEdits(doc, el, story, edit);
  const apply = (width) => {
    const narrow = width <= NARROW_CARD_MAX;
    el.classList.toggle('is-narrow', narrow);
    if (measured) return;
    measured = true;
    if (!line || toggled) return;
    rows.hidden = narrow;
    line.setAttribute('aria-expanded', String(!narrow));
  };
  const fit = (card) => {
    const stop = watchCardWidth(doc, card, apply);
    edits.focusPending(card);
    return stop;
  };
  return { el, fit, flushOpen: () => edits.flushOpen() };
}
