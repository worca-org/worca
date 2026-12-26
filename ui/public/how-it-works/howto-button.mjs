import { escapeHtml as esc } from '../../../src/shared/html.mjs';

const LABEL = 'How it works';
const TIP = 'How this area works';
const questionIcon = (px) => `<svg width="${px}" height="${px}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" `
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.8 9a3.2 3.2 0 1 1 5 2.7c-1.2.8-1.8 1.4-1.8 2.8"></path>'
  + '<path d="M12 18.5h.01"></path></svg>';
const MARK = '<span class="howto-new" aria-hidden="true" hidden></span>';

export function howtoButtonHtml({ id, cls, area, label = LABEL, size = 'md' }) {
  const classes = ['btn', 'btn-quiet', 'btn-icon', size === 'sm' ? 'btn-sm' : '', cls].filter(Boolean).join(' ');
  const attrs = [
    'type="button"', `class="${esc(classes)}"`, `title="${esc(area ? label : TIP)}"`,
    id ? `id="${esc(id)}"` : '', area ? `data-howto-area="${esc(area)}"` : '',
    area ? '' : 'data-min-level="simple"', `data-howto-label="${esc(label)}"`, `aria-label="${esc(label)}"`,
  ].filter(Boolean).join(' ');
  return `<button ${attrs}>${questionIcon(area ? 16 : 14)}${MARK}</button>`;
}

export function howtoButtonElement(doc, opts) {
  const t = doc.createElement('template');
  t.innerHTML = howtoButtonHtml(opts);
  return t.content.firstElementChild;
}

export function nameHowtoButton(btn, label) {
  btn.dataset.howtoLabel = label;
  btn.title = label;
  btn.setAttribute('aria-label', btn.dataset.new === 'true' ? `${label}, new` : label);
}

export function paintHowtoMark(btn, isNew) {
  if (!btn) return;
  btn.dataset.new = isNew ? 'true' : 'false';
  const mark = btn.querySelector('.howto-new');
  if (mark) mark.hidden = !isNew;
  const label = btn.dataset.howtoLabel;
  if (label) btn.setAttribute('aria-label', isNew ? `${label}, new` : label);
}
