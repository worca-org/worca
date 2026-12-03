// ui/public/shape/changes-card.mjs — Shaper s5: the "Changes to …" proposal card (type 'changes'). Chrome: .ask-mcard.
// The card itself is ui/public/chat/changes-card.mjs (plan 08, 08-3); this file keeps the feature's wording of its
// "first" line (changesCriteriaOn) and wraps the chat builder with it.
// Small runs C4: the requirement-change card (type 'req-change') shares the chrome.
import { renderChangeRule } from './req-change.mjs';
import { criteriaOn } from './effort-word.mjs';
import { flagOn as liveFlagOn } from '../flags.mjs';
import { renderChangesCard, buildChangesChatCard as buildPlainChangesChatCard } from '../chat/changes-card.mjs';

export { renderChangesCard };
const errorOf = (e) => String((e && e.body && e.body.error) || (e && e.message) || e || 'Something went wrong');

const getJson = async (fetch, url) => {
  const r = await fetch(url);
  if (!r || !r.ok) throw new Error(`${url} answered ${r ? r.status : 'nothing'}`);
  return r.json();
};

/** Slice 12 (D18): whether the card's feature is marked (its view has `ship.smallRuns`) with the live flag. Flag off: false
 *  with no fetch. The feature is the landing's own (a follow-up), else the slice of the round's run. Any failure: false. */
export async function changesCriteriaOn(card, { fetch, flagOn } = {}) {
  if (typeof flagOn !== 'function' || !flagOn('shaperSmallRuns') || typeof fetch !== 'function') return false;
  try {
    const t = (card && card.landing && card.landing.target) || {};
    let featureId = typeof t.featureId === 'string' && t.featureId ? t.featureId : null;
    if (!featureId && typeof t.roundOf === 'string' && t.roundOf) {
      featureId = (await getJson(fetch, `/api/shape/pipelines/${encodeURIComponent(t.roundOf)}/slice`))?.featureId || null;
    }
    if (!featureId) return false;
    const view = await getJson(fetch, `/api/shape/features/${encodeURIComponent(featureId)}`);
    return !!(view && view.ship && view.ship.smallRuns);
  } catch { return false; }
}

/** Slice 12 (D18): flag off, today's line is drawn at once. Flag on, the line waits for the marker and is inserted at its
 *  place once it resolves, in the criteria words for a marked feature and today's otherwise. */
export function buildChangesChatCard(block, ctx) {
  const flagOn = (k) => liveFlagOn(k, ctx.doc);
  return buildPlainChangesChatCard(block, ctx, flagOn('shaperSmallRuns')
    ? { criteriaOn: (card) => changesCriteriaOn(card, { fetch: ctx.fetch, flagOn }) } : {});
}

/** Small runs C4 (D13): the `req-change` card. Proposed: the reason as the quote, the new text once, how it lands and
 *  Not now / Change it (the one primary). Applied: a short receipt. Declined: a stub. A refused apply stays proposed,
 *  its message in the card's error line, the buttons unlocked. */
export function renderReqChangeCard(doc, { state, card }, { onStart, onNotNow }) {
  const h = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  if (state === 'declined') { const s = h('div', 'ask-card-stub ask-actcard-stub', `Not now: ${card.requirement}`); s.dataset.reqChangeCard = 'declined'; return s; }
  const root = h('div', `ask-card ask-mcard ask-changescard is-${state}`);
  root.dataset.reqChangeCard = state;
  const head = h('div', 'ask-mcard-head');
  head.append(h('span', 'ask-mcard-kind', 'Change'), h('span', 'ask-mcard-title', card.requirement));
  const body = h('div', 'ask-mcard-body');
  root.append(head, body);
  if (state === 'applied') { body.appendChild(h('div', 'ask-changescard-done', `Changed: ${card.requirement}`)); return root; }
  if (card.reason) body.appendChild(h('blockquote', 'ask-changescard-quote', card.reason));
  body.appendChild(h('div', 'ask-changescard-where', `Now it reads: “${card.to}”`));
  // A req-change card is proposed only on a marked feature (src/core/shape/changes.mjs requirementFit): the card is the marker.
  body.appendChild(renderChangeRule(doc, card.landsAs || 'none', { criteria: criteriaOn(doc, true) }));
  const err = h('div', 'ask-card-err'); err.setAttribute('aria-live', 'polite');
  const actions = h('div', 'ask-mcard-actions');
  actions.appendChild(h('span', 'ask-card-actions-spacer'));
  const nn = h('button', 'btn btn-sm btn-quiet ask-card-not-now', 'Not now'); nn.type = 'button';
  const go = h('button', 'btn btn-sm btn-primary', 'Change it'); go.type = 'button';
  const lock = (on) => { nn.disabled = on; go.disabled = on; };
  const act = (fn) => async () => { lock(true); err.textContent = ''; try { await fn(); } catch (e) { err.textContent = errorOf(e); lock(false); } };
  nn.addEventListener('click', act(onNotNow));
  go.addEventListener('click', act(onStart));            // success stays locked: the flip frame rebuilds the card
  actions.append(nn, go);
  root.append(err, actions);
  return root;
}

export function buildReqChangeChatCard(block, ctx) {
  const el = renderReqChangeCard(ctx.doc, { state: block.state === 'applied' || block.state === 'declined' ? block.state : 'proposed', card: block.card || {} }, {
    onStart: () => ctx.postCard(block, { verb: 'start' }),
    onNotNow: () => ctx.postCard(block, { verb: 'not-now' }),
  });
  return { el };
}
