import { modelGroups, modelSourceSuffix } from '../../src/shared/connections.mjs';

export const modelOptionText = (m) => (m.label || m.id) + modelSourceSuffix(m);

export function appendModelGroups(select, models, { engine = 'claude', text = modelOptionText } = {}) {
  const doc = select.ownerDocument;
  for (const g of modelGroups(models, { engine })) {
    const og = doc.createElement('optgroup'); og.label = g.label;
    for (const m of g.models) { const o = doc.createElement('option'); o.value = m.id; o.textContent = text(m); og.append(o); }
    select.append(og);
  }
}
