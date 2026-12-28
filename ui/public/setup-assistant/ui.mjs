import { copyButton, copyFromButton } from '../copy-button.mjs';
import { button as domButton, h as el } from '../dom.mjs';

export { el };
export const button = (doc, text, cls, onClick) => domButton(doc, text, { cls, onClick });
export function badge(doc, tone, text) { return el(doc, 'span', `badge ${tone}`, text); }

export async function checkAgain(ctx, b, lineKey) {
  if (ctx.S.claudeChecking) return;
  ctx.set({ [lineKey]: '' }, { repaint: false });
  b.closest('.sg-body')?.querySelector('.sg-check-line')?.remove();
  const ok = await ctx.flows.recheck({ button: b });
  if (!ok) ctx.set({ [lineKey]: ctx.S.claudeChecked });
}

export function commandBox(doc, command) {
  const box = el(doc, 'div', 'sg-command');
  const text = el(doc, 'code', 'sg-command-text', command);
  const copy = copyButton(doc, { name: 'Copy command' });
  copy.addEventListener('click', () => { void copyFromButton(copy, command); });
  box.append(text, copy);
  return box;
}

const STATE_BADGE = Object.freeze({ ok: ['green', 'Done'], failed: ['red', 'Failed'], skipped: ['grey', 'Skipped'], refused: ['amber', 'Refused'] });
export function resultRow(doc, row, state = row.state) {
  const li = el(doc, 'li', 'sg-row'); li.dataset.step = row.id; li.dataset.state = state;
  let mark;
  if (STATE_BADGE[state]) mark = badge(doc, STATE_BADGE[state][0], STATE_BADGE[state][1]);
  else if (state === 'running') {
    mark = el(doc, 'span', 'sg-row-busy');
    const spin = el(doc, 'span', 'mk-phase-spin'); spin.setAttribute('aria-hidden', 'true');
    mark.append(spin, doc.createTextNode('Working…'));
  } else { mark = el(doc, 'span', 'mk-phase-dot'); mark.setAttribute('aria-label', 'Waiting'); }
  const main = el(doc, 'div', 'sg-row-main');
  main.append(el(doc, 'div', 'sg-row-name', row.label));
  if (row.line) main.append(el(doc, 'div', 'sg-row-line', row.line));
  li.append(mark, main);
  return li;
}
