// src/core/ask/shape-choice.mjs — "Chat asks before it proposes Shaper". In a browser chat a big task (the validated run
// card carries `nudge`) makes no card: Chat asks "Use Shaper / Run as is" and the answer decides the next card. One pure
// gate, applied by BOTH sides: the MCP child (tools.mjs propose_run, through tool-deps.mjs) and the parent (turn.mjs
// _onProposal), which mints the card whatever the child answered. Channel chats, the external MCP surface, the Workflows
// composer, design chats and chats that follow a Shaper feature are never gated. The card is answered by a pick on the
// card; a typed message leaves it open and Chat's reply ends with the pending line.
import { validateQuestion } from './question-card.mjs';
import { conversationForThread } from '../chat/conversations.mjs';
import { listMessages, listRunLinks, getThread, lastCardOfFlow } from './store.mjs';
import { featureOfPipeline } from '../shape/features.mjs';
import { findPipelineRowById } from '../artifacts.mjs';
import { isShapeWorkflowId } from '../shape/run.mjs';
import { designIdForThread } from '../design/chat-thread.mjs';

export const SHAPE_CHOICE_FLOW = 'shape-choice';
export const SHAPE_CHOICE_IDS = Object.freeze(['use_shaper', 'run_as_is']);

const HEADING = 'Your turn: plan it first?';
const QUESTION = 'This looks like a big task. Use Shaper?';
const WHY = 'Shaper settles the open decisions, then splits the work into small stories you approve before anything is built.';
const OPTIONS = Object.freeze([
  Object.freeze({ id: 'use_shaper', label: 'Use Shaper', description: 'questions, then stories to approve' }),
  Object.freeze({ id: 'run_as_is', label: 'Run as is', description: 'straight to building' }),
]);

const copyOptions = () => OPTIONS.map((o) => ({ ...o }));

/** The canonical question card (the server's words, whatever the model sent). */
export function shapeChoiceCard() {
  return { type: 'question', answer: 'choice', flow: SHAPE_CHOICE_FLOW, heading: HEADING, question: QUESTION, why: WHY, options: copyOptions() };
}

/** The ask_question input that makes that card: the card's fields without `type` and `flow`. */
export function shapeChoiceAsk() {
  const { type, flow, ...ask } = shapeChoiceCard();
  return ask;
}

/** Chat's one line before the card (R3). */
export function shapeChoiceLine(openDecisionCount) {
  return Number(openDecisionCount) >= 2
    ? `This looks like a big task, with ${Number(openDecisionCount)} decisions still open.`
    : 'This looks like a big task.';
}

/** An ask_question input that is exactly the "plan it first?" question. */
export function isShapeChoiceInput(input) {
  const r = validateQuestion(input);
  if (!r.ok || r.card.answer !== 'choice') return false;
  const ids = r.card.options.map((o) => o.id);
  return ids.length === SHAPE_CHOICE_IDS.length && SHAPE_CHOICE_IDS.every((id) => ids.includes(id));
}

const isRunCard = (b) => b && b.kind === 'card' && b.card && typeof b.card === 'object' && !b.card.type && typeof b.card.brief === 'string';

/** The thread's "plan it first?" state from its stored messages: the LAST shape-choice card decides; a run card after
 *  an ANSWERED one means the choice was used up (an open card stays open whatever follows it). Junk gives `none`. */
export function shapeChoiceState(messages) {
  const blocks = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (m && Array.isArray(m.blocks)) for (const b of m.blocks) blocks.push(b);
  }
  let at = -1;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i];
    if (b && b.kind === 'card' && b.card && b.card.type === 'question' && b.card.flow === SHAPE_CHOICE_FLOW) { at = i; break; }
  }
  if (at < 0) return { state: 'none' };
  const b = blocks[at];
  if (b.state === 'proposed') return { state: 'open', cardId: b.id };
  const runs = blocks.slice(at + 1).filter(isRunCard);
  // "Run as is" sticks for a change to the same pending run: while the last run card is still proposed (R10).
  if (runs.length && !(b.state === 'answered' && b.card.choice === 'run_as_is' && runs[runs.length - 1].state === 'proposed')) return { state: 'none' };
  if (b.state === 'answered' && SHAPE_CHOICE_IDS.includes(b.card.choice)) return { state: 'answered', choice: b.card.choice, cardId: b.id };
  return { state: 'none' };
}

