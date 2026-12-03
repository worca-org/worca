// src/core/ask/shape-choice.mjs — "Chat asks before it proposes Shaper". In a browser chat a big task (the validated run
// card carries `nudge`) makes no card: Chat asks "Use Shaper / Run as is" and the answer decides the next card. One pure
// gate, applied by BOTH sides: the MCP child (tools.mjs propose_run, through tool-deps.mjs) and the parent (turn.mjs
// _onProposal), which mints the card whatever the child answered. Channel chats, the external MCP surface, the Workflows
// composer, design chats and chats that follow a Shaper feature are never gated.
import { validateQuestion } from './question-card.mjs';
import { conversationForThread } from '../chat/conversations.mjs';
import { listMessages, listRunLinks } from './store.mjs';
import { featureOfPipeline } from '../shape/features.mjs';
import { findPipelineRowById } from '../artifacts.mjs';
import { isShapeWorkflowId } from '../shape/run.mjs';
import { designIdForThread } from '../design/chat-thread.mjs';

export const SHAPE_CHOICE_FLOW = 'shape-choice';
export const SHAPE_CHOICE_IDS = Object.freeze(['use_shaper', 'run_as_is']);

const HEADING = 'Your turn: plan it first?';
const QUESTION = 'This looks like a big task. Use Shaper?';
const WHY = 'Shaper asks the open decisions first and shows you the plan before anything is built.';
const OPTIONS = Object.freeze([
  Object.freeze({ id: 'use_shaper', label: 'Use Shaper', description: 'questions, then a plan to approve' }),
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

/** The typed replies that answer the open "plan it first?" card (R6): whole-phrase matches only. */
export const SHAPE_CHOICE_REPLIES = Object.freeze({
  use_shaper: Object.freeze(['use shaper', 'use the shaper', 'shaper', 'go with shaper', 'with shaper', 'plan it first', 'plan this first', 'plan first', 'plan it']),
  run_as_is: Object.freeze(['run as is', 'run it as is', 'as is', 'just run it', 'run it', 'no planning', 'no plan', 'skip planning', 'straight to building', 'build it as is']),
});

const lookupReply = (t) => {
  for (const id of SHAPE_CHOICE_IDS) if (SHAPE_CHOICE_REPLIES[id].includes(t)) return id;
  return null;
};

/** 'use_shaper' | 'run_as_is' | null for a typed message. Never throws. */
export function matchShapeChoiceReply(text) {
  if (typeof text !== 'string') return null;
  let t = text.toLowerCase().trim().replace(/\u2019/g, "'").replace(/-/g, ' ')
    .replace(/^["'`]+|["'`]+$/g, '').replace(/[.!\s]+$/, '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 40) return null;
  const hit = lookupReply(t);
  if (hit) return hit;
  t = t.replace(/^(?:yes|ok|okay|sure),?\s+/, '').replace(/,? please$/, '');
  return lookupReply(t);
}

/** { cardId, choice } when the shape-choice card is open and the text is exactly one of its answers; else null. */
export function typedShapeChoiceAnswer(messages, text) {
  try {
    const st = shapeChoiceState(messages);
    if (st.state !== 'open') return null;
    const choice = matchShapeChoiceReply(text);
    return choice ? { cardId: st.cardId, choice } : null;
  } catch { return null; }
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

/** What the model is told for an `ask` / `wait` gate (D12). */
export function shapeChoiceToolResult(gate) {
  if (gate && gate.kind === 'ask') {
    return { ok: false, askFirst: true, line: gate.line, ask: gate.ask,
      note: 'No card was made. Reply with exactly `line`, call ask_question with `ask`, then end your turn. When the answer arrives, propose_run the same task again: Use Shaper with `shape` (the perspectives you judged), Run as is without `shape`.' };
  }
  return { ok: false, waiting: true,
    note: 'A "plan it first?" question is waiting for an answer in this chat, so no card was made. Answer the person\'s message as usual, do not propose a run again, and end your turn. Worca adds the reminder line itself.' };
}

const DEFAULT_READERS = { conversationForThread, listMessages, listRunLinks, findPipelineRowById, featureOfPipeline, designIdForThread };

/** The gate's inputs for a thread. Any failure gives `on: false`: today's behaviour. */
export function readShapeChoiceContext(threadId, { composer = false, readers } = {}) {
  const off = { on: false, followsFeature: false, messages: [] };
  try {
    if (!threadId || composer) return off;
    const r = { ...DEFAULT_READERS, ...(readers || {}) };
    if (r.conversationForThread(threadId)) return off;
    if (r.designIdForThread(threadId)) return off;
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
