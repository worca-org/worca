import { EFFORT_RANK } from '../shared/connections.mjs';
import { GEMINI_EFFORTS } from './model-env.mjs';
import { agyVariantBase } from './engines/gemini.mjs';
import { listGlobalModels, addGlobalModel, updateGlobalModel, removeGlobalModel } from './settings.mjs';
import { modelUses, rewriteModelUses, rewriteProjectModelPicks } from './model-uses.mjs';

const AGY_TAIL_RE = /\s*\(AGY\)\s*$/i;
const rank = (e) => EFFORT_RANK[e] ?? 99;
const byRank = (a, b) => rank(a) - rank(b);

export function agyVariantGroups() {
  const all = listGlobalModels();
  const groups = new Map();
  for (const m of all.filter((x) => x.engine === 'gemini')) {
    const v = agyVariantBase(m.id, String(m.label || '').replace(AGY_TAIL_RE, ''));
    if (!v) continue;
    const key = v.base.toLowerCase();
    let g = groups.get(key);
    if (!g) { g = { base: v.base, name: null, variants: [] }; groups.set(key, g); }
    if (!g.name && v.baseName !== v.base) g.name = v.baseName;
    g.variants.push({ id: m.id, effort: v.effort });
    if (m.cost && !g.cost) g.cost = m.cost;
    else if (m.cost && JSON.stringify(m.cost) !== JSON.stringify(g.cost)) g.pricesDiffer = true;
  }
  let uses = null;
  const out = [];
  for (const g of groups.values()) {
    const holder = all.find((m) => m.id.toLowerCase() === g.base.toLowerCase());
    // Why: Without this, the merge would move picks onto another harness's model.
    if (holder && holder.engine !== 'gemini') continue;
    const baseExists = !!holder;
    if (g.variants.length < 2 && !baseExists) continue;
    if (!uses) uses = modelUses();
    const efforts = [...new Set(g.variants.map((x) => x.effort))].sort(byRank);
    const effortsAfter = [...new Set([...(holder?.efforts || []), ...efforts])].filter((e) => GEMINI_EFFORTS.includes(e)).sort(byRank);
    const loses = [
      ...(g.pricesDiffer ? ['Their prices differ: the first priced entry\'s price is kept.'] : []),
      ...(baseExists ? [] : [`Their labels are replaced by "${g.name || g.base} (AGY)".`]),
    ].join(' ');
    out.push({
      base: holder ? holder.id : g.base, name: g.name || g.base, efforts, effortsAfter, variants: g.variants, baseExists, loses,
      ...(g.cost ? { cost: g.cost } : {}),
      uses: g.variants.reduce((n, x) => n + (uses[x.id.toLowerCase()]?.length || 0), 0),
    });
  }
  return out;
}

let merging = null;

export async function mergeAgyVariants(base, deps = {}) {
  if (merging) throw new Error('an Antigravity merge is already running; try again when it finishes');
  merging = doMerge(base, deps);
  try { return await merging; } finally { merging = null; }
}

async function doMerge(base, deps) {
  const remove = deps.remove || removeGlobalModel;
  const want = String(base || '').trim().toLowerCase();
  const group = want ? agyVariantGroups().find((g) => g.base.toLowerCase() === want) : null;
  if (!group) throw new Error(`no Antigravity effort variants of "${String(base || '').trim()}" to merge`);
  const offered = new Set(GEMINI_EFFORTS);
  let created = false;
  if (group.baseExists) {
    const current = listGlobalModels().find((m) => m.id.toLowerCase() === want);
    const efforts = [...new Set([...(current.efforts || []), ...group.efforts])].filter((e) => offered.has(e)).sort(byRank);
    await updateGlobalModel(current.id, { efforts, ...(!current.cost && group.cost ? { cost: group.cost } : {}) });
  } else {
    await addGlobalModel({ id: group.base, label: `${group.name} (AGY)`, engine: 'gemini', efforts: group.efforts.filter((e) => offered.has(e)), ...(group.cost ? { cost: group.cost } : {}) });
    created = true;
  }
  const target = listGlobalModels().find((m) => m.id.toLowerCase() === want).id;
  const map = new Map(group.variants.map((v) => [v.id.toLowerCase(), { model: target, effort: v.effort }]));
  // Why: Rewrite picks before any removal: a crash in between would leave picks on a model that is gone.
  const project = rewriteProjectModelPicks(map);
  const user = await rewriteModelUses(map);
  const removed = [];
  for (const v of [...group.variants].sort((a, b) => byRank(a.effort, b.effort))) {
    if (!listGlobalModels().some((m) => m.id.toLowerCase() === v.id.toLowerCase())) continue;
    await remove(v.id);
    removed.push(v.id);
  }
  const late = rewriteProjectModelPicks(map);
  const lateUser = await rewriteModelUses(map);
  for (const k of ['steps', 'nodes', 'deciders', 'settings', 'saved']) project[k] += late[k];
  return { base: target, created, removed, rewrittenPicks: project.steps + project.nodes + project.deciders + project.settings + project.saved + user + lateUser };
}
