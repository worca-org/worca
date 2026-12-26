import { join, isAbsolute, extname, basename } from 'node:path';
import { mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { worktreeTree, treeChanges, idsAt, workLost, earlierContents } from './slice-worktree.mjs';
import { runScratchDir } from './run-manifest.mjs';
import { writeFileAtomic } from './fs-atomic.mjs';
import { readRegularBytes, readRegularText } from './regular-file.mjs';
import { rm, readdir, access, stat } from 'node:fs/promises';
import { readDirections, pendingDirections, deliveryStamp } from './directions.mjs';
import { runsOn } from '../shared/connections.mjs';

import {
  RunHarness, isPause, pauseErr, firstLine, jsonClone,
  clipMiddle, sumStepActive, normalizeClarifyAnswer, findDisabledPluginFor,
} from './run-harness.mjs';
import { resolveGraph, loadAgentFile, GRAPH_DEFAULT_WORKFLOW, writeGraphWorkflow, readWorkflow, readRunnableWorkflow, isReservedWorkflowId } from './workflows.mjs';
import { loadScriptRegistry } from './script-registry.mjs';
import { loadAgentRegistry } from './agent-registry.mjs';
import { AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME, capabilitiesOf } from './graph/builtin-workflows.mjs';
import { classifyLoops } from '../shared/graph/loops.mjs';
import { buildGraphManifest, manifestTemplate, manifestPortsFn, manifestWithoutEngines } from '../shared/graph/manifest.mjs';
import { DEFAULT_MAX_CYCLES, KEYED_KINDS } from '../shared/graph/constants.mjs';
import { pickDropWarnings, autoPinWarnings } from '../shared/graph/role-slots.mjs';
import { factoryFallbackLines } from './factory-models.mjs';
import { scriptNodeCtx, pythonMissingSentence } from '../shared/graph/script-meta.mjs';
import { probePython } from './graph/python-probe.mjs';
import { mediaToolProblems } from './graph/media-preflight.mjs';
import { mockEnabled, runClaude } from './claude-runner.mjs';
import { createSessionHosts } from './session-host.mjs';
import { registryPortsFn } from './graph/registry-ports.mjs';
import { applyAgreement, pendingAgreement, validateAgreement } from './requirements/attached-gate.mjs';
import { PLAN_ASK_KIND } from '../shared/ask-kinds.mjs';
import { ensureHouseBrief } from './house-brief.mjs';
import { REFINER_SINK, roleReviewOf, roleChecklistOf, runningRoles, rolesForRound, roleTaskId, roleRecord, findingsMarkdown, refinerVerdict, roleTargetOf, roleRoutingVerdict } from '../shared/graph/role-review-step.mjs';
import { DISPOSITIONS_MAX_BYTES, applyDispositions, withCounts, normalizeConflicts, dispositionsPathFor } from '../shared/review/findings.mjs';
import { criterionIds } from '../shared/review/coverage.mjs';
import { createScheduler, sliceExecutionId, QUIESCENCE_WARNING } from './graph/dataflow.mjs';
import { sigkillGraceMs } from './engines/spawn.mjs';
import { runExecution, allocateOutputs, allocateVerdict, readDecomposition, decompositionProblems, _testing as executorTesting } from './graph/executor.mjs';
import { serialQueue, measureCodeCursor, collectStepEvidence, withoutMembers } from './graph/human-evidence.mjs';
import { estimateStepHours, resolveConstants, sumStepHours } from '../shared/human-estimate.mjs';
import { diffNumstat } from './git-info.mjs';
import { humanEstimateOverrides } from './settings.mjs';
import { renderPromptArtifact } from './phases.mjs';
import { listModels, modelHasBaseUrlRouting, resolveRunConfig, stepSlotDefaults, slotSourceLines, modelCostConfig, bridgedModelInfo } from './config.mjs';
import { isPremiumModel } from './model-tiers.mjs';
import { noModelLines } from './role-defaults.mjs';
import { jobSlotPair } from './settings-cascade.mjs';
import { resolveDefragModel, agentPairText } from './memory-defrag-model.mjs';
import { roleOf, resolveJobModel, JobModelRefusal } from './model-roles.mjs';
import { describeScanModels, pickEngine } from './workspace-scan-run.mjs';
import { pinsSubagentModel } from '../shared/engine-switch.mjs';
import { assembleShape, normalizeShape, ShapeError } from '../shared/graph/assemble.mjs';
import { blockingIssues } from '../shared/graph/verdict.mjs';
import { RECIPE_SHAPES } from './auto/recipes.mjs';
import { fingerprintProject, fingerprintWorkspace } from './auto/fingerprint.mjs';
import { classifyTask, ClassifierError, TASK_TEXT_CAP } from './auto/classify.mjs';
import { readPlanCopy } from './run-plan.mjs';
import { PLAN_ONLY_REQUEST, planCopyName } from '../shared/plan-input.mjs';
import { autoCandidates, findEquivalentWorkflow } from './auto/match.mjs';
import { buildProposal, sanitizeProposalAnswer, remapTunables, mintAutoWorkflowId } from './auto/proposal.mjs';
import { resolveAutoModel } from './auto/model.mjs';
import { autoModelsFor } from './auto/runnable.mjs';
import { probeClaudeAuth, isClaudeSignedOutError, CLAUDE_SIGNED_OUT_MESSAGE } from './preflight.mjs';
import { configuredClaudeBin } from './cli-resolve.mjs';
import { helperEngineFor } from './model-env.mjs';
import { appendAudit, writeReview, reviewKindOf, writeStepQuestions, readStepQuestions } from './runs/run-record.mjs';
import { writeDecomposition, updateTaskStatus, updatePhaseStatus } from './runs/run-parts.mjs';
import { forgetMissingArtifacts, indexedNamesUnder, forgetOtherKinds } from './runs/artifact-index.mjs';
import { readAskFile } from './protocol.mjs';
import { prepareFormWithRepair, formAnswerValidator, splitSecretAnswers } from './ask-forms.mjs';
import { classifyError } from './recoverable-error.mjs';
import { withRecoveryRetry, RETRYABLE_CLASSES, HELPER_RETRY_ATTEMPTS } from './recovery-backoff.mjs';
import { resolveFailure, markTerminal, isTerminal } from './failure-policy.mjs';
import { byActor, actorLabel } from './identity.mjs';
import { NIGHT_ACTOR } from './night/config.mjs';
import { isExecEnvFatal } from './exec-env/index.mjs';
import { abortError, isAbort } from './async-util.mjs';

const MAX_QUESTION_ROUNDS = 3;

export const gateAnswer = (raw) => (raw && (raw.decision === 'another' || raw.decision === 'continue') ? { decision: raw.decision } : null);

const sumUsage = (a, b) => ({
  input_tokens: (Number(a?.input_tokens) || 0) + (Number(b?.input_tokens) || 0),
  output_tokens: (Number(a?.output_tokens) || 0) + (Number(b?.output_tokens) || 0),
});

export function createOrchestrator(opts = {}) {
  return new GraphOrchestrator(opts);
}

export class GraphOrchestrator extends RunHarness {
  constructor(opts) {
    super(opts);
    if (!this.opts.workflowId) this.workflowId = GRAPH_DEFAULT_WORKFLOW.id;
    this.resolved = null;
    this.scriptRegistry = null;
    this._scheduler = null;
    this._graphSnapshot = null;
    this._resumeSnapshot = null;
    this._resumeSessions = null;
    this._graphError = null;
    this._planVersion = 0;
    // Why: Saved with the resume point, a typed secret would stand in the database in clear text.
    this._secretEnv = {};
    this._humanCursor = null;
    this._humanCursorReady = false;
    // Why: Measured at the same time, two steps that end together would both be credited the same code.
    this._humanRun = serialQueue();
    this._taskArtifact = null;
    this.extrasFiles = [];
    this._auto = { feedback: [], round: 0, prior: null, costUsd: 0, pending: null };
    this._classify = typeof opts?.classify === 'function' ? opts.classify : null;
    this._claudeAuthInjected = typeof opts?.claudeAuth === 'function';
    // Why: On another engine `bin` is that engine's program: Claude's sign-in probe would run the wrong one.
    this._claudeAuth = this._claudeAuthInjected ? opts.claudeAuth
      : () => probeClaudeAuth({ bin: ((this.claude.engine || 'claude') === 'claude' && this.claude.bin) || configuredClaudeBin() });
    Object.assign(this.state, {
      engine: 2,
      active: [],
      endReached: false,
      openIssues: [],
      result: null,
      warnings: [],
      scopeNotices: [],
      wireDeliveries: {},
      tokens: {},
      gate: null,
      progressFacts: { tasks: {}, reviews: {} },
    });
  }

  _initRunners(opts) {
    this._runners = { ...((opts && opts.runners) || {}) };
  }

  async _resolveTopology(registry) {
    this.scriptRegistry = loadScriptRegistry({ scriptsDir: this.opts.scriptsDir, agentKeys: Object.keys(registry || {}) });
    if (capabilitiesOf(this.workflowId).decidesTopology) return this._autoBootstrapTopology();
    const defrag = this.memoryScope ? await this._defragAgentPair() : null;
    const scan = this._scanModelPins();
    const overlay = this._runOverlay();
    const resolved = await resolveGraph(this.projectDir, this.workflowId, registry, this.agentsDir, this._graphResolveOptions({ overlay, defrag, scan }));
    this._adoptResolvedGraph(resolved);
    this._signInBlocked = resolved.signInBlocked
      ? resolved.signInBlocked.map((b) => (b.source === 'pair' ? { ...b, pair: this.memoryScope ? 'defrag' : 'scan' } : b)) : null;
    this._signInLabels = this._signInBlocked ? await this._modelLabels() : null;
    this._roleUnset = resolved.roleUnset?.length ? resolved.roleUnset : null;
    const engineNow = this.claude.engine || 'claude';
    for (const line of slotSourceLines(engineNow, this.resolved.nodeCtx, stepSlotDefaults(engineNow, { projectDir: this.projectDir, workspace: this.isWorkspace }))) {
      this._log('orchestrator', 'info', line);
      this._pendingAudits.push(`${line}.`);
    }
    const agentNodes = Object.values(this.resolved.nodeCtx || {}).filter((nc) => nc.kind === 'agent');
    const signedOut = !this._roleUnset && engineNow === 'claude' && resolved.claudeAuth === 'signed-out' && agentNodes.some((nc) => !nc.model && nc.modelSource === null);
    const noModel = noModelLines(engineNow, this.resolved.nodeCtx, {
      claudeAuth: signedOut ? 'signed-out' : 'unknown', labelOf: ((labels) => (id) => labels?.[id] || id)(await this._modelLabels()),
      roleOf: (nc) => roleOf(`steps.${nc.authoredKey || nc.key}`, { name: nc.meta?.displayName || '' }),
    });
    const noModelWarns = signedOut || !['claude', 'codex'].includes(engineNow);
    for (const line of noModel) {
      this._log('orchestrator', noModelWarns ? 'warn' : 'info', line);
      if (noModelWarns) this._pendingAudits.push(line);
    }
    for (const line of this._notePickDrops()) {
      this._log('orchestrator', 'warn', line);
      this._pendingAudits.push(`${line}.`);
    }
    await this._noteFactoryFallbacks(resolved.factoryNotes);
    if (defrag && defrag.warning) {
      const text = `${defrag.warning}; the run uses ${agentPairText(this.resolved.nodeCtx)}`;
      this._log('orchestrator', 'warn', text);
      this._pendingAudits.push(`${text}.`);
    }
    this._preflightScriptKeys(this.resolved.scriptKeys);
    await this._preflightScriptRuntimes();
    await this._preflightMediaTools();
    const manifest = buildGraphManifest(this.resolved.template, this.resolved.agentsByKey, {
      overlays: { nodes: this.resolved.nodeCtx, wires: this.resolved.wires }, scripts: this.resolved.scriptsByKey,
      engine: this.claude.engine || 'claude',
    });
    if (overlay) manifest.runOverlay = structuredClone(overlay);
    if (this._allowUnguardedEngine) manifest.allowUnguardedEngine = true;
    if (Number.isInteger(resolved.versionNo)) manifest.workflowVersion = { no: resolved.versionNo };
    return {
      manifest,
      agentKeys: new Set(this.resolved.agentKeys),
      workflow: { id: this.workflowId, name: this.resolved.template.name || this.workflowId },
    };
  }

  _runOverlay() {
    const rawOver = this.opts && this.opts.overlay && typeof this.opts.overlay === 'object' ? this.opts.overlay : {};
    const rawNodes = rawOver.nodes;
    const overlayNodes = rawNodes && typeof rawNodes === 'object' && !Array.isArray(rawNodes)
      ? Object.fromEntries(Object.entries(rawNodes).filter(([, e]) => e && typeof e === 'object' && !Array.isArray(e))
        .map(([id, e]) => [id, typeof e.model === 'string' && e.model && e.effort === undefined ? { ...e, effort: '' } : { ...e }]))
      : {};
    const overlayWires = {};
    for (const [id, w] of Object.entries(rawOver.wires && typeof rawOver.wires === 'object' ? rawOver.wires : {})) {
      if (w && Number.isInteger(w.maxCycles) && w.maxCycles >= 1) overlayWires[id] = { maxCycles: w.maxCycles };
    }
    const hasNodes = Object.keys(overlayNodes).length > 0;
    const hasWires = Object.keys(overlayWires).length > 0;
    return hasNodes || hasWires ? { ...(hasNodes ? { nodes: overlayNodes } : {}), ...(hasWires ? { wires: overlayWires } : {}) } : null;
  }

  _graphResolveOptions({ overlay = null, defrag = null, scan = null } = {}) {
    return {
      use: this.opts && this.opts.workflowUse !== undefined ? this.opts.workflowUse : 'live',
      engine: this.claude.engine || 'claude', runModel: this.claude.model || null, isWorkspace: this.isWorkspace, scripts: this.scriptRegistry, ...(overlay ? { overlay } : {}), ...(defrag && defrag.pair ? { agentPair: defrag.pair } : {}),
      ...(scan ? { agentPair: scan.agentPair, subagentPin: scan.subagentPin } : {}), claudeAuth: this._resolveClaudeAuth(),
    };
  }

  async _defragAgentPair() {
    const engine = this.claude.engine || 'claude';
    const explicit = { model: this.claude.model, effort: this.claude.effort };
    const dir = this._settingsScope();
    const slot = jobSlotPair(engine, 'memoryDefrag', dir ? { projectDir: dir } : null);
    const stored = { model: slot.model, effort: slot.effort };
    const models = !(typeof explicit.model === 'string' && explicit.model.trim()) && stored.model
      ? (await listModels(this.projectDir)).filter((m) => runsOn(m, engine)) : [];
    const r = resolveDefragModel({ explicit, stored, models });
    if (!r.model) return { pair: null, warning: r.warning };
    this._log('orchestrator', 'info', `Memory defragment model: ${r.model}${r.effort ? ` · ${r.effort}` : ''} (${r.source === 'explicit' ? 'named at start' : (engine === 'claude' ? 'Settings › Memory' : 'Models › Jobs › Helper jobs')})`);
    return { pair: { model: r.model, effort: r.effort }, warning: r.warning };
  }

  _scanModelPins() {
    if (!this._isWorkspaceScan()) return null;
    const engine = this.claude.engine || 'claude';
    const m = this.opts.scanModels;
    const picked = m && typeof m === 'object' && (m.scanModel || m.source === 'role') && pickEngine(m) === engine;
    if (!picked && engine !== 'claude') {
      const pick = resolveJobModel('workspaceScan', { engine, scope: { workspace: true } });
      if (!pick.model) return null;
      return { agentPair: { model: pick.model, effort: pick.effort || null }, subagentPin: null };
    }
    if (!picked) return null;
    this._log('orchestrator', 'info', `Workspace scan models: ${describeScanModels(m)} (${m.source || 'explicit'})`);
    if (m.warning) {
      this._log('orchestrator', 'warn', m.warning);
      this._pendingAudits.push(`${m.warning}.`);
    }
    return {
      agentPair: m.scanModel ? { model: m.scanModel, effort: m.scanEffort || null } : null,
      subagentPin: pinsSubagentModel(engine) ? { model: m.agentModel, effort: m.agentEffort } : null,
    };
  }

  _autoBootstrapTopology() {
    const manifest = buildGraphManifest({ id: AUTO_WORKFLOW_ID, name: AUTO_WORKFLOW_NAME, version: 2, domain: 'coding', nodes: [], wires: [] }, {});
    manifest.auto = { status: 'deciding', humanInLoop: this.humanInLoop };
    return { manifest, agentKeys: new Set(), workflow: { id: AUTO_WORKFLOW_ID, name: AUTO_WORKFLOW_NAME } };
  }

  async _decideTopology({ resume = null } = {}) {
    if (!capabilitiesOf(this.workflowId).decidesTopology) return null;
    if (resume) {
      if (resume.manifest?.auto?.status !== 'deciding') return null;
      const saved = resume.auto || {};
      this._auto = {
        ...this._auto,
        feedback: Array.isArray(saved.feedback) ? [...saved.feedback] : [],
        round: Number(saved.round) || 0,
        prior: saved.prior || null,
        costUsd: Number.isFinite(Number(saved.costUsd)) ? Number(saved.costUsd) : 0,
        pending: saved.pending && saved.pending.shape && typeof saved.pending.shape === 'object' ? jsonClone(saved.pending) : null,
      };
      if (resume.titleProvisional === true) this.state.titleProvisional = true;
      this.humanInLoop = typeof saved.humanInLoop === 'boolean' ? saved.humanInLoop : (resume.manifest.auto.humanInLoop ?? this.humanInLoop);
    }
    this._setupStage('Choosing a workflow');
    try {
      return await this._decideTopologyInner();
    } catch (err) {
      if (this.pipeline && capabilitiesOf(this.workflowId).decidesTopology) this.state.resumePoint = this._buildResumePoint(null);
      throw err;
    }
  }

  async _decideTopologyInner() {
    const registry = this.registry;
    const engine = this.claude.engine || 'claude';
    const helper = helperEngineFor(engine);
    let helperAuth = 'unknown';
    if (helper === 'claude') {
      try { helperAuth = (await this._claudeAuth())?.state || 'unknown'; } catch {}
      if (engine === 'claude') this._autoAuthState = helperAuth;
    }
    const catalog = (await listModels(this.projectDir)).filter((m) => runsOn(m, engine));
    const runnable = autoModelsFor(catalog, { auth: engine === 'claude' ? helperAuth : 'unknown', routed: modelHasBaseUrlRouting });
    const models = runnable.models;
    const requireModel = runnable.requireModel;
    if (runnable.note) this._log('orchestrator', requireModel ? 'info' : 'warn', `auto: ${runnable.note}`);
    const pick = await this._jobModel('classifier', { withRunModel: true, claudeAuth: helperAuth });
    let callPool = models;
    if (helper !== engine) {
      const pool = autoModelsFor((await listModels(this.projectDir)).filter((m) => runsOn(m, helper)), { auth: helperAuth, routed: modelHasBaseUrlRouting });
      if (pool.note) this._log('orchestrator', 'warn', `auto: ${pool.note}`);
      callPool = pool.models;
    }
    let model = resolveAutoModel(callPool, { engine: helper, pick });
    if (!model && requireModel && callPool.length) model = callPool[0].id;
    if (!model && pick.refusal && !this.claude.mock) throw new JobModelRefusal(pick.refusal);
    const effort = (model ? String(model).toLowerCase() === String(pick.model || '').toLowerCase() : pick.source === 'cli-decides') ? pick.effort : undefined;
    const fingerprint = this.isWorkspace
      ? await fingerprintWorkspace(this.members, {
        name: this.workspace.name,
        description: this.workspaceDescription || this.workspace.description || '',
      })
      : await fingerprintProject(this.projectDir);
    this._log('orchestrator', 'info', `auto: fingerprint ${Buffer.byteLength(fingerprint, 'utf8')} B`);
    const extras = await this._autoExtras();
    const taskText = this.pipeline?.promptText || this.opts.prompt
      || ((await readPlanCopy(this.pipeline, await this._collectExtras()))?.text || '').slice(0, TASK_TEXT_CAP);
    const classify = this._classify || ((input) => classifyTask(input));
    for (;;) {
      this._checkAbort();
      this._checkPause();
      const pending = this._auto.pending;
      let round;
      let classifyFor;
      if (pending) {
        round = Number(pending.round) || this._auto.round || 1;
        this._auto.round = round;
        classifyFor = async (input) => ({
          shape: jsonClone(pending.shape), warnings: Array.isArray(pending.warnings) ? [...pending.warnings] : [],
          attempts: 0, costUsd: 0, usage: { input_tokens: 0, output_tokens: 0 }, raw: '', model: input.model || null, replayed: true,
        });
        this._log('orchestrator', 'info', `auto: re-proposing round ${round} from the saved point (no classifier call)`);
      } else {
        this._auto.round += 1;
        round = this._auto.round;
        classifyFor = (input) => this._classifyWithRetry(classify, input);
      }
      let outcome;
      try {
        outcome = await this._autoRound({ registry, models, requireModel, model, effort, fingerprint, extras, taskText, classify: classifyFor, round });
      } catch (err) {
        if (isAbort(err) || isPause(err)) throw err;
        if (pending && err instanceof ShapeError) {
          this._log('orchestrator', 'warn', `auto: the saved proposal no longer assembles (${firstLine(err.message)}); classifying afresh`);
          this._auto.pending = null;
          continue;
        }
        if (err instanceof ClassifierError && !pending && RETRYABLE_CLASSES.includes(classifyError(err))) {
          return await this._autoFallbackDefault({ err, registry, round, nodeModel: requireModel ? model : null });
        }
        if (err instanceof ClassifierError || err instanceof ShapeError) {
          this._log('orchestrator', 'warn', `auto: classifier failed: ${firstLine(err.detail || err.message)}`);
          if (isClaudeSignedOutError(err.detail || err.message)) err.message = CLAUDE_SIGNED_OUT_MESSAGE;
        }
        throw err;
      }
      const { proposal, template, match, tunables, shape } = outcome;
      this._checkPause();
      if (this.humanInLoop) {
        await this._stampDecisionPoint();
      }
      const answer = this.humanInLoop
        ? await this._autoAsk(proposal, models, registry)
        : { decision: 'accept', name: proposal.name, nodes: {} };
      if (answer.decision === 'cancel') {
        this._log('orchestrator', 'info', 'auto: cancelled by the user');
        await appendAudit(this.pipeline.dir, 'Auto workflow **cancelled** by the user.');
        this.stop();
        throw abortError('cancelled');
      }
      if (answer.decision === 'revise') {
        this._auto.pending = null;
        this._auto.feedback.push(answer.text);
        this._auto.prior = shape;
        this._log('orchestrator', 'info', `auto: revise; ${clipMiddle(answer.text, 200)}`);
        await this._stampDecisionPoint();
        continue;
      }
      return await this._autoAdopt({ template, match, tunables, shape, answer, registry, round });
    }
  }

  async _autoRound({ registry, models, requireModel = false, model, effort, fingerprint, extras, taskText, classify, round }) {
    const runEngine = this.claude.engine || 'claude';
    const helper = helperEngineFor(runEngine);
    const input = {
      taskText, extras, fingerprint, models, requireModel, registry,
      engine: helper,
      domain: 'coding',
      humanInLoop: this.humanInLoop, feedback: [...this._auto.feedback], priorShape: this._auto.prior,
      givenPlan: !!this.pipeline?.planRef && this._auto.feedback.length === 0,
      model, ...(effort ? { effort } : {}), cwd: this.runCwd || this.pipeline.dir, repoLook: !!this.runCwd, mock: this.claude.mock,
      ...(helper === runEngine && this.claude.bin ? { bin: this.claude.bin } : {}),
      ...this._autoWorkspaceInput(),
      signal: AbortSignal.any([this.abort.signal, this.pauseAbort.signal]),
      envScrub: this.guardrails?.envScrub || undefined,
      envAllowlist: this.guardrails?.envScrub ? this.guardrails.envAllowlist : undefined,
      bridgeTag: `auto-classify:${this.pipeline?.id || 'run'}:${round}`,
    };
    const startedAt = new Date().toISOString();
    let classified = null;
    let assembled;
    try {
      classified = await classify(input);
      try {
        assembled = assembleShape(classified.shape, { registry, humanInLoop: this.humanInLoop });
      } catch (err) {
        if (!(err instanceof ShapeError) || classified.replayed) throw err;
        const note = `The previous shape could not be assembled: ${err.issues.map((i) => i.message).join('; ')}. Fix it and reply with the full shape.`;
        const again = await classify({ ...input, feedback: [...input.feedback, note], priorShape: classified.shape });
        again.costUsd = (Number(again.costUsd) || 0) + (Number(classified.costUsd) || 0);
        again.usage = sumUsage(classified.usage, again.usage);
        classified = again;
        assembled = assembleShape(classified.shape, { registry, humanInLoop: this.humanInLoop });
      }
    } catch (err) {
      const spent = (Number(classified?.costUsd) || 0) + (Number(err?.costUsd) || 0);
      if (spent > 0 || err?.usage) this._recordAutoCost(round, { costUsd: spent, usage: sumUsage(classified?.usage, err?.usage) }, startedAt, model,
        { checkCaps: false, status: err?.name === 'AbortError' || input.signal?.aborted ? 'stopped' : 'finished' });
      throw err;
    }
    this._auto.pending = { round, shape: jsonClone(assembled.shape), warnings: [...(classified.warnings || [])] };
    if (!classified.replayed) this._recordAutoCost(round, classified, startedAt, model);
    const match = findEquivalentWorkflow(assembled.template, await autoCandidates());
    let template = assembled.template;
    let tunables = assembled.tunables;
    let ignoredProjectOverrides = false;
    if (match) {
      tunables = remapTunables(tunables, match.nodeMap);
      template = match.candidate;
      const rc = await resolveRunConfig(this.projectDir, match.candidate.id);
      ignoredProjectOverrides = Object.keys(rc?.nodes || {}).length > 0 || Object.keys(rc?.wires || {}).length > 0;
      if (ignoredProjectOverrides) {
        this._log('orchestrator', 'warn', `auto: this project's saved per-node/wire settings for "${match.candidate.name}" (${match.candidate.id}) are not applied; Auto owns the tuning`);
      }
    }
    const proposal = buildProposal({
      round, shape: assembled.shape, template,
      match: match ? { id: match.candidate.id, name: match.candidate.name } : null,
      tunables, registry, models,
      warnings: [...(classified.warnings || []), ...assembled.warnings],
      costUsd: this._auto.costUsd, fingerprint, ignoredProjectOverrides,
      isWorkspace: this.isWorkspace, members: this.isWorkspace ? this.members.map((m) => m.projectName || m.projectKey) : [],
    });
    this._log('orchestrator', 'info',
      `auto: round ${round} proposed "${proposal.name}" (${Object.keys(proposal.nodes).length} agents); ${match ? `same shape as saved workflow "${match.candidate.name}" (${match.candidate.id})` : 'no saved workflow has this shape; Accept saves a new one'}`);
    return { proposal, template, match, tunables, shape: assembled.shape };
  }

  _autoWorkspaceInput() {
    if (!this.isWorkspace) return { workspace: null, addDirs: [] };
    const primaryKey = this.members[0].projectKey;
    const detached = this.runRootMode === 'detached';
    const workDirs = this.workDirs || new Map();
    const addDirs = [];
    const members = this.members.map((m) => {
      const dir = workDirs.get(m.projectKey) || null;
      let checkout = null;
      if (this.runCwd && dir) {
        if (detached) checkout = `./repos/${basename(dir)}`;
        else if (m.projectKey === primaryKey) checkout = '.';
        else { checkout = dir; addDirs.push(dir); }
      }
      return { projectKey: m.projectKey, projectName: m.projectName, checkout };
    });
    return { workspace: { name: this.workspace.name, members }, addDirs };
  }

  async _autoAsk(proposal, models, registry) {
    const validate = (raw) => sanitizeProposalAnswer(raw, { proposal, models, registry });
    const raw = await this._ask({ id: `auto-${proposal.round}`, kind: 'workflow', workflow: proposal, validate });
    return raw && raw.decision ? raw : validate(raw);
  }

  async _autoAdopt({ template, match, tunables, shape, answer, registry, round, fallback = null }) {
    const name = answer.name || shape.name;
    if (!match) {
      const late = findEquivalentWorkflow(template, await autoCandidates());
      if (late) {
        this._log('orchestrator', 'info', `auto: saved workflow "${late.candidate.name}" (${late.candidate.id}) appeared while the proposal was open; reusing it`);
        match = late;
        tunables = remapTunables(tunables, late.nodeMap);
        // Why: The twin has its own node ids: without this the person's model picks are silently lost.
        answer = { ...answer, nodes: remapTunables(answer.nodes || {}, late.nodeMap) };
        template = late.candidate;
      }
    }
    let workflowId;
    let via;
    if (match) {
      workflowId = match.candidate.id;
      via = 'reused';
    } else {
      workflowId = await mintAutoWorkflowId(name, async (id) => !!(await readWorkflow(id, { includeArchived: true })));
      await writeGraphWorkflow({ ...template, id: workflowId, name, domain: 'coding', origin: 'auto' });
      via = 'created';
    }
    const overlayNodes = {};
    for (const [nodeId, sel] of Object.entries(tunables || {})) overlayNodes[nodeId] = { ...sel };
    for (const [nodeId, sel] of Object.entries(answer.nodes || {})) overlayNodes[nodeId] = { ...(overlayNodes[nodeId] || {}), ...sel };
    // Why: Another version can come into use meanwhile; the chosen settings would then name the wrong nodes.
    const use = match && Number.isInteger(match.candidate.versionNo) ? match.candidate.versionNo : 'live';
    const resolved = await resolveGraph(this.projectDir, workflowId, registry, this.agentsDir, {
      use, engine: this.claude.engine || 'claude', runModel: this.claude.model || null, isWorkspace: this.isWorkspace, overlay: { nodes: overlayNodes }, ignoreProjectOverrides: true, scripts: this.scriptRegistry,
      claudeAuth: this._autoAuthState && this._resolveClaudeAuth() ? async () => ({ state: this._autoAuthState }) : this._resolveClaudeAuth(),
    });
    if (!this.humanInLoop) {
      for (const nc of Object.values(resolved.nodes)) if (nc.kind === 'agent') nc.askQuestions = false;
    }
    this.workflowId = workflowId;
    this._adoptResolvedGraph(resolved);
    this._noteAutoPins(resolved.nodes);
    await this._noteFactoryFallbacks(resolved.factoryNotes);
    const manifest = buildGraphManifest(this.resolved.template, this.resolved.agentsByKey, {
      overlays: { nodes: this.resolved.nodeCtx, wires: this.resolved.wires }, scripts: this.resolved.scriptsByKey,
      engine: this.claude.engine || 'claude',
    });
    manifest.auto = fallback
      ? { status: 'decided', via: 'fallback', saved: via, reason: fallback, rounds: round, humanInLoop: this.humanInLoop, workflowId }
      : { status: 'decided', via, rounds: round, humanInLoop: this.humanInLoop, workflowId };
    if (Number.isInteger(resolved.versionNo)) manifest.workflowVersion = { no: resolved.versionNo };
    this._preflightAgentKeys(this.resolved.agentKeys);
    this._preflightScriptKeys(this.resolved.scriptKeys);
    await this._preflightScriptRuntimes();
    await this._preflightMediaTools();
    this.state.stepper = manifest;
    // Why: Cleared only here: when a save above fails, the resume must still offer the accepted proposal.
    this._auto.pending = null;
    this.state.resumePoint = null;
    this._emit('state', this.getState());
    await this._persist();
    if (fallback) {
      await appendAudit(this.pipeline.dir, `Auto workflow: the classifier was unreachable (${fallback}); running the default workflow **${name}** (${via === 'reused' ? `saved workflow ${workflowId}` : `saved as ${workflowId}`}).`);
    } else {
      this._log('orchestrator', 'info', `auto: accepted → "${name}" (${workflowId}, ${via})`);
      await appendAudit(this.pipeline.dir, `Auto workflow: **${name}**; ${via === 'reused' ? `reusing saved workflow ${workflowId}` : `saved as ${workflowId}`}.`);
    }
    return { manifest, agentKeys: new Set(this.resolved.agentKeys), workflow: { id: workflowId, name: this.resolved.template.name || name } };
  }

  async _classifyWithRetry(classify, input) {
    let spent = 0;
    try {
      const res = await withRecoveryRetry(() => classify(input), {
        signal: input.signal,
        onRetry: ({ attempt, cls, delayMs, err }) => {
          spent += Number(err?.costUsd) || 0;
          this._log('orchestrator', 'warn',
            `auto: classifier ${cls}; retrying in ${Math.round(delayMs / 100) / 10}s (retry ${attempt}/${HELPER_RETRY_ATTEMPTS}): ${firstLine(err?.detail || err?.message)}`);
        },
      });
      if (spent) res.costUsd = (Number(res.costUsd) || 0) + spent;
      return res;
    } catch (err) {
      if (spent && err && typeof err === 'object') err.costUsd = (Number(err.costUsd) || 0) + spent;
      throw err;
    }
  }

  async _autoFallbackDefault({ err, registry, round, nodeModel = null }) {
    const cause = firstLine(err?.detail || err?.message);
    const cls = classifyError(err);
    const recipe = RECIPE_SHAPES.find((r) => r.id === (this.humanInLoop ? 'prompt' : 'plan-partial'));
    const assembled = assembleShape(normalizeShape(jsonClone(recipe.shape)), { registry, humanInLoop: this.humanInLoop });
    if (nodeModel) {
      for (const n of assembled.template.nodes || []) {
        if (n.kind === 'agent') assembled.tunables[n.id] = { ...(assembled.tunables[n.id] || {}), model: nodeModel, effort: '' };
      }
    }
    const match = findEquivalentWorkflow(assembled.template, await autoCandidates());
    this._log('orchestrator', 'warn',
      `auto: the workflow classifier failed (${cls}) after ${HELPER_RETRY_ATTEMPTS} retries; running the default workflow "${match ? match.candidate.name : assembled.shape.name}" instead: ${cause}`);
    return this._autoAdopt({
      template: match ? match.candidate : assembled.template, match,
      tunables: match ? remapTunables(assembled.tunables, match.nodeMap) : assembled.tunables,
      shape: assembled.shape, answer: { decision: 'accept', name: assembled.shape.name, nodes: {} },
      registry, round, fallback: `${cls}: ${cause}`,
    });
  }

  async _autoExtras() {
    const out = [];
    const planCopy = this.pipeline?.planRef ? planCopyName(this.pipeline.planRef.sha256) : null;
    for (const f of await this._collectExtras()) {
      if (f.name === planCopy) continue;
      const ext = extname(f.name).toLowerCase();
      let text;
      if (['.md', '.txt', '.json', '.yaml', '.yml', '.csv', '.toml'].includes(ext)) {
        text = await readRegularText(f.path).then((t) => t.slice(0, 2048)).catch(() => undefined);
      }
      out.push(text !== undefined ? { name: f.name, text } : { name: f.name });
    }
    return out;
  }

  _recordAutoCost(round, classified, startedAt, model, { checkCaps = true, status = 'finished' } = {}) {
    const costUsd = Number.isFinite(Number(classified?.costUsd)) ? Number(classified.costUsd) : 0;
    const usage = classified?.usage || {};
    this._auto.costUsd = Math.round((this._auto.costUsd + costUsd) * 1e6) / 1e6;
    const rec = {
      id: `auto-classify-${round}`, label: `Auto workflow (round ${round})`, status,
      startedAt, finishedAt: new Date().toISOString(), costUsd,
      tokens: (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0),
      subagentType: 'auto-classify', uiPhase: 'preflight', nodeId: 'preflight', stepKey: 'x:preflight:1',
      runModel: model || null,
    };
    if (!this.state.subAgents.some((s) => s.id === rec.id)) this.state.subAgents.push(rec);
    this._upsertSubAgent(rec);
    this._subAgentTransition('spawn', rec);
    this._subAgentTransition('finish', rec);
    this._recordCost(costUsd, 'x:preflight:1', { aux: 'auto' });
    if (checkCaps) this._checkCostLimits();
  }

  _adoptResolvedGraph(resolved) {
    this.resolved = { ...resolved, nodeCtx: resolved.nodes };
    this._gateNodes = null;
  }

  _resolveClaudeAuth() {
    return this._claudeAuthInjected || !this.claude.mock ? this._claudeAuth : undefined;
  }

  async _modelLabels() {
    return Object.fromEntries((await listModels(this.projectDir)).map((m) => [m.id, m.label || m.id]));
  }

  async _noteFactoryFallbacks(notes) {
    if (!notes?.length) return;
    const lines = factoryFallbackLines(notes, await this._modelLabels(), { effort: false });
    this._pickWarnings = [...(this._pickWarnings || []), ...lines];
    this.state.warnings = [...new Set([...lines, ...(this.state.warnings || [])])];
    for (const line of lines) {
      this._log('orchestrator', 'warn', line);
      this._pendingAudits.push(`${line}.`);
    }
  }

  _noteAutoPins(nodeCtx) {
    const lines = autoPinWarnings(nodeCtx, { engine: this.claude.engine || 'claude', roleLabel: declaredRoleLabel });
    if (!lines.length) return lines;
    this._pickWarnings = [...(this._pickWarnings || []), ...lines];
    this.state.warnings = [...new Set([...lines, ...(this.state.warnings || [])])];
    for (const line of lines) {
      this._log('orchestrator', 'warn', line);
      this._pendingAudits.push(`${line}.`);
    }
    return lines;
  }

  _notePickDrops(saved) {
    this._pickWarnings = saved ?? pickDropWarnings(this.resolved.nodeCtx, {
      engine: this.claude.engine || 'claude', quietTemplate: isReservedWorkflowId(this.workflowId), roleLabel: declaredRoleLabel,
    });
    this.state.warnings = [...new Set([...this._pickWarnings, ...(this.state.warnings || [])])];
    return this._pickWarnings;
  }

  // Why: The scheduler reads loop limits only off the wires; a limit set for this run would be ignored.
  _schedulerTemplate() {
    const tpl = this.resolved.template;
    const budgets = this.resolved.wires || {};
    return {
      ...tpl,
      wires: (tpl.wires || []).map((w) => (budgets[w.id]
        ? { ...w, config: { ...(w.config || {}), maxCycles: budgets[w.id].maxCycles } }
        : w)),
    };
  }

  _enginePrePausePoint() {
    return this._buildResumePoint(null);
  }

  _engineLastPoint() {
    return this._graphSnapshot ? this._buildResumePoint(this._graphSnapshot) : null;
  }

  _engineAgentKeys() {
    if (this.resolved?.agentKeys) return new Set(this.resolved.agentKeys);
    const manifest = this.state.stepper;
    return manifest ? new Set(resolvedFromManifest(manifest, this.registry).agentKeys) : new Set();
  }

  _preflightScriptKeys(scriptKeys) {
    const reg = this.scriptRegistry || {};
    const missing = [];
    for (const key of new Set(scriptKeys || [])) {
      if (!key || Object.hasOwn(reg, key)) continue;
      const plugin = findDisabledPluginFor(key, 'scripts');
      missing.push(plugin
        ? `script "${key}" comes from disabled plugin "${plugin}"; enable it`
        : `script "${key}" is not installed (removed plugin?)`);
    }
    if (missing.length) {
      throw new Error(`Preflight failed: ${missing.length} workflow script key(s) do not resolve:\n` + missing.map((m) => `  - ${m}`).join('\n'));
    }
  }

  async _preflightScriptRuntimes() {
    const mocked = mockEnabled({ mock: this.claude?.mock });
    const keys = [];
    for (const nc of Object.values(this.resolved?.nodeCtx || {})) {
      if (nc?.kind !== 'script' || nc.runtime !== 'python' || !nc.key || keys.includes(nc.key)) continue;
      if (mocked && nc.mock && typeof nc.mock === 'object') continue;
      keys.push(nc.key);
    }
    if (!keys.length) return;
    const probe = await probePython();
    if (probe.ok) return;
    throw new Error(keys.map((key) => pythonMissingSentence(key)).join('\n'));
  }

  async _preflightMediaTools() {
    const lines = await mediaToolProblems(this.resolved?.nodeCtx, {
      mocked: mockEnabled({ mock: this.claude?.mock }),
      tools: this.opts?.mediaTools || null,
    });
    if (lines.length) throw new Error(lines.join('\n'));
  }

  async _engineRun({ resume = null } = {}) {
    const resuming = resume != null;
    if (resume?.manifest?.auto?.status === 'deciding') resume = null;
    if (resume) await this._restoreFromResumePoint(resume);
    // Why: `resume` is null here for an Auto run decided on this resume: its sessions would be skipped.
    if (resuming) for (const line of await this._sessionGate()) await appendAudit(this.pipeline.dir, line);
    const { ports, loops } = this.resolved;
    const allExtras = await this._collectExtras();
    const plan = await readPlanCopy(this.pipeline, allExtras);
    this.extrasFiles = plan ? allExtras.filter((e) => e.path !== plan.path) : allExtras;
    this._taskArtifact = { text: renderPromptArtifact(this.pipeline.promptText, this.extrasFiles, plan) + await this._defragBrief() };
    await this._attachedAgreementGate();
    this._sessions = !this._sessionsDisabled && this._sessionSpecs?.length
      ? createSessionHosts({ specs: this._sessionSpecs, decisions: this._sessionDecisions, port: this._sessionPort(),
        plainRun: (o) => (executorTesting.runClaude || runClaude)(o), restore: this._sessionRestore ?? null })
      : null;

    const sched = createScheduler({
      template: this._schedulerTemplate(),
      portsFn: ports,
      loops,
      execute: this._execute.bind(this),
      onEvent: (name, payload) => this._onSchedulerEvent(name, payload),
      onSnapshot: (snap) => {
        if (this.pauseRequested) {
          const merged = withFinishedSlices(this._graphSnapshot, snap);
          if (merged === this._graphSnapshot) return;
          this._graphSnapshot = merged;
          this.state.resumePoint = this._buildResumePoint(merged);
          void this._persist();
          return;
        }
        this._graphSnapshot = snap;
        // Why: Saved at once: a crash before the next step starts would otherwise run a finished step again.
        this.state.resumePoint = this._buildResumePoint(snap);
        void this._persist();
      },
      onGate: (g) => { this.state.gate = g ? { ...g } : null; this._emit('state', this.getState()); },
      onAsk: (q) => this._schedulerAsk(q),
      log: (line, attrs = null) => this._log('orchestrator', 'warn', String(line), attrs),
      onSliceSkip: ({ nodeId, taskId, title, executionId }) => {
        const line = `${nodeId}: task "${title || taskId}" already finished in the earlier attempt; not run again.`;
        this._log('orchestrator', 'info', line, { nodeId, executionId });
        void appendAudit(this.pipeline.dir, line);
      },
      sliceWorkKept: (row) => this._sliceWorkKept(row),
      // Why: If this is shorter than the SIGKILL grace, a step still writes while its worktree is removed.
      settleGraceMs: sigkillGraceMs() + 2000,
    });
    this._scheduler = sched;
    if (resume && this._resumeSnapshot) {
      this._graphSnapshot = this._resumeSnapshot;
      sched.reattach(this._resumeSnapshot);
    }

    let outcome;
    let runErr = null;
    try {
      outcome = await sched.run();
    } catch (err) {
      runErr = err;
      throw err;
    } finally {
      this._scheduler = null;
      this.state.active = [];
      this._syncSchedulerState(sched);
      // Why: Built before the sessions have closed, the resume point would miss the cost of a turn cut short.
      if (this._sessions) await this._closeSessions(outcome, runErr);
      else if (this._sessionsDisabled && this._sessionRestore && this._sessionOutcome(outcome, runErr) !== 'paused') this._bookHeldCuts();
    }

    if (outcome === 'error') {
      throw this._graphError || (this.abort.signal.aborted ? abortError('stopped') : new Error('a graph execution failed'));
    }
    if (outcome === 'stopped') {
      this._dismissPendingAsk();
      this.state.resumePoint = null;
      return 'stopped';
    }
    if (outcome === 'done' && this.pauseRequested) {
      this.state.resumePoint = this._buildResumePoint(this._graphSnapshot);
      return 'paused';
    }
    if (outcome === 'paused') {
      this.state.resumePoint = this._buildResumePoint(this._graphSnapshot);
      return 'paused';
    }
    if (!this.state.endReached && this.pipeline) {
      await appendAudit(this.pipeline.dir, `Run **${QUIESCENCE_WARNING}**.`);
    }
    return 'done';
  }

  _bookHeldCuts() {
    const held = [];
    const out = {};
    for (const [sid, S] of Object.entries(this._sessionRestore)) {
      const c = S && typeof S === 'object' && S.openCut && typeof S.openCut === 'object' ? S.openCut : null;
      for (const p of c ? (Array.isArray(c.parts) ? c.parts : [c]) : []) {
        if (!p || typeof p !== 'object' || !Number.isFinite(p.cutUsd)) continue;
        held.push({ sid, hostEpoch: S.hostEpoch ?? null, hostSessionId: S.hostSessionId ?? null, turnId: p.turnId ?? null,
          dispatchId: p.dispatchId ?? null, stepKey: p.executionId, nodeId: p.nodeId ?? null, cutEstimateUsd: p.cutUsd, cutEngine: S.engine ?? null });
      }
      out[sid] = c ? { ...S, openCut: null } : S;
    }
    // Why: The point drops the cuts first: a crash after a booking would otherwise book them again on the resume.
    this._sessionRestore = out;
    if (this.state.resumePoint) this.state.resumePoint = { ...this.state.resumePoint, sessionHosts: out };
    for (const b of held) {
      try { this._bookSessionTurn(b); } catch (err) {
        this._log('orchestrator', 'warn', `session ${b.sid}: booking ${b.turnId} failed: ${err?.message || err}`, { session: b.sid });
      }
    }
  }

  async _closeSessions(outcome, err = null) {
    await this._sessions.close(this._sessionOutcome(outcome, err));
    if (this.state.resumePoint) this.state.resumePoint = { ...this.state.resumePoint, sessionHosts: this._sessions.snapshot() };
  }

  _sessionOutcome(outcome, err = null) {
    if (this.abort.signal.aborted) return 'stopped';
    if (outcome === 'stopped') return 'stopped';
    if (outcome === 'paused' || this.pauseRequested) return 'paused';
    if (outcome === 'done') return 'done';
    return isTerminal(err || this._graphError) ? 'error' : 'paused';
  }

  async _stampDecisionPoint() {
    const rp = this._buildResumePoint(null);
    rp.setupIncomplete = true;
    rp.titleProvisional = this.state.titleProvisional === true;
    this.state.resumePoint = rp;
    await this._persist();
  }

  async _attachedAgreementGate() {
    if (!pendingAgreement(this.attachedRequirements).length) return;
    const stamp = async () => {
      this.state.resumePoint = this._buildResumePoint(this._graphSnapshot ?? null);
      await this._persist();
    };
    await stamp();
    const id = 'plan-attached-agreement';
    const features = this.attachedRequirements.map((f) => ({
      seq: f.seq, id: f.id, title: f.title, criteriaCount: f.criteriaCount ?? null,
      markdown: typeof f.markdown === 'string' ? f.markdown : '', agreed: f.ready === true || f.agreed === true,
    }));
    const payload = await this._enqueueAsk(() => this._ask({
      id, kind: PLAN_ASK_KIND,
      plan: { attached: { features }, revisable: false },
      validate: (raw) => {
        const out = validateAgreement(this.attachedRequirements, raw);
        if (!out.ok) return out;
        return { ok: true, payload: raw.decision === 'stop' ? { decision: 'stop' } : { decision: 'approve', agreedSeqs: [...raw.agreedSeqs] } };
      },
    }));
    this._checkAbort();
    const d = payload?.decision;
    if (d === 'stop') { this.stop(this.answeredBy(id)); this._checkAbort(); return; }
    if (d === 'approve') this.attachedRequirements = applyAgreement(this.attachedRequirements, payload.agreedSeqs);
    // Why: Without this, any other answer to the ask starts the run on requirements that nobody agreed to.
    if (pendingAgreement(this.attachedRequirements).length) throw new Error('attached requirements were not agreed');
    await stamp();
  }

  _buildResumePoint(snapshot) {
    return {
      version: 2,
      snapshot: snapshot ? jsonClone(snapshot) : null,
      manifest: this.state.stepper ? jsonClone(this.state.stepper) : null,
      nodes: this.state.steps.filter((s) => s.executionId).map((s) => ({
        nodeId: s.nodeId,
        executionId: s.executionId,
        sessionId: s.sessionId ?? null,
        completed: s.status === 'done',
      })),
      planVersion: this._planVersion,
      ...(this.state.roleReviews ? { roleReviews: jsonClone(this.state.roleReviews) } : {}),
      ...(this._pickWarnings?.length ? { pickWarnings: [...this._pickWarnings] } : {}),
      humanCursor: this._humanCursorReady ? (this._humanCursor ?? { files: 0, insertions: 0, deletions: 0 }) : null,
      stepModels: this.stepModels,
      ...this._resumePointClaude(),
      ...(this.claude.mock ? { mock: true } : {}),
      ...(this.execEnv ? { execEnv: this.execEnv.resumeRecord() }
        // Why: Without the saved record, a run that pauses before it reconnects
        // loses its parked sandbox and any work only there.
        : this._savedExecEnv ? { execEnv: this._savedExecEnv }
        : this.execEnvKind && this.execEnvKind !== 'local' ? { execEnv: { kind: this.execEnvKind } } : {}),
      workflowId: this.workflowId,
      auto: capabilitiesOf(this.workflowId).decidesTopology
        ? {
          humanInLoop: this.humanInLoop, feedback: [...this._auto.feedback], round: this._auto.round,
          prior: this._auto.prior ? jsonClone(this._auto.prior) : null,
          costUsd: this._auto.costUsd,
          pending: this._auto.pending ? jsonClone(this._auto.pending) : null,
        }
        : null,
      night: { optIn: this._night.optIn, override: this._night.override, ...(this._night.since != null ? { since: this._night.since } : {}), ...(this._night.owner ? { owner: this._night.owner } : {}) },
      guardrailsId: this.guardrailsId,
      ...(this.mcpOptOut?.length ? { mcpOptOut: [...this.mcpOptOut] } : {}),
      memoryScope: this.memoryScope || null,
      ...(this.memoryOff ? { noMemory: true } : {}),
      ...(this.attachedRequirements.length ? { attachedRequirements: this.attachedRequirements.map((f) => ({ ...f })) } : {}),
      checkpointRef: this.checkpointRef || null,
      checkpointRefs: { ...this.checkpointRefs },
      workspace: this.isWorkspace ? { projects: this._workspaceProjects() } : null,
      pauseReason: this.pauseReason || null,
      pauseDetail: this.pauseDetail || null,
      ...(this.pauseClass ? { pauseClass: this.pauseClass } : {}),
      ...(this._net ? { network: { ...this._net } } : {}),
      ...(this.auto ? { runAuto: true } : {}),
      ...(this.limitEngine ? { limitEngine: this.limitEngine } : {}),
      ...(this.modelConfirm ? { modelConfirm: { ...this.modelConfirm } } : {}),
      ...(this.limitModel ? { limitModel: this.limitModel } : {}),
      ...(this.limitScope ? { limitScope: this.limitScope } : {}),
      ...(this._confirmedModels?.length ? { confirmedModels: [...this._confirmedModels] } : {}),
      toolInstruction: this.toolInstruction ?? '',
      pipelineDir: this.pipeline.dir,
      pausedAt: new Date().toISOString(),
      ...(this._sessions ? { sessionHosts: this._sessions.snapshot() } : this._sessionRestore ? { sessionHosts: this._sessionRestore } : {}),
    };
  }

  _resumePointClaude() {
    const engine = this.claude.engine && this.claude.engine !== 'claude' ? this.claude.engine : null;
    const c = {
      ...(this.claude.model ? { model: this.claude.model } : {}),
      ...(this.claude.effort ? { effort: this.claude.effort } : {}),
      ...(engine ? { engine } : {}),
      ...((engine || this._harnessPlan().engines.some((e) => e !== 'claude')) && this._allowUnguardedEngine ? { allowUnguardedEngine: true } : {}),
      ...(this._modelForAll && this.claude.model ? { modelForAll: true } : {}),
    };
    return Object.keys(c).length ? { claude: c } : {};
  }

  _workspaceProjects() {
    return this.members.map((m) => ({
      projectKey: m.projectKey,
      projectDir: m.projectDir,
      projectName: m.projectName,
      ...(this._memberWorkMode(m.projectKey) === 'folder'
        ? { copyDir: this.workDirs.get(m.projectKey) || null }
        : { worktreeDir: this.workDirs.get(m.projectKey) || null }),
      graphInstruction: this.toolInstructions.get(m.projectKey) || '',
    }));
  }

  _gateChooser(askId) {
    const by = askId ? this.answeredBy(askId) : null;
    if (by === NIGHT_ACTOR) return 'Away mode';
    if (by) return actorLabel(by) || 'the user';
    return this.auto ? 'the unattended run (--yes)' : 'the user';
  }

  _syncSchedulerState(sched = this._scheduler) {
    const s = sched ? sched.getState() : null;
    if (!s) return;
    if (Array.isArray(s.active)) this.state.active = s.active.map((a) => ({ nodeId: a.nodeId, executionId: a.executionId }));
    if (s.wireDeliveries && typeof s.wireDeliveries === 'object') this.state.wireDeliveries = { ...s.wireDeliveries };
    if (Array.isArray(s.warnings)) this.state.warnings = [...new Set([...(this._pickWarnings || []), ...s.warnings])];
    if (Array.isArray(s.openIssues)) this.state.openIssues = s.openIssues.map((o) => ({ ...o }));
    if (Array.isArray(s.scopeNotices)) this.state.scopeNotices = s.scopeNotices.map((n) => ({ ...n, notable: Array.isArray(n.notable) ? n.notable.map((p) => ({ ...p })) : [] }));
    if (s.stopped && !this.abort.signal.aborted) this.state.reviewStop = { reason: s.stopped.reason, nodeId: s.stopped.nodeId };
    if (s.endReached === true) { this.state.endReached = true; if (s.result) this.state.result = { ...s.result }; }
    if (s.tokens) {
      const t = {};
      for (const [slot, tok] of Object.entries(s.tokens)) {
        if (!tok) continue;
        t[slot] = { seq: tok.seq, type: tok.type, path: tok.path ?? null, firedAt: tok.firedAt ?? null };
      }
      this.state.tokens = t;
    }
    this.state.gate = s.gate ? { ...s.gate } : null;
  }

  _onSchedulerEvent(name, payload) {
    if (name === 'token') {
      this._syncSchedulerState();
      this._emit('token', payload);
      return;
    }
    if (name === 'gate') {
      this._syncSchedulerState();
      if (payload.status === 'exhausted' && this.pipeline) {
        const n = (payload.issues || []).length;
        appendAudit(
          this.pipeline.dir,
          `Loop on wire ${payload.wireId} (${payload.nodeId}) spent after its last round: passed on with ${n} open issue(s).`,
        );
      } else if (payload.status !== 'held' && this.pipeline) {
        appendAudit(
          this.pipeline.dir,
          `Loop gate on wire ${payload.wireId} (${payload.nodeId}): ${this._gateChooser(payload.askId)} chose **${payload.status}**.`,
        );
      }
      return;
    }
    if (name !== 'exec') return;
    const step = this.state.steps.find((s) => s.key === payload.executionId);
    this._syncSchedulerState();
    if (step && payload.result !== undefined) step.result = payload.result;
    if (payload.status === 'done' && payload.result !== undefined) {
      this.state.result = payload.result;
      this.state.endReached = true;
      // Why: The end drops every gate; a question left open here would block the run and all later questions.
      this._dismissPendingAsk();
      if (payload.result?.path) {
        this._artifact('result', payload.result.path, {
          nodeId: payload.nodeId, executionId: payload.executionId, port: null, cycle: null,
        });
      }
    }
    const sid = this._sessions && payload.kind !== 'task' ? this._sessions.sidOf(payload.nodeId) : null;
    this._emit('exec', {
      ...payload, costUsd: step ? (step.costUsd || 0) : 0,
      ...(step && step.runtime != null ? { runtime: step.runtime } : {}),
      ...(step && step.exitCode != null ? { exitCode: step.exitCode } : {}),
      ...(sid ? { sid, sessionMode: this._sessions.modeOf(payload.nodeId) } : {}),
    });
  }

  _schedulerAsk(q) {
    // Why: Without `validate`, a mistyped answer closes the question and fails the run.
    const ask = q.kind === 'gate' ? { ...q, validate: gateAnswer } : q;
    return this._enqueueAsk(() => this._ask(ask)).then(
      (payload) => {
        if (q.kind === 'gate') return gateAnswer(payload)?.decision ?? null;
        return payload;
      },
      (err) => {
        // Why: Nothing else tells the scheduler of a pause while a gate is open: without this the run hangs.
        if (isPause(err) || this.pauseRequested) this._scheduler?.pause();
        else {
          if (!isAbort(err)) this._graphError ||= markTerminal(err);
          this._scheduler?.abort();
        }
        return new Promise(() => {});
      },
    );
  }

  // Why: The brief is optional: a source that cannot be read would otherwise pause every review run.
  async _fitHouseBrief() {
    const m = this.members?.[0];
    if (!m?.projectKey || !m.projectDir) return '';
    try { return (await ensureHouseBrief({ projectKey: m.projectKey, projectDir: m.projectDir })).brief || ''; } catch { return ''; }
  }

  _applyReviewChecklist(result) {
    const v = result?.verdict;
    if (!v || !Object.hasOwn(v, 'checklist')) return result;
    const { checklist, ...rest } = v;
    return { ...result, verdict: rest };
  }

  _dismissPendingAsk() {
    const pq = this.pendingQuestion;
    if (!pq) return false;
    this.pendingQuestion = null;
    this._log('orchestrator', 'info', `End reached; withdrawing pending ${pq.kind} "${pq.id}"`);
    pq.resolve(pq.kind === 'gate' ? { decision: 'continue' } : pq.kind === PLAN_ASK_KIND ? { decision: 'withdrawn' } : { answers: [] });
    return true;
  }

  async _execute(args) {
    const node = args.node;
    const nc = (this.resolved.nodeCtx || {})[node.id] || { nodeId: node.id, kind: node.kind, key: null };
    if (args.composite) {
      try {
        const role = roleReviewOf(node.config) !== null;
        if (args.composite === 'expand') return await (role ? this._expandRoleReview(node, args) : this._expandDecomposition(node, args));
        if (args.composite === 'phase') return role ? {} : this._compositePhase(args);
        return await (role ? this._finishRoleReview(nc, node, args) : this._finishComposite(nc, args));
      } catch (err) {
        return this._settleUnstarted(nc, node, args, err);
      }
    }

    let ctx;
    try {
      ctx = this._execCtx(node, nc, args);
    } catch (err) {
      return this._settleUnstarted(nc, node, args, err);
    }
    if (nc.kind === 'agent' && this._capsProbe) ctx.cliVersion = (await Promise.resolve(this._capsProbe).catch(() => null))?.version ?? null;
    if (ctx.role) {
      ctx.roleSpec = roleReviewOf(node.config);
      const plan = this._rolePlanBinding(args, ctx.roleSpec);
      ctx.rolePlanText = plan?.path ? await readRegularText(plan.path).catch(() => '') : '';
      const req = args.bindings?.requirements;
      ctx.roleRequirementsText = req?.path ? await readRegularText(req.path).catch(() => '') : '';
      if (roleChecklistOf(ctx.roleSpec)?.wantsHouseBrief(ctx.role)) ctx.houseBrief = await this._fitHouseBrief();
    }
    await this._humanCursorInit(ctx);
    this._execStep(ctx, 'start');
    let endMark = 'done';
    try {
      if (ctx.slice && !ctx.role) updateTaskStatus(this.pipeline.id, ctx.slice.id, 'running', new Date().toISOString());
      this._checkAbort();
      this._checkPause();
      if (!KEYED_KINDS.includes(node.kind)) return await this._runFlow(ctx);
      const sliceBefore = ctx.slice && !ctx.role ? await this._sliceTrees() : null;
      if ((this.workMode === 'folder' || this.isWorkspace) && !(await this._folderCopyIntact())) throw new Error(`the run's copy is not the run's own folder: ${(this.isWorkspace && this._badFolderCopy) || this.runCwd}`);
      this._checkCostLimits();
      this._premiumGate(nc, ctx);
      if (node.kind === 'script') {
        let result = await this._runNodeAttempts(nc, ctx);
        result = this._applyReviewChecklist(result);
        await this._afterExecution(nc, ctx, result);
        return result;
      }
      this._primeQuestions(nc, ctx);
      await this._primeDirections(ctx);
      let result = await this._runNodeAttempts(nc, ctx);
      result = await this._questionsLoop(nc, ctx, result);
      if (!ctx.role) result = this._applyReviewChecklist(result);
      result = await this._applyRoleReviewVerdict(ctx, result);
      this._sessions?.noteVerdict(ctx.executionId, verdictSummary(result?.verdict));
      await this._afterExecution(nc, ctx, result);
      await this._reconcileDirections(ctx);
      if (sliceBefore) result = { ...result, worktree: await this._sliceWorktree(sliceBefore) };
      return result;
    } catch (err) {
      if (isPause(err) || (this.pauseRequested && (isAbort(err) || this.pauseAbort.signal.aborted))) {
        endMark = 'paused';
        return { paused: true };
      }
      if (this.abort.signal.aborted || this.state.status === 'stopped') {
        endMark = 'stopped';
        this._graphError ||= err;
        this._logStepFailure(nc, ctx, err);
        throw err;
      }
      const verdict = isTerminal(err) ? { outcome: 'error' }
        : resolveFailure({ site: 'flow', cls: classifyError(err), auto: this.auto });
      if (verdict.outcome === 'pause') {
        this._pauseFor(verdict.reason, err, { nc, ctx });
        endMark = 'paused';
        return { paused: true };
      }
      endMark = 'error';
      this._graphError ||= markTerminal(err);
      this._logStepFailure(nc, ctx, err);
      // Why: Nothing else closes the open prompt of a sibling task: the failing phase would wait for it for ever.
      if (ctx.slice && this.pendingQuestion?.kind === 'recovery') {
        const pq = this.pendingQuestion;
        this.pendingQuestion = null;
        // Why: Not marked terminal, the released task would pause a run that is ending with an error.
        pq.reject(markTerminal(abortError()));
      }
      throw err;
    } finally {
      if (endMark !== 'paused') await this._humanEstimate(ctx);
      this._execStep(ctx, endMark);
      if (ctx.slice && !ctx.role && endMark !== 'paused') {
        updateTaskStatus(this.pipeline.id, ctx.slice.id, endMark === 'stopped' ? 'error' : endMark, new Date().toISOString());
      }
    }
  }

  _settleUnstarted(nc, node, args, err) {
    if (isPause(err) || (this.pauseRequested && (isAbort(err) || this.pauseAbort.signal.aborted))) return { paused: true };
    const ctx = { nodeId: node.id, executionId: args.executionId, ordinal: args.ordinal || 1 };
    if (this.abort.signal.aborted || this.state.status === 'stopped') {
      this._graphError ||= err;
      this._logStepFailure(nc, ctx, err);
      throw err;
    }
    const verdict = isTerminal(err) ? { outcome: 'error' }
      : resolveFailure({ site: 'flow', cls: classifyError(err), auto: this.auto });
    if (verdict.outcome === 'pause') {
      this._pauseFor(verdict.reason, err, { nc, ctx });
      return { paused: true };
    }
    this._graphError ||= markTerminal(err);
    this._logStepFailure(nc, ctx, err);
    throw err;
  }

  async _runFlow(ctx) {
    return await runExecution({
      ...ctx,
      taskArtifact: this._taskArtifact,
      allocatedPath: ctx.outputs?.out?.path,
    });
  }

  _execCtx(node, nc, args) {
    const executionId = args.executionId;
    const ordinal = args.ordinal || 1;
    const slice = args.slice || null;
    const ports = this.resolved.ports(node) || {};
    const runCtx = this._runCtx(nc, slice?.id);
    const modelPair = slice?.role ? this._rolePair(nc, slice.role) : null;
    const outputs = allocateOutputs({ node, ports, executionId, ordinal, runCtx });
    const verdict = allocateVerdict({ node, ports, ordinal, runCtx });
    const stepEngine = this._stepEngine(nc, slice?.role ?? null);
    const attr = {
      nodeId: node.id,
      executionId,
      stepKey: executionId,
      stepIndex: null,
      cycle: ordinal,
      uiPhase: this._uiPhaseOf(node.id),
      model: nc.kind === 'script' ? null : (modelPair || this._nodeModelPair(nc)).model,
      engine: stepEngine,
    };
    const engineOpts = this._engineNodeOpts(nc, slice?.role ?? null);
    // Why: When the path of the copy is lost, the fallback below is the person's real folder: agents would edit it.
    if (this.workMode === 'folder' && !this.runCwd) throw new Error('a Folder run has no copy to work on');
    const { resumeSessionId, coldRedispatch } = this._reattachFor(executionId, node.id);
    // Why: The agent gets this folder as TMPDIR; when it is missing, every tool that needs temp files fails.
    const scratch = runScratchDir(this.runRoot);
    if (scratch) mkdirSync(scratch, { recursive: true });
    return {
      startedMs: Date.now(),
      projectDir: this.runCwd || this.workDir,
      // Why: Not the checkout: an agent could write a settings.local.json there that approves its own MCP servers.
      mcpjsonProjectDir: this.isWorkspace ? undefined : this.projectDir,
      runRoot: this.runRoot,
      mcpConfigPath: this.mcpConfigPath,
      execEnv: this.execEnv || undefined,
      mcpServerGrants: this.mcpServerGrants,
      mcpConfigServers: this.mcpConfigServers,
      mcpEnv: this.mcpLayer?.env,
      mcpRedact: this.mcpLayer?.redact,
      mcpDisallowed: this.mcpLayer?.disallowed,
      ...(this._testConnectors() ? { testConnectors: this._testConnectors(), mcpStrict: this._testConnectors() === 'pretend',
        ...(this._testConnectors() === 'pretend' ? { pluginsOff: true } : {}) } : {}),
      // Why: Without this, the steps of a workflow test run unguarded: they could push, or write outside the copy.
      ...(this._tryGuard() ? { tryGuard: this._tryGuard() } : {}),
      ...(this._thinkingDisplay ? { thinkingDisplay: this._thinkingDisplay } : {}),
      ...(this._subagentPromptFile ? { subagentPromptFile: true } : {}),
      skillPluginDirs: this.skillLayer?.pluginDirs,
      onSkillSideloadRefused: () => this.onSkillSideloadRefused(),
      repos: this._reposCtx(),
      pipelineDir: this.pipeline.dir,
      pipelineId: this.pipeline.id,
      taskPrompt: this.pipeline.promptText || (this.pipeline.planRef ? PLAN_ONLY_REQUEST : ''),
      toolInstruction: this.toolInstruction,
      claudeSettingSources: this._claudeSettingSources(),
      memoryMode: this.memoryOff ? 'off' : (this.memory?.manifest ? 'frozen' : null),
      memoryManifest: this.memory?.manifest || null,
      memoryBlock: this._memoryBlockFor(nc.key, stepEngine),
      memoryMount: this.memory?.mount || null,
      memoryRules: this.memory?.rules || null,
      memoryLoadLog: this._memoryLoadLogFor(executionId),
      agentPrompts: this.agentPrompts,
      checkpointRef: this.checkpointRef,
      workMode: this.workMode,
      workspace: this.isWorkspace ? this._workspaceChannel() : undefined,
      // Why: Without the phase's signal a slice keeps running and editing after a phase-mate failed the run.
      signal: slice && args.signal
        ? AbortSignal.any([this.abort.signal, this.pauseAbort.signal, args.signal])
        : AbortSignal.any([this.abort.signal, this.pauseAbort.signal]),
      extras: this.extrasFiles || [],

      node: {
        ...node,
        key: nc.key,
        fanOut: engineOpts.fanOut,
        engine: engineOpts.engine,
        ...(engineOpts.subagents && engineOpts.engine === 'claude' ? {} : { noSubagents: true }),
        subagentModel: nc.subagentModel || '',
        subagentEffort: nc.subagentEffort || '',
        endpointRouted: nc.kind === 'agent' ? modelHasBaseUrlRouting((modelPair ? modelPair.model : nc.model) || this.claude.model) : false,
        agentPrompt: nc.agentPrompt,
        tools: nc.tools,
        promptHints: nc.promptHints || '',
      },
      nodeId: node.id,
      executionId,
      ordinal,
      cycle: ordinal,
      slice,
      role: slice?.role ?? null,
      parentExecutionId: args.parentExecutionId ?? null,
      taskIndex: args.taskIndex ?? null,
      taskTotal: args.taskTotal ?? null,
      uiPhase: attr.uiPhase,
      bindings: args.bindings || {},
      trigger: args.trigger || { wireIds: [], freshPorts: [] },
      template: this.resolved.template,
      portsFn: this.resolved.ports,
      ports,
      meta: nc.meta || {},
      outputs,
      verdict,
      runCtx,
      script: nc.kind === 'script'
        ? { meta: nc.meta, runtime: nc.runtime, file: nc.file, command: nc.command, params: nc.params, paramsPort: nc.paramsPort === true, timeoutMs: nc.timeoutMs, mock: nc.mock }
        : undefined,
      runners: this._runners,
      resumeSessionId,
      ...(coldRedispatch ? { coldRedispatch: true } : {}),
      ...this._sessionCtx(node.id, slice),
      ask: (q) => this._enqueueAsk(() => this._ask(q)),
      answeredBy: (id) => this.answeredBy(id),
      nightDecision: (id) => this.nightDecision(id),
      onEvent: (e) => this._onAgentEvent(nc.key || node.kind, e, attr),
      claudeOpts: {
        bin: stepEngine === (this.claude.engine || 'claude') ? this.claude.bin : undefined,
        engine: stepEngine,
        permissionMode: this.claude.permissionMode,
        ...(modelPair || this._nodeModelPair(nc)),
        ...this._modelGuardOpts(nc, node, executionId, modelPair, slice),
        permissionRules: this._spawnPermissionRules(stepEngine),
        envScrub: this.guardrails?.envScrub || undefined,
        envAllowlist: this.guardrails?.envScrub
          ? (this.mcpLayer?.allowlist?.length ? [...this.guardrails.envAllowlist, ...this.mcpLayer.allowlist] : this.guardrails.envAllowlist)
          : undefined,
        mock: this.claude.mock,
        execEnv: this.execEnv || undefined,
      },
    };
  }

  _modelGuardOpts(nc, node, executionId, modelPair, slice = null) {
    if (nc.kind !== 'agent' || this._stepEngine(nc, slice?.role ?? null) !== 'claude') return {};
    // Why: A session member's first event names its definition's model, so the guard would pause the run.
    if (this._sessions?.hostFor(node.id, { slice, role: slice?.role ?? null })) return {};
    const pair = modelPair || this._nodeModelPair(nc);
    return { modelGuard: {
      requested: pair.model || undefined,
      source: pair.source || nc.modelSource,
      step: nc.meta?.displayName || nc.key || node.id, nodeId: node.id, stepKey: executionId,
      confirmed: this._confirmedModels,
      premium: (id) => isPremiumModel(id, { costOf: (m) => modelCostConfig(m) }),
      routed: (id) => modelHasBaseUrlRouting(id) || !!bridgedModelInfo(id),
    } };
  }

  _sessionCtx(nodeId, slice) {
    if (!this._sessions) return {};
    const sessionHost = this._sessions.hostFor(nodeId, { slice, role: slice?.role ?? null }) ?? null;
    return { sessionHost, sessionMode: sessionHost?.mode ?? null };
  }

  _runCtx(nc, sliceId) {
    return {
      pipelineDir: this.pipeline.dir,
      projectDir: this.projectDir,
      baseName: this.baseName,
      datePrefix: this.planDatePrefix,
      workspaceKey: this.workspaceKey || undefined,
      duplicateKey: !!nc.duplicateKey,
      slice: sliceId || undefined,
      planVersion: () => (this._planVersion += 1),
      // Why: Never pass a copy: a secret typed in one step would not reach the scripts of later steps.
      secretEnv: this._secretEnv,
      ...(this.workMode !== 'git' && !this.isWorkspace ? { storeKey: this.members[0].projectKey } : {}),
    };
  }

  _reattachFor(executionId, nodeId) {
    const resumeSessionId = this._takeResumeSession(executionId);
    if (!resumeSessionId) return { resumeSessionId, coldRedispatch: false };
    const row = (this.resumeOpts?.steps || []).find((s) => s.key === executionId) || null;
    const hostIds = new Set(Object.values(this._sessionRestore || {}).map((h) => h?.hostSessionId).filter(Boolean));
    const host = this._sessions?.hostFor(nodeId) ?? null;
    if (row?.session?.hostSessionId !== resumeSessionId && !hostIds.has(resumeSessionId)) {
      if (host?.mode === 'separate') host.keepPlainSession(resumeSessionId);
      return { resumeSessionId, coldRedispatch: false };
    }
    if (host && (host.mode === 'subagents' || host.mode === 'shared')) return { resumeSessionId, coldRedispatch: false };
    return { resumeSessionId: undefined, coldRedispatch: true };
  }

  async _sliceTrees() {
    const trees = {};
    for (const [key, dir] of this.workDirs.entries()) {
      if (this._memberWorkMode(key) !== 'git') continue;
      const ex = await this._addableExcludes(this._excludePathspecs(key), { cwd: dir });
      trees[key] = await worktreeTree((a, o = {}) => this._git(a, { ...o, cwd: dir }), dir, ex);
    }
    return trees;
  }

  async _sliceWorktree(before) {
    const after = await this._sliceTrees();
    const changes = {};
    for (const [key, from] of Object.entries(before)) {
      const dir = this.workDirs.get(key);
      // Why: A partial record would hide lost work: a resume would skip a task whose edits are gone.
      if (!from || !after[key] || !dir) return null;
      changes[key] = await treeChanges((a, o = {}) => this._git(a, { ...o, cwd: dir }), from, after[key]);
      if (!changes[key]) return null;
    }
    return changes;
  }

  async _sliceWorkKept(row) {
    if (!row?.worktree) return false;
    // Why: Read once: after one task runs again, a fresh read could take a later task's lost edits for kept.
    this._sliceWorkNow ??= this._sliceWorkCheck();
    const check = await this._sliceWorkNow;
    return Boolean(check) && !workLost(row.worktree, check.earlier, check.current);
  }

  async _sliceWorkCheck() {
    const rows = (this._resumeSnapshot?.execs || []).filter((e) => e?.kind === 'task' && e.status === 'done' && e.worktree);
    const earlier = earlierContents(rows);
    const current = new Map();
    for (const [key, paths] of earlier) {
      const dir = this.workDirs.get(key);
      if (!dir) return null;
      const git = (a, o = {}) => this._git(a, { ...o, cwd: dir });
      const tree = await worktreeTree(git, dir, await this._addableExcludes(this._excludePathspecs(key), { cwd: dir }));
      const ids = tree ? await idsAt(git, tree, [...paths.keys()]) : null;
      if (!ids) return null;
      current.set(key, ids);
    }
    return { earlier, current };
  }

  _takeResumeSession(executionId) {
    if (!this._resumeSessions?.has(executionId)) return undefined;
    const id = this._resumeSessions.get(executionId);
    this._resumeSessions.delete(executionId);
    return id;
  }

  _uiPhaseOf(nodeId) {
    const n = (this.state.stepper?.graph?.nodes || []).find((x) => x.id === nodeId);
    if (n?.uiPhase) return n.uiPhase;
    const nc = (this.resolved?.nodeCtx || {})[nodeId];
    return nc?.key || nc?.kind || nodeId;
  }

  _execStep(ctx, status) {
    const key = ctx.executionId;
    const now = new Date().toISOString();
    const terminal = status === 'done' || status === 'error' || status === 'stopped' || status === 'paused';
    let step = this.state.steps.find((s) => s.key === key);
    const reentry = !!step;
    if (!step) {
      step = {
        key,
        executionId: key,
        nodeId: ctx.nodeId,
        kind: ctx.slice ? 'task' : 'cycle',
        ordinal: ctx.ordinal,
        cycle: ctx.ordinal,
        agentKey: ctx.node?.kind === 'agent' ? (ctx.node.key ?? null) : null,
        nodeKey: ctx.node?.key ?? null,
        ...(ctx.node?.kind === 'agent' && this._memoryStepRecord(ctx.node.key) ? { memory: this._memoryStepRecord(ctx.node.key) } : {}),
        phase: ctx.node?.key ?? ctx.uiPhase,
        stepIndex: null,
        status,
        startedAt: now,
        updatedAt: now,
        endedAt: null,
        activeMs: 0,
        runningSince: null,
        trigger: ctx.trigger || { wireIds: [], freshPorts: [] },
        ...(ctx.slice
          ? { taskId: ctx.slice.id, parentExecutionId: ctx.parentExecutionId ?? null, title: ctx.slice.title ?? null,
              phaseOrdinal: ctx.slice.phase ?? null, taskIndex: ctx.taskIndex ?? null, taskTotal: ctx.taskTotal ?? null }
          : {}),
      };
      this.state.steps.push(step);
    } else {
      step.status = status;
      step.updatedAt = now;
      if (status === 'start') step.endedAt = null;
    }
    if (terminal) step.endedAt = now;
    if (this.telemetry) this.telemetry.stepStatus(key, ctx.nodeId, status);
    if (terminal || (status === 'start' && reentry)) this._closeOpenTurns(key);
    if (terminal && ctx.human) {
      step.humanHours = ctx.human.hours;
      step.humanSignals = ctx.human.signals;
    }
    if (terminal) this.state.humanHours = sumStepHours(this.state.steps);
    if (status === 'start') this._clockResume(key);
    else this._clockPause(key);
    this.state.totalActiveMs = sumStepActive(this.state.steps);
    if (status === 'start') {
      this.state.phase = ctx.uiPhase;
      this.state.cycle = ctx.ordinal;
    }
    this.state.updatedAt = now;
    if (terminal) {
      const closeTo = (this.state.status === 'stopped' || this.state.status === 'pausing') ? 'stopped' : 'finished';
      for (const rec of this.state.subAgents) {
        if (rec.stepKey !== key || rec.status !== 'running') continue;
        rec.status = closeTo;
        rec.finishedAt = new Date().toISOString();
        this._upsertSubAgent(rec);
        this._subAgentTransition('finish', rec);
      }
      this._legacyNormalizers.delete(key);
      const prefix = `${key ?? ''}\u0000`;
      for (const k of this._toolCallText.keys()) if (k.startsWith(prefix)) this._toolCallText.delete(k);
    }
    this._emit('state', this.getState());
    this._persist();
  }

  async _humanMeasure() {
    try {
      await this._refreshMergeBases();
      return await measureCodeCursor({
        workDirs: this.workDirs, checkpointRefs: this.checkpointRefs,
        excludeFor: (k) => this._excludePathspecs(k),
        // Why: Without this env, git runs programs that the config of the copy
        // names outside the guard of the workflow test.
        numstat: (d, b, h, p) => diffNumstat(d, b, h, p, this._tryGitEnv() ? { env: this._tryGitEnv() } : {}),
        stage: () => this._stageWorkingTree({ ignoreAbort: true, refreshFolders: false }),
      });
    } catch { return null; }
  }

  _humanCursorInit(ctx) {
    const kind = ctx?.node?.kind;
    if (this._humanCursorReady || (kind !== 'agent' && kind !== 'script')) return Promise.resolve();
    this._humanCursorReady = true;
    return this._humanRun(async () => {
      this._humanCursor = await this._humanMeasure();
      this._baseMovedSinceCursor = null;
    }).catch(() => {});
  }

  _humanEstimate(ctx) {
    ctx.human = null;
    const kind = ctx?.node?.kind;
    if (kind !== 'agent' && kind !== 'script') return Promise.resolve();
    return this._humanRun(async () => {
      const cursorPrev = this._humanCursor;
      const measured = await this._humanMeasure();
      if (measured) this._humanCursor = measured;
      const moved = this._baseMovedSinceCursor;
      this._baseMovedSinceCursor = null;
      if (kind !== 'agent') return;
      const evidence = await collectStepEvidence({ ctx, cursorPrev: withoutMembers(cursorPrev, moved),
        cursorNow: measured || cursorPrev });
      const est = estimateStepHours(evidence, resolveConstants(humanEstimateOverrides()));
      ctx.human = { hours: est.hours, signals: { ...est.signals, method: est.method } };
    }).catch(() => { ctx.human = null; });
  }

  async _engineCreditParked(rp, keys) {
    if (!rp?.humanCursor) return;
    let nodes;
    try { nodes = resolvedFromManifest(rp.manifest || this.state.stepper, this.registry || loadAgentRegistry(this.agentsDir)).nodes; } catch { return; }
    this._humanCursor = rp.humanCursor;
    for (const step of this.state.steps || []) {
      const nc = keys.has(step.key) ? nodes[step.nodeId] : null;
      if (!nc || nc.kind !== 'agent') continue;
      const ctx = { node: { id: step.nodeId, kind: nc.kind, key: nc.key }, meta: nc.meta || {} };
      await this._humanEstimate(ctx);
      if (ctx.human) { step.humanHours = ctx.human.hours; step.humanSignals = ctx.human.signals; }
    }
    this.state.humanHours = sumStepHours(this.state.steps);
  }

  async _runNodeAttempts(nc, ctx) {
    for (let attempt = 1; ; attempt++) {
      try {
        const out = await this._runOnce(nc, ctx);
        this._networkSettled();
        return out;
      } catch (err) {
        if (this.pauseRequested && (isAbort(err) || isPause(err) || this.pauseAbort.signal.aborted)) throw pauseErr();
        if (isAbort(err) || isPause(err)) throw err;
        if (this.abort.signal.aborted || this.state.status === 'stopped') throw err;
        if (isExecEnvFatal(err)) throw markTerminal(err);
        const cls = classifyError(err);
        const verdict = await this._recover({ node: { key: nc.key || ctx.nodeId }, cls, err, attempt,
          model: nc.kind === 'agent' ? (ctx.claudeOpts?.model ?? null) : null });
        if (this.pauseRequested) throw pauseErr();
        if (this.abort.signal.aborted || this.state.status === 'stopped') throw err;
        if (verdict.outcome === 'retry') { if (verdict.reset) attempt = 0; this._execStep(ctx, 'start'); continue; }
        if (verdict.outcome === 'pause') { this._pauseFor(verdict.reason, err, { nc, ctx, cls }); throw pauseErr(); }
        throw markTerminal(err);
      }
    }
  }

  async _runOnce(nc, ctx) {
    const ee = this.execEnv;
    if (!ee) return this._runOnceLocal(nc, ctx);
    ee.addInputs(Object.values(ctx.bindings || {}).map((t) => t?.path));
    let result;
    try { result = await this._runOnceLocal(nc, ctx); }
    catch (err) { const fatal = ee.fatalError(); throw fatal ? markTerminal(fatal) : err; }
    const fatal = ee.fatalError();
    if (fatal) throw markTerminal(fatal);
    return result;
  }

  async _runOnceLocal(nc, ctx) {
    const h = ctx.sessionHost;
    // Why: Decide this before the run: after a session breaks in it, a fresh run would do its work twice.
    const resumes = !h || (h.mode === 'separate' && h.resumesPlain?.(ctx.resumeSessionId) === true);
    try {
      return await runExecution(ctx, { runners: this._runners });
    } catch (err) {
      if (ctx.resumeSessionId && resumes && !this.execEnv?.fatalError() && !isAbort(err) && !isPause(err) && !this.pauseRequested) {
        this._log(nc.key || ctx.nodeId, 'warn',
          `session resume failed (${err?.message || err}); re-running the execution fresh`,
          { nodeId: ctx.nodeId, executionId: ctx.executionId, cycle: ctx.ordinal, ...(err?.stream ? { stream: err.stream } : {}) });
        await appendAudit(this.pipeline.dir, `Resume fallback: ${ctx.executionId} re-ran fresh (session resume failed).`);
        ctx.resumeSessionId = undefined;
        return await runExecution(ctx, { runners: this._runners });
      }
      throw err;
    }
  }

  _logStepFailure(nc, ctx, err) {
    if (isAbort(err) || isPause(err)) return;
    this._log(nc.key || ctx.nodeId, 'error', `execution failed: ${clipMiddle(err?.message || err, 500)}`, {
      nodeId: ctx.nodeId, executionId: ctx.executionId, cycle: ctx.ordinal,
      ...(err?.stream ? { stream: err.stream } : {}),
    });
  }

  async _afterExecution(nc, ctx, result) {
    this._autoLimitResumes = 0;
    if (this.pipeline && ctx.verdict?.path && result?.verdict && !result.verdict.missing) {
      await this._recordReview(nc, { id: ctx.nodeId }, ctx.ordinal, result.verdict, this._verdictKind(nc, ctx));
    }
    const seen = new Set();
    for (const port of ctx.ports?.outputs || []) {
      const path = ctx.outputs?.[port?.id]?.path;
      if (!path || seen.has(path)) continue;
      seen.add(path);
      try { await access(path); } catch { continue; }
      this._artifact(port.artifactKind || port.id, path, {
        nodeId: ctx.nodeId, executionId: ctx.executionId, port: port.id, cycle: ctx.ordinal,
      });
    }
    for (const port of ctx.ports?.outputs || []) {
      // Why: Keep this before the return for scripts, or a script's extra files are missing from the run's files.
      if (Array.isArray(port?.extraFiles) && port.extraFiles.length) await this._indexExtraFiles(ctx, port);
    }
    if (nc.kind === 'script') {
      if (result?.envelopePath) {
        this._artifact('envelope', result.envelopePath, { nodeId: ctx.nodeId, executionId: ctx.executionId, port: null, cycle: ctx.ordinal });
      }
      const step = this.state.steps.find((s) => s.key === ctx.executionId);
      if (step) {
        step.runtime = result?.runtime ?? nc.runtime ?? null;
        step.exitCode = result?.exitCode ?? null;
      }
      return;
    }
    await this._syncMemory(nc, ctx);
    // Why: Slices edit one checkout in parallel: staging in each would race for git's index lock.
    if (nc.meta?.sideEffect === 'code' && !ctx.slice) {
      await this._stageWorkingTree();
      if (this.execEnv) await this.execEnv.stageAll(this._excludePathspecs(this.members[0].projectKey));
    }
  }

  async _primeDirections(ctx) {
    ctx.directionsPending = [];
    if (!this.pipeline?.dir) return;
    try {
      const parsed = await readDirections(this.pipeline.dir);
      ctx.directionsPending = pendingDirections(parsed);
    } catch {}
    if (!ctx.directionsPending.length) return;
    const to = ctx.executionId;
    ctx.onDirectionsDelivered = deliveryStamp(this.pipeline.dir, { pending: ctx.directionsPending, executionId: to,
      onRecord: (id) => this._log('directions', 'info', `direction:delivered ${id} to ${to}`, { nodeId: ctx.nodeId, executionId: to, cycle: ctx.ordinal }) });
  }

  async _reconcileDirections(ctx) {
    if (!this.pipeline?.dir || !ctx.directionsPending?.length) return;
    await ctx.onDirectionsDelivered?.settled();
    try {
      const parsed = await readDirections(this.pipeline.dir);
      for (const d of ctx.directionsPending) {
        const by = parsed.consumed.get(d.id);
        if (by) {
          this._log('directions', 'info', `direction:applied ${d.id} by ${by[by.length - 1]}`, { nodeId: ctx.nodeId, executionId: ctx.executionId, cycle: ctx.ordinal });
        }
      }
    } catch {}
  }

  async _writtenDuring(abs, ctx) {
    if (!Number.isFinite(ctx?.startedMs)) return true;
    try {
      return (await stat(abs)).mtimeMs >= ctx.startedMs;
    } catch (err) {
      if (err && err.code === 'ENOENT') return false;
      return true;
    }
  }

  async _indexExtraFiles(ctx, port) {
    const pdir = this.pipeline?.dir;
    if (!pdir) return;
    const claimed = new Set();
    const known = new Map();
    for (const { kind, glob } of port.extraFiles) {
      const [dir, pattern] = glob.split('/');
      const re = new RegExp('^' + pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
      let names = [];
      try { names = (await readdir(join(pdir, dir), { withFileTypes: true })).filter((d) => d.isFile()).map((d) => d.name); } catch { continue; }
      const gone = forgetMissingArtifacts(this.pipeline.id, dir, new Set(names), pdir);
      if (gone.length) this._emit('artifact-gone', { paths: gone.map((rel) => join(pdir, rel)) });
      if (!known.has(dir)) known.set(dir, indexedNamesUnder(this.pipeline.id, dir));
      const alreadyIndexed = known.get(dir);
      for (const name of names.filter((n) => re.test(n)).sort()) {
        if (claimed.has(`${dir}/${name}`)) continue;
        claimed.add(`${dir}/${name}`);
        const kinds = alreadyIndexed.get(name);
        if (kinds && kinds.has(kind) && !(await this._writtenDuring(join(pdir, dir, name), ctx))) continue;
        if (kinds && [...kinds].some((k) => k !== kind)) {
          if (forgetOtherKinds(this.pipeline.id, `${dir}/${name}`, kind).length) {
            this._emit('artifact-gone', { paths: [join(pdir, dir, name)] });
          }
        }
        this._artifact(kind, join(pdir, dir, name), {
          nodeId: ctx.nodeId, executionId: ctx.executionId, port: port.id, cycle: ctx.ordinal,
        });
      }
    }
  }

  async _recordReview(nc, node, ordinal, verdict, kind = this._plainVerdictKind(nc, node, ordinal)) {
    await writeReview(this.pipeline.id, kind, ordinal, verdict);
    this.state.progressFacts ||= { tasks: {}, reviews: {} };
    const fixed = blockingIssues({ issues: verdict.fixed }).length;
    this.state.progressFacts.reviews[node.id] = { pass: ordinal || 1, blocking: blockingIssues(verdict).length, ...(fixed ? { fixed } : {}) };
  }

  _plainVerdictKind(nc, node, ordinal) {
    const verdict = allocateVerdict({ node, ports: this.resolved.ports(node) || {}, ordinal, runCtx: this._runCtx(nc) });
    return this._verdictKind(nc, { verdict, ordinal });
  }

  _verdictKind(nc, ctx) {
    if (ctx.role) return `role-${ctx.role}`;
    const file = String(ctx.verdict?.path || '').split(/[\\/]/).pop() || '';
    const stem = file.replace(`-cycle${ctx.ordinal}.json`, '').replace(/\.json$/, '');
    return (stem && reviewKindOf(stem)) || nc.key || ctx.nodeId;
  }

  _primeQuestions(nc, ctx) {
    const autoBlocks = this.auto && !this._nightOwnsAuto('questions');
    const enabled = !!nc.askQuestions && nc.runnerType !== 'clarifier' && !autoBlocks && !ctx.slice;
    ctx.questionsEnabled = enabled;
    if (!enabled) return;
    ctx.questionsAnswered = readStepQuestions(this.pipeline.id)
      .filter((r) => r.nodeId === ctx.nodeId)
      .flatMap((r) => r.answers);
    ctx.askForms = nc.meta?.ask?.forms || null;
    ctx.formAnswers = readStepQuestions(this.pipeline.id)
      .filter((r) => r.nodeId === ctx.nodeId && r.formAnswer)
      .map((r) => r.formAnswer);
    ctx.questionsFile = this._questionsPath(ctx.nodeId, ctx.ordinal, 1);
  }

  _questionsPath(nodeId, ordinal, round) {
    const nodeIdSafe = String(nodeId).replace(/[^A-Za-z0-9_-]/g, '_');
    return join(this.pipeline.dir, `questions-x-${nodeIdSafe}-c${ordinal}-r${round}.json`);
  }

  async _prepareFormAsk(nc, ctx, first, qPath, round, agentLabel) {
    const attr = { nodeId: ctx.nodeId, executionId: ctx.executionId, cycle: ctx.ordinal };
    let result;
    const gate = await prepareFormWithRepair({
      meta: nc.meta, payload: first, cwd: ctx.projectDir, pipelineDir: this.pipeline.dir,
      askId: `questions-${ctx.executionId}-r${round}`, file: qPath,
      respawn: async (repair) => {
        ctx.formRepair = repair;
        const step = this.state.steps.find((s) => s.key === ctx.executionId);
        if (step?.sessionId) ctx.resumeSessionId = step.sessionId;
        try {
          result = await this._runNodeAttempts(nc, ctx);
        } finally {
          ctx.formRepair = null;
        }
        this._checkAbort();
      },
      report: async ({ kind, form, why }) => {
        const refused = kind === 'refused';
        this._log(agentLabel, 'warn', refused ? `form "${form}" was refused: ${why}` : `form "${form}" downgraded to a free-text question`, attr);
        await appendAudit(this.pipeline.dir, refused
          ? `${agentLabel}: form "${form}" was refused; ${why}`
          : `${agentLabel}: form "${form}" downgraded to a free-text question after two refusals.`);
      },
    });
    return { ...gate, result };
  }

  async _questionsLoop(nc, ctx, firstResult) {
    let result = firstResult;
    if (!ctx.questionsEnabled) return result;
    const stepKey = ctx.executionId;
    const agentLabel = nc.meta?.displayName || nc.key || ctx.nodeId;
    const attr = { nodeId: ctx.nodeId, executionId: ctx.executionId, cycle: ctx.ordinal };
    for (let round = 1; round <= MAX_QUESTION_ROUNDS; round++) {
      const qPath = ctx.questionsFile;
      if (!qPath) break;
      const read = await readAskFile(qPath);
      if (read.kind === 'none') {
        if (read.malformed) {
          await appendAudit(this.pipeline.dir, `${agentLabel}: questions file was malformed; proceeding without asking (round ${round}).`);
        }
        break;
      }
      this._checkAbort();
      let questions = read.kind === 'questions' ? read.questions : [];
      let formAsk = null;
      let autoValues = null;
      let formSecrets = {};
      if (read.kind === 'form') {
        const gate = await this._prepareFormAsk(nc, ctx, read, qPath, round, agentLabel);
        if (gate.result !== undefined) result = gate.result;
        formAsk = gate.ask;
        autoValues = gate.autoValues;
        formSecrets = gate.secrets || {};
        questions = gate.questions;
      }
      if (!formAsk && !questions.length) break;
      if (formAsk) {
        await writeStepQuestions(this.pipeline.id, stepKey, round, {
          agentKey: nc.key, nodeId: ctx.nodeId, questions: formAsk,
        });
        this._artifact('questions', qPath, { nodeId: ctx.nodeId, executionId: ctx.executionId, port: null, cycle: ctx.ordinal });
        await appendAudit(this.pipeline.dir, `${agentLabel} asked with form "${formAsk.form}" (round ${round}).`);
        const answered = await this._enqueueAsk(() => this._ask({
          id: `questions-${stepKey}-r${round}`,
          kind: 'form',
          origin: 'questions',
          agent: agentLabel,
          nodeId: ctx.nodeId,
          executionId: ctx.executionId,
          askId: formAsk.askId,
          form: formAsk.form,
          version: formAsk.version,
          title: formAsk.title,
          surface: formAsk.surface,
          data: formAsk.data,
          layout: formAsk.layout,
          answerSchema: formAsk.answerSchema,
          fileRefs: formAsk.fileRefs,
          files: formAsk.files,
          autoValues,
          validate: formAnswerValidator(formAsk),
        }));
        this._checkAbort();
        // Why: `values` goes into the database and the resumed prompt, so a typed secret must be split off first.
        const { values, held } = splitSecretAnswers((answered && typeof answered === 'object' && answered.values) || {}, formSecrets);
        Object.assign(this._secretEnv, held);
        const formBy = this.answeredBy(`questions-${stepKey}-r${round}`);
        const formNight = this.nightDecision(`questions-${stepKey}-r${round}`);
        await writeStepQuestions(this.pipeline.id, stepKey, round, {
          agentKey: nc.key, nodeId: ctx.nodeId,
          answers: { kind: 'form', form: formAsk.form, version: formAsk.version, values, ...(formBy ? { answeredBy: formBy } : {}), ...(formNight ? { night: formNight } : {}) },
        });
        await appendAudit(this.pipeline.dir, `${agentLabel}: form "${formAsk.form}" answered${byActor(formBy)} (round ${round}).`, { actor: formBy });
        await rm(qPath, { force: true }).catch(() => {});
        const step = this.state.steps.find((s) => s.key === stepKey);
        if (step?.sessionId) ctx.resumeSessionId = step.sessionId;
        ctx.formAnswers = [...(ctx.formAnswers || []), { form: formAsk.form, version: formAsk.version, values }];
        ctx.questionsFile = round < MAX_QUESTION_ROUNDS
          ? this._questionsPath(ctx.nodeId, ctx.ordinal, round + 1)
          : null;
        this._log(agentLabel, 'debug', `resuming with form "${formAsk.form}" answers (round ${round})`, attr);
        result = await this._runNodeAttempts(nc, ctx);
        continue;
      }
      await writeStepQuestions(this.pipeline.id, stepKey, round, {
        agentKey: nc.key, nodeId: ctx.nodeId, questions: { questions },
      });
      this._artifact('questions', qPath, { nodeId: ctx.nodeId, executionId: ctx.executionId, port: null, cycle: ctx.ordinal });
      await appendAudit(this.pipeline.dir, `${agentLabel} asked ${questions.length} question(s) (round ${round}).`);
      const payload = await this._enqueueAsk(() => this._ask({
        id: `questions-${stepKey}-r${round}`,
        kind: 'questions',
        questions,
        agent: agentLabel,
        nodeId: ctx.nodeId,
        executionId: ctx.executionId,
      }));
      this._checkAbort();
      // Why: Save the answers before the agent resumes: a crash in that run would lose what the person typed.
      const answers = normalizeClarifyAnswer(payload, questions);
      const byId = new Map(questions.map((q) => [q.id, q]));
      const enriched = answers.map((a) => ({ id: a.id, question: byId.get(a.id)?.question || '', choice: a.choice }));
      const answerBy = this.answeredBy(`questions-${stepKey}-r${round}`);
      const answerNight = this.nightDecision(`questions-${stepKey}-r${round}`);
      await writeStepQuestions(this.pipeline.id, stepKey, round, {
        agentKey: nc.key, nodeId: ctx.nodeId, answers: { answers: enriched, ...(answerBy ? { answeredBy: answerBy } : {}), ...(answerNight ? { night: answerNight } : {}) },
      });
      await appendAudit(this.pipeline.dir, `${agentLabel}: ${enriched.length} answer(s) received${byActor(answerBy)} (round ${round}).`, { actor: answerBy });
      await rm(qPath, { force: true }).catch(() => {});
      const step = this.state.steps.find((s) => s.key === stepKey);
      if (step?.sessionId) ctx.resumeSessionId = step.sessionId;
      ctx.questionsAnswered = [...(ctx.questionsAnswered || []), ...enriched];
      ctx.questionsFile = round < MAX_QUESTION_ROUNDS
        ? this._questionsPath(ctx.nodeId, ctx.ordinal, round + 1)
        : null;
      this._log(agentLabel, 'debug', `resuming with ${enriched.length} answer(s) (round ${round})`, attr);
      result = await this._runNodeAttempts(nc, ctx);
    }
    return result;
  }

  async _expandDecomposition(node, args) {
    const token = (args.bindings || {})[args.expandsPort];
    const doc = await readDecomposition(token?.path);
    const { phases } = doc;
    const attr = { nodeId: node.id, executionId: args.executionId, cycle: args.ordinal || 1 };
    const problems = decompositionProblems(doc.raw, this.pipeline.dir);
    if (problems.length) {
      throw markTerminal(Object.assign(new Error(`${node.id}: the decomposition on "${args.expandsPort}" cannot be fanned out; ${problems.join('; ')}`),
        { code: 'BAD_DECOMPOSITION', errorClass: null }));
    }
    if (!phases.length) {
      this._log(node.id, 'warn',
        `no runnable phases in the decomposition bound to "${args.expandsPort}"`
        + `${token?.path ? ` (${token.path})` : ''}; running one normal execution instead`, attr);
      await appendAudit(this.pipeline.dir,
        `${node.id}: the decomposition on \`${args.expandsPort}\` carried no runnable phases; `
        + 'running one normal execution with that input unbound.');
      return { phases: [] };
    }
    const resolved = await Promise.all(phases.map(async (ph) => ({
      ordinal: ph.ordinal,
      tasks: await Promise.all(ph.tasks.map(async (t) => {
        const path = isAbsolute(t.file || '') ? t.file : join(this.pipeline.dir, t.file || '');
        const text = t.file ? await readRegularBytes(path).catch(() => null) : null;
        return {
          ...t,
          nodeId: sliceExecutionId(args.executionId, t.id),
          path,
          digest: text ? createHash('sha256').update(text).digest('hex') : null,
        };
      })),
    })));
    writeDecomposition(this.pipeline.id, resolved);
    const count = resolved.reduce((n, ph) => n + ph.tasks.length, 0);
    this.state.progressFacts ||= { tasks: {}, reviews: {} };
    this.state.progressFacts.tasks[node.id] = count;
    await appendAudit(this.pipeline.dir,
      `${node.id}: expanded into ${resolved.length} phase(s), ${count} task(s).`);
    return { phases: resolved };
  }

  _nodeRounds(node, spec) {
    const target = roleTargetOf(spec);
    return (this.state.roleReviews?.rounds || []).filter((r) => (r.node === undefined ? roleTargetOf(r) === target : r.node === node.id));
  }

  _roleRound(node, args) {
    const spec = roleReviewOf(node.config);
    const last = this._nodeRounds(node, spec).at(-1) || null;
    const open = !!last && rolesForRound(last.roles, last.round + 1, last).some((r) => !r.skip);
    const next = (args.trigger?.freshPorts || []).includes(roleTargetOf(spec).continuePort) && open;
    return next
      ? { pass: last.pass, round: last.round + 1, last }
      : { pass: (last?.pass || 0) + 1, round: 1, last: null };
  }

  _rolePlanBinding(args, spec) {
    const viaRevise = (args.trigger?.freshPorts || []).includes('revise');
    return (viaRevise && args.bindings?.revise) || args.bindings?.[roleTargetOf(spec).reviewedPort] || null;
  }

  _runPickedRoles() {
    return null;
  }

  async _runningRoles(node) {
    const spec = roleReviewOf(node.config);
    const picked = this._runPickedRoles();
    const roles = runningRoles(spec, picked);
    if (spec.source === 'picked' && !roleChecklistOf(spec) && !spec.roles.some((r) => (picked || []).includes(r.key))) {
      await appendAudit(this.pipeline.dir, `${node.id}: no picked role matches its roles; reviewing as ${roles[0]?.label}.`);
    }
    return roles;
  }

  async _expandRoleReview(node, args) {
    this.state.roleReviews ||= { rounds: [] };
    const { pass, round, last } = this._roleRound(node, args);
    const roles = rolesForRound(await this._runningRoles(node), round, last);
    const tasks = roles.filter((r) => !r.skip).map((r) => ({
      id: roleTaskId(r.key), role: r.key, title: r.label, file: null, path: null,
      nodeId: sliceExecutionId(args.executionId, roleTaskId(r.key)),
    }));
    this.state.progressFacts = { ...(this.state.progressFacts || {}), roleReview: { nodeId: node.id, round } };
    const skipped = roles.filter((r) => r.skip).map((r) => r.key);
    await appendAudit(this.pipeline.dir, `${node.id}: role reviews, pass ${pass} round ${round}: `
      + `${tasks.map((t) => t.title).join(', ') || 'none'}${skipped.length ? ` (skipped: ${skipped.join(', ')})` : ''}.`);
    return { phases: tasks.length ? [{ ordinal: 1, tasks }] : [] };
  }

  async _finishRoleReview(nc, node, args) {
    const ordinal = args.ordinal || 1;
    const { pass, round, last } = this._roleRound(node, args);
    const ports = this.resolved.ports(node) || {};
    const spec = roleReviewOf(node.config);
    const planPath = this._rolePlanBinding(args, spec)?.path || '';
    const planText = planPath ? await readRegularText(planPath).catch(() => '') : '';
    const reqPath = args.bindings?.requirements?.path;
    const requirementsText = reqPath ? await readRegularText(reqPath).catch(() => '') : '';
    const { findingsPort, reviewedPort, requirementConcerns } = roleTargetOf(spec);
    const requirementIds = requirementConcerns ? criterionIds(requirementsText) : [];
    const provider = roleChecklistOf(spec);
    const outs = ports.outputs || [];
    const routes = outs.some((p) => p.when === 'blocking' || p.when === 'clean');
    const running = runningRoles(spec, this._runPickedRoles());
    const roles = await Promise.all(rolesForRound(running, round, last).map(async (r) => {
      if (r.skip) return { ...last.roles.find((x) => x.key === r.key), skipped: true };
      const v = allocateVerdict({ node, ports, ordinal, runCtx: this._runCtx(nc, roleTaskId(r.key)) });
      let raw = null;
      try { raw = v?.path ? JSON.parse(await readRegularText(v.path)) : null; } catch (err) {
        await appendAudit(this.pipeline.dir, `${node.id}: ${r.key} review unreadable (${err.message}); counted as empty.`);
      }
      return { ...roleRecord(r, round, raw, provider ? provider.items(r.key, planText, requirementsText) : [], { requirementIds }),
        ...this._roleRecordPair(nc, r.key) };
    }));
    const out = allocateOutputs({ node, ports, executionId: args.executionId, ordinal, runCtx: this._runCtx(nc) });
    const findings = out[findingsPort];
    const dispositions = dispositionsPathFor(findings.path);
    this.state.roleReviews ||= { rounds: [] };
    this.state.roleReviews.rounds.push(withCounts({ pass, round, node: node.id, target: spec.target, plan: planPath, roles, dispositions }));
    const verdict = routes ? roleRoutingVerdict(roles) : null;
    await writeFileAtomic(findings.path, findingsMarkdown(round, planPath, roles, { dispositionsPath: dispositions, target: spec.target }));
    const reviewed = roles.filter((r) => !r.skipped).length;
    if (verdict && this.pipeline) await this._recordReview(nc, node, ordinal, verdict);
    return {
      summary: `Role reviews, round ${round}: ${reviewed} role(s) reviewed.`,
      outputs: { [findingsPort]: findings, ...(outs.some((p) => p.id === reviewedPort) ? { [reviewedPort]: { path: planPath || null } } : {}) },
      verdict,
    };
  }

  _roleRecordPair(nc, key) {
    const { model, effort } = this._rolePair(nc, key);
    const wanted = nc.roles?.[key]?.wanted;
    return { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(wanted ? { wanted } : {}) };
  }

  _roleFindingsWire(nodeId) {
    const tpl = this.resolved?.template;
    const wires = tpl?.wires || [];
    const byId = new Map((tpl?.nodes || []).map((n) => [n.id, n]));
    const seen = new Set();
    const roleSource = (w) => {
      const from = byId.get(w?.from?.node);
      if (from?.kind === 'or') {
        if (seen.has(from.id)) return null;
        seen.add(from.id);
        for (const inner of wires) if (inner?.to?.node === from.id) { const hit = roleSource(inner); if (hit) return hit; }
        return null;
      }
      const spec = roleReviewOf(from?.config);
      return spec && w.from.port === roleTargetOf(spec).findingsPort ? { sink: spec.sink, node: from.id } : null;
    };
    for (const w of wires) {
      if (w?.to?.node !== nodeId) continue;
      const hit = roleSource(w);
      if (hit) return { port: w.to.port, ...hit };
    }
    return null;
  }

  async _readDispositions(round) {
    const at = `Role findings, round ${round.round}: the dispositions file ${round.dispositions}`;
    const absent = async (why) => { await appendAudit(this.pipeline.dir, `${at} ${why}; its unanswered findings count as open.`); return {}; };
    if (!round.dispositions) return {};
    try {
      const raw = JSON.parse(await readRegularText(round.dispositions, { maxBytes: DISPOSITIONS_MAX_BYTES }));
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : absent('is not an object');
    } catch (err) {
      return absent(err.code === 'ENOENT' ? 'was not written' : err.code === 'EFBIG' ? `is over ${DISPOSITIONS_MAX_BYTES} bytes` : `is unreadable (${err.message})`);
    }
  }

  async _applyRoleReviewVerdict(ctx, result) {
    const wire = this._roleFindingsWire(ctx.nodeId);
    const bound = wire && ctx.bindings?.[wire.port]?.path;
    if (!bound || !result || result.paused || result.error) return result;
    const roleNode = (this.resolved.template.nodes || []).find((n) => n.id === wire.node);
    const round = this._nodeRounds(roleNode, roleReviewOf(roleNode.config)).at(-1);
    if (!round || dispositionsPathFor(bound) !== round.dispositions) return result;
    const answer = await this._readDispositions(round);
    let own = null;
    try { own = ctx.verdict?.path ? JSON.parse(await readRegularText(ctx.verdict.path)) : null; } catch { own = null; }
    const raw = { addressed: own?.addressed, dispositions: answer.dispositions, conflicts: answer.conflicts };
    applyDispositions(round, raw, wire.sink === REFINER_SINK ? this._planVersion : null);
    const conflicts = normalizeConflicts(raw, round);
    if (conflicts.length) round.conflicts = conflicts; else delete round.conflicts;
    const c = round.counts;
    await appendAudit(this.pipeline.dir, `Role findings, round ${round.round}: ${c.raised} raised, ${c.fixed} fixed, `
      + `${c.disputed} disputed, ${c.open} open; ${conflicts.length} conflict(s) for the person.`);
    if (wire.sink !== REFINER_SINK) return result;
    const { verdict, refinerIssues } = refinerVerdict(round, result.verdict);
    if (refinerIssues.length) round.refinerIssues = refinerIssues;
    return { ...result, verdict: result.verdict?.missing ? { ...verdict, missing: true } : verdict };
  }

  _compositePhase(args) {
    updatePhaseStatus(this.pipeline.id, args.phase, args.phaseStatus, new Date().toISOString());
    if (args.phaseStatus === 'running') {
      appendAudit(this.pipeline.dir, `Phase ${args.phase}: task(s) starting.`);
    } else if (args.phaseStatus === 'error') {
      appendAudit(this.pipeline.dir, `Phase ${args.phase}: a task failed; aborting the run.`);
    }
    return {};
  }

  async _finishComposite(nc, args) {
    if (nc.meta?.sideEffect === 'code') {
      await this._stageWorkingTree();
      if (this.execEnv) await this.execEnv.stageAll(this._excludePathspecs(this.members[0].projectKey));
    }
    const label = nc.meta?.displayName || nc.key || args.node.id;
    const n = Array.isArray(args.phases) ? args.phases.length : 0;
    return { summary: `${label}: composite execution complete (${n} phase(s)).`, outputs: {}, verdict: null };
  }

  _engineRehydrate(rp) {
    if (!rp || rp.version !== 2) throw new Error(`resume(): unsupported resume point version ${rp?.version}`);
    if (!rp.manifest || rp.manifest.version !== 2) throw new Error('resume(): the v2 resume point carries no manifest');
    return {
      checkpointRef: rp.checkpointRef ?? null,
      memberWorktrees: (rp.workspace?.projects || []).map((p) => ({
        projectKey: p.projectKey,
        worktreeDir: p.worktreeDir,
        graphInstruction: p.graphInstruction || '',
      })),
      plan: null,
      audit: `Pipeline **resumed** (graph snapshot at seq ${rp.snapshot?.seq ?? 0}).`,
    };
  }

  async _earlyHarnesses() {
    const dflt = this.claude.engine || 'claude';
    const alone = { engines: [dflt], steps: {}, signInBlocked: null };
    if (capabilitiesOf(this.workflowId).decidesTopology || this.memoryScope || this._isWorkspaceScan()) return alone;
    try {
      const registry = loadAgentRegistry(this.agentsDir);
      const scripts = loadScriptRegistry({ scriptsDir: this.opts.scriptsDir, agentKeys: Object.keys(registry || {}) });
      const overlay = this._runOverlay();
      const resolved = await resolveGraph(this.projectDir, this.workflowId, registry, this.agentsDir, {
        ...this._graphResolveOptions({ overlay }), scripts, claudeAuth: dflt === 'claude' ? undefined : this._resolveClaudeAuth(),
      });
      const nodes = Object.values(resolved.nodes || {}).filter((nc) => nc && nc.kind === 'agent');
      this._gateNodes = nodes;
      const signInBlocked = resolved.signInBlocked?.length ? resolved.signInBlocked : null;
      return { ...this._harnessPlan(nodes), signInBlocked, ...(signInBlocked ? { signInLabels: await this._modelLabels() } : {}) };
    } catch {
      return alone;
    }
  }

  async _engineGateNodes(rp) {
    const registry = loadAgentRegistry(this.agentsDir);
    const nodes = [];
    for (const mn of rp?.manifest?.graph?.nodes || []) {
      if (mn.kind !== 'agent') continue;
      const meta = registry[mn.key] || {};
      const { tools } = await loadAgentFile(this.agentsDir, meta.agentFile ?? null, meta.agentPath ?? null);
      nodes.push({
        nodeId: mn.id, key: mn.key, model: mn.model || undefined, tools, meta: { displayName: mn.label }, config: mn.config,
        ...(mn.engine ? { engine: mn.engine } : {}), ...(mn.roles ? { roles: mn.roles } : {}),
      });
    }
    return nodes;
  }

  async _adoptSavedNodeLimits(manifest) {
    const cells = manifest?.graph?.nodes;
    if (!this.workflowId || !Array.isArray(cells)) return;
    const use = Number.isInteger(manifest.workflowVersion?.no) ? 'live' : 'draft';
    let saved = null;
    try { saved = await readRunnableWorkflow(this.workflowId, { use }); } catch { saved = null; }
    const byId = new Map((Array.isArray(saved?.nodes) ? saved.nodes : []).map((n) => [n.id, n]));
    for (const cell of cells) {
      const node = byId.get(cell.id);
      if (cell.kind !== 'agent' || node?.kind !== 'agent') continue;
      const config = { ...(cell.config || {}) };
      for (const key of ['timeLimitMinutes', 'idleLimitMinutes']) {
        if (node.config?.[key] === undefined) delete config[key]; else config[key] = node.config[key];
      }
      cell.config = config;
    }
  }

  async _restoreFromResumePoint(rp) {
    this._resumeSnapshot = rp.snapshot || null;
    this._graphSnapshot = rp.snapshot || null;
    // Why: Set this before any preflight: one that pauses again would save a point without the sessions.
    this._sessionRestore = rp.sessionHosts && typeof rp.sessionHosts === 'object' ? rp.sessionHosts : null;
    this._planVersion = Number.isFinite(rp.planVersion) ? rp.planVersion : 0;
    this.state.roleReviews = rp.roleReviews && Array.isArray(rp.roleReviews.rounds) ? rp.roleReviews : undefined;
    if (rp.humanCursor && typeof rp.humanCursor === 'object') { this._humanCursor = rp.humanCursor; this._humanCursorReady = true; }
    // Why: A pause can land during this setup: without its reason, no restart would resume the run.
    if (!this.pauseRequested) this._clearPauseReason();
    const frozen = rp.manifest || this.state.stepper;
    const manifest = this._resumeEngineSwitch ? manifestWithoutEngines(frozen) : frozen;
    this.state.stepper = manifest;
    await this._adoptSavedNodeLimits(manifest);
    this.scriptRegistry = loadScriptRegistry({ scriptsDir: this.opts.scriptsDir, agentKeys: Object.keys(this.registry || {}) });
    this._adoptResolvedGraph(resolvedFromManifest(manifest, this.registry, this.scriptRegistry));
    this._noteRunEngines();
    this._notePickDrops(Array.isArray(rp.pickWarnings) ? rp.pickWarnings.filter((w) => typeof w === 'string') : []);
    this._preflightAgentKeys(this.resolved.agentKeys);
    this._preflightScriptKeys(this.resolved.scriptKeys);
    await this._preflightScriptRuntimes();
    await this._preflightMediaTools();
    const cache = new Map();
    for (const nc of Object.values(this.resolved.nodeCtx)) {
      if (nc.kind !== 'agent') continue;
      const meta = nc.meta || {};
      const ck = meta.agentPath || meta.agentFile || nc.key;
      if (!cache.has(ck)) cache.set(ck, await loadAgentFile(this.agentsDir, meta.agentFile ?? null, meta.agentPath ?? null));
      const { prompt, tools } = cache.get(ck);
      nc.agentPrompt = prompt;
      nc.tools = tools;
    }
    this._resumeSessions = new Map(
      (this.resumeOpts?.steps || [])
        .filter((s) => s.status === 'paused' && s.sessionId)
        .map((s) => [s.key, s.sessionId]),
    );
  }
}

function declaredRoleLabel(nc, key) {
  return roleReviewOf(nc.config)?.roles?.find((r) => r.key === key)?.label || key;
}

function withFinishedSlices(frozen, snap) {
  if (!frozen || !Array.isArray(frozen.execs)) return frozen;
  const have = new Map(frozen.execs.map((e) => [e.executionId, e]));
  const done = (Array.isArray(snap?.execs) ? snap.execs : [])
    .filter((e) => e?.kind === 'task' && e.status === 'done' && have.get(e.executionId)?.status !== 'done');
  if (!done.length) return frozen;
  for (const e of done) have.set(e.executionId, { ...e });
  return { ...frozen, execs: [...have.values()] };
}

export function verdictSummary(v) {
  return { verdict: v ? (blockingIssues(v).length ? 'blocking' : 'clean') : 'none', issues: Array.isArray(v?.issues) ? v.issues.length : 0 };
}

export function resolvedFromManifest(manifest, registry, scripts = {}) {
  const reg = registry && typeof registry === 'object' ? registry : {};
  const scr = scripts && typeof scripts === 'object' ? scripts : {};
  const template = manifestTemplate(manifest);
  const manPorts = manifestPortsFn(manifest);
  const regPorts = registryPortsFn(reg, scr);
  const ports = (node) => {
    const snap = manPorts(node);
    const live = regPorts(node) || { inputs: [], outputs: [] };
    if (!snap) return live;
    const merge = (side) => (snap[side] || []).map((p) => {
      const l = (live[side] || []).find((x) => x.id === p.id);
      return l ? { ...l, ...p } : p;
    });
    return {
      ...live, ...snap,
      inputs: merge('inputs'), outputs: merge('outputs'),
      verdict: live.verdict ?? undefined,
    };
  };
  const nodeCtx = {};
  const keyCounts = new Map();
  for (const mn of manifest.graph?.nodes || []) {
    if (mn.kind === 'script') {
      keyCounts.set(mn.key, (keyCounts.get(mn.key) || 0) + 1);
      nodeCtx[mn.id] = scriptNodeCtx({ id: mn.id, key: mn.key, config: mn.config }, scr[mn.key]);
      continue;
    }
    if (mn.kind !== 'agent') {
      nodeCtx[mn.id] = { nodeId: mn.id, kind: mn.kind, key: null, config: { ...(mn.config || {}) } };
      continue;
    }
    const meta = reg[mn.key] || {};
    keyCounts.set(mn.key, (keyCounts.get(mn.key) || 0) + 1);
    nodeCtx[mn.id] = {
      nodeId: mn.id, kind: 'agent', key: mn.key, authoredKey: mn.key, meta,
      runnerType: meta.runnerType || 'producer',
      agentFile: meta.agentFile ?? null,
      agentPrompt: '',
      promptHints: typeof meta.promptHints === 'string' ? meta.promptHints : '',
      tools: [],
      config: { ...(mn.config || {}) },
      model: mn.model || undefined,
      effort: mn.effort || undefined,
      fanOut: !!mn.fanOut,
      subagentModel: mn.subagentModel || '',
      subagentEffort: mn.subagentEffort || '',
      askQuestions: !!mn.askQuestions,
      awaitAll: !!mn.awaitAll,
      ...(mn.roles && typeof mn.roles === 'object' && Object.keys(mn.roles).length ? { roles: mn.roles } : {}),
      ...(mn.wanted && typeof mn.wanted === 'object' ? { wanted: mn.wanted } : {}),
      ...(typeof mn.engine === 'string' && mn.engine ? { engine: mn.engine } : {}),
      ...('modelSource' in mn ? { modelSource: mn.modelSource } : {}),
      duplicateKey: false,
    };
  }
  for (const nc of Object.values(nodeCtx)) {
    if (KEYED_KINDS.includes(nc.kind)) nc.duplicateKey = (keyCounts.get(nc.key) || 0) > 1;
  }
  const wires = {};
  for (const w of manifest.graph?.wires || []) {
    if (w.loop) wires[w.id] = { maxCycles: Number.isInteger(w.maxCycles) && w.maxCycles >= 1 ? w.maxCycles : DEFAULT_MAX_CYCLES };
  }
  const agentsByKey = {};
  const agentKeys = new Set();
  for (const nc of Object.values(nodeCtx)) {
    if (nc.kind !== 'agent') continue;
    agentsByKey[nc.key] = nc.meta;
    agentKeys.add(nc.key);
  }
  const scriptsByKey = {};
  const scriptKeys = new Set();
  for (const nc of Object.values(nodeCtx)) {
    if (nc.kind !== 'script') continue;
    scriptsByKey[nc.key] = nc.meta;
    scriptKeys.add(nc.key);
  }
  return { template, ports, loops: classifyLoops(template, ports), nodes: nodeCtx, wires, agentsByKey, agentKeys, scriptsByKey, scriptKeys };
}
