// src/core/ask/shape-choice.mjs — "Chat asks before it proposes Shaper". In a browser chat a big task (the validated run
// card carries `nudge`) makes no card: Chat asks "Use Shaper / Run as is" and the answer decides the next card. One pure
// gate, applied by BOTH sides: the MCP child (tools.mjs propose_run, through tool-deps.mjs) and the parent (turn.mjs
// _onProposal), which mints the card whatever the child answered. Channel chats, the external MCP surface, the Workflows
// composer and chats that follow a Shaper feature are never gated.
import { validateQuestion } from './question-card.mjs';
import { conversationForThread } from '../chat/conversations.mjs';
import { listMessages, listRunLinks } from './store.mjs';
import { featureOfPipeline } from '../shape/features.mjs';
import { findPipelineRowById } from '../artifacts.mjs';
import { isShapeWorkflowId } from '../shape/run.mjs';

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
  if (blocks.slice(at + 1).some(isRunCard)) return { state: 'none' };
  if (b.state === 'answered' && SHAPE_CHOICE_IDS.includes(b.card.choice)) return { state: 'answered', choice: b.card.choice, cardId: b.id };
  return { state: 'none' };
}

const withoutNudge = (card) => { const { nudge, ...rest } = card; return rest; };

/** The gate (D7). Never throws: anything odd mints the card unchanged. */
export function shapeChoiceGate({ card, input, on, followsFeature, state } = {}) {
  try {
    if (!on || !card || !card.nudge || followsFeature) return { kind: 'mint', card };
    if (input && input.assess && input.assess.runAsIs === true) return { kind: 'mint', card: withoutNudge(card) };
    const st = state && state.state;
    if (st === 'answered') return { kind: 'mint', card: state.choice === 'run_as_is' ? withoutNudge(card) : card };
    if (st === 'open') return { kind: 'wait' };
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
    note: 'A "plan it first?" question is already open in this chat: no card was made. Say it waits for their answer and end your turn.' };
}

const DEFAULT_READERS = { conversationForThread, listMessages, listRunLinks, findPipelineRowById, featureOfPipeline };

/** The gate's inputs for a thread. Any failure gives `on: false`: today's behaviour. */
export function readShapeChoiceContext(threadId, { composer = false, readers } = {}) {
  const off = { on: false, followsFeature: false, messages: [] };
  try {
    if (!threadId || composer) return off;
    const r = { ...DEFAULT_READERS, ...(readers || {}) };
    if (r.conversationForThread(threadId)) return off;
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
