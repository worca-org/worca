// test/helpers/ask-hold.mjs — hold a MOCK_SLOW Ask turn open at a chosen frame until the test releases it.
import { _testing } from '../../src/core/engines/mock.mjs';

// Why: Await reached() before a mid-turn assertion: a hold that never matched leaves a race that can pass.
export function holdMockTurn(t, at = (_f, i) => i === 0) {
  let release; const gate = new Promise((r) => { release = r; });
  let reached = 0;
  const hook = (f, i) => (at(f, i) ? (reached += 1, gate) : null);
  _testing.holdFrame = hook;
  const dispose = () => { release(); if (_testing.holdFrame === hook) _testing.holdFrame = null; };
  if (t) t.after(dispose);
  return Object.assign(() => release(), { reached: () => reached, dispose });
}
export const isTextDelta = (f) => f.type === 'stream_event' && f.event?.delta?.type === 'text_delta';
export const isAssistant = (f) => f.type === 'assistant';
export const isToolResult = (f) => f.type === 'user';
