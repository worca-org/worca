const SHARED_RE = /^([0-9a-f]{16})@shared$/;
const text = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '');
export const lowName = (v) => text(v).toLowerCase();
const allLower = (s) => (s === s.toLowerCase() ? 1 : 0);

export function unionFind() {
  const parent = new Map();
  const find = (x) => {
    if (!parent.has(x)) parent.set(x, x);
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(x) !== r) { const next = parent.get(x); parent.set(x, r); x = next; }
    return r;
  };
  const union = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb); };
  return { find, union, has: (x) => parent.has(x) };
}

export const personOf = (r) => (typeof r?.actor === 'string' && r.actor ? r.person || r.actor : null);

export const personLabelOf = (r) => (personOf(r) ? r.person || (typeof r.actorName === 'string' && r.actorName) || r.actor : null);

export function joinPeople(records) {
  const uf = unionFind();
  const nodeOf = new Map();
  const idOf = (r) => `${r.actor}\u0000${typeof r.actorKey === 'string' ? r.actorKey : ''}`;
  const named = (r) => typeof r?.actor === 'string' && !!r.actor.trim();
  for (const r of records) {
    if (!named(r)) continue;
    const shared = SHARED_RE.exec(r.actor);
    const key = typeof r.actorKey === 'string' && r.actorKey ? r.actorKey : shared ? shared[1] : null;
    const name = !shared ? lowName(r.actor) : typeof r.actorName === 'string' && r.actorName.includes('@') ? lowName(r.actorName) : null;
    const node = key ? `k:${key}` : `n:${name}`;
    uf.find(node);
    if (key && name) uf.union(node, `n:${name}`);
    nodeOf.set(idOf(r), node);
  }
  const groups = new Map();
  for (const r of records) {
    if (!named(r)) continue;
    const root = uf.find(nodeOf.get(idOf(r)));
    if (!groups.has(root)) groups.set(root, new Map());
    const g = groups.get(root);
    g.set(r.actor, (g.get(r.actor) || 0) + 1);
  }
  const kind = (a) => (SHARED_RE.test(a) ? 2 : a.includes('@') ? 1 : 0);
  const best = new Map([...groups].map(([root, g]) => [root, [...g].sort((a, b) => kind(a[0]) - kind(b[0]) || b[1] - a[1]
    || allLower(a[0]) - allLower(b[0]) || (a[0] < b[0] ? -1 : 1))[0][0]]));
  return records.map((r) => {
    if (!r) return r;
    const person = named(r) ? best.get(uf.find(nodeOf.get(idOf(r)))) : null;
    if (person && person !== r.actor) return { ...r, person };
    if (!('person' in r)) return r;
    const { person: _drop, ...rest } = r;
    return rest;
  });
}
