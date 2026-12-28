export const ROUND_STATE_OF = Object.freeze({
  planning: 'running', building: 'running', integrating: 'running',
  paused: 'paused', done: 'done', stopped: 'stopped', error: 'failed', interrupted: 'interrupted',
});

const TERMINAL = new Set(['done', 'stopped', 'failed', 'interrupted']);
const num = (v) => (Number.isFinite(v) ? v : 0);

function factsOf(frame) {
  const s = frame.stats && typeof frame.stats === 'object' ? frame.stats : {};
  return { agents: s.agentsTotal, costUsd: num(s.costUsd) + num(s.estimatedUsd), costKnown: s.costKnown === true, elapsedMs: s.elapsedMs, reason: frame.reason ?? null };
}

export function createRoundReceipts({ threadOfDesign, listMessages, flipCard, versionOf }) {
  const cards = new Map();
  const waiting = new Map();

  function resolve(frame) {
    const threadId = threadOfDesign(frame.designId);
    if (!threadId) return null;
    for (const message of listMessages(threadId)) {
      if (!Array.isArray(message.blocks)) continue;
      for (const b of message.blocks) {
        if (b && b.kind === 'card' && b.card && b.card.type === 'design-round' && b.card.buildId === frame.buildId) {
          return { threadId, cardId: b.id, state: b.state };
        }
      }
    }
    return null;
  }

  function onFrame(frame) {
    if (!frame || frame.type !== 'design-build' || !Object.hasOwn(ROUND_STATE_OF, frame.status)) return;
    const { buildId } = frame;
    let entry = cards.get(buildId);
    if (!entry) {
      entry = resolve(frame);
      if (!entry) { waiting.set(buildId, frame); return; }
      waiting.delete(buildId);
      cards.set(buildId, entry);
    }
    const state = ROUND_STATE_OF[frame.status];
    if (state !== entry.state) {
      const patch = state === 'running' ? { state }
        : { state, card: { ...factsOf(frame), ...(state === 'done' ? { version: versionOf(frame.designId) } : {}) } };
      flipCard(entry.threadId, entry.cardId, patch);
      entry.state = state;
    }
    if (TERMINAL.has(state)) cards.delete(buildId);
  }

  function posted(buildId) {
    const frame = waiting.get(buildId);
    if (!frame) return;
    waiting.delete(buildId);
    onFrame(frame);
  }

  return { onFrame, posted };
}
