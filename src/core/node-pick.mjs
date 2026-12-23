// src/core/node-pick.mjs — one agent step's model, effort and harness, picked from its layers. resolveGraph
// (workflows.mjs) builds the layers for every step of a graph; this file holds only the order between them.
import { effortOn } from '../shared/connections.mjs';
import { cleanPick, pickEngine } from '../shared/graph/role-slots.mjs';
import { factoryNodePick } from './factory-models.mjs';
import { roleOf } from './model-roles.mjs';

/** The answer of a layer that names nothing. */
export const NO_PICK = Object.freeze({ pick: Object.freeze({}), dropped: null });

const firstDefined = (...vals) => vals.find((v) => v !== undefined);
const named = (v) => typeof v === 'string' && v.trim() !== '';

/** The request the engine dropped, when it came from the WINNING raw layer (the first naming a model, else the first
 *  naming an effort): `{ model?, effort?, source }`, else null. A dropped layer some higher layer overrode never ran.
 *  @param {Array<[object|null|undefined, {dropped:object|null}, string|((field:string)=>string)]>} layers raw, owned, source */
function wantedOf(layers) {
  const asked = layers.map(([raw, res, source]) => ({ pick: cleanPick(raw), res, source }));
  const win = asked.find((l) => l.pick?.model) || asked.find((l) => l.pick?.effort);
  if (!win || !win.res.dropped) return null;
  const source = typeof win.source === 'function' ? win.source(win.pick.model ? 'model' : 'effort') : win.source;
  return { ...win.res.dropped, source };
}

/**
 * The model, effort and harness one agent step runs on. The first layer that names a model wins, with its own effort:
 * a pinned pair, this run's or the project's step pick (`sel`), the pick per agent (`legacy`), the step model (`slot`),
 * the workflow's own config with Worca's factory default behind it (`cfg`), then the role the step belongs to. A pick
 * the harness does not run is dropped and comes back as `wanted`.
 *
 * `roleFor` and `signedOutFor` read settings and may start the sign-in probe, so each is asked only where its answer can
 * decide: no role is read under a layer that names a model, and no sign-in for a factory default nothing would use.
 *
 * @param {{
 *   nodeId: string, authored: string, name?: string,
 *   sel?: object, over?: object, legacy?: object, slot?: object, cfg?: object, roleReview?: object|null,
 *   pair?: {model:string, effort?:string}|null, runModel?: string|null, auto?: boolean, engine: string, factorySource: string,
 *   owned: (sel:object|undefined) => {pick:object, dropped:object|null},
 *   roleFor: (opts?: {floor?:boolean}) => Promise<{pick:object, dropped:object|null, raw?:object, kind?:string}>,
 *   signedOutFor: (modelId:string) => Promise<boolean>,
 * }} o `authored` is the agent key the workflow names and `name` its display name; `over` is this run's own part of
 *   `sel`; `auto` is an Auto run, which owns its tuning; `owned` judges a pick on the harness it asks for.
 * @returns {Promise<{model:(string|undefined), effort:(string|undefined), engine:string, pinned:boolean, wanted:(object|null),
 *   source:(string|null), modelRole:(string|null), factoryNote:(object|null), config:object}>} `config` is `cfg` with the
 *   factory default filled in: the sub-agent model and effort of a step are read from it.
 */
