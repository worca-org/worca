import { readRegularTextSync } from './regular-file.mjs';
import { pipelineCostLimitUsd, totalCostLimitUsd } from './settings.mjs';
import { resolveJobModel } from './model-roles.mjs';
import { discoverProjectSettings } from './run-context.mjs';
import { unapprovedAgyMcpStatus, agyMcpRefusalText, agyUserMcpStatus } from './mcpjson-approval.mjs';
import {
  foreignRunModel, enginesOfModel, resolveModelEnv, modelRunsOn, modelHasBaseUrlRouting, bridgedModelInfo,
  engineOfModel, modelForEngine, listModels, resolveStepModels, catalogHasModel,
} from './config.mjs';
import { getEngine, CAPABILITY_FALLBACKS, describeUnattachableMcp } from './engines/index.mjs';
import { readGuardrailSet } from './guardrail-store.mjs';
import { gateRules, guardrailsToPermissionRules, unionGuardrails, mergePermissionRules } from './guardrails.mjs';
import { flagEnabled } from './flags.mjs';
import { CODEX_DEFAULT_MODEL, CODEX_COMMAND_RULE_REACH } from './engines/codex.mjs';
import { OPENCODE_ZEN_RE, helperEngineFor } from './model-env.mjs';
import { hasCodexEndpoint } from './engines/codex-endpoint.mjs';
import { hostGuardEnabled } from './host-guard.mjs';
import { brokerEngineRefusal } from './broker-client.mjs';
import { mockEnabled } from './claude-runner.mjs';
import { manifestModels } from './broker-routing.mjs';
import { effectiveCap } from './policy/effective.mjs';
import { capabilitiesOf } from './graph/builtin-workflows.mjs';
import { signInRefusalText, roleUnsetRefusalText } from './factory-models.mjs';
import { cachedTeamFor } from './mcp/registry.mjs';
import { effectiveNightConfig } from './night/effective.mjs';
import { engineLabel, SESSION_SUBAGENTS_VERIFIED } from '../shared/engine-switch.mjs';
import { resolveSessions } from '../shared/graph/sessions.mjs';
import { SESSION_MIN_MEMBERS } from '../shared/graph/constants.mjs';
import { readScopeHolds } from './file-read-guard.mjs';
import { lockdownRefusal, lockedAgentNode, writesOutputsNode, writesOutputsToolRefusal } from './graph/agent-lockdown.mjs';
import { roleReviewOf } from '../shared/graph/role-review-step.mjs';
import { CLAUDE_AGENTS_FILE_MIN, chooseSessionMode } from './session-mode.mjs';
import { HOST_TOOLS_MODE, CHILD_INHERITS_PARENT } from './engines/session-dispatch.mjs';
import { HOST_MAIN_THREAD_GUARD, HOST_GUARD_CONTEXT_FIELD, SESSION_SHARED_RUNTIME } from './session-host.mjs';

function enginePrefix(name, steps = []) {
  return Array.isArray(steps) && steps.length ? `engine ${name} (${steps.join(', ')})` : `engine ${name}`;
}

export function engineRefusal(name, why, steps = []) {
  return Object.assign(new Error(`${enginePrefix(name, steps)}: ${why}`), { errorClass: null, engineRefused: true, engine: name });
}

function ruleList(rules) {
  const all = Object.values(rules || {}).flat().filter((r) => typeof r === 'string');
  return all.slice(0, 3).join(', ') + (all.length > 3 ? ` (+${all.length - 3} more)` : '');
}

function ruleNames(list) {
  return list.slice(0, 3).join(', ') + (list.length > 3 ? ` (+${list.length - 3} more)` : '');
}

function hasPermissionRules(rules) {
  return !!rules && Object.values(rules).some((a) => Array.isArray(a) && a.length);
}

function keepOutputsOnlyRunCheckoutFree(host, nodes) {
  const agents = nodes.filter((nc) => nc && (!nc.kind || nc.kind === 'agent'));
  if (host.guardrails?.confineReads === true && agents.length && agents.every(writesOutputsNode)) host.noCheckoutSettings = true;
}

export function decidedNodesGate(host) {
  const nodes = host._checkNodes();
  keepOutputsOnlyRunCheckoutFree(host, nodes);
  const plan = host._harnessPlan(nodes);
  refuseUnconfinable(host, nodes, plan);
  const shellWhy = writesOutputsToolRefusal(nodes);
  if (shellWhy) throw engineRefusal('claude', shellWhy, plan.steps.claude);
  for (const name of plan.engines) {
    const lock = lockdownRefusal(nodes, name, (nc, r) => host._stepEngine(nc, r));
    if (lock) throw engineRefusal(name, lock, plan.steps[name]);
  }
}

