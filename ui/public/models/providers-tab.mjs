import { icon } from '../icons.mjs';
import { renderCopilotRow, renderOpenRouterRow, renderEndpointRow, renderSpeechRow, renderImagesRow, renderSoundRow } from '../bridge-view.mjs';
import { markTile } from './brand-marks.mjs';
import { providerState, providerSummary } from './provider-state.mjs';
import { h as el } from '../dom.mjs';

const ROWS = Object.freeze({
  copilot: { name: 'GitHub Copilot', mark: { kind: 'provider', key: 'copilot' }, body: (p, doc, signIn) => renderCopilotRow(p, { doc, signIn }) },
  openrouter: { name: 'OpenRouter', mark: { kind: 'provider', key: 'openrouter' }, body: (p, doc) => renderOpenRouterRow(p, { doc }) },
  openai: { name: 'OpenAI-compatible', mark: { kind: 'provider', key: 'openai' }, body: (p, doc) => renderEndpointRow(p, 'openai', { doc }) },
  anthropic: { name: 'Anthropic-compatible', mark: { kind: 'provider', key: 'anthropic' }, body: (p, doc) => renderEndpointRow(p, 'anthropic', { doc }) },
  speech: { name: 'Speech', mark: { kind: 'glyph', key: 'mic' }, body: (p, doc) => renderSpeechRow(p, { doc }) },
  images: { name: 'Image generation', mark: { kind: 'glyph', key: 'image' }, body: (p, doc) => renderImagesRow(p, { doc }) },
  sound: { name: 'Sound', mark: { kind: 'glyph', key: 'wave' }, body: (p, doc) => renderSoundRow(p, { doc }) },
});

const CARDS = Object.freeze([
  { id: 'mdl-sect-providers', title: 'Model providers', rows: ['copilot', 'openrouter', 'openai', 'anthropic'], note: true },
  { id: 'mdl-sect-media', title: 'Voice, pictures and sound', rows: ['speech', 'images', 'sound'], note: false },
]);

function brokerNote(doc, broker) {
  const note = el(doc, 'p', 'hint mv-broker-note', 'Keys and the GitHub Copilot sign-in are held by the credential broker: each person adds their own on the key page. Imports list models with your own key.');
  if (broker.keyPage) {
    const a = el(doc, 'a', 'mv-broker-link', 'Open the key page');
    a.href = broker.keyPage; a.target = '_blank'; a.rel = 'noopener';
    note.append(' ', a);
  }
  return note;
}

function foldRow(doc, p, name, { signIn, open, counts }) {
  const row = ROWS[name];
  const bodyId = `mdl-pv-${name}`;
  const expanded = Boolean(open[name]) || (name === 'copilot' && Boolean(signIn));
  const item = el(doc, 'section', 'drow drow-stack mv-pv-card');
  item.dataset.row = name;
  const head = el(doc, 'button', 'mdl-fold row-btn');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(expanded));
  head.setAttribute('aria-controls', bodyId);
  const caret = el(doc, 'span', 'mdl-fold-caret');
  caret.appendChild(icon(doc, 'chevron', 16));
  const txt = el(doc, 'span', 'mdl-fold-txt');
  txt.append(el(doc, 'span', 'mdl-fold-name', row.name), el(doc, 'span', 'mdl-fold-sum', providerSummary(p, name, counts)));
  const state = providerState(p, name, { hasModels: (counts[name] || 0) > 0 });
  head.append(caret, markTile(doc, { ...row.mark, size: 'lg', label: '' }), txt, el(doc, 'span', `mdl-st ${state.tone}`, state.text));
  const body = el(doc, 'div', 'mdl-fold-body');
  body.id = bodyId;
  body.hidden = !expanded;
  body.appendChild(row.body(p, doc, signIn));
  item.append(head, body);
  return item;
}

export function renderProvidersTab(providers, { doc = globalThis.document, signIn = null, open = {}, counts = {} } = {}) {
  const p = providers || {};
  const broker = p.broker && p.broker.enabled ? p.broker : null;
  const opts = { signIn, open: open || {}, counts: counts || {} };
  const root = el(doc, 'div', 'mdl-prov');
  for (const def of CARDS) {
    const sect = el(doc, 'h2', 'mdl-sect', def.title);
    sect.id = def.id;
    const card = el(doc, 'section', 'card drows mv-providers mv-providers-split');
    card.setAttribute('aria-labelledby', def.id);
    if (broker) {
      card.classList.add('mv-providers--broker');
      if (def.note) card.appendChild(brokerNote(doc, broker));
    }
    for (const name of def.rows) card.appendChild(foldRow(doc, p, name, opts));
    root.append(sect, card);
  }
  return root;
}

export function toggleProviderRow(root, name, force) {
  const item = root ? [...root.querySelectorAll('.mv-pv-card[data-row]')].find((r) => r.dataset.row === name) : null;
  const head = item ? item.querySelector(':scope > .mdl-fold') : null;
  const body = item ? item.querySelector(':scope > .mdl-fold-body') : null;
  if (!head || !body) return false;
  const next = typeof force === 'boolean' ? force : head.getAttribute('aria-expanded') !== 'true';
  head.setAttribute('aria-expanded', String(next));
  body.hidden = !next;
  return next;
}