export const SHAPE_CHOICE_PENDING_LINE = 'Answer the question above first. Your pick decides which card you get: Shaper or the ordinary run.';

/** The reply with the pending-question reminder as its last line, once. Never throws. */
export function withShapeChoicePendingLine(text) {
  const t = typeof text === 'string' ? text.trimEnd() : '';
  if (!t.trim()) return SHAPE_CHOICE_PENDING_LINE;
  return t.endsWith(SHAPE_CHOICE_PENDING_LINE) ? t : `${t}\n\n${SHAPE_CHOICE_PENDING_LINE}`;
}

const withoutNudge = (card) => { const { nudge, ...rest } = card; return rest; };

/** The gate (D7). Never throws: anything odd mints the card unchanged. */
export function shapeChoiceGate({ card, input, on, followsFeature, state } = {}) {
  try {
    if (!on || !card || followsFeature) return { kind: 'mint', card };
    // An open question holds every run card, whatever its kind.
    if (state && state.state === 'open') return { kind: 'wait' };
    if (!card.nudge) return { kind: 'mint', card };
    if (input && input.assess && input.assess.runAsIs === true) return { kind: 'mint', card: withoutNudge(card) };
    const st = state && state.state;
    if (st === 'answered') return { kind: 'mint', card: state.choice === 'run_as_is' ? withoutNudge(card) : card };
    const n = Array.isArray(card.nudge.openDecisions) ? card.nudge.openDecisions.length : 0;
    return { kind: 'ask', line: shapeChoiceLine(n), ask: shapeChoiceAsk() };
  } catch { return { kind: 'mint', card }; }
}

/** Added to the prompt of every turn that starts while the "plan it first?" card is open. It never quotes the line. */
export const SHAPE_CHOICE_OPEN_TURN_RULE = Object.freeze([
  '[plan it first? question open]',
  'A "plan it first?" question card (Use Shaper / Run as is) is still waiting in this chat.',
  'Only a pick on that card answers it; this message never does, whatever it says.',
  'Do not call propose_run, and never say you are preparing, making or starting a run or a run card.',
  'If the message asks to start, run, go on with or change the task, write nothing at all and end your turn.',
  'If it is about something else, answer that briefly as usual.',
  'Worca adds a one-line reminder under the reply itself; do not write one.',
].join('\n'));

/** What the model is told for an `ask` / `wait` gate (D12). */
export function shapeChoiceToolResult(gate) {
  if (gate && gate.kind === 'ask') {
    return { ok: false, askFirst: true, ask: gate.ask,
      note: 'No card was made. Call ask_question with `ask` and end your turn with no more text: Worca writes the one-line lead-in itself and shows the card under it. When the answer arrives, propose_run the same task again: Use Shaper with `shape` (the perspectives you judged), Run as is without `shape`.' };
  }
  return { ok: false, waiting: true,
    note: 'A "plan it first?" question is waiting for an answer in this chat, so no card was made, and only a pick on its card answers it. Write nothing more (no text about a run or a card), do not propose a run again, and end your turn now. Worca shows the reminder line itself.' };
}

const DEFAULT_READERS = { conversationForThread, listMessages, listRunLinks, findPipelineRowById, featureOfPipeline, designIdForThread, getThread, lastCardOfFlow };

