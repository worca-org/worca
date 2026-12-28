import { planBulk } from '../shared/run-bulk.mjs';

const MAX_MEMBERS = 200;

export async function runBulk({ action, targets = [], groups = [] }, deps) {
  const resolved = targets.map((t) => deps.resolve(t)).filter(Boolean);
  const grouped = groups.map((g) => {
    const refs = g.kind === 'chain' ? (Array.isArray(g.members) ? g.members.slice(0, MAX_MEMBERS) : []) : deps.expandGroup(g);
    return { id: g.id, kind: g.kind, title: g.title || g.id, members: refs.map((m) => deps.resolve(m)).filter(Boolean) };
  });
  const plan = planBulk(action, [...grouped.map((g) => ({ id: `group:${g.id}`, title: g.title, members: g.members })), ...resolved]);
  const out = { ok: true, action, done: [], cancelled: [], skipped: plan.skip.map(({ id, title, reason }) => ({ id, title, reason })) };
  const fail = (t, e) => out.skipped.push({ id: t.id, title: t.title, reason: String(e && e.message ? e.message : e), ...(e?.lost ? { lost: e.lost } : {}) });
  for (const t of plan.cancel) {
    try { if (deps.cancel(t)) out.cancelled.push({ id: t.id, title: t.title }); else fail(t, 'could not cancel: it is starting'); } catch (e) { fail(t, e); }
  }
  for (const t of plan.apply) {
    try {
      const r = await deps[action](t);
      out.done.push({ id: t.id, title: t.title, ...(r?.warnings?.length ? { warnings: r.warnings } : {}) });
    } catch (e) { fail(t, e); }
  }
  return out;
}