export function engineGate(host, nodes = host._checkNodes()) {
  const dflt = host.claude.engine || 'claude';
  keepOutputsOnlyRunCheckoutFree(host, nodes);
  const plan = host._harnessPlan(nodes);
  refuseUnconfinable(host, nodes, plan);
  const shellWhy = writesOutputsToolRefusal(nodes);
  if (shellWhy) throw engineRefusal('claude', shellWhy, plan.steps.claude);
  if (dflt === 'claude') {
    const why = foreignRunModel(host.claude.model, dflt, host.projectDir);
    if (why) throw engineRefusal(dflt, why, plan.steps[dflt]);
  }
  if (plan.engines.includes('claude') && host._signInBlocked?.length) {
    throw engineRefusal('claude', signInRefusalText(host._signInBlocked, host._signInLabels), plan.steps.claude);
  }
  if (plan.engines.includes('claude') && host._roleUnset?.length) {
    throw engineRefusal('claude', roleUnsetRefusalText(host._roleUnset), plan.steps.claude);
  }
  const lines = [];
  for (const name of plan.engines) {
    if (name === 'claude') continue;
    lines.push(...host._engineGateOn(name, nodes, plan.steps[name]));
  }
  for (const l of lines) host._log('orchestrator', 'warn', l);
  return lines;
}

function refuseUnconfinable(host, nodes, plan) {
  const foreign = host.noCheckoutSettings ? plan.engines.find((e) => e !== 'claude') : null;
  if (foreign) throw engineRefusal(foreign, "this run keeps the checkout's settings out of its agents, which only works on Claude Code", plan.steps[foreign]);
  if (host.guardrails?.confineReads !== true) return;
  const scope = `guardrail set "${host.guardrailsId}" keeps file reads inside the run's folders`;
  const label = (nc) => nc.key || nc.nodeId;
  const other = plan.engines.find((e) => e !== 'claude');
  if (other) {
    const n = nodes.find((nc) => host._stepEngine(nc) === other);
    throw engineRefusal(other, `${scope}, which only Claude Code can hold${n ? `; node "${label(n)}" runs on ${other}` : ''}. Run it on Claude Code, or with another guardrail set`, plan.steps[other]);
  }
  for (const nc of nodes) {
    const tool = (Array.isArray(nc?.tools) ? nc.tools : []).find((t) => !readScopeHolds(t));
    if (tool) throw engineRefusal('claude', `${scope}, and node "${label(nc)}" has the tool ${tool}, which can read around it. Remove the tool from the agent, or run with another guardrail set`, plan.steps.claude);
  }
}

export function engineGateOn(host, name, nodes, steps = []) {
  const P = enginePrefix(name, steps);
  const projectRules = host._engineProjectRules ?? null;
  const on = nodes.filter((nc) => host._stepEngine(nc) === name);
  const gRules = gateRules(host.guardrailPermissionRules);
  const why = host._engineRefusal({ rules: gRules, guardrailsId: host.guardrailsId, projectRules, nodes: on, name, allNodes: nodes });
  if (why) throw engineRefusal(name, why, steps);
  const caps = getEngine(name).capabilities;
  const lines = Object.entries(caps).filter(([, v]) => v === false)
    .map(([k]) => `${P}: no ${k}: ${CAPABILITY_FALLBACKS[k] || 'not available'}`);
  if (caps.cost === false) {
    const teamFields = host.policyRun?.fields || {};
    const pipe = effectiveCap({ local: pipelineCostLimitUsd(host._settingsScope()), team: teamFields['cost.pipelineLimitUsd'] || null });
    if (pipe.cap != null) lines.push(`${P}: the pipeline cost limit cannot count ${name}'s spend (cost unknown)`);
    const tot = effectiveCap({ local: totalCostLimitUsd(), team: teamFields['cost.totalLimitUsd'] || null });
    if (tot.cap != null) lines.push(`${P}: the total cost limit cannot count ${name}'s spend (cost unknown)`);
  }
  if (caps.permissionRules === false && hasPermissionRules(gRules)) {
    lines.push(`${P}: guardrail set "${host.guardrailsId}": permission rules NOT enforced on ${name} (--allow-unguarded-engine)`);
  }
  if (caps.permissionRules === false && hasPermissionRules(projectRules)) {
    lines.push(`${P}: the project's .claude/settings.json deny rules NOT enforced on ${name} (--allow-unguarded-engine): ${ruleList(projectRules)}`);
  }
  if (caps.permissionRules !== false) {
    const both = (f) => [...new Set([...f(gRules), ...f(projectRules)])];
    const partial = both((r) => host._enginePartial(r, name));
    const enforced = both((r) => (Array.isArray(r?.deny) ? r.deny : []).filter((x) => !host._engineUnenforced(r, name).includes(x) && !host._enginePartial(r, name).includes(x)));
    if (enforced.length) lines.push(`${P}: deny rules enforced on ${name}: ${ruleNames(enforced)}`);
    if (partial.length) lines.push(`${P}: deny rules held on ${name} only in part, as ${host._enginePartialKind(name)}: ${host._engineRuleReach(name)} (--allow-unguarded-engine): ${ruleNames(partial)}`);
    const gSkip = host._engineUnenforced(gRules, name);
    if (gSkip.length) lines.push(`${P}: guardrail set "${host.guardrailsId}": rules NOT enforced on ${name} (--allow-unguarded-engine): ${ruleNames(gSkip)}`);
    const pSkip = host._engineUnenforced(projectRules, name);
    if (pSkip.length) lines.push(`${P}: the project's .claude/settings.json deny rules NOT enforced on ${name} (--allow-unguarded-engine): ${ruleNames(pSkip)}`);
    if (hostGuardEnabled()) lines.push(`${P}: the host-guard hook does not run on ${name} (its preamble still does)`);
  }
  for (const m of host._engineGateModels(nodes, name)) {
    const harnesses = enginesOfModel(m, { projectDir: host.projectDir });
    if (!harnesses || harnesses.includes(name)) continue;
    if (host._engineModel(m, name)) continue;
    const what = `model "${m}" runs on ${harnesses.map(engineLabel).join(' or ')}`;
    lines.push(name === 'codex'
      ? `${P}: ${what}; the nodes that name it run on ${name}'s default model, ${CODEX_DEFAULT_MODEL}`
      : harnesses.includes('claude')
        ? `${P}: ${what}; the nodes that name it run on ${name}'s default model, so their cost stays unknown`
        : `${P}: ${what}; the nodes that name it run on ${name}'s default model`);
  }
  if (name === 'gemini') {
    const userMcpWarn = host._agyUserMcpWarning(P);
    if (userMcpWarn) lines.push(userMcpWarn);
  }
  return lines;
}

