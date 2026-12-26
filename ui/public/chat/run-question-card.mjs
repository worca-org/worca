import { registerChatCard } from './extensions.mjs';
import { buildChatReceipt } from './question.mjs';
import { delegateQuestion } from '../question-delegate.mjs';
import { notSentText } from '../ask/card-chrome.mjs';
import { ANSWERED_ELSEWHERE, CLOSED_WORDS, RUN_QUESTION_TYPE } from '../../../src/shared/run-question.mjs';

export { RUN_QUESTION_TYPE };

const NOT_SENT = 'Answer not sent. It is still in the form; check the connection and send it again.';
const call = (fn, ...a) => (typeof fn === 'function' ? fn(...a) : undefined);

export function buildRunQuestionCard(block, ctx = {}, controls = {}) {
  const doc = ctx.doc || document;
  const card = (block && block.card) || {};
  const state = block && block.state;
  if (state === 'answered' && card.by === 'you') {
    const el = doc.createElement('div');
    el.className = 'chat-run-q';
    el.hidden = true;
    return { el, dispose: () => {} };
  }
  if (state === 'answered') return { el: buildChatReceipt(doc, ANSWERED_ELSEWHERE), dispose: () => {} };
  if (state !== 'proposed') return { el: buildChatReceipt(doc, CLOSED_WORDS[card.reason] || CLOSED_WORDS.other), dispose: () => {} };

  const ref = { runId: card.runId || null, pipelineId: card.run || null };
  const qid = String(card.questionId ?? '');
  const summary = card.summary || 'A question';
  const el = doc.createElement('section');
  el.className = 'chat-rc-q chat-run-q';
  el.setAttribute('aria-label', summary);
  el.dataset.questionId = qid;
  const head = doc.createElement('h3');
  head.className = 'chat-rc-q-head';
  head.textContent = summary;
  const wait = doc.createElement('p');
  wait.className = 'chat-run-q-wait';
  wait.textContent = '…';
  const body = doc.createElement('div');
  body.className = 'chat-rc-qbody';
  const panel = doc.createElement('div');
  panel.className = 'qpanel hidden';
  body.append(panel);
  const err = doc.createElement('div');
  err.className = 'chat-rc-q-err';
  err.textContent = NOT_SENT;
  err.setAttribute('role', 'status');
  err.hidden = true;
  const view = doc.createElement('a');
  view.className = 'chat-run-q-run';
  view.href = `#running/${card.runId || ''}`;
  view.textContent = 'View run';
  el.append(head, wait, body, err, view);

  const store = ctx.runStore || null;
  let dead = false;
  // Why: A resume gives the run a new id: by the run id alone this card would lose its question.
  const snap = () => (store && ((ref.pipelineId && call(store.byPipeline, ref.pipelineId)) || call(store.get, ref.runId))) || null;
  const liveQuestion = () => {
    const pq = snap()?.pendingQuestion;
    return pq && String(pq.id ?? '') === qid ? pq : null;
  };
  const showWait = () => {
    call(controls.releaseQuestion, body);
    panel.classList.add('hidden');
    wait.hidden = false;
    head.textContent = summary;
    head.hidden = false;
  };
  function paint() {
    if (dead) return;
    if (!liveQuestion()) { showWait(); return; }
    const q = call(controls.paintQuestion, ref, body);
    if (!q || (q.id != null && String(q.id) !== qid)) { showWait(); return; }
    wait.hidden = true;
    head.textContent = q.heading || summary;
    head.hidden = !!q.stepCard;
  }
  const undelegate = delegateQuestion(el, {
    question: () => (dead ? null : liveQuestion()),
    send: (payload) => {
      err.hidden = true;
      Promise.resolve()
        .then(() => call(controls.answer, ref, qid, payload))
        .then((ok) => {
          if (dead || ok === true) return;
          err.textContent = notSentText(ok) || NOT_SENT;
          err.hidden = false;
        })
        .catch(() => { if (!dead) { err.textContent = NOT_SENT; err.hidden = false; } });
    },
  });
  const mine = (runId) => runId === ref.runId || (!!ref.pipelineId && call(store?.get, runId)?.pipelineId === ref.pipelineId);
  const unsubscribe = store && typeof store.subscribe === 'function'
    ? store.subscribe((runId, type) => { if (type !== 'log' && mine(runId)) paint(); }) : null;
  paint();
  return {
    el,
    dispose() {
      if (dead) return;
      dead = true;
      call(unsubscribe);
      call(undelegate);
      call(controls.releaseQuestion, body);
    },
  };
}

export function registerRunQuestionCard({ controls = {} } = {}) {
  registerChatCard(RUN_QUESTION_TYPE, (block, ctx) => buildRunQuestionCard(block, ctx, controls));
}
