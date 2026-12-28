import { effortOn as defaultEffortOn } from '../connections.mjs';
import { MODEL_ENGINE_NAMES, engineLabel } from '../engine-switch.mjs';

const MODEL_MAX = 200;
const EFFORT_MAX = 32;

export function pickEngine(sel) {
  if (!sel || typeof sel !== 'object' || typeof sel.model !== 'string' || !sel.model) return null;
  return typeof sel.engine === 'string' && MODEL_ENGINE_NAMES.includes(sel.engine) ? sel.engine : null;
}

export function cleanPick(sel) {
  if (!sel || typeof sel !== 'object') return null;
  const model = typeof sel.model === 'string' ? sel.model.trim() : '';
  const effort = typeof sel.effort === 'string' ? sel.effort.trim() : '';
  const kept = model && model.length <= MODEL_MAX ? model : '';
  const engine = pickEngine({ model: kept, engine: sel.engine });
  const out = {
    ...(kept ? { model: kept } : {}),
    ...(effort && effort.length <= EFFORT_MAX ? { effort } : {}),
    ...(engine ? { engine } : {}),
  };
  return Object.keys(out).length ? out : null;
}

const withoutEngine = (p) => { if (!p) return p; const { engine: _e, ...rest } = p; return rest; };

export function pickOnEngine(sel, engine, env) {
  return pickOrDrop(sel, engine, env).pick;
}

export function pickOrDrop(sel, engine, { runs, efforts, effortOn = defaultEffortOn, envOf = null, dropPins = false }) {
  if (!sel || typeof sel !== 'object') return { pick: {}, dropped: null };
  const h = pickEngine(sel);
  if (h && envOf) {
    const own = h !== engine ? envOf(h) : { runs, efforts, effortOn };
    const judged = judge(sel, h, { effortOn: defaultEffortOn, ...own });
    return { pick: judged.pick.model ? { ...judged.pick, engine: h } : judged.pick, dropped: judged.dropped };
  }
  if (h && dropPins && h !== engine) return { pick: {}, dropped: cleanPick(sel) };
  const judged = judge(sel, engine, { runs, efforts, effortOn });
  return { pick: judged.pick, dropped: withoutEngine(judged.dropped) };
}

function judge(sel, engine, { runs, efforts, effortOn }) {
  const model = typeof sel.model === 'string' && sel.model ? sel.model : undefined;
  if (model && !runs(model)) return { pick: {}, dropped: cleanPick(sel) };
  const own = typeof sel.effort === 'string' && sel.effort ? sel.effort : undefined;
  const effort = own && (engine === 'claude' || efforts.includes(own)) ? own : (own && model ? (effortOn(own, engine) || undefined) : undefined);
  const pick = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
  return { pick, dropped: !model && own && !effort ? cleanPick(sel) : null };
}

export function layerPick(layers) {
  const list = (Array.isArray(layers) ? layers : []).filter((l) => l && typeof l === 'object');
  const withModel = list.find((l) => l.model);
  if (withModel) {
    const engine = pickEngine(withModel);
    return { model: withModel.model, ...(withModel.effort ? { effort: withModel.effort } : {}), ...(engine ? { engine } : {}) };
  }
  const withEffort = list.find((l) => l.effort);
  return withEffort ? { effort: withEffort.effort } : {};
}

export function overPick(base, top) {
  const out = { ...(base || {}), ...(top || {}) };
  return top?.model !== undefined && !Object.hasOwn(top, 'engine') ? withoutEngine(out) : out;
}

const SOURCES = ['run', 'project', 'slot', 'template'];

export function resolveRolePicks({ roles, overlay, project, slot, engine, runs, efforts, effortOn = defaultEffortOn, envOf = null, dropPins = false }) {
  const out = {};
  const byKey = (map, key) => (map && typeof map === 'object' && Object.hasOwn(map, key) ? map[key] : null);
  for (const role of Array.isArray(roles) ? roles : []) {
    const layers = [cleanPick(byKey(overlay, role.key)), cleanPick(byKey(project, role.key)), cleanPick(byKey(slot, role.key)),
      cleanPick({ model: role.model, effort: role.effort, engine: role.engine })];
    const layered = layerPick(layers);
    const wanted = envOf || dropPins ? layered : withoutEngine(layered);
    if (!wanted.model && !wanted.effort) continue;
    const at = wanted.model ? layers.findIndex((l) => l?.model) : layers.findIndex((l) => l?.effort);
    const { pick, dropped } = pickOrDrop(wanted, engine, { runs, efforts, effortOn, envOf, dropPins });
    if (dropped) out[role.key] = { source: SOURCES[at], wanted };
    else if (pick.model || pick.effort) out[role.key] = { ...pick, source: SOURCES[at] };
  }
  return out;
}

const dropText = (w, E, instead) => (w.model ? `${w.model} is not on ${E}, runs ${instead.model}` : `effort ${w.effort} is not on ${E}, runs ${instead.effort}`);

export function pickDropWarnings(nodeCtx, { engine, quietTemplate = false, roleLabel = (nc, key) => key }) {
  const lines = new Set();
  const named = (w) => w && typeof w === 'object' && (typeof w.model === 'string' || typeof w.effort === 'string');
  const loud = (source) => source !== 'default' && !(quietTemplate && source === 'template');
  for (const nc of Object.values(nodeCtx && typeof nodeCtx === 'object' ? nodeCtx : {})) {
    if (!nc || nc.kind !== 'agent') continue;
    const node = nc.meta?.displayName || nc.key;
    const N = engineLabel(nc.engine || engine);
    if (named(nc.wanted) && loud(nc.wanted.source)) {
      const W = engineLabel(nc.wanted.engine || engine);
      lines.add(`${node}: ${dropText(nc.wanted, W, { model: nc.model || `${N}'s default model`, effort: nc.effort ? `effort ${nc.effort}` : `${N}'s default effort` })}`);
    }
    for (const [key, rec] of Object.entries(nc.roles && typeof nc.roles === 'object' ? nc.roles : {})) {
      if (!rec || !named(rec.wanted) || !loud(rec.source)) continue;
      const W = engineLabel(rec.wanted.engine || nc.engine || engine);
      lines.add(`${node} · ${roleLabel(nc, key)}: ${dropText(rec.wanted, W, { model: "the node's model", effort: "the node's effort" })}`);
    }
  }
  return [...lines];
}

export function autoPinWarnings(nodeCtx, { engine, roleLabel = (nc, key) => key }) {
  const D = engineLabel(engine);
  const lines = new Set();
  const pinned = (w) => w && typeof w === 'object' && typeof w.engine === 'string' && w.engine;
  for (const nc of Object.values(nodeCtx && typeof nodeCtx === 'object' ? nodeCtx : {})) {
    if (!nc || nc.kind !== 'agent') continue;
    const node = nc.meta?.displayName || nc.key;
    if (pinned(nc.wanted)) {
      lines.add(`${node}: set to ${engineLabel(nc.wanted.engine)}, but an Auto run uses one harness, so it runs ${nc.model || `${D}'s default model`} on ${D}`);
    }
    for (const [key, rec] of Object.entries(nc.roles && typeof nc.roles === 'object' ? nc.roles : {})) {
      if (!rec || !pinned(rec.wanted)) continue;
      lines.add(`${node} · ${roleLabel(nc, key)}: set to ${engineLabel(rec.wanted.engine)}, but an Auto run uses one harness, so it runs the node's model on ${D}`);
    }
  }
  return [...lines];
}
