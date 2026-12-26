import { classifyLoops } from '../../src/shared/graph/loops.mjs';
import { portsFnFor } from '../../src/shared/graph/ports.mjs';
import { runsOn } from '../../src/shared/connections.mjs';

function catalogEntryOf(catalog, id) {
  if (!id || !catalog) return null;
  const lc = String(id).toLowerCase();
  return catalog.find((m) => m && typeof m.id === 'string' && m.id.toLowerCase() === lc) || null;
}

const withoutEngine = ({ engine: _e, ...rest }) => rest;

export function healForEngine(t, { models, engine } = {}) {
  const catalog = Array.isArray(models) && models.length ? models : null;
  if (!catalog) return { t, enginePair: null };
  const foreign = (id, own) => {
    const on = own || engine;
    if (!on) return false;
    const hit = catalogEntryOf(catalog, id);
    return !!hit && !runsOn(hit, on);
  };
  const def = foreign(t.def.model, t.def.engine) ? { ...withoutEngine(t.def), model: '', effort: '' } : t.def;
  if (!foreign(t.model, t.engine)) return { t: { ...t, def }, enginePair: null };
  const stored = t.override.model !== undefined && foreign(t.override.model, t.override.engine)
    ? { model: t.override.model, effort: t.override.effort || '', ...(t.override.engine ? { engine: t.override.engine } : {}) } : null;
  return { t: { ...withoutEngine(t), def, model: def.model, effort: def.effort, ...(def.engine ? { engine: def.engine } : {}) }, enginePair: stored };
}

function projectPick(legacy, entry) {
  const out = { ...(legacy || {}), ...(entry || {}) };
  delete out.engine;
  const winner = entry && entry.model !== undefined ? entry : legacy;
  if (winner && typeof winner.model === 'string' && winner.model && typeof winner.engine === 'string' && winner.engine) out.engine = winner.engine;
  return out;
}

export function buildNodeConfigRows(workflow, registry, runConfig, opts = {}) {
  if (workflow && workflow.version === 2) return buildGraphNodeRows(workflow, registry, runConfig, opts);
  const steps = Array.isArray(workflow && workflow.steps) ? workflow.steps : [];
  const reg = registry || {};
  const nodes = (runConfig && runConfig.nodes) || {};
  const legacySteps = opts.legacySteps || null;
  const rows = [];
  steps.forEach((group, stepIndex) => {
    const members = Array.isArray(group) ? group : [];
    members.forEach((node) => {
      if (!node || !node.id) return;
      const meta = reg[node.key] || null;
      const role = legacySteps ? node.key : null;
      const saved = projectPick(role ? legacySteps[role] : null, nodes[node.id]);
      const wfDef = (node.defaults && typeof node.defaults === 'object') ? node.defaults : {};
      const metaFan = meta && typeof meta.fanOut === 'boolean' ? meta.fanOut : false;
      const metaAsks = !!(meta && meta.asksQuestions);
      const metaLocked = !!(meta && meta.questionsLocked);
      const metaQDefault = !!(meta && meta.questionsDefault);

      const healed = healForEngine(resolveNodeTunables(saved, wfDef, { fanOut: metaFan, questionsDefault: metaQDefault }), opts);
      const t = healed.t;

      rows.push({
        nodeId: node.id,
        key: node.key,
        role,
        label: (meta && meta.displayName) || node.key || node.id,
        color: (meta && meta.color) || '',
        description: (meta && meta.description) || '',
        stepIndex,
        parallel: members.length > 1,
        model: t.model,
        effort: t.effort,
        ...(t.engine ? { engine: t.engine } : {}),
        fanOut: t.fanOut,
        subagentModel: t.subagentModel,
        askQuestions: !metaAsks ? null : (metaLocked ? metaQDefault : t.askQuestions),
        questionsLocked: metaAsks && metaLocked,
        def: t.def,
        override: t.override,
        modified: modifiedFieldsOf(t, t.def,
          { asksQuestions: metaAsks, questionsLocked: metaLocked }).length > 0,
        ...(healed.enginePair ? { enginePair: healed.enginePair } : {}),
      });
    });
  });
  return rows;
}

