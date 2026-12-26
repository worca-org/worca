import { effortOn } from '../shared/connections.mjs';
import { cleanPick, pickEngine } from '../shared/graph/role-slots.mjs';
import { factoryNodePick } from './factory-models.mjs';
import { roleOf } from './model-roles.mjs';

export const NO_PICK = Object.freeze({ pick: Object.freeze({}), dropped: null });

const firstDefined = (...vals) => vals.find((v) => v !== undefined);
const named = (v) => typeof v === 'string' && v.trim() !== '';

function wantedOf(layers) {
  const asked = layers.map(([raw, res, source]) => ({ pick: cleanPick(raw), res, source }));
  const win = asked.find((l) => l.pick?.model) || asked.find((l) => l.pick?.effort);
  if (!win || !win.res.dropped) return null;
  const source = typeof win.source === 'function' ? win.source(win.pick.model ? 'model' : 'effort') : win.source;
  return { ...win.res.dropped, source };
}

export async function resolveNodePick({
  nodeId, authored, name = '', sel = {}, over, legacy = {}, slot, cfg = {}, roleReview = null,
  pair = null, runModel = null, auto = false, engine, factorySource, owned, roleFor, signedOutFor, intentEffort = null,
}) {
  const selO = owned(sel);
  const legacyO = owned(legacy);
  const selP = selO.pick;
  const legacyP = legacyO.pick;
  const cfgPinned = !auto && !!pickEngine(cfg);
  const teamSkipped = !!(selP.model || selP.effort || legacyP.model || legacyP.effort) || cfgPinned;
  const teamO = teamSkipped ? NO_PICK : owned(slot);
  const team = teamO.pick;
  const fac = factoryNodePick(authored, roleReview);
  let config = cfg;
  let factoryApplied = false;
  let factoryNote = null;
  if (fac && !named(cfg.model) && !named(cfg.effort)) {
    const higher = !!(selP.model || selP.effort || legacyP.model || legacyP.effort || team.model || team.effort);
    const mine = !pair && !higher ? await roleFor({ floor: false }) : NO_PICK;
    if (mine.kind === 'cli-decides' || (mine.kind === 'role' && mine.pick.model)) {} else if (!pair && !higher && await signedOutFor(fac.pick.model)) {
      factoryNote = { setting: fac.setting, nodeId, wanted: cleanPick(fac.pick) };
    } else {
      config = { ...fac.pick, ...cfg };
      factoryApplied = true;
    }
  }
  const cfgO = owned(config);
  const cfgP = cfgO.pick;
  const baseModel = firstDefined(selP.model, legacyP.model, team.model, cfgP.model);
  const baseEffort = selP.model ? selP.effort
    : firstDefined(selP.effort, legacyP.effort, team.effort, (legacyP.model || team.model) ? undefined : cfgP.effort);
  const roleO = baseModel === undefined ? await roleFor() : NO_PICK;
  const roleP = roleO.pick;
  const ownSel = cleanPick(over);
  const layerWanted = pair ? null : wantedOf([
    [sel, selO, (field) => (ownSel?.[field] ? 'run' : 'project')],
    [legacy, legacyO, 'project'],
    [teamSkipped ? null : slot, teamO, 'slot'],
    [config, cfgO, factoryApplied ? factorySource : 'template'],
    [roleO.raw, roleO, 'slot'],
  ]);
  const wanted = layerWanted || (!pair && factoryNote ? { ...factoryNote.wanted, source: 'default' } : null);
  const model = pair ? pair.model : (roleP.model ?? baseModel);
  const layerEffortOnRole = roleP.model && baseEffort !== undefined ? owned({ model: roleP.model, effort: baseEffort }).pick.effort : undefined;
  let effort = pair ? pair.effort : (roleP.model ? (layerEffortOnRole ?? roleP.effort) : baseEffort);
  const won = [selP, legacyP, team, cfgP].find((p) => p && p.model !== undefined) || null;
  const nodeEngine = pair || roleP.model ? engine : (won?.engine || engine);
  const pinned = !pair && !roleP.model && !!won?.engine;
  if (nodeEngine !== engine) effort = effortOn(effort, nodeEngine) || undefined;
  if (effort === undefined && !pair && intentEffort) effort = (await intentEffort({ model: model ?? runModel, engine: nodeEngine })) ?? undefined;
  return {
    model, effort, engine: nodeEngine, pinned, wanted,
    source: pair ? 'pair' : roleP.model ? (roleO.kind === 'worca-default' ? 'worca-default' : 'role')
      : selP.model ? (ownSel?.model ? (auto ? 'auto' : 'run') : 'project') : legacyP.model ? 'legacy'
        : team.model ? 'slot' : cfgP.model ? (factoryApplied ? 'factory' : 'template')
          : roleO.kind === 'cli-decides' ? 'cli-decides' : runModel ? 'run-model' : null,
    modelRole: roleP.model && roleO.kind === 'role' ? roleOf(`steps.${authored}`, { name }) : null,
    factoryNote: factoryNote && { ...factoryNote, used: { model: model ?? runModel, effort: effort ?? null } },
    config,
  };
}
