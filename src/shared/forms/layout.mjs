import { ASK_CATALOG_VERSION, isKnownWidget } from './catalog.mjs';
import { isObj } from '../is.mjs';

const list = (v) => (Array.isArray(v) ? v : []);

export function effectiveItem(item, catalogVersion = ASK_CATALOG_VERSION) {
  for (let cur = item, hops = 0; isObj(cur) && hops < 4; cur = cur.fallback, hops += 1) {
    const needs = isObj(cur.requires) && Number.isInteger(cur.requires.askCatalog) ? cur.requires.askCatalog : 1;
    if (isKnownWidget(cur.widget) && needs <= catalogVersion) return cur;
  }
  return null;
}

export function childrenOf(item) {
  if (!isObj(item)) return [];
  if (item.widget === 'group') return [list(item.children)];
  if (item.widget === 'columns') return list(item.columns).map(list);
  if (item.widget === 'tabs') return list(item.tabs).map((t) => list(t && t.children));
  return [];
}

export function walkLayout(layout, fn, parents = []) {
  for (const raw of list(layout)) {
    const eff = effectiveItem(raw);
    fn(raw, eff, parents);
    for (const kids of childrenOf(eff || raw)) walkLayout(kids, fn, [...parents, eff || raw]);
  }
}

export function whenOk(when, values) {
  if (!isObj(when)) return true;
  const got = (field) => (isObj(values) && Object.hasOwn(values, field) ? values[field] : undefined);
  return Object.entries(when).every(([field, want]) => (
    Array.isArray(want) ? want.includes(got(field)) : got(field) === want));
}

export function visibleFields(layout, values) {
  const out = [];
  (function visit(items) {
    for (const raw of list(items)) {
      const eff = effectiveItem(raw);
      if (!eff || !whenOk(eff.when, values)) continue;
      if (typeof eff.field === 'string') out.push(eff.field);
      for (const kids of childrenOf(eff)) visit(kids);
    }
  })(layout);
  return out;
}

export function widgetsUsed(layout) {
  const seen = [];
  walkLayout(layout, (raw, eff) => { if (eff && !seen.includes(eff.widget)) seen.push(eff.widget); });
  return seen;
}
