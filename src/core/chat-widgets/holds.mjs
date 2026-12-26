import { appendMessage } from '../ask/store.mjs';
import { getDb, prepare } from '../db.mjs';
import { readWidgetDoc, holdButton, setHoldState, swapButton, columnHoldsCard, proposalHash } from './store.mjs';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const NOTHING = Object.freeze({ changed: false, rev: null });
const RELEASED = new Set(['dismissed', 'superseded', 'failed']);
const SPENT = new Set(['started', 'scheduled']);

function fromOf(block) {
  const from = isObj(block) ? block.from : null;
  return isObj(from) && typeof from.widget === 'string' && typeof from.button === 'string' ? from : null;
}

export function postPressRows({ threadId, label, card, cardId, widgetId, buttonId, propose, starting = false, held = null }) {
  const user = appendMessage(threadId, {
    role: 'user',
    text: `The person pressed the widget button "${label}". Its proposal card follows.`,
    blocks: [{ kind: 'notice', synthetic: true, lead: 'You pressed', text: label }],
  });
  const assistant = appendMessage(threadId, {
    role: 'assistant', text: '', status: 'done',
    blocks: [{ kind: 'card', id: cardId, state: 'proposed', card, from: { widget: widgetId, button: buttonId },
      ...(propose === undefined ? {} : { fromProposal: proposalHash(propose) }),
      ...(starting ? { starting: true } : {}), ...(held ? { held } : {}) }],
  });
  return { user, assistant };
}

function cardBlocksOfButton(threadId, widgetId, buttonId) {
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
      if (from && from.widget === widgetId && from.button === buttonId) out.push(b);
    }
  }
  return out;
}

export function openCardsOfButton(threadId, widgetId, buttonId) {
  return cardBlocksOfButton(threadId, widgetId, buttonId).map((b) => ({ id: b.id, state: b.state, starting: Boolean(b.starting) }));
}

export function spentCardOfButton(threadId, widgetId, buttonId, propose) {
  const hash = proposalHash(propose);
  const spent = cardBlocksOfButton(threadId, widgetId, buttonId)
    .filter((b) => (SPENT.has(b.state) || (b.state === 'proposed' && b.starting))
      && (typeof b.fromProposal !== 'string' || b.fromProposal === hash));
  return spent.length ? spent[spent.length - 1].id : null;
}

const answer = (r) => ({ changed: r.changed, rev: r.doc.rev });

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
    const hold = block.starting ? 'starting' : 'waiting';
    if (columnHoldsCard(threadId, id)) return answer(setHoldState(threadId, id, hold));
    const doc = readWidgetDoc(threadId);
    if (doc.holds[`${from.widget}/${from.button}`]) return { changed: false, rev: doc.rev };
    const proposal = typeof block.fromProposal === 'string' ? block.fromProposal : null;
    const held = holdButton(threadId, from.widget, from.button, id, hold, { proposal });
    return held ? { changed: true, rev: held.rev } : { changed: false, rev: doc.rev };
  } catch (err) {
    if (err && err.code === 'NO_THREAD') return NOTHING;
    throw err;
  }
}

export function widgetRunKnown(threadId, cardId, pipelineId) {
  if (typeof pipelineId !== 'string' || !pipelineId || !columnHoldsCard(threadId, cardId)) return NOTHING;
  return answer(swapButton(threadId, cardId, { run: pipelineId }));
}
