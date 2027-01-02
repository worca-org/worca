import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { appendAudit } from '../runs/run-record.mjs';
import { newestPlanPath } from '../runs/artifact-index.mjs';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { inRealFolder } from '../real-folder.mjs';
import {
  nightModeToggleFor, nightModeHereSinceFor, awayPerPerson, personAwayStatus, awayPersonKey,
} from '../settings.mjs';
import { listModels, liveCostRates, estimateCost } from '../config.mjs';
import { awayAnswerCounts, RUN_SWITCH_OPTIONS } from '../../shared/away-mode/labels.mjs';
import { sleepAbortable } from '../recovery-backoff.mjs';
import { REASON } from '../failure-policy.mjs';
import { byActor } from '../identity.mjs';
import { proseHead } from '../ask/redact.mjs';
import { effectiveNightConfig } from './effective.mjs';
import { runAllowed, nightState, decideDelayMs, nightAnchorMs } from './activation.mjs';
import { decideAsk } from './decider.mjs';
import { gateRule, planRule } from './strategies.mjs';
import { PLAN_ASK_KIND } from '../../shared/ask-kinds.mjs';
import { runNightAnalysis, readMemoryText } from './analysis.mjs';
import { resolveDeciderPair } from './decider-model.mjs';
import { countNightDecisions, nightGateCycles, nightSpendSinceUsd, writeNightDecision, nightCounts } from './store.mjs';
import { nightNeverDecides, NIGHT_ACTOR, NIGHT_TOGGLES } from './config.mjs';
import { runsOn } from '../../shared/connections.mjs';
import { autoAnswerPayload } from '../run-text.mjs';
import { ENDED_SET } from '../../shared/run-status.mjs';
import { fmtUsd } from '../../shared/format.mjs';

