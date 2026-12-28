import { presetSetupSummary } from '../run-presets-names.mjs';
import { setRunButton } from '../icons.mjs';
import { h as make } from '../dom.mjs';

export const HOME_PRESETS_MAX = 6;

export function homePresets(presets, target, max = HOME_PRESETS_MAX) {
  const list = Array.isArray(presets) ? presets.filter((p) => p && p.id && p.scope) : [];
  const pinned = target ? list.filter((p) => p.scope.kind === target.kind && p.scope.ref === target.ref) : [];
  const all = [...pinned, ...list.filter((p) => p.scope.kind === 'global')];
  return { shown: all.slice(0, max), more: Math.max(0, all.length - max) };
}

export function createHomePresets({ doc, onUse, onMore }) {
  const h = (tag, cls, text) => make(doc, tag, cls, text);
  const el = h('section', 'chat-home-presets');
  el.hidden = true;
  const hd = h('h2', 'section-title chat-home-presets-h', 'Start from a preset');
  hd.id = 'chat-home-presets-h';
  el.setAttribute('aria-labelledby', hd.id);
  const row = h('div', 'chat-home-preset-row');
  row.setAttribute('role', 'group');
  el.append(hd, row);
  function render({ presets, target, workflowNames = null }) {
    const { shown, more } = homePresets(presets, target);
    row.replaceChildren();
    el.hidden = shown.length === 0;
    for (const p of shown) {
      const b = h('button', 'chat-home-preset');
      setRunButton(b, p.name);
      b.type = 'button';
      b.dataset.preset = p.id;
      const scope = p.scope.kind === 'global' ? 'Any project' : p.scope.kind === 'workspace' ? 'Only this workspace' : 'Only this project';
      b.title = `${scope} · ${presetSetupSummary(p.setup, workflowNames).text}`;
      b.addEventListener('click', () => onUse(p.id));
      row.append(b);
    }
    if (more) {
      const m = h('button', 'chat-home-preset-more', `${more} more…`);
      m.type = 'button';
      m.addEventListener('click', () => onMore());
      row.append(m);
    }
  }
  return { el, render };
}
