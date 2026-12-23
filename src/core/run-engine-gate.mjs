// src/core/run-engine-gate.mjs — which harness each step of a run uses, and what that harness may run. A run on another
// engine than Claude Code is judged here before any spawn, at its start, at its resume and early for the server's answer:
// refused when a rule, a connector or a model cannot be held there, or let through with one log line per thing it lacks.
//
// Each function is a method of the run harness (`host`), which keeps the state and one line per method; they call each
// other through it, so a method replaced on a harness is the one that runs.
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
import { roleReviewOf } from '../shared/graph/role-review-step.mjs';
import { CLAUDE_AGENTS_FILE_MIN, chooseSessionMode } from './session-mode.mjs';
import { HOST_TOOLS_MODE, CHILD_INHERITS_PARENT } from './engines/session-dispatch.mjs';
import { HOST_MAIN_THREAD_GUARD, HOST_GUARD_CONTEXT_FIELD, SESSION_SHARED_RUNTIME } from './session-host.mjs';

/** How a check names its harness: 'engine codex', and on a run whose steps use more than one harness the steps on it,
 *  'engine codex (Plan, Review Implementation)' (RunHarness#_harnessPlan's `steps`, empty on a one-harness run). */
function enginePrefix(name, steps = []) {
  return Array.isArray(steps) && steps.length ? `engine ${name} (${steps.join(', ')})` : `engine ${name}`;
}

/** The engine gate's refusal (RunHarness#_engineGate): a plain error, no recovery class.
 *  `engineRefused` lets engineStartRefusal tell a preflight refusal from any other error; `engine` names the harness. */
export function engineRefusal(name, why, steps = []) {
  return Object.assign(new Error(`${enginePrefix(name, steps)}: ${why}`), { errorClass: null, engineRefused: true, engine: name });
}

/** A rule list for a log line: the first three rules, then how many more. */
function ruleList(rules) {
  const all = Object.values(rules || {}).flat().filter((r) => typeof r === 'string');
  return all.slice(0, 3).join(', ') + (all.length > 3 ? ` (+${all.length - 3} more)` : '');
}

/** A list of rules for a log line: the first three, then how many more. */
function ruleNames(list) {
  return list.slice(0, 3).join(', ') + (list.length > 3 ? ` (+${list.length - 3} more)` : '');
}

/** Whether a permission-rules object carries any rule at all. */
function hasPermissionRules(rules) {
  return !!rules && Object.values(rules).some((a) => Array.isArray(a) && a.length);
}

/**
 * Engine gate. A non-Claude engine runs
 * only what it can govern, and says what it cannot. Refused before any spawn
 * (_engineRefusal): guardrail permission rules it cannot enforce (unless this run
 * passed allowUnguardedEngine), a node that needs MCP tools, and a model routed to
 * a custom endpoint or through the model bridge (both speak the Anthropic API to
 * Claude Code). Every capability the engine lacks becomes one warn log line, and so
 * does every Claude model the run names (the engine runs its own default model
 * instead, see _engineModel); the returned lines are the audit trail's copy.
 * Runs once per non-Claude harness the run's steps use (_harnessPlan), each judged on the steps on it; on a run that
 * uses more than one harness every line names the harness and its steps.
 * @param {object[]} [nodes] the run's node ctxs; a resume passes the ones
 *   _engineResumeGate read off its point, since its graph is not restored yet
 * @returns {string[]}
 */
