import { MODEL_ENGINE_NAMES, engineLabel, isBetaEngine } from '../../../src/shared/engine-switch.mjs';
import { markTile } from './brand-marks.mjs';
import { notReadyWord } from './harness-state.mjs';
import { h as el, svg } from '../dom.mjs';

const tickDisc = (doc) => svg(doc, 'svg', { class: 'mdl-hx-check', viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' },
  svg(doc, 'circle', { cx: 12, cy: 12, r: 12 }), svg(doc, 'path', { d: 'M6.7 11.8l3.5 3.5 7.1-7.4' }));

function stateLine(doc, { known, ready, isDefault, row, locked }) {
  if (!known) return el(doc, 'span', 'mdl-hx-state', '');
  if (!ready) return el(doc, 'span', 'mdl-hx-state mdl-st mdl-st-sm off', notReadyWord(row, { locked }));
  return el(doc, 'span', 'mdl-hx-state mdl-st mdl-st-sm ok', isDefault ? 'Ready · Default for new runs' : 'Ready');
}

export function renderHarnessTiles(doc, { engines = null, picked = 'claude', defaultEngine = 'claude', locks = [], showDefault = false, label = 'Harness' } = {}) {
  const group = el(doc, 'div', 'mdl-hx');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  const known = Array.isArray(engines);
  const rows = new Map(known ? engines.filter((r) => r && r.name).map((r) => [r.name, r]) : []);
  const lockOf = new Map((Array.isArray(locks) ? locks : []).filter((l) => l && l.name).map((l) => [l.name, l]));
  const check = tickDisc(doc);

  const pick = (tile) => {
    for (const t of group.querySelectorAll('.mdl-hx-t')) {
      const on = t === tile;
      t.classList.toggle('on', on);
      t.setAttribute('aria-pressed', String(on));
    }
    tile.append(check);
  };

  for (const name of MODEL_ENGINE_NAMES) {
    const best = name === 'claude';
    const row = rows.get(name);
    const ready = known && !!row?.ready;
    const tile = el(doc, 'button', 'mdl-hx-t');
    tile.type = 'button';
    tile.dataset.engine = name;
    tile.setAttribute('aria-pressed', 'false');
    if (best) tile.classList.add('best');
    if (known && !ready) tile.classList.add('off');
    tile.append(
      markTile(doc, { kind: 'harness', key: name, size: best ? 'xl' : 'lg' }),
      el(doc, 'span', 'mdl-hx-name', engineLabel(name)),
      stateLine(doc, { known, ready, isDefault: showDefault && name === defaultEngine, row, locked: lockOf.has(name) }),
    );
    if (isBetaEngine(name)) tile.append(el(doc, 'span', 'badge blue', 'Beta'));
    if (best) tile.append(el(doc, 'span', 'badge mdl-best', 'Best performance'));
    const lock = lockOf.get(name);
    if (lock) {
      tile.disabled = true;
      if (lock.reason) tile.title = lock.reason;
    } else if (known && row?.reason) {
      tile.title = row.reason;
    }
    tile.addEventListener('click', () => { if (!tile.disabled) pick(tile); });
    group.append(tile);
  }
  const all = [...group.children];
  const want = all.find((t) => t.dataset.engine === picked);
  const first = want && want.disabled ? all.find((t) => !t.disabled) : want;
  if (first) pick(first);
  return group;
}
