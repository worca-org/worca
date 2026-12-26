import { registerChatCard } from '../chat/extensions.mjs';
import { buildChatReceipt } from '../chat/question.mjs';
import { roundRowText } from './chat.mjs';
import { buildDesignGateCard } from './gate-card.mjs';

export const DESIGN_CARD_TYPES = Object.freeze(['design-round', 'design-questions', 'design-sound']);

export function designCardFallback(block) {
  const c = block && block.card && typeof block.card === 'object' ? block.card : {};
  if (c.type === 'design-round') return Number.isSafeInteger(c.round) ? roundRowText(c, block.state) : 'A design round';
  if (c.type === 'design-sound') return 'Sound for the video';
  return typeof c.heading === 'string' && c.heading ? c.heading : 'Design questions';
}

export function registerDesignChatCards({ doc, studio, enabled = () => true }) {
  const hosts = new Map();
  function paint(entry) {
    let drawn = false;
    try { drawn = studio()?.paintCard(entry.el, entry.block) === true; } catch { drawn = false; }
    if (drawn) return;
    const line = buildChatReceipt(doc, designCardFallback(entry.block));
    line.classList.add('dsc-card-fallback');
    entry.el.replaceChildren(line);
  }
  function build(block) {
    const el = doc.createElement('div');
    el.className = 'dsc-card-host';
    el.dataset.designCard = String(block.id);
    const entry = { el, block };
    hosts.set(block.id, entry);
    paint(entry);
    return {
      el,
      handle: { blockChanged(b) { entry.block = b; paint(entry); } },
      dispose() {
        // Why: The chat builds the new card before it disposes the old one: a late dispose would drop the new one.
        if (hosts.get(block.id) !== entry) return;
        hosts.delete(block.id);
        try { studio()?.dropCard?.(block.id); } catch {}
      },
    };
  }
  for (const type of DESIGN_CARD_TYPES) registerChatCard(type, (block) => build(block));
  registerChatCard('design-gate', (block, ctx) => buildDesignGateCard(block, { ...ctx, enabled }));
  return {
    repaint() { for (const entry of hosts.values()) paint(entry); },
    size: () => hosts.size,
  };
}
