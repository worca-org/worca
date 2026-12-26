import { AsyncLocalStorage } from 'node:async_hooks';
import { runClaude, mockEnabled } from './claude-runner.mjs';
import { runMockSession, mockRestoresCutCost } from './engines/mock-session.mjs';
import { SessionHostError, HOST_MAX_TURNS, HOST_TOOLS_MODE, dispatchIdFor, turnIdFor, dispatchMessage, memberDefinition, hostFlagsFor,
  hostSpawnOpts, sharedTurnOpts } from './engines/session-dispatch.mjs';
import { createTurnDemux, watchdogVerdict } from './engines/session-demux.mjs';
import { createSessionTrace, applyTraceRecord, emptySummary, readTraceSync, reduceTrace } from './session-trace.mjs';
import { priceUsage, usageTokens, reconcileEpoch, estimateMemberUsd } from './session-cost.mjs';
import { listCostRates } from './config.mjs';
import { upstreamKey } from './model-roles.mjs';
import { classifyError } from './recoverable-error.mjs';
import { engineReportsCost } from '../shared/engine-switch.mjs';
import { RECOVERY_MAX_AUTO_ATTEMPTS, markTerminal } from './failure-policy.mjs';
import { sessionHostGuardSettings } from './session-host-guard.mjs';
import { CODEX_RESUME_NOT_FOUND_RE } from './engines/codex.mjs';
import { COPILOT_RESUME_NOT_FOUND_RE } from './engines/copilot.mjs';
import { VANISHED_RE } from './engines/session-errors.mjs';
import { abortError } from './async-util.mjs';

export const SESSION_TRANSPORT = 'turns';
export const HOST_CUT_COST_RESTORED = true;
export const HOST_BUDGET_SUBTYPE = 'error_max_budget_usd';
export { VANISHED_RE };
export const HOST_ROTATE_DISPATCHES = 24;
export const HOST_ROTATE_CONTEXT_TOKENS = 120000;
export const HOST_BUDGET_IS_CUMULATIVE = true;
export const HOST_MAIN_THREAD_GUARD = false;
export const HOST_GUARD_CONTEXT_FIELD = null;
export const SESSION_SHARED_RUNTIME = true;
const CUMULATIVE_COST_ENGINES = new Set(['claude', 'goose']);
const SESSION_SUM_USAGE_ENGINES = new Set(['goose']);
const LOST_CONVERSATION_RES = [VANISHED_RE, CODEX_RESUME_NOT_FOUND_RE, COPILOT_RESUME_NOT_FOUND_RE];
const noTurnResult = (e, turnCounted) => turnCounted && e.isError === true && !(e.numTurns > 0);
export const HOST_DEGRADE_AFTER = RECOVERY_MAX_AUTO_ATTEMPTS;
const BUDGET_FLOOR_USD = 0.01;

export const defaultTransport = (hostOpts) => {
  if (mockEnabled(hostOpts)) return runMockSession(hostOpts);
  if (hostOpts.shared === true) { const o = { ...hostOpts }; delete o.shared; return runClaude(o); }
  return runClaude({ ...hostOpts, rawEvents: true });
};

export const _testing = { onDefinitions: null, onSharedTurn: null };

const WATCHDOG_TEXT = {
  SESSION_HOST_NO_DISPATCH: 'the main agent did not dispatch the step',
  SESSION_HOST_MULTI_DISPATCH: 'the main agent dispatched the step more than once',
  SESSION_HOST_STRAY_TOOL: 'the main agent called a tool itself',
};
const fin = (v) => typeof v === 'number' && Number.isFinite(v);
// Why: A listener or port that throws would fail a finished step, lose cost records or block the queue.
const emitTo = (onEvent, e) => { try { if (typeof onEvent === 'function') onEvent(e); } catch {} };
const decisionOf = (decisions, sid) => (decisions instanceof Map ? decisions.get(sid) : decisions?.[sid]) || null;
const ZERO_TOKENS = () => ({ in: 0, out: 0, cr: 0, cw: 0 });
const addTokens = (a, t) => { for (const k of ['in', 'out', 'cr', 'cw']) a[k] += t[k]; return a; };
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
const tokensOf = (t) => ({ in: fin(t?.in) ? t.in : 0, out: fin(t?.out) ? t.out : 0, cr: fin(t?.cr) ? t.cr : 0, cw: fin(t?.cw) ? t.cw : 0 });
const priced = (model, usage, ratesFor) => { const p = priceUsage(model, usage, { ratesFor }); return fin(p) ? p : 0; };

export class SessionHost {
  constructor({ spec, decision, port, transport, plainRun, limits = {} }) {
    const settings = spec.settings || {};
    this.sid = spec.sid;
    this.members = Array.isArray(spec.members) ? [...spec.members] : [];
    this.settings = settings;
    this.label = settings.label ?? null;
    this.decision = decision;
    this.mode = decision.mode;
    this.degradeReason = decision.mode === 'separate' ? (decision.reason ?? null) : null;
    this.port = port;
    this.transport = transport;
    this.plainRun = plainRun;
    const cutCostRestored = port.mock ? mockRestoresCutCost() : HOST_CUT_COST_RESTORED;
    this.limits = { cutCostRestored, rotateDispatches: HOST_ROTATE_DISPATCHES, rotateContextTokens: HOST_ROTATE_CONTEXT_TOKENS,
      degradeAfter: HOST_DEGRADE_AFTER, mainThreadGuard: HOST_MAIN_THREAD_GUARD, guardField: HOST_GUARD_CONTEXT_FIELD, ...limits };
    this.engine = decision.engine ?? port.engine ?? null;
    this.hostEpoch = 1;
    this.hostSessionId = null;
    this.hostResolvedModel = null;
    this.turns = 0;
    this.dispatches = 0;
    this.epochDispatches = 0;
    this.rotations = 0;
    this.restarts = 0;
    this.attempts = new Map();
    this.consecutiveWatchdog = 0;
    this.lastContextTokens = 0;
    this.lastCumulativeUsd = 0;
    this.epochOpeningUsd = 0;
    this.epochBookedUsd = 0;
    this.epochChecks = [];
    this.openCut = null;
    this.pendingRotate = null;
    this.memberUsdByNode = {};
    this.tokens = ZERO_TOKENS();
    this.activeMs = 0;
    this.lastDispatch = new Map();
    this.plainSessions = new Set();
    this.queue = [];
    this.busy = false;
    this.inflight = null;
    this.closed = false;
    this.closing = null;
    this.closedAs = null;
    this.closeKill = new AbortController();
    this.openedAt = Date.now();
    this.summary = emptySummary({ sid: this.sid, label: this.label, members: this.members });
    this.trace = createSessionTrace({ pipelineDir: port.pipelineDir, sid: this.sid, runId: port.runId ?? null });
  }

