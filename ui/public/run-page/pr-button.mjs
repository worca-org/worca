import { CREATE_PR_LABEL, VIEW_PR_LABEL, VIEW_PRS_LABEL } from '../../../src/shared/ship-words.mjs';
import { icon } from '../icons.mjs';
import { withTip } from '../run-head.mjs';

export function setCtaContent(node, name, label) {
  const tx = document.createElement('span');
  tx.textContent = label;
  node.replaceChildren(icon(document, name, 16), tx);
}

const PR_CTA_MORPH_MS = 420;

const PR_CTA_OUT_MS = 380;

const PR_CTA_LOOK = {
  create: { look: '', icon: 'pr-create', label: CREATE_PR_LABEL },
  push: { look: '', icon: 'arrow-up', label: '' },
  view: { look: 'pr-view', icon: 'pull-request', label: VIEW_PR_LABEL },
  merged: { look: 'pr-merged', icon: 'merge', label: VIEW_PR_LABEL },
};

export function paintPrCta(slot, { state = 'none', href = '', onClick = null, cls = '', label: own = '', title = '', tip = '', disabled = false, menu = false, ws = false, quiet = false } = {}) {
  if (!slot) return;
  // Why: Set before the early return: a repaint keeps the button, which must not act on an older group.
  slot._prClick = onClick;
  const sig = `${state}|${href}|${cls}|${own}|${title}|${tip}|${disabled}|${menu}|${ws}|${quiet}`;
  if (slot.dataset.sig === sig) return;
  const from = slot.dataset.state || 'none';
  slot.dataset.sig = sig;
  slot.dataset.state = state;
  clearTimeout(slot._prTimer);
  slot.classList.remove('is-pending', 'is-morph', 'is-out');
  slot.removeAttribute('aria-busy');
  slot.removeAttribute('aria-label');
  const done = (fn) => { slot._prTimer = setTimeout(fn, state === 'none' ? PR_CTA_OUT_MS : PR_CTA_MORPH_MS); };

  if (state === 'pending') {
    const spin = document.createElement('span');
    spin.className = 'rd-pr-spin';
    const wait = document.createElement('div');
    wait.className = 'rd-pr-wait';
    wait.setAttribute('aria-hidden', 'true');
    setCtaContent(wait, 'pr-create', CREATE_PR_LABEL);
    slot.replaceChildren(spin, wait);
    slot.classList.add('is-pending');
    slot.setAttribute('aria-busy', 'true');
    slot.setAttribute('aria-label', 'Checking the PR…');
    slot.hidden = false;
    return;
  }

  if (state === 'none') {
    if (from !== 'pending') { slot.replaceChildren(); slot.hidden = true; return; }
    slot.classList.add('is-out');
    done(() => {
      slot.classList.remove('is-out');
      slot.replaceChildren();
      slot.hidden = true;
    });
    return;
  }

  const { look, icon: glyph, label } = PR_CTA_LOOK[state];
  let ctl;
  if (state === 'create' || state === 'push') {
    ctl = document.createElement('button');
    ctl.type = 'button';
    ctl.addEventListener('click', () => { if (slot._prClick) slot._prClick(); });
  } else if (menu) {
    ctl = document.createElement('span');
    ctl.className = 'btn-split mini rd-pr-split';
    const caret = document.createElement('button');
    caret.type = 'button';
    caret.className = 'btn btn-icon rd-pr-more';
    caret.setAttribute('aria-haspopup', 'menu');
    caret.setAttribute('aria-expanded', 'false');
    caret.setAttribute('aria-label', ws ? 'PRs' : 'PR menu');
    caret.append(icon(document, 'chevron-down', 16));
    caret.addEventListener('click', () => { if (slot._prMenu) slot._prMenu(caret); });
    if (ws) {
      caret.className = 'btn rd-pr-more rd-pr-wsbtn';
      caret.setAttribute('data-rd-cta', '');
      setCtaContent(caret, 'pull-request', own || VIEW_PRS_LABEL);
      caret.append(icon(document, 'chevron-down', 16));
      ctl.append(caret);
    } else {
      const main = document.createElement('a');
      main.href = href; main.target = '_blank'; main.rel = 'noopener';
      main.className = ['btn', look, cls].filter(Boolean).join(' ');
      main.setAttribute('data-rd-cta', '');
      setCtaContent(main, glyph, own || label);
      ctl.append(main, caret);
    }
  } else {
    ctl = document.createElement('a');
    ctl.href = href;
    ctl.target = '_blank';
    ctl.rel = 'noopener';
  }
  if (!menu || state === 'create' || state === 'push') {
    ctl.className = ['btn', look || quiet ? '' : 'btn-primary', look, cls].filter(Boolean).join(' ');
    ctl.setAttribute('data-rd-cta', '');
    if (title) ctl.title = title;
    if (disabled && ctl.tagName === 'BUTTON') ctl.disabled = true;
    setCtaContent(ctl, glyph, own || label);
  }
  slot.hidden = false;
  const wait = from === 'pending' && slot.querySelector('.rd-pr-wait');
  if (!wait) { slot.replaceChildren(ctl); if (tip) withTip(ctl, tip, slot); return; }
  const fill = document.createElement('span');
  fill.className = ['rd-pr-fill', look].filter(Boolean).join(' ');
  wait.replaceWith(ctl);
  if (tip) withTip(ctl, tip, slot);
  slot.prepend(fill);
  slot.classList.add('is-morph');
  done(() => {
    slot.classList.remove('is-morph');
    fill.remove();
    slot.querySelector('.rd-pr-spin')?.remove();
  });
}
