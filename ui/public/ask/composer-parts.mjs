import { button, h } from '../dom.mjs';
import { icon, strokeSvg } from '../icons.mjs';

const INPUT_MAX_PX = 120;

export function iconButton(doc, cls, title, glyph, onClick) {
  return button(doc, null, { cls, icon: glyph && glyph.nodeType ? glyph : strokeSvg(doc, glyph, { size: 17, stroke: 1.9 }), title, label: title, onClick });
}

export function checkMark(doc) {
  const n = h(doc, 'span', 'ask-model-check');
  n.append(icon(doc, 'check', 12));
  return n;
}

export function buildQuoteChip(doc, q, onRemove) {
  const chip = h(doc, 'div', 'ask-chip ask-chip-quote');
  chip.setAttribute('role', 'group');
  chip.setAttribute('aria-label', 'Quoted text');
  const m = h(doc, 'div', 'ask-chip-quote-m');
  m.append(h(doc, 'div', 'ask-chip-quote-k', q.src ? `From ${q.src}` : 'Quoting'), h(doc, 'div', `ask-chip-quote-t${q.code ? ' mono' : ''}`, q.text));
  chip.append(m, button(doc, null, { cls: 'ask-chip-x', icon: icon(doc, 'x', 12), label: 'Remove quote', onClick: onRemove }));
  return chip;
}

export function sizeInput(input) {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight || 0, INPUT_MAX_PX)}px`;
}

export function sizeInputForPlaceholder(input, text) {
  if (text && !input.value) {
    // Why: browsers disagree on whether a placeholder counts towards scrollHeight; the value always does.
    input.value = text;
    sizeInput(input);
    input.value = '';
  } else sizeInput(input);
}

export function paintSuggestion(input, hint, { text, placeholder }) {
  const was = input.classList.contains('is-suggesting');
  input.placeholder = placeholder;
  input.classList.toggle('is-suggesting', !!text);
  hint.textContent = text ? `Suggestion: ${text}. Press Tab to use it.` : '';
  if (text) input.setAttribute('aria-describedby', hint.id);
  else input.removeAttribute('aria-describedby');
  if (text || was) sizeInputForPlaceholder(input, text);
}

export function appendDraftText(cur, add) {
  const a = String(add ?? '').trim();
  const c = String(cur ?? '');
  if (!a) return c;
  return c ? `${c.trimEnd()}\n${a}` : a;
}

export function coerceEffort(entry, effort) {
  if (!entry || !Array.isArray(entry.efforts) || entry.efforts.includes(effort)) return effort;
  return entry.efforts.includes('high') ? 'high' : entry.efforts[0];
}
