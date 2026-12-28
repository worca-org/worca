import { ago } from './branch-sync.mjs';
import { h } from './dom.mjs';
import { setRunButton } from './icons.mjs';
import { presetSetupSummary } from './run-presets-names.mjs';

export const PRESETS_EMPTY_TEXT = 'No presets yet. Set up a run in New run, then use Preset ▾ › Save as preset';

export function presetScopeLabel(scope, names = {}) {
  if (!scope || scope.kind === 'global') return 'Any project';
  const label = names[`${scope.kind}:${scope.ref}`] || scope.ref;
  return scope.kind === 'workspace' ? `Only workspace ${label}` : `Only ${label}`;
}

export function renderPresetsList(doc, presets, { names = {}, workflowNames = null, now = Date.now(), onUse, onRename, onDuplicate, onEditScope, onDelete } = {}) {
  const list = h(doc, 'div', 'presets-list drows');
  if (!presets.length) {
    list.append(h(doc, 'div', 'hist-empty', PRESETS_EMPTY_TEXT));
    return list;
  }
  for (const p of presets) {
    const card = h(doc, 'div', 'drow drow-stack preset-card');
    card.dataset.preset = p.id;
    const head = h(doc, 'div', 'pl-head');
    head.append(h(doc, 'b', 'preset-name', p.name), h(doc, 'span', 'badge', presetScopeLabel(p.scope, names)));
    if (p.scope && p.scope.kind !== 'global' && !names[`${p.scope.kind}:${p.scope.ref}`]) {
      head.append(h(doc, 'span', 'badge amber preset-gone', p.scope.kind === 'workspace' ? 'Workspace gone' : 'Project gone'));
    }
    card.append(head);
    const { workflow, engine } = presetSetupSummary(p.setup, workflowNames);
    const meta = h(doc, 'small', 'hint preset-meta');
    if (workflow) meta.append(h(doc, 'span', workflow.removed ? 'preset-wf muted' : 'preset-wf', workflow.text), ' · ');
    meta.append(h(doc, 'span', 'preset-engine', engine), ` · Updated ${ago(p.updatedAt, now)}`);
    card.append(meta);
    const acts = h(doc, 'div', 'pl-actions');
    for (const [label, act, fn] of [['Use', 'use', onUse], ['Rename', 'rename', onRename], ['Duplicate', 'duplicate', onDuplicate],
      ['Edit scope', 'scope', onEditScope], ['Delete', 'delete', onDelete]]) {
      const b = h(doc, 'button', act === 'use' ? 'btn btn-primary btn-sm' : 'btn btn-sm', label);
      b.type = 'button';
      b.dataset.act = act;
      if (act === 'use') setRunButton(b, 'Use');
      b.addEventListener('click', () => fn && fn(p));
      acts.append(b);
    }
    card.append(acts);
    list.append(card);
  }
  return list;
}
