import { makeButton } from '../button.mjs';
import { h as make } from '../dom.mjs';
import { LEAVE_LIST_AS_IT_IS, MEMORY_MAX_LINES } from '../../../src/shared/memory-list.mjs';
import { registerChatCard } from './extensions.mjs';

const memoryPage = (scope) => (scope === 'everywhere' ? '#settings/memory' : `#projects/${scope}/memory`);

export function buildMemoryCard(block, ctx) {
  const doc = ctx.doc;
  const card = block.card || {};
  const choices = Array.isArray(card.choices) ? card.choices : [];
  const offered = new Set((Array.isArray(card.offer) ? card.offer : []).map(({ id }) => id));
  const root = make(doc, 'div', 'ask-memory');
  root.setAttribute('role', 'group');
  root.setAttribute('aria-label', card.title || 'Memory');
  root.dataset.memoryState = String(block.state || '');
  const dot = make(doc, 'span', 'status-dot is-dark-grey');
  dot.setAttribute('aria-hidden', 'true');
  const said = [['ask-memory-title', card.title], ['ask-memory-line', card.text], ['ask-memory-quiet', card.quiet]]
    .filter(([, text]) => text).map(([cls, text]) => make(doc, 'div', cls, text));
  const err = make(doc, 'div', 'ask-card-err', card.problem || '');
  err.setAttribute('aria-live', 'polite');

  const buttons = [];
  async function press(value) {
    for (const button of buttons) button.disabled = true;
    err.textContent = '';
    try { await ctx.postCard(block, { choice: value }); } catch (e) {
      err.textContent = (e && e.message) || 'That did not work. Try again.';
      for (const button of buttons) button.disabled = false;
    }
  }
  const pressable = (button, value) => { button.addEventListener('click', () => { void press(value); }); buttons.push(button); return button; };

  const rows = choices.filter(({ value }) => offered.has(value)).map(({ value, label }) => {
    const row = make(doc, 'div', 'ask-memory-row');
    const button = make(doc, 'button', 'row-btn row-btn-card', label);
    button.type = 'button';
    row.append(pressable(button, value));
    return row;
  });
  const pill = ({ value, label }) => pressable(makeButton(doc, { label, shape: 'pill', tone: 'soft' }), value);
  const pills = choices.filter(({ value }) => !offered.has(value) && value !== LEAVE_LIST_AS_IT_IS).map(pill);
  if (rows.length) pills.push(makeButton(doc, { label: `Show all ${MEMORY_MAX_LINES}`, shape: 'pill', tone: 'soft', href: memoryPage(card.scope) }));
  pills.push(...choices.filter(({ value }) => value === LEAVE_LIST_AS_IT_IS).map(pill));
  const actions = make(doc, 'div', 'ask-memory-actions');
  actions.append(...pills);

  const body = make(doc, 'div', 'ask-memory-body');
  body.append(...said, ...rows, err, ...(pills.length ? [actions] : []));
  root.append(dot, body);
  return { el: root };
}

export const registerMemoryCard = () => registerChatCard('memory', buildMemoryCard);