  _open() {
    const d = this.decision;
    const s = this.settings;
    this._write('open', { engine: this.engine, mode: d.mode, transport: SESSION_TRANSPORT, hostModel: s.hostModel ?? null,
      hostEffort: s.hostEffort ?? null, members: this.members, label: this.label });
    this._writeMode();
  }

  _writeMode() {
    const d = this.decision;
    this._write('mode', { mode: d.mode, requested: d.requested ?? null, reason: d.reason ?? null, engine: this.engine, transport: SESSION_TRANSPORT });
    if (d.mode === 'separate') this._write('degrade', { from: d.requested ?? 'subagents', to: 'separate', reason: d.reason ?? null });
  }

  _restore(S) {
    let records = [];
    try { records = readTraceSync(this.trace.path).records; } catch { records = []; }
    const traceLost = !records.length;
    if (traceLost) this._open();
    else this.summary = reduceTrace(records);
    const T = this.summary;
    const sEpoch = count(S.hostEpoch);
    const recEpoch = records.reduce((m, r) => Math.max(m, count(r.hostEpoch)), 0);
    const lastSwitch = records.findLast((r) => r.kind === 'rotate' || r.kind === 'restart');
    const tEpoch = Math.max(count(T.hostEpoch), lastSwitch && count(lastSwitch.hostEpoch) === recEpoch ? recEpoch + 1 : 0);
    const epoch = Math.max(sEpoch, tEpoch, 1);
    const sameEpoch = sEpoch === epoch;
    this.hostEpoch = epoch;
    this.hostSessionId = (T.hostEpoch === epoch ? T.hostSessionId : null) ?? (sameEpoch ? S.hostSessionId ?? null : null);
    this.hostResolvedModel = (sameEpoch ? S.hostResolvedModel : null) ?? null;
    this.turns = Math.max(count(S.turns), T.turns);
    this.dispatches = Math.max(count(S.dispatches), T.dispatches);
    this.rotations = Math.max(count(S.rotations), T.rotations);
    this.restarts = Math.max(count(S.restarts), T.restarts);
    for (const [x, n] of Object.entries(S.attempts && typeof S.attempts === 'object' ? S.attempts : {})) if (count(n)) this.attempts.set(x, n);
    const inEpoch = records.filter((r) => r.hostEpoch === epoch);
    const costed = new Set();
    for (const r of records) {
      if (r.kind === 'dispatch' && typeof r.executionId === 'string' && count(r.attempt)) this.attempts.set(r.executionId, Math.max(this.attempts.get(r.executionId) || 0, r.attempt));
      else if (r.kind === 'cost') { this._addMemberUsd(r.nodeId, r.memberUsd); if (typeof r.turnId === 'string') costed.add(r.turnId); }
      else if (r.kind === 'turn_end') { if (fin(r.durationMs)) this.activeMs += r.durationMs; addTokens(this.tokens, tokensOf(r.hostUsage)); }
      else if (r.kind === 'member_done') addTokens(this.tokens, tokensOf(r.tokens));
      else if ((r.kind === 'rotate' || r.kind === 'restart') && r.epochCheck && typeof r.epochCheck === 'object') this.epochChecks.push(r.epochCheck);
    }
    this.epochDispatches = Math.max(inEpoch.filter((r) => r.kind === 'dispatch').length, sameEpoch ? count(S.epochDispatches) : 0);
    const lastEnd = inEpoch.filter((r) => r.kind === 'turn_end' && fin(r.cumulativeUsd)).at(-1);
    this.lastCumulativeUsd = lastEnd ? lastEnd.cumulativeUsd : (sameEpoch && fin(S.lastCumulativeUsd) ? S.lastCumulativeUsd : 0);
    this.lastContextTokens = sameEpoch && fin(S.lastContextTokens) ? S.lastContextTokens : 0;
    this.epochOpeningUsd = this.lastCumulativeUsd;
    // Why: After a crash the snapshot may hold a cut the trace already booked: held again, it is paid twice.
    const held = S.openCut && typeof S.openCut === 'object' ? (Array.isArray(S.openCut.parts) ? S.openCut.parts : [S.openCut]) : [];
    const open = held.filter((p) => p && typeof p === 'object' && !costed.has(p.turnId));
    if (open.length === held.length) this.openCut = held.length ? structuredClone(S.openCut) : null;
    else for (const p of open) this._holdCut(structuredClone(p));
    this.pendingRotate = T.rotations > count(S.rotations) ? null : S.pendingRotate ?? null;
    this.consecutiveWatchdog = count(S.consecutiveWatchdog);
    const opened = Date.parse(T.startedAt ?? '');
    if (fin(opened)) this.openedAt = opened;
    const tail = records.slice(records.findLastIndex((r) => r.kind === 'mode') + 1);
    const ranAt = tail.findIndex((r) => r.kind === 'dispatch');
    const traceDegrade = ranAt >= 0 ? tail.slice(ranAt).findLast((r) => r.kind === 'degrade') ?? null : null;
    const degraded = (S.mode === 'separate' || !!traceDegrade) && this.mode !== 'separate';
    if (degraded) {
      this.mode = 'separate';
      this.degradeReason = (S.mode === 'separate' ? S.degradeReason : traceDegrade?.reason) ?? null;
    }
    if (S.engine != null && this.engine != null && S.engine !== this.engine) {
      this.mode = this.decision.mode;
      this.degradeReason = this.decision.mode === 'separate' ? (this.decision.reason ?? null) : null;
      this.consecutiveWatchdog = 0;
      this.pendingRotate = null;
      this._bookOpenCut(S.engine);
      this._restart('engine-switch');
      if (!traceLost) this._writeMode();
      return;
    }
    this._write('resume', { after: S.status === 'paused' ? 'pause' : 'crash' });
    if (degraded && traceLost) this._write('degrade', { from: this.decision.mode, to: 'separate', reason: this.degradeReason });
    if (this.decision.mode === 'separate' && S.mode !== 'separate') {
      this.mode = 'separate';
      this.degradeReason = this.decision.reason ?? null;
      if (!traceLost) this._writeMode();
    }
    if (this.hostSessionId && fin(this.lastCumulativeUsd)) {
      const afterTurn = lastEnd ? Number(/:(\d+)$/.exec(String(lastEnd.turnId))?.[1] ?? 0) : 0;
      let seeded;
      try { seeded = this.port.seedBaseline?.(this.hostSessionId, this.lastCumulativeUsd, { sid: this.sid, afterTurn }); } catch {}
      if (fin(seeded)) { this.lastCumulativeUsd = seeded; this.epochOpeningUsd = seeded; }
    }
  }