export function engineGate(host, nodes = host._checkNodes()) {
  const dflt = host.claude.engine || 'claude';
  const plan = host._harnessPlan(nodes);
  if (dflt === 'claude') {
    // The run's own model (--model / the start body) naming another engine's model: refused, never dropped —
    // dropping it would run every node on the CLI default model, often the most expensive one.
    const why = foreignRunModel(host.claude.model, dflt, host.projectDir);
    if (why) throw engineRefusal(dflt, why, plan.steps[dflt]);
  }
  // A model a person set that needs the Claude Code sign-in while it is signed out (resolveGraph signInBlocked):
  // refused naming the setting and the model, before any spawn, whenever a step runs on Claude Code. Unset on
  // resume, which never resolves.
  if (plan.engines.includes('claude') && host._signInBlocked?.length) {
    throw engineRefusal('claude', signInRefusalText(host._signInBlocked, host._signInLabels), plan.steps.claude);
  }
  // A Claude step with no model at all (its role empty, Claude Code signed out): the job refusal's rule and words.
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

/** _engineGate for one non-Claude harness of the run: its refusals (judged on the steps on it) and its lines. */
export function engineGateOn(host, name, nodes, steps = []) {
  const P = enginePrefix(name, steps);
  const projectRules = host._engineProjectRules ?? null;
  const on = nodes.filter((nc) => host._stepEngine(nc) === name);
  // The gate weighs the guardrail rules without the secret-file floor (gateRules); the spawn still carries it.
  const gRules = gateRules(host.guardrailPermissionRules);
  const why = host._engineRefusal({ rules: gRules, guardrailsId: host.guardrailsId, projectRules, nodes: on, name, allNodes: nodes });
  if (why) throw engineRefusal(name, why, steps);
  const caps = getEngine(name).capabilities;
  const lines = Object.entries(caps).filter(([, v]) => v === false)
    .map(([k]) => `${P}: no ${k}: ${CAPABILITY_FALLBACKS[k] || 'not available'}`);
  if (caps.cost === false) {
    // The caps _checkCostLimits enforces, read the same way: neither can see this engine's spend.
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
    // An engine that holds part of the rules: say which it holds, which it holds only in part and which it does
    // not (those two passed the gate only with --allow-unguarded-engine).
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
  // A node model this harness cannot run (its connection reaches other harnesses only) is dropped, and said so.
  for (const m of host._engineGateModels(nodes, name)) {
    const harnesses = enginesOfModel(m, { projectDir: host.projectDir });
    if (!harnesses || harnesses.includes(name)) continue;
    if (host._engineModel(m, name)) continue;   // copilot runs a Claude id the catalog does not hold (its own naming) as named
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

/** The agent nodes the start checks judge: `host._gateNodes` (a resume's frozen nodes, set by _engineResumeGate and
 *  engineResumeRefusal; the early resolve's, set by _earlyHarnesses), else the resolved graph's.
 *  _adoptResolvedGraph clears `_gateNodes`, so a run judges its own resolved graph once it has one. With neither: [],
 *  so `_harnessPlan()` is the default harness alone and never throws. */
export function checkNodes(host) {
  if (Array.isArray(host._gateNodes)) return host._gateNodes;
  return Object.values(host.resolved?.nodeCtx || {}).filter((nc) => nc && typeof nc === 'object' && (!nc.kind || nc.kind === 'agent'));
}

/** U and the steps on each harness. Every harness is `_stepEngine(nc, role)`: after a switch or under Model for all, U
 *  is the default harness alone. `steps[engine]` lists 'Plan' (meta.displayName, else key) or 'Plan Review · Security'
 *  (a role whose harness is not its node's; label from roleReviewOf(nc.config), else the key), in node order, and only
 *  when U has more than one harness.
 *  @returns {{engines: string[], steps: Record<string, string[]>}} */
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

/**
 * Session gate (session groups, Task 44; spec §5.1; C13, C19, C26, C34, C36, C40): resolves the run's sessions ONCE,
 * from the resolved template, and decides how each one runs (chooseSessionMode). A fresh run calls it beside the
 * engine gate; a resume calls it from _engineRun right after the graph is restored (the resume site's engine gate
 * runs before that). Stores `_sessionSpecs`, `_sessionDecisions` (sid → { mode, requested, reason, firstMemberModel })
 * and `_sessionsDisabled`, which _engineRun consumes (Task 45). Probes the CLI only on a real Claude run with a
 * session. `_sessionVerifiedForTest` (tests only) stands in for the verified map, and `_sessionConstsForTest` (tests only:
 * `{ toolsMode, mainThreadGuard, guardField, inherits }`) for the spike-gated constants Task 53 sets, so both sides of
 * each line are testable today.
 * @returns {Promise<string[]>} the run-log lines, which are also the audit trail's copy
 */
export async function sessionGate(host) {
  host._sessionSpecs = [];
  host._sessionDecisions = new Map();
  host._sessionsDisabled = false;
  const r = host.resolved;
  const specs = r?.template ? resolveSessions(r.template, r.ports, { loops: r.loops }) : [];
  host._sessionSpecs = specs;
  if (!specs.length) return [];
  const lines = [];
  if (process.env.WORCA_SESSIONS_DISABLE === '1') {        // C36: a hard bypass: no decision, no host, no trace
    host._sessionsDisabled = true;
    lines.push('Sessions disabled by WORCA_SESSIONS_DISABLE=1: every session runs as separate sessions.');
  } else {
    const runEngine = host.claude.engine || 'claude';
    const mock = mockEnabled(host.claude);                 // an env-only WORCA_MOCK run counts (critique minor 8)
    // A session's harness is its members' (_stepEngine), not the run's: its caps, the Claude probe and the lines read it.
    let claudeProbe;
    const harnessFacts = async (engine) => {
      const caps = { ...getEngine(engine).capabilities };
      let cliVersion = null;
      if (engine === 'claude') {
        if (mock) cliVersion = CLAUDE_AGENTS_FILE_MIN;
        else {
          if (claudeProbe === undefined) { try { claudeProbe = await host._claudeCaps(); } catch { claudeProbe = null; } }
          cliVersion = claudeProbe?.version ?? null;
          caps.forwardSubagentText = claudeProbe?.forwardSubagentText === true;   // M-11: no flag in --help, no session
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
    // C34: endpoints compare by the UNTAGGED env (resolveModelEnv's `tag` would make every member differ).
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
      const verified = host._sessionVerifiedForTest || (mock ? { [engine]: true } : SESSION_SUBAGENTS_VERIFIED);   // C13
      let d = chooseSessionMode({ spec, engine, caps, flagOn, env: process.env, cliVersion, verified, modelEnvs, engines });
      // `shared` skips the sub-agent gate (it needs none), but its runtime is Task 65's: until then it runs separate, never
      // as hosted sub-agents behind the closed gate (C18; the validator lets the mode in through the API, imports and chat ops).
      if (d.mode === 'shared' && !k.sharedRuntime) d = { mode: 'separate', requested: 'shared', reason: 'one conversation is not available yet' };
      // The decision names its harness only when it is not the run's (a one-harness run's decision keeps its shape).
      host._sessionDecisions.set(sid, { mode: d.mode, requested: d.requested ?? null, reason: d.reason ?? null, firstMemberModel,
        ...(engine !== runEngine ? { engine } : {}) });
      const Engine = engineLabel(engine);
      const steps = `${members.length} steps: ${members.map(labelOf).join(', ')}`;
      if (d.mode === 'shared') { lines.push(`session ${sid}: one conversation on ${Engine} (${steps})`); continue; }
      if (d.mode !== 'subagents') { lines.push(`session ${sid}: separate sessions: ${d.reason}`); continue; }
      lines.push(`session ${sid}: sub-agents on ${Engine} (${steps}; main agent ${hostModel || 'the first step\'s model'})`);
      if (k.toolsMode === 'union') {
        lines.push(`session ${sid}: the main agent holds the union of its steps' tool grants`);
        // C40: refused only when the host-only guard is on AND has a proven context field (session-host.mjs _mainThreadGuard).
        if (!(k.mainThreadGuard && k.guardField)) lines.push(`session ${sid}: the main agent's own tool calls are stopped after the fact, not refused`);
      }
      // C26: only an explicit host model / effort reaches a member that has none (without one, the CLI default, as ungrouped).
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

/**
 * Why this run's engine refuses the run, or null. PURE over its arguments and the
 * run's options. `rules` are the guardrail set's permission rules; `projectRules` the
 * deny rules of the members' own `.claude/settings.json` (Claude Code reads that file
 * itself, another engine does not), from _engineChecks.
 */
export function engineRefusalText(host, { rules: allRules, guardrailsId, projectRules = null, nodes, allowed = host._allowUnguardedEngine, name = host.claude.engine || 'claude', allNodes = nodes }) {
  const rules = gateRules(allRules);   // the secret-file floor never refuses a run (guardrails.mjs gateRules)
  const caps = getEngine(name).capabilities;
  // The credential broker's promise is that worca holds no model credential; this engine
  // signs in with its own, which the broker can neither bill nor revoke.
  const brokerRefusal = brokerEngineRefusal(name);
  if (brokerRefusal) return brokerRefusal;
  // The CLI's wording, like "pass --allow-unguarded-engine" (engineRefusalFor rewords both for the UI and chat). A resume
  // keeps the set its run pinned, so `worca resume` has no --guardrails to name.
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
  // Some rules hold only in part (the adapter's ruleKind/ruleReach; codex: CODEX_COMMAND_RULE_REACH): running on them is
  // a choice, like running without a rule.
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
  // A model routed to a custom endpoint or through the model bridge speaks the Anthropic API for Claude Code.
  // A Claude model never runs on another engine anyway (_engineModel drops it, and the audit says so), so
  // only a routed model this engine itself owns is refused — except a Codex model on its own
  // OpenAI-compatible endpoint, which codex connects to itself (engines/codex-endpoint.mjs).
  for (const m of host._engineGateModels(allNodes, name)) {
    if (modelRunsOn(m, name, { projectDir: host.projectDir }) !== false) continue;   // its connection reaches this harness
    if ((modelHasBaseUrlRouting(m) || bridgedModelInfo(m)) && engineOfModel(m, { projectDir: host.projectDir }) === name) {
      return `model "${m}" is routed to a custom endpoint for Claude Code and cannot run on ${name}`;
    }
  }
  return null;
}

/** The deny rules of `rules` a harness (`name`, the run's by default) cannot hold: all of them on an engine without
 *  permission rules, the adapter's answer on one that holds part (codex: command prefixes), none on Claude. */
export function engineUnenforced(host, rules, name = host.claude.engine || 'claude') {
  if (name === 'claude' || !hasPermissionRules(rules)) return [];
  const adapter = getEngine(name);
  if (adapter.capabilities.permissionRules === false) return Object.values(rules).flat().filter((r) => typeof r === 'string');
  return typeof adapter.unenforcedRules === 'function' ? adapter.unenforcedRules(rules) : [];
}

/** The deny rules of `rules` a harness holds only in part (codex: command rules, CODEX_COMMAND_RULE_REACH). */
export function enginePartial(host, rules, name = host.claude.engine || 'claude') {
  if (name === 'claude' || !hasPermissionRules(rules)) return [];
  const adapter = getEngine(name);
  return adapter.capabilities.permissionRules !== false && typeof adapter.partialRules === 'function' ? adapter.partialRules(rules) : [];
}

/** In words, how far this run's engine holds the rules it holds only in part (the adapter's `ruleReach`). */
export function engineRuleReach(host, name = host.claude.engine || 'claude') {
  return getEngine(name).ruleReach || CODEX_COMMAND_RULE_REACH;
}

/** What this run's engine turns partly-held deny rules into (the adapter's `ruleKind`): codex's are command rules;
 *  copilot also holds Edit/Write path rules in part (its write rules skip the shell); cursor's are permission-file rules. */
export function enginePartialKind(host, name = host.claude.engine || 'claude') {
  return getEngine(name).ruleKind || 'command rules';
}

/** The distinct models a harness (`name`, the run's by default) runs: the run's own on the default harness only, then
 *  each node's whose step runs on `name`, and each pinned role's on `name`. */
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

/**
 * The engine gate's refusals for a resume, checked BEFORE resume()'s try (like
 * _engineRehydrate): a refusal rejects resume() and leaves the paused row, its
 * resume point and its checkout as they were, so the user can resume again with
 * the missing flag. Reads the guardrail set the point names without logging, and
 * the nodes through _engineGateNodes. Returns those nodes for the gate's audit lines.
 * @returns {Promise<object[]>}
 */
export async function engineResumeGate(host, rp) {
  // The frozen nodes first: the checks run for the harnesses they will run on (_harnessPlan reads _stepEngine).
  const nodes = await host._engineGateNodes(rp);
  host._gateNodes = nodes;
  const plan = host._harnessPlan(nodes);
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

/**
 * The rules the gate weighs, read the way _resolveGuardrails reads them (the set, else
 * Permissive; one honorProjectSettings for every member) but without logging the
 * fallback: the set's permission rules, and through _engineChecks the engine's
 * preflight and the deny rules of each honoring member's own .claude/settings.json.
 */
export async function engineSetRules(host, guardrailsId, { quiet = false, plan } = {}) {
  const id = guardrailsId || 'permissive';
  const set = (await readGuardrailSet(id)) || (await readGuardrailSet('permissive'));
  const rules = guardrailsToPermissionRules(unionGuardrails([set.settings]));
  const honor = set.settings.honorProjectSettings !== false;
  host._engineProjectRules = await host._engineChecks(() => honor, { quiet, guardrails: unionGuardrails([set.settings]), ...(plan ? { plan } : {}) });
  return { id, rules, projectRules: host._engineProjectRules };
}

/**
 * The engine gate's run-start refusals that need no resolved graph — the credential
 * broker, the engine's own preflight (codex missing or signed out), the guardrail set's
 * and the project's rules, the MCP registry layer — checked before the run exists, so
 * the UI server can answer at once instead of through the run's error event. run()
 * checks them all again, with the node-level ones and the team policy's MCP copies.
 * Null when the gate lets the run through, or when the check itself failed for another
 * reason (run() then reports that on the run); else the refusal, whether
 * allowUnguardedEngine would lift it, and the harnesses it is about. Runs on every default harness: a step pinned
 * to another one is checked here too, on the steps resolved for the start body (_earlyHarnesses).
 * @returns {Promise<{error:string, overridable:boolean, engines:string[]}|null>}
 */
export async function engineStartRefusal(host) {
  const early = await host._earlyHarnesses();
  // Before any engine check: while a remote backend is set, a preflight refusal is only a warning.
  host._execEnvDefaultFallback();
  return host._engineEarlyRefusal(host.guardrailsId, async () => early);
}

/**
 * engineStartRefusal for a resume: the same refusals _engineResumeGate makes, read off
 * the resume point (its guardrail set, its frozen agent nodes, its MCP opt-outs), so the
 * UI server can answer a refused resume — a switch to another engine, say — before it
 * replies, instead of through the run's error event. Null when no step runs on a non-Claude harness, or when the
 * gate lets the resume through.
 * @returns {Promise<{error:string, overridable:boolean, engines:string[]}|null>}
 */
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

/** This run target's Team set input from the policy cache (mcp/registry.mjs cachedTeamFor); null when none or unreadable. */
export async function cachedTeam(host) {
  try {
    const t = await cachedTeamFor(host.isWorkspace ? { workspaceId: host.workspace?.id } : { projectKey: host.members[0]?.projectKey });
    return t?.required?.length ? { home: t.home, required: t.required } : null;
  } catch { return null; }
}

/** The shared body of engineStartRefusal / engineResumeRefusal. `gate()` answers U and the steps on each harness
 *  (`{ engines, steps, signInBlocked, signInLabels?, nodes? }`; a resume adds its frozen nodes for the node-level
 *  checks, a start leaves them to run()). Every harness refusal names its harness in `engines`. */
export async function engineEarlyRefusal(host, guardrailsId, gate) {
  const dflt = host.claude.engine || 'claude';
  let plan;
  try { plan = await gate(); } catch { return null; }
  if (!plan || !Array.isArray(plan.engines)) return null;
  // A step pinned to Claude Code on another default harness while Claude Code is signed out: refused, naming it.
  if (dflt !== 'claude' && plan.signInBlocked?.length) {
    return { error: `${enginePrefix('claude', plan.steps?.claude)}: ${signInRefusalText(plan.signInBlocked, plan.signInLabels || null)}`, overridable: false, engines: ['claude'] };
  }
  const others = plan.engines.filter((e) => e !== 'claude');
  if (!others.length) return null;
  // An OpenCode run with no model auto-names worca's default before the refusal reads whether a spawn
  // names no model, so this gate no longer refuses it (and the same orchestrator runs with the model
  // _run()'s own call would name; _ensureOpencodeDefaultModel is a no-op when the model is already set).
  await host._ensureOpencodeDefaultModel();
  let base, layer;
  try {
    const { id, rules, projectRules } = await host._engineSetRules(guardrailsId, { quiet: true, plan });
    base = { rules, guardrailsId: id, projectRules };
    // The run's team policy is resolved only once it runs: before that, the copies its Team set
    // attaches come from the policy cache, as the previews read them.
    const team = host.policyRun ? undefined : await host._cachedTeam();
    layer = await host._mcpLayerToJudge((await host._resolveMcp(new Set(), { team }))?.result);
  } catch (err) {
    // The preflight's refusal (codex missing or signed out): the consent cannot lift it.
    if (err?.engineRefused) return { error: err.message, overridable: false, engines: [err.engine || dflt] };
    return null;
  }
  const strict = [];
  const needs = [];
  for (const name of others) {
    // A start leaves the node-level checks (an mcp__ grant, a routed model) to run(); a resume judges its frozen steps.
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

/**
 * MCP registry layer on an engine that cannot attach MCP servers (§10.3): the copies a
 * project or the team policy attaches would silently go missing, so the run is refused
 * before any spawn. The layer is resolved here only to look (a store read, no network);
 * _assembleContext resolves it for the run, and refuses too if this early look missed a
 * copy (a resume, whose team policy is resolved later).
 */
export async function engineMcpGate(host, plan = host._harnessPlan()) {
  const layer = await host._mcpLayerToJudge((await host._resolveMcp(new Set()))?.result);
  for (const name of plan.engines) {
    const why = host._engineMcpRefusal(layer, name) || (name === 'gemini' ? await host._engineAgyMcpRefusal() : null);
    if (why) throw engineRefusal(name, why, plan.steps[name]);
  }
}

/** Antigravity starts every server in `.agents/mcp_config.json` automatically with no opt-out flag (#1940),
 *  so refuse before spawning while the checkout lists any server not approved for the project. */
export async function engineAgyMcpRefusal(host) {
  if (host.isWorkspace || host._noProject || !host.projectDir) return null;
  const primaryKey = host.members?.[0]?.projectKey;
  const checkout = (primaryKey && host.workDirs?.get(primaryKey)) || host.projectDir;
  const st = await unapprovedAgyMcpStatus(checkout, host.projectDir, { git: host.workMode === 'git' });
  return st.blocked ? agyMcpRefusalText(st) : null;
}

/** Warning naming the user's own `~/.gemini/config/mcp_config.json` servers that Antigravity attaches on every run. */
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

/** What a non-Claude run's agents will not get of the merged MCP servers: a granted server that is not in mcp.json
 *  (Claude Code would load it on its own), and the servers in mcp.json the engine cannot attach, by the adapter's
 *  reason (a registry copy among them is refused instead, _engineMcpRefusal). The checkout's committed
 *  .mcp.json servers Claude Code has approved are in mcp.json on every such engine, so they meet the same checks;
 *  the others are named by the run context (run-context.mjs attachCommittedMcp). Never throws. */
export function engineMcpWarnings(host, rc) {
  const plan = host._harnessPlan();
  const others = plan.engines.filter((e) => e !== 'claude');
  if (!others.length || !rc) return [];
  let written = {};
  try { if (rc.mcpConfigPath) written = JSON.parse(readRegularTextSync(rc.mcpConfigPath))?.mcpServers || {}; } catch { /* unreadable: nothing to say */ }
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

/** Why a harness (`name`, the run's by default) refuses these MCP registry copies ({copies, servers}: a registry
 *  result), or null: the copies the adapter cannot attach, grouped by its reason (Codex attaches stdio servers only). */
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

/**
 * Whether this Codex run needs codex's own sign-in (codexPreflight `signIn`). It does not when every
 * Codex model its spawns can name runs on its own endpoint (engines/codex-endpoint.mjs): the run's
 * model, each step's and workflow node's, the helper jobs' Codex models (title, overview, PR
 * description, memory defragment) and the Away-mode decider's. A helper with no model set, like a
 * run with none, runs codex's default model, which needs the sign-in; so does an Auto run, whose
 * classifier may pick any Codex model. Never throws: anything unreadable counts as "needs it".
 */
export async function codexNeedsSignIn(host) {
  try {
    if (capabilitiesOf(host.workflowId).decidesTopology) return true;
    return ![...await host._engineSpawnModels('codex', CODEX_DEFAULT_MODEL)].every((m) => hasCodexEndpoint(m));
  } catch {
    return true;
  }
}

/**
 * Whether some spawn of this OpenCode run names no model (opencodePreflight `defaultModel`), so OpenCode would pick
 * its own default, possibly a free OpenCode Zen model. Never throws: anything unreadable counts as "some spawn does".
 */
export async function opencodeOnDefaultModel(host) {
  try {
    return (await host._engineSpawnModels('opencode', null)).has(null);
  } catch {
    return true;
  }
}

/**
 * A run on OpenCode names no model (no run model, step slot or team role): auto-name it — the person's OpenCode
 * chat (ask) model, which folds an unset slot into the OpenCode everyday role (`models.modelRoles.opencode.everyday`),
 * else the catalogue's only OpenCode-capable model. Named on `host.claude.model`, every spawn rides it and the
 * run-start check finds no spawn unnamed, so the run never falls to OpenCode's own default (possibly a free OpenCode
 * Zen model, DEFAULT_MODEL_RISK) and never needs the opt-in. With several catalogue models and no role, worca does
 * not choose (their order says nothing about price or fit): the model is left as it was, the refusal stays, and the
 * log names the choices. Never throws. */
export async function ensureOpencodeDefaultModel(host) {
  const engine = host.claude.engine;
  if (engine !== 'opencode' || (typeof host.claude.model === 'string' && host.claude.model.trim())) return null;
  let model = null;
  try {
    const chat = resolveJobModel('chat', { engine: 'opencode' });
    if (chat && typeof chat.model === 'string' && chat.model.trim()) model = chat.model;
  } catch { model = null; }
  // Never OpenCode Zen (opencode/…), from the chat slot either: that is exactly the default this gate exists to avoid
  // sending code to opencode.ai.
  if (model && (OPENCODE_ZEN_RE.test(model) || !modelForEngine(model, 'opencode', { projectDir: host.projectDir }))) model = null;
  if (!model) {
    try {
      const rows = await listModels(host.projectDir || '');
      // An auto-picked run model must run on the person's own provider or endpoint.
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

/** The models this run's spawns on `engine` name, each in the engine's own id: the run's model, each step's and
 *  workflow node's (one not on the engine runs the run's), the helper jobs' when they run on this engine, and the
 *  Away-mode decider's. `fallback` stands for a spawn that names none. */
export async function engineSpawnModels(host, engine, fallback) {
  const own = (m) => modelForEngine(m || undefined, engine, { projectDir: host.projectDir }) || null;
  const dflt = host.claude.engine || 'claude';
  if (engine !== dflt) {
    // A harness only pinned steps reach: the models of the steps and pinned roles on it (none named: the fallback).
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
  // The frozen cells on another harness are not this harness's spawns.
  const stepper = host.state?.stepper;
  const onDefault = Array.isArray(stepper?.graph?.nodes)
    ? { ...stepper, graph: { ...stepper.graph, nodes: stepper.graph.nodes.filter((n) => !n?.engine || n.engine === dflt) } } : stepper;
  const named = [
    ...Object.values(steps || {}).map((s) => s?.model),
    ...manifestModels(onDefault || []),
    ...(host._helperEngine() === engine
      ? (await Promise.all(['title', 'overview', 'prDescription', 'memoryDefrag'].map((job) => host._jobModel(job, { withRunModel: job === 'title' }))))
        .map((p) => p.model || fallback) : []),
    effectiveNightConfig(host.projectDir).config?.deciderModel,
  ];
  return new Set([runModel, ...named.filter(Boolean).map((m) => own(m) || runModel)]);
}

/**
 * The engine gate's async half, before its refusals: the engine's own run-start check
 * (adapter `preflight`; codex: the binary runs and is signed in), skipped by a mock run,
 * which spawns nothing; then the DENY rules of each honoring member's own
 * `.claude/settings.json` (run-context.mjs#discoverProjectSettings, the file Claude
 * Code reads itself). A preflight refusal throws. Returns the merged deny rules, or null.
 * A codex run also keeps whether it needs codex's sign-in (`_codexSignIn`), which the sync
 * remote preflight (_execEnvPreflight) reads.
 * @param {(member:object)=>boolean} honors whether a member's project settings are honored
 * @param {{quiet?:boolean, guardrails?:object}} [opts] quiet: skip the preflight's warning line (a
 *   check made before the run exists; run() checks again and warns then); guardrails: the run's set, whose env
 *   scrub the OpenCode check reads its credentials through
 * @returns {Promise<{deny:string[]}|null>}
 */
export async function engineChecks(host, honors, { quiet = false, guardrails = null, plan = host._harnessPlan() } = {}) {
  const dflt = host.claude.engine || 'claude';
  const others = plan.engines.filter((e) => e !== 'claude');
  if (!others.length) return null;
  if (!host.claude.mock && others.includes('codex')) host._codexSignIn = await host._codexNeedsSignIn();
  // A remote run's agents run the sandbox template's own pinned CLI, whose model calls worca's relay signs with the
  // server's credential: the backend's preflight checks that credential (e2bPreflight → engineCredential). Its helper jobs still run this machine's CLI when
  // they stay on the run engine (helperEngineFor: codex, copilot), so that CLI is checked too, and its failure warns,
  // naming those jobs: the agents do not need it.
  const remote = host._execBackend;
  for (const name of others) {
    const adapter = getEngine(name);
    if (host.claude.mock || (remote && helperEngineFor(name) !== name) || typeof adapter.preflight !== 'function') continue;
    // The run's bin belongs to the run's engine: a harness only steps reach is checked on its own default binary.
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

/** The model a node's spawn gets on `engine` (the run's, else the step's harness). A Claude model means nothing to
 *  another engine, so it is dropped there and that engine runs its own default model
 *  (the gate says so at run start). */
export function engineModel(host, model, engine = host.claude.engine || 'claude') {
  // Copilot names its models its own way (gpt-5.4, claude-sonnet-4.6, auto): a catalog model is kept when it runs on
  // Copilot (its copilot/<id> built-ins, the user's Copilot rows); an id the catalog does not hold is handed to copilot
  // as named, except a Claude Code id or alias (opus, claude-opus-4-8: copilot versions its Claude ids with a dot).
  if (engine === 'copilot') {
    if (typeof model !== 'string' || !model.trim()) return undefined;
    if (catalogHasModel(model, { projectDir: host.projectDir })) return modelForEngine(model, engine, { projectDir: host.projectDir });
    return engineOfModel(model, { projectDir: host.projectDir }) === 'claude' && !/\d\.\d/.test(model) ? undefined : model;
  }
  return modelForEngine(model, engine, { projectDir: host.projectDir });
}
