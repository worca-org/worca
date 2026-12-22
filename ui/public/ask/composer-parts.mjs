// ui/public/ask/composer-parts.mjs — the small parts of a chat composer: its icon buttons, the check mark of its menus,
// the quote chip, and the rules for its text box and its effort pick. The Chat page (ask-panel.mjs) and the browser
// extension's sidebar (extension/src/sidebar) draw their composers from these, so the two look and act the same. The
// parts hold no state and take the document they draw in: what a press does, where a draft is kept and where the focus
// goes stay with the caller. This file imports neither of them.
import { button, h } from '../dom.mjs';
import { icon, strokeSvg } from '../icons.mjs';

/** The most a composer's text box grows to; past it, it scrolls. */
const INPUT_MAX_PX = 120;

/** A button that is only an icon, named by its title. `glyph` is a ready svg, or path data drawn at the composer's size. */
export function iconButton(doc, cls, title, glyph, onClick) {
  return button(doc, null, { cls, icon: glyph && glyph.nodeType ? glyph : strokeSvg(doc, glyph, { size: 17, stroke: 1.9 }), title, label: title, onClick });
}

/** The ✓ beside the current pick in a menu: a stroke icon, not a character. */
export function checkMark(doc) {
  const n = h(doc, 'span', 'ask-model-check');
  n.append(icon(doc, 'check', 12));
  return n;
}

/** The quote the next message carries, above the attachments, with an × that takes it off. */
export function buildQuoteChip(doc, q, onRemove) {
  const chip = h(doc, 'div', 'ask-chip ask-chip-quote');
  chip.setAttribute('role', 'group');
  chip.setAttribute('aria-label', 'Quoted text');
  const m = h(doc, 'div', 'ask-chip-quote-m');
  m.append(h(doc, 'div', 'ask-chip-quote-k', q.src ? `From ${q.src}` : 'Quoting'), h(doc, 'div', `ask-chip-quote-t${q.code ? ' mono' : ''}`, q.text));
  chip.append(m, button(doc, null, { cls: 'ask-chip-x', icon: icon(doc, 'x', 12), label: 'Remove quote', onClick: onRemove }));
  return chip;
}

/** Size a composer's text box to its content: one line at least, INPUT_MAX_PX at most. Every write to its value from
 *  code needs a call, too: an assignment fires no input event, so the box would keep the height of the text before. */
export function sizeInput(input) {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight || 0, INPUT_MAX_PX)}px`;
}

/** The draft `cur` with `add` on a line of its own: what is there is kept, never replaced. */
export function appendDraftText(cur, add) {
  const a = String(add ?? '').trim();
  const c = String(cur ?? '');
  if (!a) return c;
  return c ? `${c.trimEnd()}\n${a}` : a;
}

/** The effort to send with a model: the picked one when the model offers it, else high, else the model's first. A model
 *  that is not in the catalog, or names no efforts, keeps the pick. */
export function coerceEffort(entry, effort) {
  if (!entry || !Array.isArray(entry.efforts) || entry.efforts.includes(effort)) return effort;
  return entry.efforts.includes('high') ? 'high' : entry.efforts[0];
}
