import { askKindOf } from './registry.mjs';
import { button, h } from '../dom.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';

export const SEND_FAILED = 'Could not send your answer. Try again.';

export const notSentText = (out) => (out && typeof out.lost === 'string' ? `It may not have been sent: ${out.lost}`
  : (typeof out === 'string' && out ? `Not sent: ${out}` : ''));

export function cardHead(doc, title, chip) {
  const head = h(doc, 'div', 'ask-mcard-head step-head');
  head.append(h(doc, 'b', 'ask-mcard-title', title), ...(chip ? [h(doc, 'span', 'ask-mcard-kind', chip)] : []));
  return head;
}

export function answerSender(deps, err, { after = () => {} } = {}) {
  let busy = false;
  const doc = deps.doc;
  const show = (msg) => { err.classList.remove('ok'); err.textContent = msg; err.hidden = false; };
  return (payload) => {
    if (busy) return Promise.resolve(false);
    busy = true; err.hidden = true;
    const pressed = doc && doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
    const refocus = () => { if (pressed && pressed.isConnected && (!doc.activeElement || doc.activeElement === doc.body)) pressed.focus(); };
    return new Promise((resolve) => resolve(deps.submit(payload)))
      .then((out) => {
        if (out !== true && err.hidden) show(notSentText(out) || SEND_FAILED);
        if (out !== true) refocus();
        return out === true;
      }, () => { if (err.hidden) show(SEND_FAILED); refocus(); return false; })
      .finally(() => { busy = false; after(); });
  };
}

export const errLine = (doc) => {
  const err = h(doc, 'div', 'plan-err'); err.hidden = true; err.setAttribute('role', 'alert');
  return err;
};
export const ownButton = (doc, cls, text, onClick) => button(doc, text, { cls: `btn ${cls}`,
  onClick: (e) => { e.stopPropagation(); if (!e.currentTarget.disabled) onClick(); } });

export function questionFocusTarget(root) {
  if (!root) return null;
  return root.querySelector('.qpanel:not(.hidden) .plan-actions:not([hidden]) .btn-primary:not([disabled])')
    || root.querySelector('.qpanel:not(.hidden) .plan-typed:not([hidden]) textarea')
    || root.querySelector('.qpanel:not(.hidden) :is(button, input, textarea, [tabindex]):not([disabled]):not([aria-haspopup])');
}

export const answerFieldOpen = (root) => !!root && !!root.querySelector('.qpanel:not(.hidden) .plan-actions[hidden], .qpanel:not(.hidden) .plan-actions[data-no-primary]');

export const plainAsk = (r) => !!openQuestion(r);

export const plainFormDrawn = (root, r) => plainAsk(r) && !!root && !root.hidden && !!root.querySelector('.qpanel:not(.hidden)');

export const ownHead = (pq) => ['plan', 'gate', 'recovery'].includes(askKindOf(pq));
