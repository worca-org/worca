// ui/routes/chat/run-events.mjs — what a chat does with the events of a run it follows (plan 06, S20, S21, S22, S27).
// No route: attachAskFollower (ui/server.mjs) hands every follower event here with the link it came from
// ({ threadId, runId, cardId, origin }). Only `card` and `sequence` links get question cards (06-2) and wakes
// (06-3); every other origin keeps today's notices, which the follower posts on its own.
import {
  appendMessage as askAppendMessage, findCard as askFindCard, findRunLinksByPipeline as askFindRunLinksByPipeline,
  findRunQuestionCards as askFindRunQuestionCards, getRunLink as askGetRunLink, getThread as askGetThread, newAskId,
} from '../../../src/core/ask/store.mjs';
import {
  RUN_QUESTION_TYPE, questionOutcome, runQuestionHeading, runQuestionsAsCards, runStepLabel, youAnsweredText,
} from '../../../src/shared/run-question.mjs';
import { askSharedOwner, broadcast, flipCard } from '../../server.mjs';

/** Test seam (06-1 Δ5): `seen(link, event)` is called first for every event, so a row can prove the hand-off. */
export const _testing = { seen: null };

/** The run proposal card a link was started from (its `card`), or null. */
function linkCard(threadId, cardId) {
  if (!cardId) return null;
  try { return askFindCard(threadId, cardId)?.block?.card || null; } catch { return null; }
}

/** Whether a link's run questions are cards (C4): the follower's waiting notice is then not posted. */
export function carded(link) {
  return !!link && runQuestionsAsCards({ origin: link.origin, card: linkCard(link.threadId, link.cardId) });
}

/** The follower's sink. 06-2: a run that asks posts its question card (C4). */
export function runFollowerEvent(link, event, orch) {
  _testing.seen?.(link, event);
  if (event && event.kind === 'asked' && carded(link)) postQuestionCard(link, event.question || {}, orch);
}

/** One assistant row holding the question's card, broadcast as unread (C4). */
function postQuestionCard({ threadId, runId }, q, orch) {
  let snap = {};
  try { snap = (orch && typeof orch.getState === 'function' && orch.getState()) || {}; } catch { snap = {}; }
  const step = runStepLabel(snap.stepper, q.nodeId, typeof q.agent === 'string' ? q.agent : '');
  const run = (typeof snap.id === 'string' && snap.id) || askGetRunLink(threadId, runId)?.pipelineId || null;
  const card = { type: RUN_QUESTION_TYPE, run, runId, questionId: String(q.id ?? ''), step,
    questionKind: typeof q.kind === 'string' ? q.kind : 'question', summary: runQuestionHeading(q, step) };
  try {
    const message = askAppendMessage(threadId, { role: 'assistant', text: '', status: 'done',
      blocks: [{ kind: 'card', id: newAskId('card'), state: 'proposed', card }] });
    broadcast({ type: 'ask-message', threadId, message, unread: true });
  } catch { /* thread deleted mid-run */ }
}

/** A run's question went away (C7): its open cards flip to answered (by you or elsewhere) or closed, and an answer by
 *  the chat's owner leaves the line "You answered" (C6). Called once by resolvePending when it cleared a question;
 *  never throws, and a deleted chat is skipped. */
export function runQuestionResolved(entry, pq, { reason, by = null, payload = null } = {}) {
  try {
    const pipelineId = entry && entry.pipelineId;
    if (!pipelineId || !pq) return;
    const threads = new Set(askFindRunLinksByPipeline(pipelineId)
      .filter((l) => runQuestionsAsCards({ origin: l.origin, card: linkCard(l.threadId, l.cardId) })).map((l) => l.threadId));
    if (!threads.size) return;
    for (const { threadId, block } of askFindRunQuestionCards(pipelineId, pq.id)) {
      if (!threads.has(threadId) || block.state !== 'proposed') continue;
      try {
        const thread = askGetThread(threadId);
        if (!thread) continue;
        const mine = reason === 'answered' && (!askSharedOwner(thread) || by === thread.createdBy);
        const out = questionOutcome(reason, { mine });
        flipCard(threadId, block.id, { state: out.state, card: out.state === 'answered' ? { by: out.by } : { reason: out.reason } });
        if (out.by === 'you') {
          const text = youAnsweredText(pq, payload, block.card.step || '');
          const message = askAppendMessage(threadId, { role: 'system', text: `You answered: ${text}`,
            blocks: [{ kind: 'notice', lead: 'You answered', text }] });
          broadcast({ type: 'ask-message', threadId, message });
        }
      } catch { /* chat deleted meanwhile */ }
    }
  } catch { /* never breaks the run's resolution */ }
}