export function resolveNodeTunables(saved, wfDef, caps = {}) {
  const override = {};
  if (typeof saved.model === 'string' && saved.model) override.model = saved.model;
  if (typeof saved.effort === 'string' && saved.effort) override.effort = saved.effort;
  if (typeof saved.fanOut === 'boolean') override.fanOut = saved.fanOut;
  if (typeof saved.askQuestions === 'boolean') override.askQuestions = saved.askQuestions;
  if (typeof saved.subagentModel === 'string' && saved.subagentModel) override.subagentModel = saved.subagentModel;
  if (override.model !== undefined && typeof saved.engine === 'string' && saved.engine) override.engine = saved.engine;
  const defEngine = typeof wfDef.model === 'string' && wfDef.model && typeof wfDef.engine === 'string' && wfDef.engine ? wfDef.engine : '';

  const def = {
    model: typeof wfDef.model === 'string' ? wfDef.model : '',
    effort: typeof wfDef.model === 'string' && typeof wfDef.effort === 'string' ? wfDef.effort : '',
    fanOut: typeof wfDef.fanOut === 'boolean' ? wfDef.fanOut : !!caps.fanOut,
    askQuestions: typeof wfDef.askQuestions === 'boolean' ? wfDef.askQuestions : !!caps.questionsDefault,
    subagentModel: typeof wfDef.subagentModel === 'string' ? wfDef.subagentModel : '',
    ...(defEngine ? { engine: defEngine } : {}),
  };

  const model = override.model !== undefined ? override.model : def.model;
  const effort = override.effort !== undefined
    ? override.effort
    : (override.model !== undefined ? '' : def.effort);
  const fanOut = override.fanOut !== undefined ? override.fanOut : def.fanOut;
  const askQuestions = override.askQuestions !== undefined ? override.askQuestions : def.askQuestions;
  const subagentModel = override.subagentModel !== undefined ? override.subagentModel : def.subagentModel;
  const engine = override.model !== undefined ? override.engine : def.engine;
  return { override, def, model, effort, ...(engine ? { engine } : {}), fanOut, askQuestions, subagentModel };
}

export function modifiedFieldsOf(effective, def, caps = {}) {
  const out = [];
  if ((effective.model || '') !== (def.model || '')) out.push('model');
  if ((effective.effort || '') !== (def.effort || '')) out.push('effort');
  if ((effective.engine || '') !== (def.engine || '')) out.push('engine');
  if (!!effective.fanOut !== !!def.fanOut) out.push('fanOut');
  if ((effective.subagentModel || '') !== (def.subagentModel || '')) out.push('subagentModel');
  if (caps.asksQuestions && !caps.questionsLocked && !!effective.askQuestions !== !!def.askQuestions) {
    out.push('askQuestions');
  }
  return out;
}

export function pruneNodeSelection(row, next = {}) {
  const eff = {
    model: next.model !== undefined ? next.model : row.model,
    effort: next.effort !== undefined ? next.effort : row.effort,
    engine: next.engine ?? row.engine,
    fanOut: next.fanOut !== undefined ? next.fanOut : row.fanOut,
    askQuestions: next.askQuestions !== undefined ? next.askQuestions : row.askQuestions,
    subagentModel: next.subagentModel !== undefined ? next.subagentModel : row.subagentModel,
  };
  const inheritPair = (eff.model || '') === (row.def.model || '')
    && (eff.effort || '') === (row.def.effort || '')
    && (eff.engine || '') === (row.def.engine || '');
  const untouched = (next.model === undefined || (next.model || '') === (row.model || ''))
    && (next.effort === undefined || (next.effort || '') === (row.effort || ''))
    && (next.engine === undefined || (next.engine || '') === (row.engine || ''));
  const kept = row.pinned && row.storedPair ? row.storedPair
    : (row.enginePair && untouched ? row.enginePair : null);
  const engine = kept ? (kept.engine || '') : (inheritPair || !eff.model ? '' : (eff.engine || ''));
  const sendEngine = engine || (row.override && row.override.engine) || (row.storedPair && row.storedPair.engine);
  return {
    model: kept ? kept.model : (inheritPair ? '' : (eff.model || '')),
    effort: kept ? kept.effort : (inheritPair || !eff.model ? '' : eff.effort),
    ...(sendEngine ? { engine } : {}),
    fanOut: !!eff.fanOut === !!row.def.fanOut ? null : !!eff.fanOut,
    askQuestions: row.askQuestions === null || row.questionsLocked
      ? undefined
      : (!!eff.askQuestions === !!row.def.askQuestions ? null : !!eff.askQuestions),
    subagentModel: (eff.subagentModel || '') === (row.def.subagentModel || '') ? '' : (eff.subagentModel || ''),
  };
}