  _write(kind, fields = {}) {
    const rec = this.trace.append(kind, { hostEpoch: this.hostEpoch, hostSessionId: this.hostSessionId, ...fields });
    if (!rec) return null;
    this.summary = applyTraceRecord(this.summary, rec);
    try { this.port.onRecord?.(this.sid, rec, this.summary); } catch {}
    return rec;
  }

  _queued(executionId, queued) {
    try { this.port.onQueue?.(executionId, queued); } catch {}
  }

  _log(level, text, attr) {
    try { this.port.log?.(level, text, attr); } catch {}
  }

  _stamp(executionId, ref) {
    try { this.port.stampRow?.(executionId, ref); } catch {}
  }

  // Why: Call this before the row is saved: a crash after a late snapshot books a carried cut twice.
  _saveSnapshot() {
    try { this.port.saveSnapshot?.(this.sid, this.snapshot()); } catch {}
  }

  _book(b) {
    const own = this.engine !== (this.port.engine ?? null) ? { engine: this.engine } : {};
    try { return this.port.bookTurn({ ...b, ...own }) || null; } catch (err) {
      this._log('warn', `session ${this.sid}: booking ${b.turnId} failed: ${err?.message || err}`, { session: this.sid });
      return null;
    }
  }

  run(opts, member) {
    const o = opts || {};
    const m = member || {};
    if (o.signal?.aborted) return Promise.reject(abortError());
    if (this.closed) return Promise.reject(this._refusal());
    if (this.mode === 'separate') return this._plain(o, m);
    return new Promise((resolve, reject) => {
      // Why: Run in the caller's own async context, or the spawn is watched as the previous member's process.
      const entry = { opts: o, member: m, enqueuedAt: Date.now(), resolve, reject, onAbort: null, waited: false, inCaller: AsyncLocalStorage.snapshot() };
      if (o.signal) {
        entry.onAbort = () => {
          const i = this.queue.indexOf(entry);
          if (i < 0) return;
          this.queue.splice(i, 1);
          if (entry.waited) this._queued(m.executionId, false);
          reject(abortError());
        };
        o.signal.addEventListener('abort', entry.onAbort, { once: true });
      }
      this.queue.push(entry);
      if (this.busy) { entry.waited = true; this._queued(m.executionId, true); }
      this._pump();
    });
  }

  _pump() {
    if (this.busy) return;
    if (this.mode === 'separate') { this._drainPlain(); return; }
    const entry = this.queue.shift();
    if (!entry) return;
    this.busy = true;
    if (entry.onAbort) entry.opts.signal.removeEventListener('abort', entry.onAbort);
    if (entry.waited) this._queued(entry.member.executionId, false);
    const queueMs = Date.now() - entry.enqueuedAt;
    this.inflight = Promise.resolve()
      .then(() => entry.inCaller(() => this._dispatch(entry.opts, entry.member, { queueMs, waited: entry.waited })))
      .then((value) => ({ value }), (error) => ({ error, failed: true }))
      .then((r) => {
        this.busy = false;
        this.inflight = null;
        if (r.failed) entry.reject(r.error); else entry.resolve(r.value);
        this._pump();
      });
  }

  _drainPlain() {
    for (const entry of this.queue.splice(0)) {
      if (entry.onAbort) entry.opts.signal.removeEventListener('abort', entry.onAbort);
      if (entry.waited) this._queued(entry.member.executionId, false);
      Promise.resolve()
        .then(() => entry.inCaller(() => {
          if (entry.opts.signal?.aborted) throw abortError();
          if (this.closed) throw this._refusal();
          if (entry.waited) this.port.checkCostLimits?.();
          return this._plain(entry.opts, entry.member);
        }))
        .then(entry.resolve, entry.reject);
    }
  }

  keepPlainSession(id) {
    if (typeof id === 'string' && id) this.plainSessions.add(id);
  }

  resumesPlain(id) {
    return typeof id === 'string' && this.plainSessions.has(id);
  }

  _plain(opts, member) {
    this.lastDispatch.delete(String(member.executionId));
    const own = this.resumesPlain(opts.resumeSessionId);
    const onEvent = (e) => {
      if (e?.type === 'session' && typeof e.sessionId === 'string' && e.sessionId) this.plainSessions.add(e.sessionId);
      return opts.onEvent?.(e);
    };
    return this.plainRun({ ...opts, resumeSessionId: own ? opts.resumeSessionId : undefined, onEvent });
  }

  async _dispatch(opts, member, { queueMs, waited = false }) {
    if (opts.signal?.aborted) throw abortError();
    if (this.closed) throw this._refusal();
    if (waited) this.port.checkCostLimits?.();
    if (this.mode === 'separate') return this._plain(opts, member);
    if (this.mode !== 'shared') this._rotateIfDue();
    try {
      return await this._turn(opts, member, { queueMs });
    } catch (err) {
      const retry = err instanceof SessionHostError ? { SESSION_HOST_CAP: 'cap', SESSION_HOST_VANISHED: 'vanished' }[err.code] : null;
      if (!retry) throw err;
      if (opts.signal?.aborted) throw abortError();
      if (this.closed) throw this._refusal();
      this.port.checkCostLimits?.();
      if (retry === 'cap') this._rotate('cap');
      else this._restart('vanished');
      return this._turn(opts, member, { retry });
    }
  }

