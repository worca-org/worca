import { runBodyFromCard } from '../../shared/run-card-body.mjs';
import { RUN_START_LIMITS, runStartVerdict } from '../../shared/chat-run-start.mjs';
import { SEQUENCE_CARD_TYPE } from './sequence-proposal.mjs';
import { errText } from '../../shared/error-text.mjs';

const HOUR_MS = 3_600_000;
const REFUSED = 'Not started by itself: ';
const SEQUENCE_LOCK = 'This card is being started.';
const FILE_GONE = 'An attached file is no longer in this chat.';
const TOO_LONG = 'it took too long';
const TIMED_OUT = Symbol('timed out');

export function cardRequirements(messages, cardId) {
  if (cardId == null || !Array.isArray(messages)) return [];
  const rows = messages.filter((r) => !(r && r.supersededBy));
  const at = rows.findIndex((r) => r && Array.isArray(r.blocks) && r.blocks.some((b) => b && b.kind === 'card' && b.id === cardId));
  for (let i = at - 1; i >= 0; i -= 1) {
    if (!rows[i] || rows[i].role !== 'user') continue;
    const blocks = Array.isArray(rows[i].blocks) ? rows[i].blocks : [];
    const seqs = [...new Set(blocks.filter((b) => b && b.kind === 'feature' && Number.isInteger(b.seq)).map((b) => b.seq))];
    return seqs.map((seq) => ({ seq }));
  }
  return [];
}

function within(call, ms) {
  let timer = null;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), ms); });
  const door = new Promise((resolve) => resolve(call()));
  return Promise.race([door, late]).finally(() => clearTimeout(timer));
}

export function createAutoStarter(deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const tried = new Map();

  function lastHour(threadId) {
    const t = now();
    const kept = (tried.get(threadId) || []).filter((at) => t - at < HOUR_MS);
    if (kept.length) tried.set(threadId, kept); else tried.delete(threadId);
    return kept;
  }

  function verdict({ threadId, card, input, mode, origin, channel = false, readOutside = false, tries = 0 } = {}) {
    const hour = lastHour(threadId);
    const confirm = input && typeof input === 'object' ? input.confirm : undefined;
    const v = runStartVerdict({ mode, origin, channel, confirm, card, readOutside, tries, triesThisHour: hour.length });
    if (v.start === 'now') tried.set(threadId, [...hour, now()]);
    return v;
  }

  const patch = (threadId, cardId, p) => { try { deps.patchCard(threadId, cardId, p); } catch {} };
  const stillProposed = (threadId, cardId) => {
    try { const found = deps.findCard(threadId, cardId); return Boolean(found && found.block && found.block.state === 'proposed'); } catch { return false; }
  };
  function refuse(threadId, cardId, error, { lost = false } = {}) {
    if (!lost && stillProposed(threadId, cardId)) patch(threadId, cardId, { starting: null, held: { code: 'refused', why: `${REFUSED}${error}` } });
    else patch(threadId, cardId, { starting: null });
    return { started: false, code: 'refused' };
  }

  async function start({ threadId, cardId, card, viewer = null, actor = null, actorSource = null, signal = null } = {}) {
    try {
      if (signal && signal.aborted) { patch(threadId, cardId, { starting: null }); return { started: false, code: 'stopped' }; }
      const c = card && typeof card === 'object' ? card : {};
      const sequence = c.type === SEQUENCE_CARD_TYPE;
      let call;
      if (sequence) call = () => deps.startSequence({ threadId, cardId, actor, actorSource });
      else {
        const body = runBodyFromCard(c, { threadId, cardId });
        if (!body) { patch(threadId, cardId, { starting: null }); return { started: false, code: 'needs' }; }
        const ids = Array.isArray(c.attachments) ? c.attachments.filter((a) => a && a.id).map((a) => a.id) : [];
        let extrasFiles = null;
        if (ids.length) {
          const files = deps.attachmentFiles(threadId, ids);
          if (!Array.isArray(files)) return refuse(threadId, cardId, FILE_GONE);
          extrasFiles = files;
        }
        if (!c.source) {
          const reqs = deps.requirementsOf(threadId, cardId);
          if (Array.isArray(reqs) && reqs.length) body.requirements = reqs;
        }
        call = () => deps.startRun({ body, viewer, extrasFiles });
      }
      const answer = await within(call, RUN_START_LIMITS.startMs);
      if (answer === TIMED_OUT) return refuse(threadId, cardId, TOO_LONG);
      const status = answer ? answer.status : undefined;
      if (Number.isInteger(status) && status >= 200 && status <= 299) return { started: true };
      const b = answer && answer.body;
      const error = b && typeof b.error === 'string' && b.error ? b.error : `request failed (${status})`;
      return refuse(threadId, cardId, error, { lost: sequence && status === 409 && error === SEQUENCE_LOCK });
    } catch (err) {
      return refuse(threadId, cardId, errText(err));
    }
  }

  return { verdict, start };
}

export function turnStartDeps(starter, { threadId, origin, mode, channel = false, outsideBefore = false, viewer = null, actor = null, actorSource = null } = {}) {
  return {
    startVerdict: (a = {}) => starter.verdict({ ...a, threadId, origin, channel,
      mode: typeof mode === 'function' ? mode() : mode, readOutside: Boolean(a.readOutside) || Boolean(outsideBefore) }),
    autoStart: (a = {}) => starter.start({ ...a, threadId, viewer, actor, actorSource }),
  };
}