export function checkNodes(host) {
  if (Array.isArray(host._gateNodes)) return host._gateNodes;
  return Object.values(host.resolved?.nodeCtx || {}).filter((nc) => nc && typeof nc === 'object' && (!nc.kind || nc.kind === 'agent'));
}

export function harnessPlan(host, nodes = host._checkNodes()) {
  const set = new Set([host.claude.engine || 'claude']);
  const steps = new Map();
  const add = (engine, label) => {
    set.add(engine);
    if (!steps.has(engine)) steps.set(engine, []);
    if (!steps.get(engine).includes(label)) steps.get(engine).push(label);
  };
  for (const nc of Array.isArray(nodes) ? nodes : []) {
    if (!nc || typeof nc !== 'object' || (nc.kind && nc.kind !== 'agent')) continue;
    const label = nc.meta?.displayName || nc.key || nc.nodeId;
    const own = host._stepEngine(nc);
    add(own, label);
    const keys = nc.roles && typeof nc.roles === 'object' ? Object.keys(nc.roles) : [];
    if (!keys.length) continue;
    let spec = null;
    try { spec = roleReviewOf(nc.config); } catch { spec = null; }
    for (const key of keys) {
      const engine = host._stepEngine(nc, key);
      if (engine === own) continue;
      add(engine, `${label} · ${spec?.roles?.find((r) => r.key === key)?.label || key}`);
    }
  }
  const engines = [...set].sort();
  return { engines, steps: engines.length > 1 ? Object.fromEntries(steps) : {} };
}