  _rotateIfDue() {
    const reason = this.pendingRotate ? 'cap'
      : this.epochDispatches >= this.limits.rotateDispatches ? 'dispatches'
        : this.lastContextTokens >= this.limits.rotateContextTokens ? 'context' : null;
    if (reason) this._rotate(reason);
  }

  _closeEpoch() {
    this._bookOpenCut();
    const epochCheck = this._epochCheck();
    this.epochChecks.push(epochCheck);
    return epochCheck;
  }

  _newEpoch() {
    this.hostEpoch += 1;
    this.hostSessionId = null;
    this.epochDispatches = 0;
    this.lastContextTokens = 0;
    this.lastCumulativeUsd = 0;
    this.epochOpeningUsd = 0;
    this.epochBookedUsd = 0;
  }

  _rotate(reason) {
    const epochCheck = this._closeEpoch();
    this._write('rotate', { reason, fromSessionId: this.hostSessionId, fromEpoch: this.hostEpoch, dispatches: this.epochDispatches,
      contextTokens: this.lastContextTokens, epochCheck });
    this._newEpoch();
    this.rotations += 1;
    this.pendingRotate = null;
  }

  _restart(reason) {
    const epochCheck = this._closeEpoch();
    this._write('restart', { reason, fromSessionId: this.hostSessionId, engine: this.engine, transport: SESSION_TRANSPORT, epochCheck });
    this._newEpoch();
    this.restarts += 1;
  }

  _degrade(reason) {
    const from = this.mode;
    this.mode = 'separate';
    this.degradeReason = reason;
    this._bookOpenCut();
    this._write('degrade', { from, to: 'separate', reason });
  }

  _nextAttempt(executionId) {
    const n = (this.attempts.get(executionId) || 0) + 1;
    this.attempts.set(executionId, n);
    return n;
  }

  _maxBudgetUsd(models) {
    let remaining = null;
    try { remaining = this.port.remainingBudgetUsd?.({ models }) ?? null; } catch { remaining = null; }
    if (!fin(remaining)) return null;
    const cutGap = (this.openCut?.parts || []).reduce((a, p) => a + (fin(p?.cutListUsd) && fin(p?.cutUsd) ? p.cutListUsd - p.cutUsd : 0), 0);
    return Math.max(BUDGET_FLOOR_USD, remaining + (HOST_BUDGET_IS_CUMULATIVE ? this.lastCumulativeUsd + cutGap : 0));
  }

  _mainThreadGuard() {
    const field = this.limits.guardField;
    return this.limits.mainThreadGuard && field && HOST_TOOLS_MODE === 'union' ? sessionHostGuardSettings({ field }) : null;
  }

