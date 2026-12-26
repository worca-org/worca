// Why: The jig loads this file in the browser: an import from the repo is not served there and stops it.

const GROUPS = ['variants', 'sizes', 'shapes', 'tones'];
const GENERIC_PARTS = new Set(['ic', 'n', 'num', 'ti', 'tb', 'tt', 'td']);

export function libraryClasses(components) {
  const out = new Map();
  for (const c of components) {
    const add = (cls, role) => {
      if (!cls || out.has(cls)) return;
      const scoped = !c.base.some((b) => cls.startsWith(b)) && (role !== 'part' || GENERIC_PARTS.has(cls));
      out.set(cls, { component: c.id, role, scoped });
    };
    for (const b of c.base) add(b, 'base');
    for (const g of GROUPS) for (const e of c[g] ?? []) add(e.class, g.slice(0, -1));
    for (const p of c.parts ?? []) add(p, 'part');
  }
  return out;
}

const tokens = (classList) => (Array.isArray(classList) ? classList : String(classList).split(/\s+/)).filter(Boolean);

export function describe(classList, components) {
  const have = new Set(tokens(classList));
  const c = components.find((x) => x.base.some((b) => have.has(b)));
  if (!c) return null;
  const out = { component: c.id };
  for (const g of GROUPS) {
    const list = c[g] ?? [];
    const hit = list.find((e) => e.class && have.has(e.class)) ?? list.find((e) => e.class === '') ?? null;
    out[g.slice(0, -1)] = hit ? hit.name : null;
  }
  return out;
}
