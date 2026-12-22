// How a proposed settings card is answered (src/core/ask/apply-card.mjs): the order of the refusals, one apply at a time,
// and what the card and the chat get when the change lands, fails or has no card left to land on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyProposedCard, appliedOrDeclined } from '../src/core/ask/apply-card.mjs';

const BAD_STATE = { status: 400, body: { error: 'state must be "applied" or "declined"' } };

/** One proposed card with every step recorded in `log`; `over` replaces steps. */
function rig(over = {}, { state = 'proposed' } = {}) {
  const log = [];
  const busy = new Set();
  const block = { kind: 'card', id: 'card_00000001', state, card: { type: 'x', change: 1 } };
  const steps = {
    busy,
    flip: (threadId, cardId, patch) => { log.push(['flip', threadId, cardId, patch]); return { ...block, ...patch, card: { ...block.card, ...patch.card } }; },
    startTurn: async (threadId, flipped) => { log.push(['turn', threadId, flipped.state]); return { assistantMessageId: 'askm_1' }; },
    apply: async (card, body) => { log.push(['apply', card, body]); return { ok: true, detail: 'done' }; },
    after: (flipped) => log.push(['after', flipped.state]),
    ...over,
  };
  return { log, busy, block, press: (body) => applyProposedCard({ threadId: 'ask_1', block, body }, steps) };
}
const names = (log) => log.map(([step]) => step);

test('apply: the change runs once, its result lands on the card, and the chat hears of it', async () => {
  const r = rig();
  const answer = await r.press({ state: 'applied', scope: 'chat' });
  assert.deepEqual(answer, { status: 200, body: { block: { ...r.block, state: 'applied', card: { ...r.block.card, result: { ok: true, detail: 'done' } } }, turn: { assistantMessageId: 'askm_1' } } });
  assert.deepEqual(r.log, [
    ['apply', r.block.card, { state: 'applied', scope: 'chat' }],
    ['flip', 'ask_1', 'card_00000001', { state: 'applied', card: { result: { ok: true, detail: 'done' } } }],
    ['after', 'applied'], ['turn', 'ask_1', 'applied'],
  ]);
  assert.equal(r.busy.size, 0);
});

test('a declined card is flipped and told, and no step of the change runs', async () => {
  const never = () => assert.fail('a decline changes nothing');
  const r = rig({ gate: never, beforeApply: never, apply: never, after: never });
  const answer = await r.press({ state: 'declined' });
  assert.deepEqual([answer.status, answer.body.block.state, answer.body.turn], [200, 'declined', { assistantMessageId: 'askm_1' }]);
  assert.deepEqual(r.log, [['flip', 'ask_1', 'card_00000001', { state: 'declined' }], ['turn', 'ask_1', 'declined']]);
  assert.equal(r.busy.size, 0);
});

test('a change that fails: the card fails with the reason, the chat is told, and nothing follows it as a success', async () => {
  // Refused by its own answer, thrown, thrown in the first step before anything is awaited, and worded by the kind.
  const refused = { ok: false, error: 'no', code: 'NO' };
  for (const [over, result] of [
    [{ apply: async () => refused }, refused],
    [{ apply: async () => { throw Object.assign(new Error('boom'), { code: 'E' }); } }, { ok: false, error: 'boom' }],
    [{ apply: () => { throw new Error('at once'); } }, { ok: false, error: 'at once' }],
    [{ apply: async () => { throw Object.assign(new Error('boom'), { code: 'E' }); }, failure: (err) => ({ ok: false, error: `${err.message}!`, code: err.code }) }, { ok: false, error: 'boom!', code: 'E' }],
  ]) {
    const r = rig(over);
    const answer = await r.press({ state: 'applied' });
    assert.equal(answer.status, 200, 'the press was taken; the card says what became of it');
    assert.deepEqual(r.log.filter(([step]) => step !== 'apply'), [['flip', 'ask_1', 'card_00000001', { state: 'failed', error: result.error, card: { result } }], ['turn', 'ask_1', 'failed']]);
    assert.equal(r.busy.size, 0);
  }
});

test('the refusals, in order: the verb, the body, the card\'s state, who asks, one at a time, not now', async () => {
  const no = (status, error) => ({ status, body: { error } });
  const all = () => ({ checkBody: (body) => (body.scope ? null : 'scope is missing'), gate: () => no(403, 'not you'), beforeApply: () => no(409, 'not now') });
  let r = rig(all(), { state: 'applied' });
  for (const body of [undefined, null, {}, { state: 'nope' }]) assert.deepEqual(await r.press(body), BAD_STATE);
  assert.deepEqual(await r.press({ state: 'applied' }), no(400, 'scope is missing'));
  assert.deepEqual(await r.press({ state: 'applied', scope: 1 }), no(409, 'card is applied'));
  assert.deepEqual(r.log, []);
  r = rig(all());
  r.busy.add(r.block.id);
  assert.deepEqual(await r.press({ state: 'applied', scope: 1 }), no(403, 'not you'));
  assert.deepEqual(await r.press({ state: 'declined', scope: 1 }), no(409, 'card is being applied'), 'the gate is for the change only');
  assert.deepEqual(r.log, [], 'a refused press flips nothing');
  r = rig({ ...all(), gate: () => null });
  assert.deepEqual(await r.press({ state: 'applied', scope: 1 }), no(409, 'not now'));
  assert.deepEqual([r.log, r.busy.size], [[], 0], 'and the card can be pressed again');
});

test('two presses at once: the second is refused while the first applies, and the next is told the state', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  let ran = 0;
  const r = rig({ apply: async () => { ran += 1; await held; return { ok: true }; } });
  const first = r.press({ state: 'applied' });
  assert.deepEqual([...r.busy], [r.block.id], 'taken before the first press waits for anything');
  assert.deepEqual(await r.press({ state: 'applied' }), { status: 409, body: { error: 'card is being applied' } });
  assert.deepEqual(await r.press({ state: 'declined' }), { status: 409, body: { error: 'card is being applied' } });
  release();
  assert.equal((await first).status, 200);
  assert.deepEqual([ran, r.busy.size], [1, 0]);
});

test('a card that is gone when its answer lands: 409, and no turn starts', async () => {
  for (const state of ['applied', 'declined']) {
    const r = rig({ flip: () => null });
    assert.deepEqual(await r.press({ state }), { status: 409, body: { error: 'card vanished' } });
    assert.ok(!names(r.log).includes('turn') && !names(r.log).includes('after'), state);
    assert.equal(r.busy.size, 0);
  }
});

test('a flip that throws passes on, and the card can be pressed again', async () => {
  const r = rig({ flip: () => { throw new Error('disk full'); } });
  await assert.rejects(r.press({ state: 'applied' }), /disk full/);
  assert.equal(r.busy.size, 0);
});

test('a card whose change says it all starts no turn, and its answer has none', async () => {
  for (const state of ['applied', 'declined']) {
    const r = rig({ startTurn: null, after: undefined });
    assert.deepEqual(Object.keys((await r.press({ state })).body), ['block'], state);
  }
});

test('the verb check of the cards that answer in their own way', () => {
  assert.equal(appliedOrDeclined({ state: 'applied' }), null);
  assert.equal(appliedOrDeclined({ state: 'declined' }), null);
  for (const body of [{ state: 'saved' }, {}, null]) assert.deepEqual(appliedOrDeclined(body), BAD_STATE);
});
