// src/core/ask/apply-card.mjs — how the person's answer to a proposed settings card is carried out: proposed → applied,
// failed or declined.
//
// The change happens here, behind the click, and never in the model's tool. Every kind of card follows the same steps, so
// a fix to the order of the refusals, or to what a failure leaves on the card, is made once. What a kind does differently
// is a step it hands in; ui/server/card-kinds.mjs has them in one table.
import { errText } from '../../shared/error-text.mjs';

const refuse = (status, error) => ({ status, body: { error } });

/** The 400 for a press that is neither Apply nor Decline, or null. */
export const appliedOrDeclined = (body) => (body?.state === 'applied' || body?.state === 'declined' ? null
  : refuse(400, 'state must be "applied" or "declined"'));

/**
 * Carry out one press on a proposed card. The refusals come in a fixed order: a wrong verb, a wrong body, a card that is
 * answered already, a caller who may not apply it, a card being applied right now.
 *
 * Nothing is awaited between the look at the card's state and `busy.add`: two presses at once would both find it proposed
 * and apply it twice. `gate` and `beforeApply` answer at once for that reason.
 *
 * @param {{threadId: string, block: object, body: object}} press  the card's stored block and the request's body
 * @param {object} steps
 * @param {Set<string>} steps.busy  the cards being applied now (shared with the route's other cards)
 * @param {(threadId: string, cardId: string, patch: object) => object|null} steps.flip  null: the card went with its chat
 * @param {((threadId: string, block: object) => Promise<object|null>)|null} [steps.startTurn]  tells the chat what became
 *   of the card; null: no turn, and the answer has no `turn`
 * @param {(body: object) => string|null} [steps.checkBody]  what is wrong with the rest of the body
 * @param {() => {status: number, body: object}|null} [steps.gate]  refuses the caller an Apply; a Decline is always theirs
 * @param {() => {status: number, body: object}|null} [steps.beforeApply]  refuses an Apply for now; the card stays proposed
 * @param {(card: object, body: object) => object|Promise<object>} steps.apply  the change → { ok: true, … } or
 *   { ok: false, error, … }, kept as the card's `result`. It sends its own frames: they are true even when the card is gone
 * @param {(err: any) => {ok: false, error: string}} [steps.failure]  the result of an apply that threw
 * @param {(block: object) => void} [steps.after]  what follows a change that landed on its card
 * @returns {Promise<{status: number, body: object}>}
 */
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
