import { errText } from '../../shared/error-text.mjs';

const refuse = (status, error) => ({ status, body: { error } });

export const appliedOrDeclined = (body) => (body?.state === 'applied' || body?.state === 'declined' ? null
  : refuse(400, 'state must be "applied" or "declined"'));

export async function applyProposedCard({ threadId, block, body }, {
  busy, flip, startTurn = null, checkBody = null, gate = null, beforeApply = null, apply, failure = (err) => ({ ok: false, error: errText(err) }), after = null,
}) {
  const badVerb = appliedOrDeclined(body);
  if (badVerb) return badVerb;
  const badBody = checkBody?.(body);
  if (badBody) return refuse(400, badBody);
  if (block.state !== 'proposed') return refuse(409, `card is ${block.state}`);
  const applying = body.state === 'applied';
  const refused = applying && gate?.();
  if (refused) return refused;
  // Why: Await nothing from here to busy.add: two presses at once would both apply the card.
  if (busy.has(block.id)) return refuse(409, 'card is being applied');

  let flipped;
  if (applying) {
    const notNow = beforeApply?.();
    if (notNow) return notNow;
    busy.add(block.id);
    try {
      let result;
      try { result = await apply(block.card, body); }
      catch (err) { result = failure(err); }
      flipped = flip(threadId, block.id, result.ok ? { state: 'applied', card: { result } } : { state: 'failed', error: result.error, card: { result } });
    } finally { busy.delete(block.id); }
  } else flipped = flip(threadId, block.id, { state: 'declined' });

  if (!flipped) return refuse(409, 'card vanished');
  if (flipped.state === 'applied') after?.(flipped);
  return { status: 200, body: { block: flipped, ...(startTurn ? { turn: await startTurn(threadId, flipped) } : {}) } };
}