  async _turn(opts, member, { queueMs = 0, retry = null } = {}) {
    if (this.mode === 'shared') return this._sharedTurn(opts, member, { queueMs });
    const executionId = String(member.executionId);
    const nodeId = member.nodeId ?? null;
    const label = member.label || nodeId || executionId;
    const attr = { nodeId, executionId, session: this.sid };
    const attempt = this._nextAttempt(executionId);
    const turnId = turnIdFor(this.sid, ++this.turns);
    const dispatchId = dispatchIdFor(executionId, attempt);
    const flags = hostFlagsFor({ settings: this.settings, firstMemberModel: this.decision.firstMemberModel ?? null, member });
    const resume = this.hostSessionId;
    this.dispatches += 1;
    this.epochDispatches += 1;
    this.lastDispatch.set(executionId, { dispatchId, nodeId });
    const { agentType, definitions } = memberDefinition(opts, { executionId, attempt, label });
    const definition = definitions[agentType];
    try { _testing.onDefinitions?.(definitions, opts, member); } catch {}
    const maxBudgetUsd = definition.model || flags.model ? this._maxBudgetUsd([flags.model, this.hostResolvedModel, definition.model].filter(Boolean)) : null;
    this._write('turn_start', { turnId, resume: !!resume, maxTurns: HOST_MAX_TURNS, maxBudgetUsd, hostModel: flags.model ?? null,
      hostEffort: flags.effort ?? null });
    this._write('dispatch', { turnId, dispatchId, executionId, nodeId, attempt, agentType,
      cold: attempt > 1 || !!opts.resumeSessionId || !!opts.coldRedispatch, queueMs });

    const started = Date.now();
    const turnAbort = new AbortController();
    const signal = AbortSignal.any([...(opts.signal ? [opts.signal] : []), turnAbort.signal, this.closeKill.signal]);
    const emit = (e) => emitTo(opts.onEvent, e);
    const memberUsage = new Map();
    let memberMsgModel = null;
    let boundId = null;
    const demux = createTurnDemux({
      agentType,
      onMember: (e) => {
        if (e?.type === 'usage' && e.phase === 'message' && (e.parentId ?? null) === null && e.usage) {
          memberUsage.set(e.messageId ?? `n${memberUsage.size}`, e.usage);
          if (typeof e.model === 'string' && e.model) memberMsgModel = e.model;
        }
        emit(e);
      },
      onInit: ({ hostSessionId, model }) => {
        if (hostSessionId) this.hostSessionId = hostSessionId;
        if (model) this.hostResolvedModel = model;
      },
      onBind: (id) => {
        boundId = id;
        this._write('member_bound', { turnId, dispatchId, memberAgentId: id });
        this._stamp(executionId, { sid: this.sid, hostEpoch: this.hostEpoch, hostSessionId: this.hostSessionId, turnId, dispatchId, attempt, memberAgentId: id });
        emit({ type: 'subagent', event: 'spawn', toolUseId: id, subagentType: agentType, label, memberOf: this.sid });
        emit({ type: 'session', init: true, model: definition.model ?? null, sessionId: this.hostSessionId });
      },
      onMemberDone: (x) => {
        this._write('member_done', { turnId, dispatchId, memberAgentId: boundId, memberTranscriptId: x.agentId, tokens: x.usage ? usageTokens(x.usage) : null,
          resolvedModel: x.resolvedModel, durationMs: x.durationMs, isError: x.isError, ...(x.isError ? { errorClass: classifyError(x.errorText || '') } : {}) });
        emit({ type: 'subagent', event: x.isError ? 'error' : 'finish', toolUseId: boundId, ...(x.resolvedModel ? { resolvedModel: x.resolvedModel } : {}) });
        const requested = definition.model ?? null;
        if (requested && x.resolvedModel && upstreamKey(x.resolvedModel) !== upstreamKey(requested)) {
          this._write('watchdog', { turnId, dispatchId, code: 'model-mismatch', level: 'warn', detail: { requested, resolved: x.resolvedModel } });
          this._log('warn', `${label} asked for ${requested} but ran on ${x.resolvedModel}`, attr);
          emit({ type: 'session', init: true, model: x.resolvedModel });
        } else if (!requested && x.resolvedModel) {
          emit({ type: 'session', init: true, model: x.resolvedModel });
        }
      },
      onHostText: (t) => this._log('info', t, attr),
      onViolation: () => turnAbort.abort(),
      onWarn: (w) => this._onWarn(w, { turnId, dispatchId, label, attr }),
    });

    let hostOpts = hostSpawnOpts(opts, { hostSessionId: resume, hostModel: flags.model, hostEffort: flags.effort, definitions, maxBudgetUsd,
      hostToolsMode: HOST_TOOLS_MODE, mainThreadGuard: this._mainThreadGuard(), dispatchText: dispatchMessage({ agentType, label }) });
    if (hostOpts.modelEnv && Object.hasOwn(hostOpts.modelEnv, 'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS')) {
      hostOpts = { ...hostOpts, modelEnv: { ...hostOpts.modelEnv, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' } };
    }
    let err = null;
    try { await this.transport({ ...hostOpts, signal, onEvent: (e) => demux.feed(e) }); } catch (e) { err = e; }
    const facts = demux.facts();
    const durationMs = Date.now() - started;
    const r = facts.result;
    const done = facts.done;
    const killed = turnAbort.signal.aborted;

    let outcome;
    let verdict = null;
    const cutByClose = this.closeKill.signal.aborted && !opts.signal?.aborted;
    if (opts.signal?.aborted || cutByClose) outcome = 'abort';
    else if (done && !done.isError) outcome = 'accept';
    else if (r?.subtype === HOST_BUDGET_SUBTYPE) outcome = 'budget';
    else if (r?.subtype === 'error_max_turns') {
      outcome = 'watchdog';
      verdict = { code: 'SESSION_HOST_NO_DISPATCH', detail: { maxTurns: HOST_MAX_TURNS } };
    } else if (facts.violation) outcome = 'watchdog';
    else if (done?.isError && (!err || killed)) outcome = facts.capRefused ? 'cap' : 'member-error';
    else if (err && resume && !facts.sawInit && VANISHED_RE.test([err.message, err.stream, ...facts.said].join('\n'))) outcome = 'vanished';
    else if (err) outcome = 'adapter';
    else outcome = watchdogVerdict(facts) ? 'watchdog' : 'accept';
    const flagged = facts.afterDone.length > 0 || (outcome === 'accept' && !!facts.violation);
    const exit = {
      abort: 'aborted',
      accept: flagged ? 'violation' : err ? 'error' : 'ok',
      budget: 'budget',
      watchdog: r?.subtype === 'error_max_turns' ? 'max_turns' : killed ? 'violation' : 'ok',
      cap: err ? 'error' : 'ok',
      'member-error': err ? 'error' : 'ok',
      vanished: 'error',
      adapter: 'error',
    }[outcome];

    if (outcome === 'accept' || outcome === 'member-error') {
      for (const v of [outcome === 'accept' ? facts.violation : null, ...facts.afterDone].filter(Boolean)) {
        this._write('watchdog', { turnId, dispatchId, code: v.code, level: 'warn', detail: v.detail || {} });
        this._log('warn', `${label}: ${v.code} after the step's own result`, attr);
      }
    }
    if (outcome === 'watchdog') {
      verdict ??= facts.violation || watchdogVerdict(facts);
      this._write('watchdog', { turnId, dispatchId, code: verdict.code, level: 'error', detail: verdict.detail || {} });
    }
    if (outcome === 'cap') {
      this._write('watchdog', { turnId, dispatchId, code: 'SESSION_HOST_CAP', level: retry ? 'error' : 'warn', detail: { capRefused: true } });
    }

    const hostModel = this.hostResolvedModel || flags.model || null;
    const memberModel = done?.resolvedModel || definition.model || memberMsgModel || hostModel;
    const hostUsage = r?.usage ?? facts.hostUsage;
    const fromEvents = ZERO_TOKENS();
    for (const u of memberUsage.values()) addTokens(fromEvents, usageTokens(u));
    const memberSpent = done?.usage ?? (memberUsage.size ? fromEvents : null);
    let booking = null;
    let cutNow = null;
    const unpricedResult = !!r && !fin(r.cumulativeUsd) && engineReportsCost(this.engine);
    if (r && !unpricedResult) {
      booking = this._book({ sid: this.sid, hostEpoch: this.hostEpoch, hostSessionId: this.hostSessionId, turnId, dispatchId, stepKey: executionId, nodeId,
        cumulativeUsd: r.cumulativeUsd ?? NaN, hostUsage, hostModel, memberUsage: memberSpent, memberModel,
        investigators: facts.investigators, hookUsd: facts.hookUsd, carried: this.openCut });
    } else if (r || facts.sawInit) {
      const memberCut = memberSpent ?? fromEvents;
      const cutPrice = (ratesFor) => {
        const m = estimateMemberUsd({ memberUsage: memberCut, memberModel, investigators: facts.investigators, ratesFor });
        return (fin(m) ? m : 0) + priced(hostModel, hostUsage, ratesFor);
      };
      const cutTokens = addTokens(usageTokens(memberCut), usageTokens(hostUsage));
      for (const i of facts.investigators) addTokens(cutTokens, usageTokens(i.usage));
      const cut = { turnId, dispatchId, executionId, nodeId, cutUsd: cutPrice(), cutListUsd: cutPrice(listCostRates), cutTokens };
      if (this.limits.cutCostRestored || r) this._holdCut(cut);
      else cutNow = cut;
    }
    if (fin(r?.cumulativeUsd)) this.lastCumulativeUsd = r.cumulativeUsd;
    if (facts.lastHostUsage) this.lastContextTokens = facts.lastHostUsage.in + facts.lastHostUsage.cr + facts.lastHostUsage.cw;
    this.activeMs += durationMs;
    addTokens(this.tokens, usageTokens(hostUsage));
    if (memberSpent) addTokens(this.tokens, usageTokens(memberSpent));
    for (const i of facts.investigators) addTokens(this.tokens, usageTokens(i.usage));
    this._write('turn_end', { turnId, cumulativeUsd: r?.cumulativeUsd ?? null, deltaUsd: booking?.deltaUsd ?? null, hostUsage: usageTokens(hostUsage),
      hostModel: this.hostResolvedModel, numTurns: r?.numTurns ?? null, durationMs: r?.durationMs ?? durationMs, exit, subtype: r?.subtype ?? null });
    if (cutNow) this._bookCut(cutNow);
    if (booking) this._writeBooking(booking, { turnId, dispatchId, executionId, nodeId });
    if (outcome === 'watchdog') this.consecutiveWatchdog += 1;
    else if (outcome === 'accept' || outcome === 'member-error') this.consecutiveWatchdog = 0;
    // Why: stampRow persists the run: with the old snapshot, a crash would book a carried cut a second time.
    this._saveSnapshot();
    this._stamp(executionId, { sid: this.sid, hostEpoch: this.hostEpoch, hostSessionId: this.hostSessionId, turnId, dispatchId, attempt,
      memberAgentId: boundId, memberTranscriptId: done?.agentId ?? null, costSource: booking?.costSource ?? null });

    switch (outcome) {
      case 'abort': throw cutByClose ? this._refusal() : err?.name === 'AbortError' ? err : abortError();
      case 'accept':
        if (err) this._log('warn', 'the main agent failed after the step finished; the step is kept', attr);
        emit({ type: 'result', text: done.report, sessionBooked: true });
        return { text: done.report, exitCode: 0 };
      case 'member-error':
        throw Object.assign(new Error(done.errorText || 'the step failed'), { errorClass: classifyError(done.errorText || '') });
      case 'watchdog': {
        const e = new SessionHostError(verdict.code, WATCHDOG_TEXT[verdict.code] || 'the main agent did not dispatch as told', verdict.detail || {});
        if (this.consecutiveWatchdog >= this.limits.degradeAfter && this.mode !== 'separate') this._degrade('the main agent did not dispatch');
        throw e;
      }
      case 'budget':
        this.port.checkCostLimits?.();
        throw new SessionHostError('SESSION_HOST_BUDGET', 'the host turn reached its budget', { maxBudgetUsd });
      case 'cap':
        throw new SessionHostError('SESSION_HOST_CAP', 'the session reached its sub-agent cap', { capRefused: true });
      case 'vanished':
        throw new SessionHostError('SESSION_HOST_VANISHED', 'the host session was not found', { hostSessionId: resume });
      case 'adapter':
      default:
        if (err && err.errorClass == null && done?.isError) err.errorClass = classifyError(done.errorText || '');
        throw err;
    }
  }

  _writeBooking(booking, { turnId, dispatchId, executionId, nodeId }) {
    if (booking.carried && this.openCut) {
      const c = this.openCut;
      this.openCut = null;
      const shares = Array.isArray(booking.carried.parts) ? booking.carried.parts : [{ usd: booking.carried.usd }];
      (c.parts || [c]).forEach((p, i) => {
        const usd = shares[i]?.usd ?? null;
        this._write('cost', { turnId: p.turnId, dispatchId: p.dispatchId, executionId: p.executionId, nodeId: p.nodeId, memberUsd: usd,
          hostOverheadUsd: null, costSource: 'harness', overridden: shares[i]?.overridden === true, carriedBy: turnId });
        this._addMemberUsd(p.nodeId, usd);
      });
    }
    this._write('cost', { turnId, dispatchId, executionId, nodeId, memberUsd: booking.memberUsd, hostOverheadUsd: booking.hostOverheadUsd,
      costSource: booking.costSource, hostPriced: booking.hostPriced, overridden: booking.overridden });
    this._addMemberUsd(nodeId, booking.memberUsd);
    this.epochBookedUsd += this._harnessPart(booking);
    const rc = booking.reconcile || { ok: true, checks: [] };
    this._write('reconcile', { turnId, dispatchId, ok: rc.ok !== false, checks: Array.isArray(rc.checks) ? rc.checks : [] });
  }

  async _sharedTurn(opts, member, { queueMs = 0 } = {}) {
    const executionId = String(member.executionId);
    const nodeId = member.nodeId ?? null;
    const attempt = this._nextAttempt(executionId);
    const turnId = turnIdFor(this.sid, ++this.turns);
    const dispatchId = dispatchIdFor(executionId, attempt);
    const resume = this.hostSessionId;
    this.dispatches += 1;
    this.epochDispatches += 1;
    this.lastDispatch.set(executionId, { dispatchId, nodeId });
    this._write('turn_start', { turnId, resume: !!resume, maxTurns: null, maxBudgetUsd: null, hostModel: null, hostEffort: null });
    this._write('dispatch', { turnId, dispatchId, executionId, nodeId, attempt, agentType: null,
      cold: attempt > 1 || !!opts.resumeSessionId || !!opts.coldRedispatch, queueMs });

    const started = Date.now();
    const signal = AbortSignal.any([...(opts.signal ? [opts.signal] : []), this.closeKill.signal]);
    const ref = () => ({ sid: this.sid, hostEpoch: this.hostEpoch, hostSessionId: this.hostSessionId, turnId, dispatchId, attempt });
    const usage = new Map();
    const inv = new Map();
    let msgModel = null;
    let got = null;
    let named = false;
    let answered = false;
    const said = [];
    const turnCounted = this._turnCountingEngine();
    const onEvent = (e) => {
      if (!e || typeof e !== 'object') return;
      if (['usage', 'text', 'tool'].includes(e.type) || (e.type === 'session' && e.init === true) || (e.type === 'result' && !noTurnResult(e, turnCounted))) answered = true;
      if (e.type === 'result') { got = e; return; }
      if (e.type === 'session' && typeof e.sessionId === 'string' && e.sessionId) {
        if (!named || e.sessionId !== this.hostSessionId) {
          const fresh = e.sessionId !== this.hostSessionId;
          named = true;
          this.hostSessionId = e.sessionId;
          if (fresh) this._saveSnapshot();
          this._stamp(executionId, { ...ref(), memberAgentId: null });
        }
      } else if (e.type === 'usage' && e.phase === 'message' && e.usage && e.total !== true) {
        if ((e.parentId ?? null) !== null) inv.set(e.messageId ?? `n${inv.size}`, { resolvedModel: e.model ?? null, usage: e.usage });
        else {
          usage.set(e.messageId ?? `n${usage.size}`, e.usage);
          if (typeof e.model === 'string' && e.model) msgModel = e.model;
        }
      } else if ((e.type === 'log' || e.type === 'stderr') && typeof e.text === 'string' && said.length < 20) said.push(e.text.slice(0, 500));
      emitTo(opts.onEvent, e);
    };
    const turnOpts = sharedTurnOpts(opts, { hostSessionId: resume });
    try { _testing.onSharedTurn?.(turnOpts, opts, member); } catch {}
    let err = null;
    let out = null;
    try { out = await this.transport({ ...turnOpts, signal, onEvent }); } catch (e) { err = e; }
    const durationMs = Date.now() - started;
    const cutByClose = this.closeKill.signal.aborted && !opts.signal?.aborted;
    const aborted = !!opts.signal?.aborted || cutByClose;
    const lostText = err ? [err.message, err.stream, ...said, ...(Array.isArray(got?.errors) ? got.errors : [])].join('\n') : '';
    const vanished = !aborted && !!err && !!resume && !answered && LOST_CONVERSATION_RES.some((re) => re.test(lostText));
    const r = got && !noTurnResult(got, turnCounted) ? got : null;

    const usd = fin(r?.costUsd) ? r.costUsd : null;
    const cumulative = this._cumulativeEngine();
    const memberModel = opts.model || msgModel || null;
    const fromEvents = ZERO_TOKENS();
    for (const u of usage.values()) addTokens(fromEvents, usageTokens(u));
    const own = r?.usage && !SESSION_SUM_USAGE_ENGINES.has(this.engine) ? r.usage : null;
    const spent = own ?? (usage.size ? fromEvents : null);
    const price = (ratesFor) => estimateMemberUsd({ memberUsage: spent, memberModel, investigators: [...inv.values()], ratesFor });
    const bridged = fin(this.port.bridgeUsd?.(executionId));
    const cutUsd = answered && !bridged && (!r || (usd === null && engineReportsCost(this.engine))) ? price() : NaN;
    let booking = null;
    let cutNow = null;
    if (fin(cutUsd)) {
      const listUsd = price(listCostRates);
      const cut = { turnId, dispatchId, executionId, nodeId, cutUsd, cutListUsd: listUsd, cutTokens: usageTokens(spent ?? fromEvents) };
      if (cumulative && fin(listUsd) && (this.limits.cutCostRestored || r)) this._holdCut(cut);
      else cutNow = cut;
    } else if (r || bridged) {
      booking = this._book({ sid: this.sid, hostEpoch: this.hostEpoch, hostSessionId: this.hostSessionId, turnId, dispatchId, stepKey: executionId, nodeId,
        shared: true, ...(cumulative ? { cumulativeUsd: usd ?? NaN, carried: this.openCut } : { turnUsd: usd ?? NaN }), hostUsage: null, hostModel: null,
        memberUsage: own, memberModel, investigators: [], hookUsd: null });
    }
    if (usd !== null) this.lastCumulativeUsd = cumulative ? usd : this.lastCumulativeUsd + usd;
    this.activeMs += durationMs;
    if (spent) addTokens(this.tokens, usageTokens(spent));
    this._write('turn_end', { turnId, cumulativeUsd: cumulative ? usd : null, deltaUsd: booking?.deltaUsd ?? null, hostUsage: usageTokens(null),
      hostModel: null, numTurns: r?.numTurns ?? null, durationMs: r?.durationMs ?? durationMs, exit: aborted ? 'aborted' : err ? 'error' : 'ok',
      subtype: r?.subtype ?? null });
    if (cutNow) this._bookCut(cutNow);
    if (booking) this._writeBooking(booking, { turnId, dispatchId, executionId, nodeId });
    this._saveSnapshot();
    this._stamp(executionId, { ...ref(), memberAgentId: null, memberTranscriptId: null, costSource: booking?.costSource ?? null });
    if (r) {
      const booked = { ...r, sessionBooked: true };
      delete booked.costUsd;
      delete booked.cumulativeCost;
      emitTo(opts.onEvent, booked);
    }
    if (aborted) throw cutByClose ? this._refusal() : err?.name === 'AbortError' ? err : abortError();
    if (vanished) throw new SessionHostError('SESSION_HOST_VANISHED', 'the host session was not found', { hostSessionId: resume });
    if (err) throw err;
    return out;
  }

  _cumulativeEngine() {
    return this.port.mock === true || CUMULATIVE_COST_ENGINES.has(this.engine ?? 'claude');
  }

  _turnCountingEngine() {
    return this.port.mock === true || (this.engine ?? 'claude') === 'claude';
  }

  _onWarn(w, { turnId, dispatchId, label, attr }) {
    this._write('watchdog', { turnId, dispatchId, code: w.code, level: 'warn', detail: w.detail || {} });
    this._log('warn', `${label}: ${w.code}`, attr);
    if (w.code === 'member-cap-refused') this.pendingRotate = 'cap';
  }

  _addMemberUsd(nodeId, usd) {
    if (!fin(usd) || nodeId == null) return;
    this.memberUsdByNode[nodeId] = (this.memberUsdByNode[nodeId] ?? 0) + usd;
  }

  _harnessPart(b) {
    const carriedOverridden = (b.carried?.parts || []).some((p) => p?.overridden === true);
    if (b.costSource === 'harness' && !b.overridden && !carriedOverridden) {
      return [b.memberUsd, b.hostOverheadUsd, b.carried?.usd].reduce((a, x) => a + (fin(x) ? x : 0), 0);
    }
    return fin(b.deltaUsd) ? b.deltaUsd : 0;
  }

  _epochCheck() {
    return reconcileEpoch({ epoch: this.hostEpoch, openingUsd: this.epochOpeningUsd, lastCumulativeUsd: this.lastCumulativeUsd, bookedHarnessUsd: this.epochBookedUsd });
  }

  _holdCut(cut) {
    const o = this.openCut;
    this.openCut = o ? { ...o, cutUsd: o.cutUsd + cut.cutUsd, cutListUsd: (o.cutListUsd ?? o.cutUsd) + cut.cutListUsd,
      cutTokens: addTokens({ ...o.cutTokens }, cut.cutTokens), parts: [...(o.parts || [o]), cut] } : { ...cut, parts: [cut] };
  }

  _bookCut(cut, cutEngine = null) {
    this._saveSnapshot();
    const booking = this._book({ sid: this.sid, hostEpoch: this.hostEpoch, hostSessionId: this.hostSessionId, turnId: cut.turnId, dispatchId: cut.dispatchId,
      stepKey: cut.executionId, nodeId: cut.nodeId, cutEstimateUsd: cut.cutUsd, ...(cutEngine ? { cutEngine } : {}) });
    this._write('cost', { turnId: cut.turnId, dispatchId: cut.dispatchId, executionId: cut.executionId, nodeId: cut.nodeId,
      memberUsd: booking?.memberUsd ?? null, hostOverheadUsd: booking?.hostOverheadUsd ?? null, costSource: booking?.costSource ?? 'estimate', cut: true });
    this._addMemberUsd(cut.nodeId, booking?.memberUsd);
  }

  _bookOpenCut(cutEngine = null) {
    if (!this.openCut) return;
    const c = this.openCut;
    this.openCut = null;
    for (const p of c.parts || [c]) this._bookCut(p, cutEngine);
  }

  noteVerdict(executionId, { verdict = 'none', issues = 0 } = {}) {
    if (this.closed) return;
    const last = this.lastDispatch.get(executionId);
    if (!last) return;
    this._write('verdict', { dispatchId: last.dispatchId, executionId, nodeId: last.nodeId, verdict,
      issues: Array.isArray(issues) ? issues.length : (Number.isFinite(issues) ? issues : 0) });
  }

  snapshot() {
    return {
      sid: this.sid, mode: this.mode, degradeReason: this.degradeReason, engine: this.engine, hostEpoch: this.hostEpoch,
      hostSessionId: this.hostSessionId, hostResolvedModel: this.hostResolvedModel, turns: this.turns, dispatches: this.dispatches,
      epochDispatches: this.epochDispatches, rotations: this.rotations, restarts: this.restarts,
      attempts: Object.fromEntries(this.attempts), consecutiveWatchdog: this.consecutiveWatchdog, lastContextTokens: this.lastContextTokens,
      lastCumulativeUsd: this.lastCumulativeUsd, epochOpeningUsd: this.epochOpeningUsd, openCut: this.openCut ? structuredClone(this.openCut) : null,
      status: this.summary.status, pendingRotate: this.pendingRotate,
    };
  }

  close(outcome) {
    this.closing ??= this._close(outcome);
    return this.closing;
  }

  _refusal() {
    if (this.closedAs === 'paused') return Object.assign(new Error('paused'), { name: 'PauseError' });
    return markTerminal(abortError());
  }

  async _close(outcome) {
    this.closed = true;
    this.closedAs = outcome;
    for (const entry of this.queue.splice(0)) {
      if (entry.onAbort) entry.opts.signal.removeEventListener('abort', entry.onAbort);
      if (entry.waited) this._queued(entry.member.executionId, false);
      entry.reject(this._refusal());
    }
    if (outcome === 'paused') this.closeKill.abort();
    await this.inflight;
    if (outcome === 'paused') {
      const c = this.openCut;
      this._write('pause', { reason: 'pause', ...(c ? { turnId: c.turnId, dispatchId: c.dispatchId, cutTokens: c.cutTokens } : {}) });
    } else {
      this._bookOpenCut();
      const epochChecks = [...this.epochChecks, ...(this.epochDispatches ? [this._epochCheck()] : [])];
      const turnChecksOk = this.summary.reconciled;
      this._write('close', { status: outcome, costUsd: this.summary.costUsd, memberUsd: Object.keys(this.memberUsdByNode).length ? { ...this.memberUsdByNode } : null,
        hostOverheadUsd: this.summary.hostOverheadUsd, turns: this.turns, dispatches: this.dispatches, rotations: this.rotations,
        restarts: this.restarts, wallMs: Date.now() - this.openedAt, activeMs: this.activeMs, tokens: { ...this.tokens },
        reconciled: turnChecksOk && epochChecks.every((c) => c.ok !== false), epochChecks });
    }
    await this.trace.close();
  }
}

export function createSessionHosts({ specs = [], decisions = null, port, transport = defaultTransport, plainRun = runClaude, restore = null, limits = {} } = {}) {
  const hosts = new Map();
  const byNode = new Map();
  for (const spec of Array.isArray(specs) ? specs : []) {
    if (!spec || typeof spec.sid !== 'string') continue;
    const decision = decisionOf(decisions, spec.sid)
      || { mode: 'separate', requested: spec.settings?.mode ?? null, reason: 'no run-start decision', firstMemberModel: null };
    const host = new SessionHost({ spec, decision, port, transport, plainRun, limits });
    hosts.set(spec.sid, host);
    for (const id of host.members) byNode.set(id, host);
    const snap = restore && typeof restore === 'object' ? restore[spec.sid] : null;
    if (snap && typeof snap === 'object') host._restore(snap);
    else host._open();
  }
  return {
    hosts,
    hostFor(nodeId, { slice = null, role = null } = {}) {
      if (slice || role) return null;
      const h = byNode.get(nodeId);
      return h && h.decision.mode !== 'separate' ? h : null;
    },
    sidOf: (nodeId) => byNode.get(nodeId)?.sid ?? null,
    modeOf: (nodeId) => byNode.get(nodeId)?.mode ?? null,
    noteVerdict(executionId, v) {
      for (const h of hosts.values()) if (h.lastDispatch.has(executionId)) { h.noteVerdict(executionId, v); return; }
    },
    snapshot: () => Object.fromEntries([...hosts].map(([sid, h]) => [sid, h.snapshot()])),
    close: async (outcome) => { await Promise.all([...hosts.values()].map((h) => h.close(outcome))); },
  };
}