export async function sessionGate(host) {
  host._sessionSpecs = [];
  host._sessionDecisions = new Map();
  host._sessionsDisabled = false;
  const r = host.resolved;
  // Why: A locked-down or outputs-only step's guards ride its own spawn, so it never joins a host; a group left too small is not formed.
  const specs = (r?.template ? resolveSessions(r.template, r.ports, { loops: r.loops }) : [])
    .map((spec) => ({ ...spec, members: spec.members.filter((id) => !lockedAgentNode(r.nodeCtx?.[id]) && !writesOutputsNode(r.nodeCtx?.[id])) }))
    .filter((spec) => spec.members.length >= SESSION_MIN_MEMBERS);
  host._sessionSpecs = specs;
  if (!specs.length) return [];
  const lines = [];
  if (process.env.WORCA_SESSIONS_DISABLE === '1') {
    host._sessionsDisabled = true;
    lines.push('Sessions disabled by WORCA_SESSIONS_DISABLE=1: every session runs as separate sessions.');
  } else {
    const runEngine = host.claude.engine || 'claude';
    const mock = mockEnabled(host.claude);
    let claudeProbe;
    const harnessFacts = async (engine) => {
      const caps = { ...getEngine(engine).capabilities };
      let cliVersion = null;
      if (engine === 'claude') {
        if (mock) cliVersion = CLAUDE_AGENTS_FILE_MIN;
        else {
          if (claudeProbe === undefined) { try { claudeProbe = await host._claudeCaps(); } catch { claudeProbe = null; } }
          cliVersion = claudeProbe?.version ?? null;
          caps.forwardSubagentText = claudeProbe?.forwardSubagentText === true;
        }
      }
      return { caps, cliVersion };
    };
    const k = { toolsMode: HOST_TOOLS_MODE, mainThreadGuard: HOST_MAIN_THREAD_GUARD, guardField: HOST_GUARD_CONTEXT_FIELD,
      inherits: CHILD_INHERITS_PARENT, sharedRuntime: SESSION_SHARED_RUNTIME, ...host._sessionConstsForTest };
    const flagOn = flagEnabled('sessionGroups');
    const nodeOf = (id) => r.nodeCtx?.[id] || null;
    const labelOf = (id) => nodeOf(id)?.meta?.displayName || id;
    const pairOf = (id) => { try { return nodeOf(id) ? host._nodeModelPair(nodeOf(id)) : {}; } catch { return {}; } };
    const envOf = (model) => { try { return JSON.stringify(resolveModelEnv(model) ?? null); } catch { return 'null'; } };
    for (const spec of specs) {
      const { sid, members } = spec;
      const settings = spec.settings || {};
      const firstMemberModel = pairOf(members[0]).model || null;
      const hostModel = settings.hostModel || null;
      const modelEnvs = [...members.map((id) => envOf(pairOf(id).model)), envOf(hostModel || firstMemberModel)];
      const engines = members.map((id) => host._stepEngine(nodeOf(id)));
      const engine = engines[0] || runEngine;
      const { caps, cliVersion } = await harnessFacts(engine);
      const verified = host._sessionVerifiedForTest || (mock ? { [engine]: true } : SESSION_SUBAGENTS_VERIFIED);
      let d = chooseSessionMode({ spec, engine, caps, flagOn, env: process.env, cliVersion, verified, modelEnvs, engines });
      if (d.mode === 'shared' && !k.sharedRuntime) d = { mode: 'separate', requested: 'shared', reason: 'one conversation is not available yet' };
      host._sessionDecisions.set(sid, { mode: d.mode, requested: d.requested ?? null, reason: d.reason ?? null, firstMemberModel,
        ...(engine !== runEngine ? { engine } : {}) });
      const Engine = engineLabel(engine);
      const steps = `${members.length} steps: ${members.map(labelOf).join(', ')}`;
      if (d.mode === 'shared') { lines.push(`session ${sid}: one conversation on ${Engine} (${steps})`); continue; }
      if (d.mode !== 'subagents') { lines.push(`session ${sid}: separate sessions: ${d.reason}`); continue; }
      lines.push(`session ${sid}: sub-agents on ${Engine} (${steps}; main agent ${hostModel || 'the first step\'s model'})`);
      if (k.toolsMode === 'union') {
        lines.push(`session ${sid}: the main agent holds the union of its steps' tool grants`);
        if (!(k.mainThreadGuard && k.guardField)) lines.push(`session ${sid}: the main agent's own tool calls are stopped after the fact, not refused`);
      }
      for (const id of members) {
        const own = pairOf(id);
        if (hostModel && !own.model && k.inherits.model) lines.push(`session ${sid}: ${labelOf(id)} has no model of its own, so it runs on the main agent's model (${hostModel})`);
        if (settings.hostEffort && !own.effort && k.inherits.effort) lines.push(`session ${sid}: ${labelOf(id)} has no effort of its own, so it runs at the main agent's effort (${settings.hostEffort})`);
      }
    }
  }
  for (const l of lines) host._log('orchestrator', 'info', l);
  return lines;
}

