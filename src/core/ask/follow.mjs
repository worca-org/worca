import { fmtMs, fmtRunCost } from '../chat/renderers.mjs';
import { runHeadlineMs } from '../../shared/run-elapsed.mjs';
import { stopperOf } from '../../shared/run-card.mjs';
import { TERMINAL_RUN } from '../../shared/run-steps.mjs';
import { redactAskText } from './redact.mjs';
import { pauseDetailLine } from '../../shared/cli-finding.mjs';

export { stopperOf } from '../../shared/run-card.mjs';

const MAX_QUESTION_NOTICES = 3;


export function attachRunFollower(orch, {
  threadId, runId, cardId = null, post = () => {}, updateStatus = () => {}, onDetached = null, onEvent = null,
} = {}) {
  let detached = false;
  let seenPipelineId = false;
  let title = '';
  const seenQuestions = new Set();
  const seenAsked = new Set();
  const emitEvent = (ev) => { try { onEvent?.(ev); } catch {} };

  const guard = (fn) => (payload) => {
    if (detached) return;
    try { fn(payload && typeof payload === 'object' ? payload : {}); } catch {}
  };

  const snapshot = () => { try { return (typeof orch.getState === 'function' && orch.getState()) || {}; } catch { return {}; } };
  const runName = () => title || snapshot().title || 'run';
  const finishLine = (status) => {
    const state = snapshot();
    const name = runName();
    const parts = [`Run finished: "${name}" · ${status}`];
    const dur = fmtMs(runHeadlineMs(state));
    if (dur) parts.push(dur);
    const cost = fmtRunCost(state.runEngine, state.totalCostUsd, state.runEngines);
    if (cost) parts.push(cost);
    return parts.join(' · ');
  };

  const handlers = {
    state: guard((p) => {
      if (typeof p.title === 'string' && p.title) title = p.title;
      const patch = {};
      if (!seenPipelineId && typeof p.id === 'string' && p.id) {
        seenPipelineId = true;
        patch.pipelineId = p.id;
      }
      if (p.status && !TERMINAL_RUN.has(p.status)) patch.status = p.status;
      updateStatus(patch);
    }),
    exec: guard((p) => {
      if (p.status !== 'start') return;
      updateStatus({ phase: p.agentKey || p.nodeId || null, status: 'running' });
    }),
    question: guard((p) => {
      const qid = String(p.id ?? 'q');
      if (!seenAsked.has(qid)) { seenAsked.add(qid); emitEvent({ kind: 'asked', question: p }); }
      if (seenQuestions.has(qid) || seenQuestions.size >= MAX_QUESTION_NOTICES) return;
      seenQuestions.add(qid);
      post({
        kind: 'question',
        text: `Run "${title || 'run'}" is waiting for your answer (${p.kind || 'question'})`,
        href: `#running/${runId}`,
      });
    }),
    error: guard((p) => {
      const message = typeof p.message === 'string' && p.message ? redactAskText(p.message) : 'unknown error';
      updateStatus({ status: 'error', cardFailed: message });
      post({ kind: 'failed', text: `Run failed: ${message}`, href: `#running/${runId}` });
      emitEvent({ kind: 'ended', status: 'failed', by: 'worca', message });
      detach();
    }),
    done: guard((p) => {
      const status = p.status || 'done';
      updateStatus({ status });
      if (status === 'paused') {
        const text = p.reason === 'error'
          ? `Run paused after an error ("${runName()}"): ${redactAskText(pauseDetailLine(p.detail || 'unknown error'))} · resume it from Running`
          : `Run paused: "${runName()}" · resume it from Running`;
        post({ kind: 'paused', text, href: `#running/${runId}` });
      } else if (status !== 'error') {
        post({ kind: 'done', text: finishLine(status), href: `#running/${runId}` });
      }
      if (status === 'done') emitEvent({ kind: 'ended', status: 'done', by: 'worca' });
      else if (status === 'stopped') emitEvent({ kind: 'ended', status: 'stopped', by: snapshot().reviewStop ? 'worca' : stopperOf(snapshot().lastAction?.by) });
      detach();
    }),
  };

  function detach() {
    if (detached) return;
    detached = true;
    for (const [name, handler] of Object.entries(handlers)) {
      try { orch.removeListener?.(name, handler); } catch {}
    }
    try { onDetached?.(); } catch {}
  }

  for (const [name, handler] of Object.entries(handlers)) orch.on(name, handler);
  return { detach, get detached() { return detached; }, threadId, runId, cardId };
}
