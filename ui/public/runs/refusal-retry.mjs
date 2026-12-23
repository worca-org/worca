// ui/public/runs/refusal-retry.mjs — one press of a button whose request the server may refuse with a question: a cap, a
// base that moved, an engine that cannot keep the rules. The person is asked, and what they allow goes into the same
// body, which is sent again. The caller owns the questions, their order and what the page shows meanwhile.

import { UNREACHABLE_DETAIL } from '../action-errors.mjs';

/** What a start or a schedule without an answer says: it may have gone through, so never that it did not. */
export const NO_ANSWER = { title: 'No answer from Worca', detail: UNREACHABLE_DETAIL };

/** `{ ok, status, data }` of any answer; `data` is `{}` when a refusal has no readable body. Throws when no answer came:
 *  an ok answer that breaks off is none either, since nobody can tell what it said. */
export async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch (err) {
    if (res.ok) throw new Error('The answer could not be read', { cause: err });
  }
  return { ok: res.ok, status: res.status, data: data ?? {} };
}

/**
 * Send `body`, ask about each refusal somebody in `handlers` knows, and send again with what was allowed.
 *
 * A handler is `{ when(data, status, sent), ask(data, status, sent), once }`. They are tried in order, and `ask` answers
 *   - `{ patch }`: send again, with these fields put over the last body sent;
 *   - `{ stop: value }`: the person said no, or nothing is left to do;
 *   - `{ decline: true }`: go on to the next handler; with none left the refusal goes back to the caller.
 * `once` is for a press that asks each question at most once and never goes back to one above it.
 *
 * `beforeSend(sent)` runs before every send: the target may be gone since the last question, and `false` ends the press.
 * `refusal` (`{ status, data }`) is one already in hand, inside the answer to something else: asked before any send.
 *
 * Every result carries `sent`, the last body, so a Retry keeps what was allowed:
 *   `{ ok: true, status, data }`, a refusal `{ ok: false, status, data }`, `{ ok: false, stopped: true, value }`, or
 *   `{ ok: false, lost }` with the error of a request that got no answer.
 */
export async function postWithAsks({ post, body, handlers = [], beforeSend = () => true, refusal = null }) {
  let sent = body;
  let answer = refusal && { ok: false, ...refusal };
  let next = 0;   // the first handler that may still ask a `once` question
  for (;;) {
    if (!answer) {
      if ((await beforeSend(sent)) === false) return { ok: false, stopped: true, value: undefined, sent };
      try { answer = await post(sent); } catch (lost) { return { ok: false, lost, sent }; }
      if (answer.ok) return { ...answer, sent };
    }
    const { data, status } = answer;
    let patch = null;
    for (const [i, handler] of handlers.entries()) {
      if ((handler.once && i < next) || !handler.when(data, status, sent)) continue;
      next = Math.max(next, i + 1);
      const said = await handler.ask(data, status, sent);
      if ('stop' in said) return { ok: false, stopped: true, value: said.stop, sent };
      if (said.patch) { patch = said.patch; break; }
    }
    if (!patch) return { ...answer, sent };
    sent = { ...sent, ...patch };
    answer = null;
  }
}