export function engineRefusalText(host, { rules: allRules, guardrailsId, projectRules = null, nodes, allowed = host._allowUnguardedEngine, name = host.claude.engine || 'claude', allNodes = nodes }) {
  const rules = gateRules(allRules);
  const caps = getEngine(name).capabilities;
  const brokerRefusal = brokerEngineRefusal(name);
  if (brokerRefusal) return brokerRefusal;
  // Why: Checked before the permission arms, so --allow-unguarded-engine never lifts a locked-down step off Claude Code.
  const lock = lockdownRefusal(allNodes || nodes, name, (nc, r) => host._stepEngine(nc, r));
  if (lock) return lock;
  const permissive = host.resumeOpts ? 'run it with the Permissive set' : 'run it with --guardrails permissive';
  if (caps.permissionRules === false && hasPermissionRules(rules) && !allowed) {
    return `guardrail set "${guardrailsId}" has permission rules this engine cannot enforce: ${permissive}, or pass --allow-unguarded-engine to run it without them`;
  }
  if (caps.permissionRules === false && hasPermissionRules(projectRules) && !allowed) {
    return `the project's .claude/settings.json denies ${ruleList(projectRules)}, which this engine cannot enforce; pass --allow-unguarded-engine to run it without them`;
  }
  const gSkip = caps.permissionRules === false ? [] : host._engineUnenforced(rules, name);
  if (gSkip.length && !allowed) {
    return `guardrail set "${guardrailsId}" has permission rules this engine cannot enforce (${ruleNames(gSkip)}): ${permissive}, or pass --allow-unguarded-engine to run it without them`;
  }
  const pSkip = caps.permissionRules === false ? [] : host._engineUnenforced(projectRules, name);
  if (pSkip.length && !allowed) {
    return `the project's .claude/settings.json denies ${ruleNames(pSkip)}, which this engine cannot enforce; pass --allow-unguarded-engine to run it without them`;
  }
  const gPart = caps.permissionRules === false ? [] : host._enginePartial(rules, name);
  if (gPart.length && !allowed) {
    return `guardrail set "${guardrailsId}" has ${host._enginePartialKind(name)} this engine holds only in part (${ruleNames(gPart)}): ${host._engineRuleReach(name)}; ${permissive}, or pass --allow-unguarded-engine to run it with them as a partial guard`;
  }
  const pPart = caps.permissionRules === false ? [] : host._enginePartial(projectRules, name);
  if (pPart.length && !allowed) {
    return `the project's .claude/settings.json denies ${ruleNames(pPart)}, which this engine holds only in part: ${host._engineRuleReach(name)}; pass --allow-unguarded-engine to run it with them as a partial guard`;
  }
  if (caps.mcpTools === false) {
    const n = nodes.find((nc) => Array.isArray(nc?.tools) && nc.tools.some((t) => String(t).startsWith('mcp__')));
    if (n) return `node "${n.key || n.nodeId}" needs MCP tools, which this engine cannot attach`;
  }
  for (const m of host._engineGateModels(allNodes, name)) {
    if (modelRunsOn(m, name, { projectDir: host.projectDir }) !== false) continue;
    if ((modelHasBaseUrlRouting(m) || bridgedModelInfo(m)) && engineOfModel(m, { projectDir: host.projectDir }) === name) {
      return `model "${m}" is routed to a custom endpoint for Claude Code and cannot run on ${name}`;
    }
  }
  return null;
}

export function engineUnenforced(host, rules, name = host.claude.engine || 'claude') {
  if (name === 'claude' || !hasPermissionRules(rules)) return [];
  const adapter = getEngine(name);
  if (adapter.capabilities.permissionRules === false) return Object.values(rules).flat().filter((r) => typeof r === 'string');
  return typeof adapter.unenforcedRules === 'function' ? adapter.unenforcedRules(rules) : [];
}

export function enginePartial(host, rules, name = host.claude.engine || 'claude') {
  if (name === 'claude' || !hasPermissionRules(rules)) return [];
  const adapter = getEngine(name);
  return adapter.capabilities.permissionRules !== false && typeof adapter.partialRules === 'function' ? adapter.partialRules(rules) : [];
}

export function engineRuleReach(host, name = host.claude.engine || 'claude') {
  return getEngine(name).ruleReach || CODEX_COMMAND_RULE_REACH;
}

export function enginePartialKind(host, name = host.claude.engine || 'claude') {
  return getEngine(name).ruleKind || 'command rules';
}

export function engineGateModels(host, nodes, name = host.claude.engine || 'claude') {
  const out = name === (host.claude.engine || 'claude') ? [host.claude.model] : [];
  for (const nc of Array.isArray(nodes) ? nodes : []) {
    if (!nc) continue;
    if (host._stepEngine(nc) === name) out.push(nc.model);
    for (const [key, rec] of Object.entries(nc.roles && typeof nc.roles === 'object' ? nc.roles : {})) {
      if (rec?.engine && rec.model && host._stepEngine(nc, key) === name) out.push(rec.model);
    }
  }
  return [...new Set(out.filter(Boolean))];
}

// Why: A missing guardrail set falls back to Permissive, which would resume a confined run with no read scope.
async function refuseUnconfinedResume(rp) {
  if (rp?.confineReads !== true) return;
  const set = await readGuardrailSet(rp.guardrailsId || 'permissive');
  if (!set) throw new Error(`guardrail set "${rp.guardrailsId}" was not found, and this run kept its file reads inside the run's folders: the resume will not continue without it. Restore the set, or start a new run`);
  if (set.settings?.confineReads !== true) throw new Error(`guardrail set "${rp.guardrailsId}" no longer keeps file reads inside the run's folders, and this run was started with that: switch it back on in the set, or start a new run`);
}

