import { UNREACHABLE_DETAIL } from '../action-errors.mjs';

export const NO_ANSWER = { title: 'No answer from Worca', detail: UNREACHABLE_DETAIL };

export async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let data = null;
  try { data = await res.json(); } catch (err) {
    if (res.ok) throw new Error('The answer could not be read', { cause: err });
  }
  return { ok: res.ok, status: res.status, data: data ?? {} };
}

export async function postWithAsks({ post, body, handlers = [], beforeSend = () => true, refusal = null }) {
  let sent = body;
  let answer = refusal && { ok: false, ...refusal };
  let next = 0;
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
