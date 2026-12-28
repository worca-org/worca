export const MARK = Object.freeze({ work: '⏳', ok: '✅', fail: '❌', stop: '⏹️' });
export const REACT_RETRY_MS = Object.freeze([2000, 10000]);
const RETRY_AFTER_CAP_MS = 60 * 1000;
const LOGGED_KEEP = 200;
const FINAL = new Set(['ok', 'fail', 'stop']);

export const ACTION_DONE = Symbol('worca.chat.actionDone');

export function commandOutcome(reply) {
  if (reply && reply.severity === 'error') return 'fail';
  if (reply && reply.severity === 'warning' && reply[ACTION_DONE] !== true) return null;
  return 'ok';
}

const validTarget = (t) => !!t && typeof t === 'object' && typeof t.plugin === 'string' && typeof t.channelId === 'string'
  && typeof t.chatId === 'string' && t.chatId !== '' && typeof t.messageId === 'string' && t.messageId !== '';

export function createReceipts({ react = null, log = () => {}, sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); }) } = {}) {
  const chains = new Map();
  const logged = new Set();

  function warnOnce(t, err, what) {
    const text = String(err?.message || err);
    const key = `${t.plugin}/${t.channelId}\u0000${text}`;
    if (logged.has(key)) return;
    if (logged.size >= LOGGED_KEEP) logged.clear();
    logged.add(key);
    log('warn', `reaction ${what} on message ${t.messageId} failed: ${text}`);
  }

  async function call(t, emoji, on) {
    for (let i = 0; ; i++) {
      try {
        await react({ plugin: t.plugin, channelId: t.channelId, chatId: t.chatId, messageId: t.messageId, emoji, on });
        return;
      } catch (err) {
        if (err?.permanent === true || i >= REACT_RETRY_MS.length) { warnOnce(t, err, `${on ? 'add' : 'remove'} ${emoji}`); return; }
        const after = Number.isFinite(err?.retryAfterMs) && err.retryAfterMs > 0 ? Math.min(err.retryAfterMs, RETRY_AFTER_CAP_MS) : REACT_RETRY_MS[i];
        await sleep(after);
      }
    }
  }

  function enqueue(t, steps) {
    if (typeof react !== 'function' || !validTarget(t)) return Promise.resolve();
    const key = `${t.plugin}\u0000${t.channelId}\u0000${t.chatId}\u0000${t.messageId}`;
    const run = (chains.get(key) || Promise.resolve()).then(async () => { for (const [emoji, on] of steps) await call(t, emoji, on); });
    chains.set(key, run);
    run.finally(() => { if (chains.get(key) === run) chains.delete(key); });
    return run;
  }

  return {
    ack: (t) => enqueue(t, [[MARK.work, true]]),
    settle: (t, outcome) => enqueue(t, [[MARK.work, false], ...(FINAL.has(outcome) ? [[MARK[outcome], true]] : [])]),
    idle: () => Promise.all([...chains.values()]).then(() => {}),
  };
}
