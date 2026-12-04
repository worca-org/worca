// src/core/chat-widgets/holds.mjs — a widget button's press rows and the two hooks that keep the button true afterwards
// (plan 01 C10, README S11, S12).
//
// A press posts two rows: the person's "You pressed" line and the button's proposal card, marked with `from` (the
// widget and the button). The card then moves on its own (Start, Schedule, Not now, a ticket that dies); `flipCard`
// hands each move to `widgetCardFlipped`, and the follower hands the run's pipeline id to `widgetRunKnown`. Both act on
// the store's hold primitives (store.mjs: holdButton, setHoldState, swapButton, columnHoldsCard), keep no record of
// their own, never read the Labs flag (S1: the outcome is recorded with the flag off too; the server sends the signal
// only while it is on), and run after the card's own write, never inside its transaction.
import { appendMessage } from '../ask/store.mjs';
import { getDb, prepare } from '../db.mjs';
import { readWidgetDoc, holdButton, setHoldState, swapButton, columnHoldsCard } from './store.mjs';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const NOTHING = Object.freeze({ changed: false, rev: null });
/** The card states that release the button (S11): it reads ready again. */
const RELEASED = new Set(['dismissed', 'superseded', 'failed']);

/** A block's `from`, or null when it is not a widget button's card. */
function fromOf(block) {
  const from = isObj(block) ? block.from : null;
  return isObj(from) && typeof from.widget === 'string' && typeof from.button === 'string' ? from : null;
}

/**
 * The press's two rows (S11 step 5, S12): a synthetic user row, then the assistant row holding the card.
 * @param {{ threadId: string, label: string, card: object, cardId: string, widgetId: string, buttonId: string }} args
 * @returns {{ user: object, assistant: object }}  the two stored messages
 */
export function postPressRows({ threadId, label, card, cardId, widgetId, buttonId }) {
  const user = appendMessage(threadId, {
    role: 'user',
    text: `The person pressed the widget button "${label}". Its proposal card follows.`,
    blocks: [{ kind: 'notice', synthetic: true, lead: 'You pressed', text: label }],
  });
  const assistant = appendMessage(threadId, {
    role: 'assistant', text: '', status: 'done',
    blocks: [{ kind: 'card', id: cardId, state: 'proposed', card, from: { widget: widgetId, button: buttonId } }],
  });
  return { user, assistant };
}

/**
 * Every card this button posted in the chat, in message order: an instr() filter in SQL on the `from` the press wrote,
 * then the exact match on the parsed block.
 * @returns {Array<{ id: string, state: string }>}
 */
export function openCardsOfButton(threadId, widgetId, buttonId) {
  getDb();
  const needle = `"from":${JSON.stringify({ widget: widgetId, button: buttonId })}`;
  const rows = prepare('SELECT blocks FROM ask_messages WHERE thread_id = ? AND blocks IS NOT NULL AND instr(blocks, ?) > 0 ORDER BY seq')
    .all(threadId, needle);
  const out = [];
  for (const r of rows) {
    let blocks;
    try { blocks = JSON.parse(r.blocks); } catch { continue; }
    if (!Array.isArray(blocks)) continue;
    for (const b of blocks) {
      const from = isObj(b) && b.kind === 'card' && typeof b.id === 'string' ? fromOf(b) : null;
      if (from && from.widget === widgetId && from.button === buttonId) out.push({ id: b.id, state: b.state });
    }
  }
  return out;
}

const answer = (r) => ({ changed: r.changed, rev: r.doc.rev });

/**
 * The card a button posted moved (S11's table). Nothing is read for a block without `from`.
 * @param {string} threadId
 * @param {{ id: string, state: string, from?: { widget: string, button: string }, sequenceId?: string }} block  the card as stored
 * @returns {{ changed: boolean, rev: number|null }}  rev null: the column was not read
 */
export function widgetCardFlipped(threadId, block) {
  const from = fromOf(block);
  if (!from || typeof block.id !== 'string') return NOTHING;
  try {
    const { id, state } = block;
    if (state === 'started' && typeof block.sequenceId === 'string' && block.sequenceId) return answer(swapButton(threadId, id, { group: block.sequenceId }));
    if (state === 'started') return answer(setHoldState(threadId, id, 'starting'));
    if (state === 'scheduled') return answer(setHoldState(threadId, id, 'scheduled'));
    if (RELEASED.has(state)) return answer(setHoldState(threadId, id, null));
    if (state !== 'proposed') return NOTHING;
    // Proposed again (Undo, a ticket that died): this card's hold waits; with none, the button holds for it when free.
    if (columnHoldsCard(threadId, id)) return answer(setHoldState(threadId, id, 'waiting'));
    const doc = readWidgetDoc(threadId);
    if (doc.holds[`${from.widget}/${from.button}`]) return { changed: false, rev: doc.rev };
    const held = holdButton(threadId, from.widget, from.button, id);
    return held ? { changed: true, rev: held.rev } : { changed: false, rev: doc.rev };
  } catch (err) {
    if (err && err.code === 'NO_THREAD') return NOTHING;
    throw err;
  }
}

/**
 * The run a held card started has its pipeline id: the button becomes `{ bind: { run }, label }` (D12). The column is
 * parsed only when it holds this card.
 * @returns {{ changed: boolean, rev: number|null }}
 */
export function widgetRunKnown(threadId, cardId, pipelineId) {
  if (typeof pipelineId !== 'string' || !pipelineId || !columnHoldsCard(threadId, cardId)) return NOTHING;
  return answer(swapButton(threadId, cardId, { run: pipelineId }));
}