export function buildGraphNodeRows(tpl, registry, runConfig, opts = {}) {
  const reg = registry || {};
  const nodes = (runConfig && runConfig.nodes) || {};
  const legacySteps = opts.legacySteps || null;
  const portsFn = typeof opts.portsFn === 'function' ? opts.portsFn : portsFnFor(reg);
  const pin = tpl && tpl.pinnedAgentModel && typeof tpl.pinnedAgentModel.model === 'string' && tpl.pinnedAgentModel.model
    ? tpl.pinnedAgentModel : null;
  const withoutPair = ({ model: _m, effort: _e, engine: _g, ...rest }) => rest;
  const catalog = Array.isArray(opts.models) && opts.models.length ? opts.models : null;
  const healPair = (model, effort, engine) => {
    const eng = model && typeof engine === 'string' && engine ? { engine } : {};
    if (!model || !catalog) return { model: model || '', effort: (model && effort) || '', ...eng };
    const hit = catalog.find((m) => m && m.id === model);
    if (!hit) return { model: '', effort: '' };
    return { model, effort: effort && Array.isArray(hit.efforts) && hit.efforts.includes(effort) ? effort : '', ...eng };
  };
  const order = classifyLoops(tpl, portsFn).launchOrder;
  const byId = new Map(tpl.nodes.map((n) => [n.id, n]));
  const rank = new Map(order.map((id, i) => [id, i]));
  const agentNodes = order.map((id) => byId.get(id)).filter((n) => n && n.kind === 'agent');
  const rows = [];
  for (const node of agentNodes) {
    const meta = reg[node.key] || null;
    const role = legacySteps ? node.key : null;
    const stored = projectPick(role ? legacySteps[role] : null, nodes[node.id]);
    const authored = (node.config && typeof node.config === 'object') ? node.config : {};
    const saved = pin ? withoutPair(stored) : stored;
    const authoredPinned = typeof authored.model === 'string' && !!authored.model && typeof authored.engine === 'string' && !!authored.engine;
    const slot = !pin && !authoredPinned && opts.slotDefaults && node.key ? opts.slotDefaults[node.key] : null;
    const wfDef = pin
      ? { ...withoutPair(authored), model: pin.model, ...(typeof pin.effort === 'string' && pin.effort ? { effort: pin.effort } : {}) }
      : (slot && (slot.model || slot.effort) ? { ...withoutPair(authored), ...(slot.model ? { model: slot.model } : {}), ...(slot.effort ? { effort: slot.effort } : {}) } : authored);
    const metaFan = meta && typeof meta.fanOut === 'boolean' ? meta.fanOut : false;
    const metaAsks = !!(meta && meta.asksQuestions);
    const metaLocked = !!(meta && meta.questionsLocked);
    const metaQDefault = !!(meta && meta.questionsDefault);
    const healed = healForEngine(resolveNodeTunables(saved, wfDef, { fanOut: metaFan, questionsDefault: metaQDefault }), opts);
    const t = healed.t;
    rows.push({
      nodeId: node.id, key: node.key, role,
      label: (meta && meta.displayName) || node.key || node.id,
      color: (meta && meta.color) || '', description: (meta && meta.description) || '',
      stepIndex: rank.get(node.id) || 0,
      parallel: false,
      model: t.model, effort: t.effort, ...(t.engine ? { engine: t.engine } : {}), fanOut: t.fanOut, subagentModel: t.subagentModel,
      askQuestions: !metaAsks ? null : (metaLocked ? metaQDefault : t.askQuestions),
      questionsLocked: metaAsks && metaLocked,
      def: t.def, override: t.override,
      modified: modifiedFieldsOf(t, t.def,
        { asksQuestions: metaAsks, questionsLocked: metaLocked }).length > 0,
      ...(pin ? { pinned: 'settings', storedPair: healPair(stored.model, stored.effort, stored.engine) } : {}),
      ...(healed.enginePair ? { enginePair: healed.enginePair } : {}),
    });
  }
  return rows;
}
