import { h as make } from '../dom.mjs';

const errorOf = (e) => String((e && e.body && e.body.error) || (e && e.message) || e || 'Something went wrong');
const APPLIED = {
  round: (r) => `Round ${r.round} started · ${r.pr ? `push it to update PR #${r.pr}` : "it reports into the run's card"}`,
  'next-plan': (r) => `Added to Run ${r.index}'s plan`,
  'extra-run': (r) => `Run ${r.index} added`,
  'follow-up': (r) => (r.index ? `Run ${r.index} added` : 'Follow-up started'),
};

export function renderChangesCard(doc, { state, card }, { onStart, onNotNow }) {
  const h = (tag, cls, text) => make(doc, tag, cls, text);
  const l = card.landing;
  if (state === 'declined') { const s = h('div', 'ask-card-stub ask-actcard-stub', `Not now: ${l.title}`); s.dataset.changesCard = 'declined'; return s; }
  const root = h('div', `ask-card ask-mcard ask-changescard is-${state}`);
  root.dataset.changesCard = state; root.dataset.landing = l.kind;
  const head = h('div', 'ask-mcard-head');
  head.append(h('span', 'ask-mcard-kind', 'Changes'), h('span', 'ask-mcard-title', l.title));
  const body = h('div', 'ask-mcard-body');
  root.append(head, body);
  if (state === 'applied') { body.appendChild(h('div', 'ask-changescard-done', (APPLIED[l.kind] || (() => 'Done'))(card.result || {}))); return root; }
  body.appendChild(h('blockquote', 'ask-changescard-quote', card.text));
  const first = card.requirementsFirst && Number.isInteger(card.requirementsFirst.count) ? card.requirementsFirst.count : 0;
  if (first) body.appendChild(h('div', 'ask-changescard-first', firstLine(first, false)));
  if (l.kind === 'round') body.appendChild(h('div', 'ask-changescard-where', [`Branch ${l.target.sourceBranch}`, l.target.pr && l.target.pr.number ? `PR #${l.target.pr.number}` : ''].filter(Boolean).join(' · ')));
  const err = h('div', 'ask-card-err'); err.setAttribute('aria-live', 'polite');
  const actions = h('div', 'ask-mcard-actions');
  actions.appendChild(h('span', 'ask-card-actions-spacer'));
  const nn = h('button', 'btn btn-sm btn-quiet ask-card-not-now', 'Not now'); nn.type = 'button';
  const go = h('button', 'btn btn-sm btn-primary', l.start); go.type = 'button';
  const lock = (on) => { nn.disabled = on; go.disabled = on; };
  const act = (fn) => async () => { lock(true); err.textContent = ''; try { await fn(); } catch (e) { err.textContent = errorOf(e); lock(false); } };
  nn.addEventListener('click', act(onNotNow));
  go.addEventListener('click', act(onStart));
  actions.append(nn, go);
  root.append(err, actions);
  return root;
}

function firstLine(n, criteria) {
  return criteria
    ? `Criteria first: the ${n} agreed ${n === 1 ? 'criterion is' : 'criteria are'} updated before the plan.`
    : `Requirements first: the ${n} agreed ${n === 1 ? 'requirement is' : 'requirements are'} updated before the plan.`;
}

export function buildChangesChatCard(block, ctx, { criteriaOn = null } = {}) {
  const card = { ...(block.card || {}), result: block.card && block.card.result };
  const state = block.state === 'applied' || block.state === 'declined' ? block.state : 'proposed';
  const el = renderChangesCard(ctx.doc, { state, card }, {
    onStart: () => ctx.postCard(block, { verb: 'start' }),
    onNotNow: () => ctx.postCard(block, { verb: 'not-now' }),
  });
  const line = el.querySelector('.ask-changescard-first');
  if (line && typeof criteriaOn === 'function') {
    const parent = line.parentNode;
    const next = line.nextSibling;
    line.remove();
    Promise.resolve(criteriaOn(card)).catch(() => false).then((on) => {
      line.textContent = firstLine(card.requirementsFirst.count, on === true);
      parent.insertBefore(line, next && next.parentNode === parent ? next : null);
    });
  }
  return { el };
}