export async function engineResumeGate(host, rp) {
  await refuseUnconfinedResume(rp);
  const nodes = await host._engineGateNodes(rp);
  host._gateNodes = nodes;
  const plan = host._harnessPlan(nodes);
  const shellWhy = writesOutputsToolRefusal(nodes);
  if (shellWhy) throw engineRefusal('claude', shellWhy, plan.steps.claude);
  const others = plan.engines.filter((e) => e !== 'claude');
  if (!others.length) return nodes;
  const { id, rules, projectRules } = await host._engineSetRules(rp.guardrailsId || 'permissive', { plan });
  for (const name of others) {
    const why = host._engineRefusal({ rules, guardrailsId: id, projectRules, nodes: nodes.filter((nc) => host._stepEngine(nc) === name), name, allNodes: nodes });
    if (why) throw engineRefusal(name, why, plan.steps[name]);
  }
  host.mcpOptOut = Array.isArray(rp.mcpOptOut) ? rp.mcpOptOut : [];
  await host._engineMcpGate(plan);
  return nodes;
}

export async function engineSetRules(host, guardrailsId, { quiet = false, plan } = {}) {
  const id = guardrailsId || 'permissive';
  const set = (await readGuardrailSet(id)) || (await readGuardrailSet('permissive'));
  const rules = guardrailsToPermissionRules(unionGuardrails([set.settings]));
  const honor = set.settings.honorProjectSettings !== false;
  host._engineProjectRules = await host._engineChecks(() => honor, { quiet, guardrails: unionGuardrails([set.settings]), ...(plan ? { plan } : {}) });
  return { id, rules, projectRules: host._engineProjectRules };
}

export async function engineStartRefusal(host) {
  const early = await host._earlyHarnesses();
  host._execEnvDefaultFallback();
  return host._engineEarlyRefusal(host.guardrailsId, async () => early);
}

export async function engineResumeRefusal(host) {
  const rp = host.resumeOpts?.resumePoint;
  if (!rp) return null;
  host.mcpOptOut = Array.isArray(rp.mcpOptOut) ? rp.mcpOptOut : [];
  return host._engineEarlyRefusal(rp.guardrailsId || 'permissive', async () => {
    const nodes = await host._engineGateNodes(rp);
    host._gateNodes = nodes;
    return { ...host._harnessPlan(nodes), signInBlocked: null, nodes };
  });
}

export async function cachedTeam(host) {
  try {
    const t = await cachedTeamFor(host.isWorkspace ? { workspaceId: host.workspace?.id } : { projectKey: host.members[0]?.projectKey });
    return t?.required?.length ? { home: t.home, required: t.required } : null;
  } catch { return null; }
}

export async function engineEarlyRefusal(host, guardrailsId, gate) {
  const dflt = host.claude.engine || 'claude';
  let plan;
  try { plan = await gate(); } catch { return null; }
  if (!plan || !Array.isArray(plan.engines)) return null;
  if (dflt !== 'claude' && plan.signInBlocked?.length) {
    return { error: `${enginePrefix('claude', plan.steps?.claude)}: ${signInRefusalText(plan.signInBlocked, plan.signInLabels || null)}`, overridable: false, engines: ['claude'] };
  }
  const others = plan.engines.filter((e) => e !== 'claude');
  if (!others.length) return null;
  // Why: Refused before the rules are read, so a read failure cannot hide it, and the consent never lifts it.
  for (const name of others) {
    const lock = lockdownRefusal(host._checkNodes(), name, (nc, r) => host._stepEngine(nc, r));
    if (lock) return { error: `${enginePrefix(name, plan.steps?.[name])}: ${lock}`, overridable: false, engines: [name] };
  }
  await host._ensureOpencodeDefaultModel();
  let base, layer;
  try {
    const { id, rules, projectRules } = await host._engineSetRules(guardrailsId, { quiet: true, plan });
    base = { rules, guardrailsId: id, projectRules };
    const team = host.policyRun ? undefined : await host._cachedTeam();
    layer = await host._mcpLayerToJudge((await host._resolveMcp(new Set(), { team }))?.result);
  } catch (err) {
    if (err?.engineRefused) return { error: err.message, overridable: false, engines: [err.engine || dflt] };
    return null;
  }
  const strict = [];
  const needs = [];
  for (const name of others) {
    const nodes = Array.isArray(plan.nodes) ? plan.nodes.filter((nc) => host._stepEngine(nc) === name) : [];
    const args = { ...base, nodes, name };
    const mcp = host._engineMcpRefusal(layer, name) || (name === 'gemini' ? await host._engineAgyMcpRefusal() : null);
    const why = host._engineRefusal(args) || mcp;
    if (!why) continue;
    const P = enginePrefix(name, plan.steps?.[name]);
    const lenient = host._engineRefusal({ ...args, allowed: true }) || mcp;
    if (lenient) return { error: `${P}: ${lenient}`, overridable: false, engines: [name] };
    strict.push(`${P}: ${why}`);
    needs.push(name);
  }
  if (!strict.length) return null;
  return { error: strict.join('; '), overridable: true, engines: needs.sort() };
}

