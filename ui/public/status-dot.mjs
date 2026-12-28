import { ICONS } from './icons.mjs';

const symbolSvg = (name) => '<svg class="status-sym" width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" focusable="false">'
  + '<circle cx="12" cy="12" r="12" fill="currentColor" stroke="none"></circle>'
  + `<g fill="none" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ''}</g></svg>`;
const iconSvg = (name) => '<svg class="status-ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ` stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name] || ''}</svg>`;

export function paintStatusDot(el, m) {
  if (!el || !m) return;
  el.className = `status-dot is-${m.dot}${m.pulse ? ' is-pulse' : ''}${m.symbol ? ' has-sym' : ''}${!m.symbol && m.icon ? ' has-ic' : ''}`;
  el.dataset.state = m.state;
  if (m.symbol) {
    if (el.dataset.symbol !== m.symbol) { el.innerHTML = symbolSvg(m.symbol); el.dataset.symbol = m.symbol; }
  } else if (m.icon) {
    if (el.dataset.symbol !== `ic:${m.icon}`) { el.innerHTML = iconSvg(m.icon); el.dataset.symbol = `ic:${m.icon}`; }
  } else {
    el.replaceChildren();
    delete el.dataset.symbol;
  }
  if (m.symbol || (m.state === 'needs-you' && m.dot === 'amber') || m.dotLabel) {
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', m.dotLabel || m.word);
    el.removeAttribute('aria-hidden');
  } else {
    el.removeAttribute('role');
    el.removeAttribute('aria-label');
    el.setAttribute('aria-hidden', 'true');
  }
  if (m.dotLabel) el.title = m.dotLabel;
  else el.removeAttribute('title');
}

export const DONE_CHECK = Object.freeze({ state: 'ready', dot: 'done-check', pulse: false, symbol: 'check', word: 'Done' });

export function renderStatusDot(doc, m) {
  const el = doc.createElement('span');
  paintStatusDot(el, m);
  return el;
}
