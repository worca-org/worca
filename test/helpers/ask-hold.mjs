import { _testing } from '../../src/core/engines/mock.mjs';

export function holdMockTurn(t, at = (_f, i) => i === 0) {
  let release; const gate = new Promise((r) => { release = r; });
  let reached = 0;
  const hook = (f, i) => (at(f, i) ? (reached += 1, gate) : null);
  _testing.holdFrame = hook;
  const dispose = () => { release(); if (_testing.holdFrame === hook) _testing.holdFrame = null; };
  if (t) t.after(dispose);
  const letGo = () => {
    if (!reached) throw new Error('the hold held no frame yet: wait for reached() before you check anything in the middle of the turn');
    release();
  };
  return Object.assign(letGo, { reached: () => reached, dispose });
}
export const isTextDelta = (f) => f.type === 'stream_event' && f.event?.delta?.type === 'text_delta';
export const isAssistant = (f) => f.type === 'assistant';
export const isToolResult = (f) => f.type === 'user';