export async function engineMcpGate(host, plan = host._harnessPlan()) {
  const layer = await host._mcpLayerToJudge((await host._resolveMcp(new Set()))?.result);
  for (const name of plan.engines) {
    const why = host._engineMcpRefusal(layer, name) || (name === 'gemini' ? await host._engineAgyMcpRefusal() : null);
    if (why) throw engineRefusal(name, why, plan.steps[name]);
  }
}

export async function engineAgyMcpRefusal(host) {
  if (host.isWorkspace || host._noProject || !host.projectDir) return null;
  const primaryKey = host.members?.[0]?.projectKey;
  const checkout = (primaryKey && host.workDirs?.get(primaryKey)) || host.projectDir;
  const st = await unapprovedAgyMcpStatus(checkout, host.projectDir, { git: host.workMode === 'git' });
  return st.blocked ? agyMcpRefusalText(st) : null;
}

export function agyUserMcpWarning(host, P) {
  const u = agyUserMcpStatus();
  if (u.servers.length) {
    const noun = u.servers.length === 1 ? 'server' : 'servers';
    return `${P}: Antigravity (AGY) also attaches your own MCP ${noun} from ~/.gemini/config/mcp_config.json: ${u.servers.join(', ')}`;
  }
  if (u.error) {
    return `${P}: could not read ~/.gemini/config/mcp_config.json (${u.error}); Antigravity (AGY) may still attach servers defined there`;
  }
  return null;
}

export function engineMcpWarnings(host, rc) {
  const plan = host._harnessPlan();
  const others = plan.engines.filter((e) => e !== 'claude');
  if (!others.length || !rc) return [];
  let written = {};
  try { if (rc.mcpConfigPath) written = JSON.parse(readRegularTextSync(rc.mcpConfigPath))?.mcpServers || {}; } catch {}
  const out = [];
  for (const name of others) {
    const P = enginePrefix(name, plan.steps[name]);
    const native = (rc.mcpServerNames || []).filter((n) => !Object.hasOwn(written, n));
    if (native.length) out.push(`${P}: MCP servers Claude Code loads on its own are not attached on ${name}: ${native.join(', ')}`);
    const unattachable = getEngine(name).unattachableMcp;
    const problems = typeof unattachable === 'function' ? unattachable(written) : [];
    if (problems.length) out.push(`${P}: MCP servers not attached on ${name}: ${describeUnattachableMcp(name, problems)}`);
    if (name === 'gemini') {
      const userMcpWarn = host._agyUserMcpWarning(P);
      if (userMcpWarn) out.push(userMcpWarn);
    }
  }
  return out;
}

export function engineMcpRefusal(host, layer, name = host.claude.engine || 'claude') {
  const copies = layer?.copies;
  if (name === 'claude' || !copies?.length) return null;
  if (getEngine(name).capabilities.mcpTools === false) {
    return `this run attaches MCP servers (${copies.map((c) => c.name).join(', ')}), which this engine cannot attach`;
  }
  const unattachable = getEngine(name).unattachableMcp;
  if (typeof unattachable !== 'function') return null;
  const servers = layer.servers || {};
  const problems = unattachable(Object.fromEntries(copies.map((c) => [c.name, servers[c.name]])));
  if (!problems.length) return null;
  return `this run attaches MCP servers ${name} cannot attach: ${describeUnattachableMcp(name, problems)}`;
}

export async function codexNeedsSignIn(host) {
  try {
    if (capabilitiesOf(host.workflowId).decidesTopology) return true;
    return ![...await host._engineSpawnModels('codex', CODEX_DEFAULT_MODEL)].every((m) => hasCodexEndpoint(m));
  } catch {
    return true;
  }
}

export async function opencodeOnDefaultModel(host) {
  try {
    return (await host._engineSpawnModels('opencode', null)).has(null);
  } catch {
    return true;
  }
}

export async function ensureOpencodeDefaultModel(host) {
  const engine = host.claude.engine;
  if (engine !== 'opencode' || (typeof host.claude.model === 'string' && host.claude.model.trim())) return null;
  let model = null;
  try {
    const chat = resolveJobModel('chat', { engine: 'opencode' });
    if (chat && typeof chat.model === 'string' && chat.model.trim()) model = chat.model;
  } catch { model = null; }
  if (model && (OPENCODE_ZEN_RE.test(model) || !modelForEngine(model, 'opencode', { projectDir: host.projectDir }))) model = null;
  if (!model) {
    try {
      const rows = await listModels(host.projectDir || '');
      const own = (Array.isArray(rows) ? rows : []).filter((m) => m && typeof m.id === 'string'
        && Array.isArray(m.harnesses) && m.harnesses.includes('opencode') && !OPENCODE_ZEN_RE.test(m.id));
      if (own.length === 1) model = own[0].id;
      else if (own.length > 1) {
        host._log('orchestrator', 'warn',
          `engine opencode: this run names no model and the catalogue has ${own.length} OpenCode models (${own.slice(0, 5).map((m) => m.id).join(', ')}${own.length > 5 ? ', …' : ''}); pick one for the run, or set the OpenCode everyday role (models.modelRoles.opencode.everyday)`);
      }
    } catch { model = null; }
  }
  if (model) {
    host.claude.model = model;
    host._log('orchestrator', 'info',
      `engine opencode: this run names no model, so it runs on worca's default OpenCode model ${model}; pick a model (or set models.opencode roles) to choose`);
  }
  return model;
}