/** The cheap on/off checks of the gate: no message history is read. Never throws. */
export function shapeChoiceOn(threadId, { composer = false, readers } = {}) {
  try {
    if (!threadId || composer) return false;
    const r = { ...DEFAULT_READERS, ...(readers || {}) };
    if (r.conversationForThread(threadId)) return false;
    if (r.designIdForThread(threadId)) return false;
    return true;
  } catch { return false; }
}

/** The gate's inputs for a thread. Any failure gives `on: false`: today's behaviour. */
export function readShapeChoiceContext(threadId, { composer = false, readers } = {}) {
  const off = { on: false, followsFeature: false, messages: [] };
  try {
    if (!shapeChoiceOn(threadId, { composer, readers })) return off;
    const r = { ...DEFAULT_READERS, ...(readers || {}) };
    const messages = r.listMessages(threadId) || [];
    const followsFeature = (r.listRunLinks(threadId) || []).some((l) => {
      if (!l || !l.pipelineId) return false;
      if (r.featureOfPipeline(l.pipelineId)) return true;
      const row = r.findPipelineRowById(l.pipelineId);
      return !!row && isShapeWorkflowId(row.workflow_id ?? row.workflowId);
    });
    return { on: true, followsFeature, messages };
  } catch { return off; }
}

/** The id of the thread's last shape-choice question card when it is still open, else null. One cheap read. Never throws. */
export function readShapeChoiceOpenCard(threadId, { composer = false, readers } = {}) {
  try {
    if (!threadId || composer) return null;
    const r = { ...DEFAULT_READERS, ...(readers || {}) };
    const b = r.lastCardOfFlow(threadId, SHAPE_CHOICE_FLOW);
    return b && b.state === 'proposed' && b.card && b.card.type === 'question' && typeof b.id === 'string' ? b.id : null;
  } catch { return null; }
}

/** The child's `shapeChoice` tool dep: null off a browser chat; setup reads no history, gate() reads it per call. */
export function shapeChoiceToolDep(threadId, { readers } = {}) {
  if (!threadId) return null;
  const r = { ...DEFAULT_READERS, ...(readers || {}) };
  let composer = false;
  try { composer = r.getThread(threadId)?.mode === 'composer'; } catch { composer = false; }
  if (!shapeChoiceOn(threadId, { composer, readers })) return null;
  let asked = false;
  return {
    gate(card, input) {
      const ctx = readShapeChoiceContext(threadId, { composer, readers });
      const g = shapeChoiceGate({ card, input, on: ctx.on, followsFeature: ctx.followsFeature, state: shapeChoiceState(ctx.messages) });
      if (g.kind === 'mint') return g;
      if (g.kind === 'ask') asked = true;
      return { kind: 'result', result: shapeChoiceToolResult(g) };
    },
    validateQuestion(input) {
      if (!asked) return { ok: false, errors: ['ask_question: in this chat it only asks the "plan it first?" question, after propose_run answers askFirst'] };
      if (!isShapeChoiceInput(input)) return { ok: false, errors: ['ask_question: pass the ask input propose_run gave you'] };
      return { ok: true, card: shapeChoiceCard(), note: 'The card is shown. End your turn now with no more text: Worca writes the one-line lead-in.' };
    },
  };
}

/** The reply of a turn that asked the question: the text written before the card (`cutAt`) without copies of Worca's
 *  line, then the line once as the last paragraph. Never throws. */
export function shapeChoiceReplyText({ text, line, cutAt } = {}) {
  try {
    const t = typeof text === 'string' ? text : '';
    const l = typeof line === 'string' ? line : '';
    if (!l) return t;
    const n = Number(cutAt);
    const end = Number.isFinite(n) ? Math.min(Math.max(Math.trunc(n), 0), t.length) : t.length;
    const kept = t.slice(0, end).split(l).join('').replace(/\n{3,}/g, '\n\n').trim();
    return kept ? `${kept}\n\n${l}` : l;
  } catch { return typeof text === 'string' && text ? text : (typeof line === 'string' ? line : ''); }
}