export async function resolveNodePick({
  nodeId, authored, name = '', sel = {}, over, legacy = {}, slot, cfg = {}, roleReview = null,
  pair = null, runModel = null, auto = false, engine, factorySource, owned, roleFor, signedOutFor,
}) {
  const selO = owned(sel);
  // The legacy per-role layer (wf_default's storage) applies on ANY engine: `owned` already keeps a pick only when
  // the run's engine runs it, so a Claude pick on an opencode/codex run (and vice versa) is dropped exactly like a
  // node pick, while a pick the engine CAN run is honored. Before multi-engine, this was claude-only, which silently
  // discarded per-role picks the run window's Advanced → Agents rows save on other engines.
  const legacyO = owned(legacy);
  const selP = selO.pick;
  const legacyP = legacyO.pick;
  // A workflow pick that pins a harness counts as set: a Settings step slot skips it.
  const cfgPinned = !auto && !!pickEngine(cfg);
  const teamSkipped = !!(selP.model || selP.effort || legacyP.model || legacyP.effort) || cfgPinned;
  const teamO = teamSkipped ? NO_PICK : owned(slot);
  const team = teamO.pick;
  // The factory default at the template's position, when the authored config names neither model nor effort.
  const fac = factoryNodePick(authored, roleReview);
  let config = cfg;
  let factoryApplied = false;
  let factoryNote = null;
  if (fac && !named(cfg.model) && !named(cfg.effort)) {
    const higher = !!(selP.model || selP.effort || legacyP.model || legacyP.effort || team.model || team.effort);
    // Your role beats Worca's factory default: the default only fills a slot no role covers (the role layer below
    // then applies, as it does on any node no other layer names). A Worca role default is nobody's role: the factory
    // default wins over it; a stored "Let <tool> decide" is a role.
    const mine = !pair && !higher ? await roleFor({ floor: false }) : NO_PICK;
    if (mine.kind === 'cli-decides' || (mine.kind === 'role' && mine.pick.model)) {
      // nothing: the role applies
    } else if (!pair && !higher && await signedOutFor(fac.pick.model)) {
      factoryNote = { setting: fac.setting, nodeId, wanted: cleanPick(fac.pick) };
    } else {
      config = { ...fac.pick, ...cfg };
      factoryApplied = true;
    }
  }
  const cfgO = owned(config);
  const cfgP = cfgO.pick;
  const baseModel = firstDefined(selP.model, legacyP.model, team.model, cfgP.model);
  // An effort only travels with the model that advertises it: an override naming its own model must not
  // inherit a lower layer's effort — the legacy per-role effort included (a per-run overlay or a node pick
  // naming a model on wf_default).
  const baseEffort = selP.model ? selP.effort
    : firstDefined(selP.effort, legacyP.effort, team.effort, (legacyP.model || team.model) ? undefined : cfgP.effort);
  // #1450: a layer that names only an effort still takes its model from the role (or Worca's default), at that
  // layer's effort: a node with no model would run on the tool's own default.
  const roleO = baseModel === undefined ? await roleFor() : NO_PICK;
  const roleP = roleO.pick;
  // No silent fallbacks: the winning layer's request, when the engine dropped it (only layers that were consulted;
  // the merged `sel` is the run overlay where it names the field itself, else the project). A pinned pair bypasses.
  const ownSel = cleanPick(over);
  const layerWanted = pair ? null : wantedOf([
    [sel, selO, (field) => (ownSel?.[field] ? 'run' : 'project')],
    [legacy, legacyO, 'project'],
    [teamSkipped ? null : slot, teamO, 'slot'],
    [config, cfgO, factoryApplied ? factorySource : 'template'],
    [roleO.raw, roleO, 'slot'],
  ]);
  // A dropped factory default is recorded as wanted when nothing else was.
  const wanted = layerWanted || (!pair && factoryNote ? { ...factoryNote.wanted, source: 'default' } : null);
  const model = pair ? pair.model : (roleP.model ?? baseModel);
  // An effort-only layer's effort rides the role's model when that model offers it, else the role's own effort.
  const layerEffortOnRole = roleP.model && baseEffort !== undefined ? owned({ model: roleP.model, effort: baseEffort }).pick.effort : undefined;
  let effort = pair ? pair.effort : (roleP.model ? (layerEffortOnRole ?? roleP.effort) : baseEffort);
  // The node's harness: the winning layer's (baseModel's order) when it pinned one, else the run's. A pinned pair and a
  // role's model run on the run's harness.
  const won = [selP, legacyP, team, cfgP].find((p) => p && p.model !== undefined) || null;
  const nodeEngine = pair || roleP.model ? engine : (won?.engine || engine);
  const pinned = !pair && !roleP.model && !!won?.engine;
  // An effort-only layer in the default harness's vocabulary riding a pinned model: that harness's nearest one.
  if (nodeEngine !== engine) effort = effortOn(effort, nodeEngine) || undefined;
  return {
    model, effort, engine: nodeEngine, pinned, wanted,
    source: pair ? 'pair' : roleP.model ? (roleO.kind === 'worca-default' ? 'worca-default' : 'role')
      : selP.model ? (ownSel?.model ? (auto ? 'auto' : 'run') : 'project') : legacyP.model ? 'legacy'
        : team.model ? 'slot' : cfgP.model ? (factoryApplied ? 'factory' : 'template')
          : roleO.kind === 'cli-decides' ? 'cli-decides' : runModel ? 'run-model' : null,
    modelRole: roleP.model && roleO.kind === 'role' ? roleOf(`steps.${authored}`, { name }) : null,
    // The note names what ran instead, so it is finished here, with the final pick.
    factoryNote: factoryNote && { ...factoryNote, used: { model: model ?? runModel, effort: effort ?? null } },
    config,
  };
}
