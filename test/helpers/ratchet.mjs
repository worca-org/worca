import assert from 'node:assert/strict';

export function ratchet(found, listed, what, messages = {}) {
  const extra = found.filter((s) => !listed.includes(s));
  const stale = listed.filter((s) => !found.includes(s));
  const say = (m, list, dflt) => (typeof m === 'function' ? m(list) : m ?? dflt);
  assert.deepEqual(extra, [], say(messages.extra, extra, `new ${what}: fix it in the code (test/fixtures/ui-debt/guide-rules.json only shrinks)`));
  assert.deepEqual(stale, [], say(messages.stale, stale, `${what} no longer in the code: remove it from test/fixtures/ui-debt/guide-rules.json`));
}