export function createNightDesk(host) {
  function nightOwnsAuto(q) {
    try {
      const { config } = effectiveNightConfig(host.projectDir);
      return runAllowed({ config, optIn: host._night.optIn, override: host._night.override }) && !nightNeverDecides(config, q);
    } catch { return false; }
  }

  function nightStateNow(config) {
    const owner = host.awayOwner();
    return nightState({ config, toggle: nightModeToggleFor(owner), hereSince: nightModeHereSinceFor(owner), optIn: host._night.optIn, override: host._night.override, now: host._nightClock.now() });
  }

  function nightActiveNow() {
    try {
      const { config } = effectiveNightConfig(host.projectDir);
      return host._nightStateNow(config).active;
    } catch { return false; }
  }

  function nightMayDecideNow(q) {
    try {
      if (host.auto || !host._night) return false;
      const { config } = effectiveNightConfig(host.projectDir);
      if (!host._nightStateNow(config).active || nightNeverDecides(config, q)) return false;
      return host._nightGuardrail(config) === null;
    } catch { return false; }
  }

  function nightLeavesToPerson(q, config) {
    if (host.auto) return false;
    return (q.kind === PLAN_ASK_KIND && planRule(q) === null) || criticalIssuesLeft(q, config) !== null;
  }

  function criticalIssuesLeft(q, config) {
    if (q.kind !== 'gate') return null;
    const g = gateRule({ issues: q.issues || [], extraUsed: gateCyclesUsed(q.wireId) }, config);
    return g.decision === 'wait' ? g.reason : null;
  }

  function gateCyclesUsed(wireId) { return host.pipeline?.id ? nightGateCycles(host.pipeline.id, wireId) : 0; }

  function unattendedGateGuard(q, config) {
    const left = host.auto ? criticalIssuesLeft(q, config) : null;
    return left && { code: 'criticalIssues', detail: `Paused: ${left} at a review loop that used up its rounds. Look at them, then resume. Resuming with --yes accepts them as they are.` };
  }

  function nightArm(q) {
    if (!host._night) return;
    host._nightDisarm();
    if (q) { host._night.q = q; host._night.openedAt = host._nightClock.now(); }
    q = host._night.q;
    if (!q || host.pendingQuestion?.id !== q.id) return;
    try {
      const { config } = effectiveNightConfig(host.projectDir);
      host._night.decidable = !nightNeverDecides(config, q) && !host._nightLeavesToPerson(q, config);
      if (!host._night.decidable) {
        if (host.auto) host._nightAutoFallback(q, `${q.kind} is on the never-decide list`);
        return;
      }
      const st = host.auto ? { eligible: true, active: true, graceOn: false, wakeOn: false } : host._nightStateNow(config);
      const delay = decideDelayMs({ state: st, config, openedAt: host._night.openedAt, now: host._nightClock.now() });
      if (delay == null) return;
      host._night.timer = host._nightClock.setTimeout(() => {
        host._night.timer = null;
        host._nightFire(q.id).catch((err) => host._nightFailed(q, `night decision failed: ${err?.message || err}`));
      }, delay);
    } finally { host._nightPublish(); }
  }

  function nightPublish() {
    if (!host._night) return;
    const snap = host._nightSnapshot();
    if (snap.openedAt === (host.state.night?.openedAt ?? null)) return;
    host.state.night = snap;
    host._emit('state', host.getState());
  }

  function nightFailed(q, why) {
    if (host.pendingQuestion?.id !== q.id) return;
    host._log('night', 'warn', why);
    if (host.auto && host.pendingQuestion?.id === q.id) host._nightAutoFallback(q, why);
  }

  function nightDue(config) {
    if (host.auto) return true;
    const st = host._nightStateNow(config);
    const graceDue = st.graceOn && config.graceMinutes != null && host._nightClock.now() - host._night.openedAt >= config.graceMinutes * 60_000;
    return st.eligible && (st.active || graceDue);
  }

  function nightSignal() {
    const sigs = [host.abort.signal, host.pauseAbort.signal];
    if (host._night?.decideAbort) sigs.push(host._night.decideAbort.signal);
    return AbortSignal.any(sigs);
  }

  function nightCancel(id) {
    if (host._night?.decideAbort && host._night.decidingId === id) host._night.decideAbort.abort();
  }

  function nightDisarm() {
    if (!host._night) return;
    if (host._night.timer != null) host._nightClock.clearTimeout(host._night.timer);
    host._night.timer = null;
  }

  async function nightFire(id) {
    if (host.pendingQuestion?.id !== id || host._night.deciding) return;
    const { config } = effectiveNightConfig(host.projectDir);
    if (!host._nightDue(config)) { host._nightArm(); return; }
    host._night.deciding = true;
    host._night.decidingId = id;
    host._night.decideAbort = new AbortController();
    let outcome;
    try { outcome = await host._nightDecide(host._night.q, config); }
    finally {
      host._night.deciding = false;
      host._night.decidingId = null;
      host._night.decideAbort = null;
      if (host.pendingQuestion && (outcome === 'rearm' || host.pendingQuestion.id !== id) && host._night.q?.id === host.pendingQuestion.id) host._nightArm();
    }
  }

  function nightCount() { return host.pipeline?.id ? countNightDecisions(host.pipeline.id) : host._night.count; }

  async function nightDecide(q, config) {
    host._night.since ??= host._night.openedAt;
    const guard = host._nightGuardrail(config) || unattendedGateGuard(q, config);
    if (guard) {
      host._night.override = 'off';
      host.state.night = host._nightSnapshot();
      const paused = host.state.status === 'running' && host._pauseFor(REASON.NIGHT_GUARDRAIL, null, { label: 'night', detail: guard.detail });
      const rec = host._nightRecord(q, { choice: null, strategy: 'guardrail', flagged: true, guardrail: guard.code, rationale: guard.detail });
      host._emit('night-decision', { id: q.id, kind: q.kind, record: rec });
      if (!paused) {
        if (host.auto) return host._nightAutoFallback(q, `guardrail ${guard.code} and the run could not pause`);
        host._log('night', 'warn', `Away mode limit ${guard.code}: the run could not pause; ${q.id} waits for the user`);
      }
      return;
    }
    const analysis = {};
    const result = await decideAsk(q, {
      config,
      analyze: (qs) => host._nightAnalyze(qs, q, analysis),
      gateCyclesUsed,
      budget: config.spendCapUsd != null ? { spent: host._nightSpentUsd(config), cap: config.spendCapUsd } : null,
      sleep: (ms) => sleepAbortable(ms, host._nightSignal()),
    });
    if (analysis.refused && host.pendingQuestion?.id === q.id) {
      return host.auto ? host._nightAutoFallback(q, 'no model can weigh the options') : undefined;
    }
    if (!result || host.pendingQuestion?.id !== q.id) return;
    const { config: nowConfig } = effectiveNightConfig(host.projectDir);
    if (nightNeverDecides(nowConfig, q) || !host._nightDue(nowConfig)) {
      host._log('night', 'info', `Away mode was switched off while answering ${q.kind} ${q.id}; it waits for the user`);
      return 'rearm';
    }
    let record = result.record;
    if (Number.isFinite(analysis.peakContextTokens)) record = { ...record, meta: { ...(record.meta || {}), reviewPeakContextTokens: analysis.peakContextTokens } };
    if (analysis.model !== undefined) record = { ...record, model: analysis.model, effort: analysis.effort };
    if (analysis.reviewId) {
      record = { ...record, reviewId: analysis.reviewId, reviewStatus: analysis.reviewStatus, costUsd: analysis.costUsd ?? null,
        tokens: analysis.tokens ?? null, ...(analysis.reviewStatus === 'stopped' ? { floorUsd: analysis.floorUsd ?? null } : {}) };
    }
    const askExec = host._nightAskExecution(q);
    if (askExec) record = { ...record, executionId: askExec };
    host._night.decisions.set(q.id, { ...record, kind: q.kind, questionId: q.id });
    let ok;
    try {
      ok = host.answer(q.id, result.payload, NIGHT_ACTOR);
    } catch (err) {
      if (err?.code !== 'INVALID_ANSWER' || q.kind !== 'form') { host._night.decisions.delete(q.id); throw err; }
      record = { ...record, flagged: true, rationale: `${record.rationale}\nthe answer did not fit the form, so its default values were used` };
      host._night.decisions.set(q.id, { ...record, kind: q.kind, questionId: q.id });
      try { ok = host.answer(q.id, { form: q.form, version: q.version, values: q.autoValues || {} }, NIGHT_ACTOR); } catch { ok = false; }
    }
    if (!ok) {
      host._night.decisions.delete(q.id);
      if (host.auto && host.pendingQuestion?.id === q.id) return host._nightAutoFallback(q, 'the answer was refused');
      host._log('night', 'warn', `Away mode could not answer ${q.kind} ${q.id}; it waits for the user`);
      return;
    }
    const rec = host._nightRecord(q, record);
    host._emit('night-decision', { id: q.id, kind: q.kind, record: rec });
  }

  function nightAutoFallback(q, why) {
    if (host.pendingQuestion?.id !== q.id) return;
    const payload = autoAnswerPayload(q);
    const record = { choice: proseHead(JSON.stringify(payload), 500), strategy: 'auto', confidence: null, flagged: true, rationale: `gave the --yes answer instead: ${why}`, reversible: null };
    host._night.decisions.set(q.id, { ...record, kind: q.kind, questionId: q.id });
    let ok = false;
    try { ok = host.answer(q.id, payload, NIGHT_ACTOR); } catch { ok = false; }
    if (!ok) {
      host._night.decisions.delete(q.id);
      const pq = host.pendingQuestion;
      if (pq?.id === q.id) { host.pendingQuestion = null; pq.reject(new Error(`Away mode could not answer ${q.kind} ${q.id} in an unattended run`)); }
      return;
    }
    const rec = host._nightRecord(q, record);
    host._emit('night-decision', { id: q.id, kind: q.kind, record: rec });
  }

  function nightSpentUsd(config) {
    return nightSpendSinceUsd(nightAnchorMs(config, host._nightClock.now(), host._night.since));
  }

  function nightGuardrail(config) {
    const n = host._nightCount();
    if (n >= config.maxDecisions) return { code: 'maxDecisions', detail: `Paused: worca answered ${n} times on this run, the limit you set. Resume to continue, or raise the limit in Settings › Away mode › Limits.` };
    if (config.spendCapUsd != null) {
      const spent = host._nightSpentUsd(config);
      if (spent >= config.spendCapUsd) return { code: 'spendCap', detail: `Paused: spending while away reached ${fmtUsd(config.spendCapUsd, { round: 'fixed' })}. Resume to continue, or raise the cap.` };
    }
    return null;
  }

  function nightRecord(q, record) {
    const rec = { ...record, kind: q.kind, questionId: q.id, at: new Date(host._nightClock.now()).toISOString() };
    if (record.guardrail == null) host._night.decisions.set(q.id, rec);
    try { writeNightDecision(host.pipeline?.id, { questionId: q.id, kind: q.kind, ...record }); }
    catch (err) { host._log('night', 'warn', `could not record the Away mode answer: ${err?.message || err}`); }
    if (host.pipeline?.id) host._nightSyncCounts();
    else {
      if (record.guardrail == null && q.kind !== 'cost-cap') host._night.count += 1;
      if (rec.flagged) host._night.flagged += 1;
      const c = awayAnswerCounts([rec]);
      host._night.answers += c.answers; host._night.checks += c.checks;
    }
    host._log('night', rec.flagged ? 'warn' : 'info', `Away mode ${record.guardrail ? `limit ${record.guardrail}` : `answered ${q.kind} ${q.id} → ${proseHead(record.choice, 120)}`}${rec.flagged ? ' (please check)' : ''}`);
    host.state.night = host._nightSnapshot();
    host._emit('state', host.getState());
    if (host.policyRun) host._persistPolicyState({ unattended: true, night: { decisions: host._night.count, flagged: host._night.flagged, answers: host._night.answers, checks: host._night.checks } });
    return rec;
  }

  function nightDecision(id) { return host._night.decisions.get(id) ?? null; }

  function nightSyncCounts() {
    if (!host.pipeline?.id) return;
    try {
      const c = nightCounts(host.pipeline.id);
      host._night.count = c.decisions; host._night.flagged = c.flagged;
      host._night.answers = c.answers; host._night.checks = c.checks;
      host.state.night = host._nightSnapshot();
    } catch (err) { host._log('night', 'warn', `could not read the Away mode answers: ${err?.message || err}`); }
  }

  function nightSnapshot() {
    const n = host._night;
    const open = n.q && host.pendingQuestion?.id === n.q.id && n.decidable !== false && n.openedAt != null;
    const snap = { optIn: n.optIn, override: n.override, decisions: n.count, flagged: n.flagged, answers: n.answers, checks: n.checks, openedAt: open ? new Date(n.openedAt).toISOString() : null };
    if (awayPerPerson()) {
      const owner = host.awayOwner();
      const own = personAwayStatus(owner);
      snap.owner = awayPersonKey(owner);
      snap.ownerToggle = own ? own.toggle : null;
      snap.ownerHereSince = own?.hereSince ?? null;
    }
    return snap;
  }

  function awayOwner() {
    return host._night?.owner || host.resumeOpts?.row?.started_by || host.opts.startedBy || null;
  }

  function setNightOverride(mode, by = 'local') {
    if (!NIGHT_TOGGLES.includes(mode)) throw Object.assign(new Error('mode must be auto | on | off'), { code: 'BAD_NIGHT_MODE' });
    const status = host.state.status;
    if (ENDED_SET.has(status)) {
      throw Object.assign(new Error(`the run is ${status}: its Away mode switch can no longer change`), { code: 'NIGHT_NOT_LIVE' });
    }
    host._night.override = mode;
    if (status === 'paused' && host.state.resumePoint?.night) {
      host.state.resumePoint.night.override = mode;
      host._persist();
    }
    const label = RUN_SWITCH_OPTIONS.find((o) => o.value === mode)?.label ?? mode;
    if (host.pipeline?.dir) appendAudit(host.pipeline.dir, `- Away mode on this run set to **${label}**${byActor(by)}.`, { actor: by });
    host.state.night = host._nightSnapshot();
    host._emit('state', host.getState());
    host._nightArm();
    return true;
  }

  function nightConfigChanged() {
    if (host._night && awayPerPerson()) { try { host.state.night = host._nightSnapshot(); } catch {} }
    host._nightArm();
  }

  async function nightPlanPaths() {
    if (!host.pipeline?.dir) return [];
    const isFile = async (f) => { try { return (await stat(f)).isFile(); } catch { return false; } };
    const out = [];
    const task = join(host.pipeline.dir, 'task.md');
    if (await isFile(task)) out.push(task);
    try {
      const plan = await newestPlanPath(host.pipeline.id, host._storeRoot());
      if (plan) out.push(plan);
    } catch {}
    return out;
  }

  async function nightAnalyze(questions, q, into = {}) {
    const startedAt = new Date().toISOString();
    const asker = host._nightAskExecution(q);
    if (asker && !q.executionId) q = { ...q, executionId: asker };
    const id = `night-decider-${randomUUID().slice(0, 8)}`;
    const { config } = effectiveNightConfig(host.projectDir);
    const pair = await host._nightDeciderPair(config);
    if (pair.refusal) {
      into.refused = true;
      const line = `Away mode: ${pair.refusal.message} The question waits for you.`;
      if (!(host._nightWarned ||= new Set()).has(line)) { host._nightWarned.add(line); host._log('night', 'warn', line); }
      throw Object.assign(new Error(pair.refusal.message), { notStarted: true, code: pair.refusal.code });
    }
    into.model = pair.model; into.effort = pair.effort;
    const tokensOf = (u) => (Number(u?.input_tokens) || 0) + (Number(u?.output_tokens) || 0);
    let res;
    const cwd = host.runCwd || host.workDir || host.projectDir;
    const planPaths = await host._nightPlanPaths();
    try {
      res = await runNightAnalysis({
        questions, cwd,
        task: host.pipeline?.promptText ?? host.opts.prompt ?? '', planPaths,
        memory: host.memoryOff ? '' : await readMemoryText(host.members.map((m) => m.projectKey), (key) => host.memberByKey.get(key)?.projectName),
        criteria: config.criteria,
        context: q.kind === 'questions' ? `Asked by ${q.agent || 'an agent'} mid-step.` : '', model: pair.model, effort: pair.effort,
        ...host._helperSpawn(), mock: !!host.claude.mock, envScrub: host.guardrails?.envScrub, signal: host._nightSignal(),
        ...(host.guardrails?.confineReads === true ? { readDirs: [cwd, ...planPaths] } : {}),
        ...(host.noCheckoutSettings ? { noSettingSources: true } : {}),
        run: host.opts.nightRunClaude,
        bridgeTag: id,
      });
    } catch (err) {
      if (Number.isFinite(err?.peakContextTokens)) into.peakContextTokens = err.peakContextTokens;
      if (err?.notStarted) throw err;
      into.reviewId = id;
      if (err?.priced) {
        host._nightBookAnalysis(id, q, startedAt, { costUsd: err.costUsd, usage: err.usage || {} }, 'error', pair);
        Object.assign(into, { reviewStatus: 'error', costUsd: err.costUsd, tokens: tokensOf(err.usage) });
      } else {
        const floorUsd = host._nightBookStopped(id, q, startedAt, err?.turnUsage || {}, pair, err?.turnModel);
        Object.assign(into, { reviewStatus: 'stopped', costUsd: null, tokens: tokensOf(err?.turnUsage), floorUsd });
      }
      throw err;
    }
    if (Number.isFinite(res.peakContextTokens)) into.peakContextTokens = res.peakContextTokens;
    into.reviewId = id;
    await host._nightReviewRecord(id, q, { startedAt, config, pair, res });
    if (res.priced) {
      host._nightBookAnalysis(id, q, startedAt, res, 'finished', pair);
      Object.assign(into, { reviewStatus: 'finished', costUsd: res.costUsd, tokens: tokensOf(res.usage) });
    } else {
      const floorUsd = host._nightBookStopped(id, q, startedAt, res.turnUsage || {}, pair, res.turnModel);
      Object.assign(into, { reviewStatus: 'stopped', costUsd: null, tokens: tokensOf(res.turnUsage), floorUsd });
    }
    return res.byId;
  }

  async function nightReviewRecord(id, q, { startedAt, config, pair, res }) {
    if (!host.pipeline?.dir) return;
    const rec = {
      reviewId: id, askId: q?.id ?? null, kind: q?.kind ?? null, startedAt, finishedAt: new Date().toISOString(),
      model: pair?.model ?? null, effort: pair?.effort ?? null, turnModel: res?.turnModel ?? null,
      config: { criteria: config?.criteria ?? null, strategy: config?.strategy ?? null, maxExtraCycles: config?.maxExtraCycles ?? null,
        deciderModel: config?.deciderModel ?? null, deciderEffort: config?.deciderEffort ?? null },
      systemPrompt: res?.systemPrompt ?? null, prompt: res?.prompt ?? null, rawReply: res?.rawReply ?? null,
    };
    try {
      await inRealFolder(host.pipeline.dir, join(host.pipeline.dir, 'night'), (dir) => writeFileAtomic(dir.at(`${id}.json`), JSON.stringify(rec, null, 2) + '\n'));
    } catch {}
  }

  async function nightDeciderPair(config) {
    let models = [];
    try { models = await listModels(''); } catch {}
    const engine = host._helperEngine();
    const runModel = host._helperRunModel();
    const pick = await host._jobModel('awayDecider', {
      own: { model: config.deciderModel || null, effort: config.deciderEffort || null }, withRunModel: true,
    });
    if (pick.refusal) return { model: null, effort: null, source: 'none', stale: null, refusal: pick.refusal };
    const pair = resolveDeciderPair({
      deciderModel: pick.source === 'run-model' ? null : pick.model,
      deciderEffort: config.deciderEffort || pick.effort,
      runModel,
    }, { models: models.filter((m) => m && runsOn(m, engine)) });
    const warn = (text) => {
      if ((host._nightWarned ||= new Set()).has(text)) return;
      host._nightWarned.add(text);
      host._log('night', 'warn', text);
    };
    const used = pair.model ? JSON.stringify(pair.model) : 'the default model';
    if (pick.stale && !pair.stale) warn(`Away mode: the model set to weigh the options, ${JSON.stringify(pick.stale)}, does not run on ${engine}; the review uses ${used} instead`);
    if (pair.stale) warn(`Away mode: the model set to weigh the options, ${JSON.stringify(pair.stale)}, ${pair.staleWhy === 'sign-in' ? 'needs its provider set up' : 'is not in the model catalog'}; the review uses ${used} instead`);
    if (pair.effortDropped) warn(`Away mode: ${used} does not offer effort "${pair.effortDropped}"; the review runs at ${pair.effort} effort`);
    return pair;
  }

  function nightBookAnalysis(id, q, startedAt, res, status, pair) {
    const stepKey = host._nightStepKey(q);
    const rec = { id, label: `Away mode review (${q.kind})`, status, startedAt, finishedAt: new Date().toISOString(),
      costUsd: res.costUsd, tokens: (res.usage.input_tokens || 0) + (res.usage.output_tokens || 0), subagentType: 'night-decider',
      nodeId: q.nodeId || null, stepKey, runModel: pair.model || null, effort: pair.effort || null };
    const handedOff = host._rowHandedOff();
    if (!handedOff && !host.state.subAgents.some((s) => s.id === rec.id)) host.state.subAgents.push(rec);
    host._upsertSubAgent(rec);
    if (!handedOff) {
      host._subAgentTransition('spawn', rec);
      host._subAgentTransition('finish', rec);
    }
    host._recordCost(res.costUsd, stepKey, { aux: 'away' });
  }

  function nightStepKey(q) {
    return host._nightAskExecution(q) || host._runningStepKeys()[0] || host.state.steps.at(-1)?.key || 'x:preflight:1';
  }

  function nightAskExecution(q) {
    return q.executionId || (q.nodeId && host.state.steps.findLast((s) => s.nodeId === q.nodeId && s.status === 'start')?.key) || null;
  }

  function nightBookStopped(id, q, startedAt, turnUsage, pair, turnModel = null) {
    const stepKey = host._nightStepKey(q);
    const tokens = (Number(turnUsage.input_tokens) || 0) + (Number(turnUsage.output_tokens) || 0);
    const rec = { id, label: `Away mode review (${q.kind})`, status: 'stopped', startedAt, finishedAt: new Date().toISOString(),
      costUsd: null, tokens, subagentType: 'night-decider', nodeId: q.nodeId || null, stepKey, runModel: pair.model || null, effort: pair.effort || null };
    const handedOff = host._rowHandedOff();
    if (!handedOff && !host.state.subAgents.some((s) => s.id === rec.id)) host.state.subAgents.push(rec);
    host._upsertSubAgent(rec);
    if (!handedOff) {
      host._subAgentTransition('spawn', rec);
      host._subAgentTransition('finish', rec);
    }
    let floorUsd = null;
    try { const rates = liveCostRates(pair.model || turnModel); floorUsd = rates ? estimateCost(turnUsage, rates) : null; } catch { floorUsd = null; }
    if (!Number.isFinite(floorUsd)) floorUsd = null;
    host._recordAuxStopped(stepKey, 'away', floorUsd);
    return floorUsd;
  }

  return {
    nightOwnsAuto, nightStateNow, nightActiveNow, nightMayDecideNow, nightLeavesToPerson, nightArm, nightPublish,
    nightFailed, nightDue, nightSignal, nightCancel, nightDisarm, nightFire, nightCount, nightDecide,
    nightAutoFallback, nightSpentUsd, nightGuardrail, nightRecord, nightDecision, nightSyncCounts, nightSnapshot,
    awayOwner, setNightOverride, nightConfigChanged, nightPlanPaths, nightAnalyze, nightReviewRecord,
    nightDeciderPair, nightBookAnalysis, nightStepKey, nightAskExecution, nightBookStopped,
  };
}

const desks = new WeakMap();
export function nightDeskOf(host) {
  let d = desks.get(host);
  if (!d) desks.set(host, d = createNightDesk(host));
  return d;
}