export async function engineSpawnModels(host, engine, fallback) {
  const own = (m) => modelForEngine(m || undefined, engine, { projectDir: host.projectDir }) || null;
  const dflt = host.claude.engine || 'claude';
  if (engine !== dflt) {
    const ms = [];
    for (const nc of host._checkNodes()) {
      if (host._stepEngine(nc) === engine) ms.push(own(nc.model) || fallback);
      for (const [key, rec] of Object.entries(nc?.roles && typeof nc.roles === 'object' ? nc.roles : {})) {
        if (rec?.engine && host._stepEngine(nc, key) === engine) ms.push(own(rec.model) || fallback);
      }
    }
    return new Set(ms.length ? ms : [fallback]);
  }
  const runModel = own(host.claude.model) || fallback;
  const steps = host.stepModels || await resolveStepModels(host.projectDir, host.claude.model, engine);
  const stepper = host.state?.stepper;
  const onDefault = Array.isArray(stepper?.graph?.nodes)
    ? { ...stepper, graph: { ...stepper.graph, nodes: stepper.graph.nodes.filter((n) => !n?.engine || n.engine === dflt) } } : stepper;
  const named = [
    ...Object.values(steps || {}).map((s) => s?.model),
    ...manifestModels(onDefault || []),
    ...(host._helperEngine() === engine
      ? (await Promise.all(['title', 'overview', 'prDescription'].map((job) => host._jobModel(job, { withRunModel: job === 'title' }))))
        .map((p) => p.model || fallback) : []),
    effectiveNightConfig(host.projectDir).config?.deciderModel,
  ];
  return new Set([runModel, ...named.filter(Boolean).map((m) => own(m) || runModel)]);
}

export async function engineChecks(host, honors, { quiet = false, guardrails = null, plan = host._harnessPlan() } = {}) {
  const dflt = host.claude.engine || 'claude';
  const others = plan.engines.filter((e) => e !== 'claude');
  if (!others.length) return null;
  if (!host.claude.mock && others.includes('codex')) host._codexSignIn = await host._codexNeedsSignIn();
  const remote = host._execBackend;
  for (const name of others) {
    const adapter = getEngine(name);
    if (host.claude.mock || (remote && helperEngineFor(name) !== name) || typeof adapter.preflight !== 'function') continue;
    const r = await adapter.preflight({ ...(name === dflt && host.claude.bin ? { bin: host.claude.bin } : {}), ...(name === 'codex' ? { signIn: host._codexSignIn } : {}),
      ...(name === 'gemini' ? { models: [...await host._engineSpawnModels('gemini', null)].filter((m) => typeof m === 'string' && m) } : {}),
      ...(name === 'opencode' ? { defaultModel: await host._opencodeOnDefaultModel(), envScrub: !!guardrails?.envScrub,
        envAllowlist: guardrails?.envScrub ? guardrails.envAllowlist : undefined } : {}) });
    if (r?.refusal && !remote) throw engineRefusal(name, r.refusal, plan.steps[name]);
    const why = r?.refusal || r?.warning;
    if (why && !quiet) {
      host._log('orchestrator', 'warn', `${enginePrefix(name, plan.steps[name])}: ${why}${remote ? `. The agents run the ${remote.label}'s own ${name}, but the title, overview, PR description, Auto classifier and Away decider jobs run on this machine's ${name}: they fail until it works here.` : ''}`);
    }
  }
  let rules = null;
  for (const m of host.members) {
    if (!honors(m)) continue;
    const s = await discoverProjectSettings(m.projectDir);
    if (s?.permissions) rules = mergePermissionRules(rules, s.permissions);
  }
  return rules;
}

export function engineModel(host, model, engine = host.claude.engine || 'claude') {
  if (engine === 'copilot') {
    if (typeof model !== 'string' || !model.trim()) return undefined;
    if (catalogHasModel(model, { projectDir: host.projectDir })) return modelForEngine(model, engine, { projectDir: host.projectDir });
    return engineOfModel(model, { projectDir: host.projectDir }) === 'claude' && !/\d\.\d/.test(model) ? undefined : model;
  }
  return modelForEngine(model, engine, { projectDir: host.projectDir });
}
