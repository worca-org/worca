// src/core/night/harness-night.mjs — Away mode on a live run. While the person is away, a decider answers the open question
// in their place through answer(id, payload, NIGHT_ACTOR), so validation, answeredBy and every audit and persist path run
// unchanged. The person can still answer first; the end of the ask disarms the timer.
//
// The desk keeps nothing of its own: the switches, the timer and the counters live on the run harness (`host._night`), and
// the desk asks the harness for every step through its methods, also for its own ones, so one replaced on a harness is
// the one that runs.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { stat } from 'node:fs/promises';
import { appendAudit } from '../runs/run-record.mjs';
import { newestPlanPath } from '../runs/artifact-index.mjs';
import { writeFileAtomic } from '../fs-atomic.mjs';
import { inRealFolder } from '../real-folder.mjs';
import { projectKey } from '../store.mjs';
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
import { planRule } from './strategies.mjs';
import { PLAN_ASK_KIND } from '../../shared/ask-kinds.mjs';
import { runNightAnalysis, readMemoryText } from './analysis.mjs';
import { resolveDeciderPair } from './decider-model.mjs';
import { countNightDecisions, nightGateCycles, nightSpendSinceUsd, writeNightDecision, nightCounts } from './store.mjs';
import { nightNeverDecides, NIGHT_ACTOR, NIGHT_TOGGLES } from './config.mjs';
import { runsOn } from '../../shared/connections.mjs';
import { autoAnswerPayload } from '../run-text.mjs';
import { ENDED_SET } from '../../shared/run-status.mjs';
import { fmtUsd } from '../../shared/format.mjs';

/** The Away mode desk of a run harness.
 * @param {object} host the run harness, or an object with the parts of it the call needs */
export function createNightDesk(host) {
  /** A --yes run hands an ask to Away mode when the run is allowed (settings / mark / its switch) and the ask is decidable. */
  function nightOwnsAuto(q) {
    try {
      const { config } = effectiveNightConfig(host.projectDir);
      return runAllowed({ config, optIn: host._night.optIn, override: host._night.override }) && !nightNeverDecides(config, q);
    } catch { return false; }            // never let Away mode break today's --yes behaviour
  }

  function nightStateNow(config) {
    const owner = host.awayOwner();
    return nightState({ config, toggle: nightModeToggleFor(owner), hereSince: nightModeHereSinceFor(owner), optIn: host._night.optIn, override: host._night.override, now: host._nightClock.now() });
  }

  /** True when night mode may currently decide (used by the team soft-cap override). */
  function nightActiveNow() {
    try {
      const { config } = effectiveNightConfig(host.projectDir);
      return host._nightStateNow(config).active;
    } catch { return false; }
  }

  /** May Away mode decide ask `q` right now, without its grace timer (a workflow answering a stop the moment it opens)?
   *  True only off --yes, with Away active, `q.kind` not on neverDecide and no limit reached. Asking is not deciding: a
   *  spent limit says false and pauses nothing. Never throws (false on error). */
  function nightMayDecideNow(q) {
    try {
      if (host.auto || !host._night) return false;
      const { config } = effectiveNightConfig(host.projectDir);
      if (!host._nightStateNow(config).active || nightNeverDecides(config, q)) return false;
      return host._nightGuardrail(config) === null;
    } catch { return false; }
  }

  /** The plan asks planRule declines (the attached-requirements agreement among them).
   *  Decided at arm time, so such an ask never counts down, never starts the away stretch and cannot hit a limit's pause.
   *  Never under --yes: that run's asks go the way they always did. */
  function nightLeavesToPerson(q) {
    if (host.auto) return false;
    return q.kind === PLAN_ASK_KIND && planRule(q) === null;
  }

  /** Schedule (or re-schedule) the decision for the open question. `q` = a newly opened ask. */
  function nightArm(q) {
    if (!host._night) return;            // a harness built without the constructor (unit seams)
    host._nightDisarm();
    if (q) { host._night.q = q; host._night.openedAt = host._nightClock.now(); }
    q = host._night.q;
    if (!q || host.pendingQuestion?.id !== q.id) return;
    try {
      const { config } = effectiveNightConfig(host.projectDir);
      host._night.decidable = !nightNeverDecides(config, q) && !host._nightLeavesToPerson(q);
      if (!host._night.decidable) {
        // The kind joined neverDecide after a --yes run handed the ask to night mode: nobody else
        // will answer, so give today's --yes answer rather than hang.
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

  /** Republish state.night when the open question's openedAt changed (the run page pill reads it). */
  function nightPublish() {
    if (!host._night) return;
    const snap = host._nightSnapshot();
    if (snap.openedAt === (host.state.night?.openedAt ?? null)) return;
    host.state.night = snap;
    host._emit('state', host.getState());
  }

  /** Night mode broke on `q`: log it, and in a night-owned --yes run give today's auto answer
   *  (nobody else will answer — an unattended run must never hang). */
  function nightFailed(q, why) {
    if (host.pendingQuestion?.id !== q.id) return;   // superseded (answered, paused, stopped): nothing failed
    host._log('night', 'warn', why);
    if (host.auto && host.pendingQuestion?.id === q.id) host._nightAutoFallback(q, why);
  }

  /** May night mode decide the open question now? A night-owned --yes run always may. */
  function nightDue(config) {
    if (host.auto) return true;
    const st = host._nightStateNow(config);
    const graceDue = st.graceOn && config.graceMinutes != null && host._nightClock.now() - host._night.openedAt >= config.graceMinutes * 60_000;
    return st.eligible && (st.active || graceDue);
  }

  /** Stop kills host.abort, pause kills host.pauseAbort: night work started from a timer must honour both. */
  function nightSignal() {
    const sigs = [host.abort.signal, host.pauseAbort.signal];
    if (host._night?.decideAbort) sigs.push(host._night.decideAbort.signal);
    return AbortSignal.any(sigs);
  }

  /** The ask `id` closed (answered by someone else, paused, stopped): kill its in-flight decision
   *  (a running nightDecider child keeps billing, and `deciding` would hold up the next question). */
  function nightCancel(id) {
    if (host._night?.decideAbort && host._night.decidingId === id) host._night.decideAbort.abort();
  }

  function nightDisarm() {
    if (!host._night) return;
    if (host._night.timer != null) host._nightClock.clearTimeout(host._night.timer);
    host._night.timer = null;
  }

  /** Timer fired: re-check activation (the window/grace may not be reached yet), then decide. */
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
      // A NEW question may have been armed (and its timer fired and returned early above)
      // while this decision was running — e.g. the user answered during a slow analysis.
      // Re-arm it, or it would never be decided. A dropped decision re-arms its own question.
      if (host.pendingQuestion && (outcome === 'rearm' || host.pendingQuestion.id !== id) && host._night.q?.id === host.pendingQuestion.id) host._nightArm();
    }
  }

  /** Decisions that spend the per-run maxDecisions budget (from the DB, so they survive a resume). */
  function nightCount() { return host.pipeline?.id ? countNightDecisions(host.pipeline.id) : host._night.count; }

  async function nightDecide(q, config) {
    // The user was already away when this question opened: the stretch the spend cap counts starts there.
    host._night.since ??= host._night.openedAt;
    // Guardrails: pause with a flagged reason.
    const guard = host._nightGuardrail(config);
    if (guard) {
      // Night mode is done for this run: a resumed run must wait for the user rather than
      // re-pause on its next question (the counters are read from the DB and still exceed
      // the limit). The run-view switch turns it back on. Set BEFORE the pause so the
      // resume point carries it.
      host._night.override = 'off';
      host.state.night = host._nightSnapshot();
      // pause() acts only on a RUNNING run; otherwise (already pausing, stopped, not started)
      // the question simply stays open. _pauseFor would record the reason even when pause()
      // then refuses, so only a running run is asked to pause.
      const paused = host.state.status === 'running' && host._pauseFor(REASON.NIGHT_GUARDRAIL, null, { label: 'night', detail: guard.detail });
      const rec = host._nightRecord(q, { choice: null, strategy: 'guardrail', flagged: true, guardrail: guard.code, rationale: guard.detail });
      host._emit('night-decision', { id: q.id, kind: q.kind, record: rec });
      if (!paused) {
        // A --yes run has nobody to wait for: give today's auto answer instead of hanging.
        if (host.auto) return host._nightAutoFallback(q, `guardrail ${guard.code} and the run could not pause`);
        host._log('night', 'warn', `Away mode limit ${guard.code}: the run could not pause; ${q.id} waits for the user`);
      }
      return;
    }
    const analysis = {};                        // the review's peak context, when one ran for this ask
    const result = await decideAsk(q, {
      config,
      analyze: (qs) => host._nightAnalyze(qs, q, analysis),
      gateCyclesUsed: (wireId) => (host.pipeline?.id ? nightGateCycles(host.pipeline.id, wireId) : 0),
      budget: config.spendCapUsd != null ? { spent: host._nightSpentUsd(config), cap: config.spendCapUsd } : null,
      // sleepAbortable RESOLVES early on a pause; pause() has then nulled pendingQuestion, so
      // the check below drops the decision.
      sleep: (ms) => sleepAbortable(ms, host._nightSignal()),
    });
    // No model can weigh the options (the Deep thinking role is empty and Claude Code is signed out): no decision, the
    // question waits for a person (_nightAnalyze wrote the one warn line). A --yes run has nobody to wait for.
    if (analysis.refused && host.pendingQuestion?.id === q.id) {
      return host.auto ? host._nightAutoFallback(q, 'no model can weigh the options') : undefined;
    }
    if (!result || host.pendingQuestion?.id !== q.id) return;   // neverDecide, or the user answered while we thought
    // The user may have switched night mode off while we thought (a slow analysis, a backoff):
    // re-resolve the switches and drop the decision unless night mode may still decide.
    const { config: nowConfig } = effectiveNightConfig(host.projectDir);
    if (nightNeverDecides(nowConfig, q) || !host._nightDue(nowConfig)) {
      host._log('night', 'info', `Away mode was switched off while answering ${q.kind} ${q.id}; it waits for the user`);
      return 'rearm';
    }
    let record = result.record;
    if (Number.isFinite(analysis.peakContextTokens)) record = { ...record, meta: { ...(record.meta || {}), reviewPeakContextTokens: analysis.peakContextTokens } };
    // The review ran for this ask: the record names its model (null = the CLI default) and effort.
    if (analysis.model !== undefined) record = { ...record, model: analysis.model, effort: analysis.effort };
    // The review's identity and spend, per ASK (one review answers every question of it). A review
    // stopped before its result has no cost (null) — only its list-price LOWER BOUND (I4).
    if (analysis.reviewId) {
      record = { ...record, reviewId: analysis.reviewId, reviewStatus: analysis.reviewStatus, costUsd: analysis.costUsd ?? null,
        tokens: analysis.tokens ?? null, ...(analysis.reviewStatus === 'stopped' ? { floorUsd: analysis.floorUsd ?? null } : {}) };
    }
    const askExec = host._nightAskExecution(q);
    if (askExec) record = { ...record, executionId: askExec };
    // The record must be readable by nightDecision(id) BEFORE answer() resolves the ask (the
    // answer writers run right after), so stage it first; it is written/emitted only once an
    // answer landed.
    host._night.decisions.set(q.id, { ...record, kind: q.kind, questionId: q.id });
    let ok;
    try {
      ok = host.answer(q.id, result.payload, NIGHT_ACTOR);
    } catch (err) {
      if (err?.code !== 'INVALID_ANSWER' || q.kind !== 'form') { host._night.decisions.delete(q.id); throw err; }
      // A decided form value failed gate 3: fall back to the proven auto answer, flagged.
      record = { ...record, flagged: true, rationale: `${record.rationale}\nthe answer did not fit the form, so its default values were used` };
      host._night.decisions.set(q.id, { ...record, kind: q.kind, questionId: q.id });
      try { ok = host.answer(q.id, { form: q.form, version: q.version, values: q.autoValues || {} }, NIGHT_ACTOR); } catch { ok = false; }
    }
    if (!ok) {
      // Stale id (the user won the race) or a validator that refused the payload: nothing was answered.
      host._night.decisions.delete(q.id);
      if (host.auto && host.pendingQuestion?.id === q.id) return host._nightAutoFallback(q, 'the answer was refused');
      host._log('night', 'warn', `Away mode could not answer ${q.kind} ${q.id}; it waits for the user`);
      return;
    }
    const rec = host._nightRecord(q, record);
    host._emit('night-decision', { id: q.id, kind: q.kind, record: rec });
  }

  /** Night-owned --yes run only: answer with what --yes would have answered, flagged. If even
   *  that is refused, reject the ask so the run fails loudly instead of hanging unattended. */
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

  /** Spend across all runs since the night anchor (the window start and/or this run's unattended stretch). */
  function nightSpentUsd(config) {
    return nightSpendSinceUsd(nightAnchorMs(config, host._nightClock.now(), host._night.since));
  }

  /** @returns {{code:'maxDecisions'|'spendCap', detail:string}|null} */
  function nightGuardrail(config) {
    const n = host._nightCount();
    if (n >= config.maxDecisions) return { code: 'maxDecisions', detail: `Paused: worca answered ${n} times on this run, the limit you set. Resume to continue, or raise the limit in Settings › Away mode › Limits.` };
    if (config.spendCapUsd != null) {
      const spent = host._nightSpentUsd(config);
      if (spent >= config.spendCapUsd) return { code: 'spendCap', detail: `Paused: spending while away reached ${fmtUsd(config.spendCapUsd, { round: 'fixed' })}. Resume to continue, or raise the cap.` };
    }
    return null;
  }

  /** Persist a decision that HAPPENED (table row, counters, log, state, policy run state).
   *  The caller emits `night-decision` — only once the answer landed (or the guardrail paused).
   *  @returns {object} the stored record */
  function nightRecord(q, record) {
    const rec = { ...record, kind: q.kind, questionId: q.id, at: new Date(host._nightClock.now()).toISOString() };
    // Guardrail rows and cost-cap overrides are not "decisions" for the maxDecisions budget.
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

  /** The night decision record for question `id`, or null (read by the answer writers). */
  function nightDecision(id) { return host._night.decisions.get(id) ?? null; }

  /** Reload the counters from night_decisions, so a resumed run continues its totals instead
   *  of overwriting the stored ones with numbers restarted at 0. Never throws. */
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
    // B4: whose "I'm here / I'm away" this run follows, and that person's switch (read-only for others).
    if (awayPerPerson()) {
      const owner = host.awayOwner();
      const own = personAwayStatus(owner);
      snap.owner = awayPersonKey(owner);
      snap.ownerToggle = own ? own.toggle : null;   // null = the owner follows the instance default
      snap.ownerHereSince = own?.hereSince ?? null;
    }
    return snap;
  }

  /** B4: the person whose Away mode this run follows: who last resumed it, else who started it
   *  (a scheduled run's starter is the schedule's creator). Null = nobody in particular. */
  function awayOwner() {
    return host._night?.owner || host.resumeOpts?.row?.started_by || host.opts.startedBy || null;
  }

  /** Run-view switch. @param {'auto'|'on'|'off'} mode */
  function setNightOverride(mode, by = 'local') {
    if (!NIGHT_TOGGLES.includes(mode)) throw Object.assign(new Error('mode must be auto | on | off'), { code: 'BAD_NIGHT_MODE' });
    const status = host.state.status;
    if (ENDED_SET.has(status)) {
      throw Object.assign(new Error(`the run is ${status}: its Away mode switch can no longer change`), { code: 'NIGHT_NOT_LIVE' });
    }
    host._night.override = mode;
    // A paused run resumes from its saved point, which captured the switch at pause time.
    if (status === 'paused' && host.state.resumePoint?.night) {
      host.state.resumePoint.night.override = mode;
      host._persist();
    }
    // No _recordAction: lastAction is "who stopped / paused / resumed" (the Paused-by banner and
    // _auditAction read it). The audit line below names who flipped the switch.
    const label = RUN_SWITCH_OPTIONS.find((o) => o.value === mode)?.label ?? mode;
    if (host.pipeline?.dir) appendAudit(host.pipeline.dir, `- Away mode on this run set to **${label}**${byActor(by)}.`, { actor: by });
    host.state.night = host._nightSnapshot();
    host._emit('state', host.getState());
    host._nightArm();
    return true;
  }

  /** Settings / project prefs changed: re-evaluate the open question. */
  function nightConfigChanged() {
    // B4: an owner's switch changed: republish it for the run page's read-only line.
    if (host._night && awayPerPerson()) { try { host.state.night = host._nightSnapshot(); } catch { /* never break re-arming */ } }
    host._nightArm();
  }

  /** What the Away mode review reads: the run's task.md and its NEWEST plan. Plans live in the
   *  store's plans/ folder (indexed as kind 'plan', store-root-relative), not the run folder, and
   *  superseded versions would only contradict the current one. Never throws. */
  async function nightPlanPaths() {
    if (!host.pipeline?.dir) return [];
    const isFile = async (f) => { try { return (await stat(f)).isFile(); } catch { return false; } };
    const out = [];
    const task = join(host.pipeline.dir, 'task.md');
    if (await isFile(task)) out.push(task);
    try {
      const plan = await newestPlanPath(host.pipeline.id, host._storeRoot());
      if (plan) out.push(plan);
    } catch { /* no index yet: the task alone */ }
    return out;
  }

  /** One nightDecider call for an ask; books cost like the Auto classifier (_recordAutoCost).
   *  Deliberately no _checkCostLimits(): a cap pause raised from a timer callback would not
   *  unwind the pending _ask; the next step's cap check catches it. */
  async function nightAnalyze(questions, q, into = {}) {
    const startedAt = new Date().toISOString();
    // Pin the asker while its row is still open: the user's answer ends the ask at once, so a clarifier
    // can finish (and the next node start) before the cut review settles and books.
    const asker = host._nightAskExecution(q);
    if (asker && !q.executionId) q = { ...q, executionId: asker };
    // Random, not a per-instance counter: a resumed run is a NEW harness whose counter restarted at 1,
    // so `night-decider-1` was upserted over the first review's row (sub_agents ON CONFLICT, runs/run-parts.mjs).
    const id = `night-decider-${randomUUID().slice(0, 8)}`;
    const { config } = effectiveNightConfig(host.projectDir);
    const pair = await host._nightDeciderPair(config);
    if (pair.refusal) {
      into.refused = true;
      const line = `Away mode: ${pair.refusal.message} The question waits for you.`;
      if (!(host._nightWarned ||= new Set()).has(line)) { host._nightWarned.add(line); host._log('night', 'warn', line); }
      throw Object.assign(new Error(pair.refusal.message), { notStarted: true, code: pair.refusal.code });
    }
    // The decision record names the pair the review ran with, even when the call then fails.
    into.model = pair.model; into.effort = pair.effort;
    const tokensOf = (u) => (Number(u?.input_tokens) || 0) + (Number(u?.output_tokens) || 0);
    let res;
    try {
      res = await runNightAnalysis({
        questions, cwd: host.runCwd || host.workDir || host.projectDir,
        task: host.pipeline?.promptText ?? host.opts.prompt ?? '', planPaths: await host._nightPlanPaths(),
        memory: await readMemoryText(projectKey(host.projectDir)), criteria: config.criteria,
        context: q.kind === 'questions' ? `Asked by ${q.agent || 'an agent'} mid-step.` : '', model: pair.model, effort: pair.effort,
        ...host._helperSpawn(), mock: !!host.claude.mock, envScrub: host.guardrails?.envScrub, signal: host._nightSignal(),
        run: host.opts.nightRunClaude,          // test seam; undefined → runClaude
        bridgeTag: id,                          // a bridged decider model: its upstream cost comes back under this tag
      });
    } catch (err) {
      if (Number.isFinite(err?.peakContextTokens)) into.peakContextTokens = err.peakContextTokens;
      if (err?.notStarted) throw err;                       // aborted before the spawn: nothing ran, nothing to book
      into.reviewId = id;
      if (err?.priced) {
        // A failed call that still reported its cost: book it, then let the strategy fall back (flagged).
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
      // A reply with no priced `result` frame: its cost is unknown, never a silent $0.
      const floorUsd = host._nightBookStopped(id, q, startedAt, res.turnUsage || {}, pair, res.turnModel);
      Object.assign(into, { reviewStatus: 'stopped', costUsd: null, tokens: tokensOf(res.turnUsage), floorUsd });
    }
    return res.byId;
  }

  /** 6.3: one Away mode review, auditable after the fact — the prompt, the raw reply, the config in force and
   *  the model that answered — at `<pipeline>/night/<reviewId>.json`. The pipeline dir already holds the task
   *  and the memory the prompt quotes. Best effort: an unwritable dir never fails the decision. */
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
      // The agent can write in the pipeline dir: never through a link planted at `night` or at the file's name.
      await inRealFolder(host.pipeline.dir, join(host.pipeline.dir, 'night'), (dir) => writeFileAtomic(dir.at(`${id}.json`), JSON.stringify(rec, null, 2) + '\n'));
    } catch { /* best effort */ }
  }

  /** The nightDecider's model + effort for this call (night/decider-model.mjs). A configured model
   *  that cannot run here never fails or pauses the run: the review falls back to the run's model,
   *  and the run log says so ONCE per run (per distinct line). Never throws. */
  async function nightDeciderPair(config) {
    let models = [];
    try { models = await listModels(''); } catch { /* unreadable catalog: a configured id reads as not in it */ }
    // The decider runs on the helper engine (helperEngineFor: the run's engine, or Claude on a Cursor run), like every
    // other run-scoped helper job: only that engine's catalog rows can be picked, the run's model counts only when the
    // decider runs on the run's engine and that engine owns it (a Cursor model means nothing to Claude).
    const engine = host._helperEngine();
    const runModel = host._helperRunModel();
    // The decider job (model-jobs.mjs `awayDecider`): the Away settings' pick, else the Deep thinking role (the
    // project's team roles too), else the run's model, else Worca's Deep default; nothing: a refusal, no decision.
    const pick = await host._jobModel('awayDecider', {
      own: { model: config.deciderModel || null, effort: config.deciderEffort || null }, withRunModel: true,
    });
    if (pick.refusal) return { model: null, effort: null, source: 'none', stale: null, refusal: pick.refusal };
    // The run's model goes in as the fallback resolveDeciderPair keeps for a configured model that needs a sign-in. The
    // Away settings' effort goes in as stored (NIGHT_EFFORTS): resolveDeciderPair checks it against the model's efforts.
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
    // A set decider model this engine cannot run (another harness's): the resolver skipped it (pick.stale).
    if (pick.stale && !pair.stale) warn(`Away mode: the model set to weigh the options, ${JSON.stringify(pick.stale)}, does not run on ${engine}; the review uses ${used} instead`);
    if (pair.stale) warn(`Away mode: the model set to weigh the options, ${JSON.stringify(pair.stale)}, ${pair.staleWhy === 'sign-in' ? 'needs its provider set up' : 'is not in the model catalog'}; the review uses ${used} instead`);
    if (pair.effortDropped) warn(`Away mode: ${used} does not offer effort "${pair.effortDropped}"; the review runs at ${pair.effort} effort`);
    return pair;
  }

  /** One nightDecider call as a sub-agent row plus its cost on the run (like _recordAutoCost).
   *  `runModel` is what the row's model pill and sub_agents.run_model show: the model the review
   *  ACTUALLY ran on (the decider's), not the run's. */
  function nightBookAnalysis(id, q, startedAt, res, status, pair) {
    const stepKey = host._nightStepKey(q);
    const rec = { id, label: `Away mode review (${q.kind})`, status, startedAt, finishedAt: new Date().toISOString(),
      costUsd: res.costUsd, tokens: (res.usage.input_tokens || 0) + (res.usage.output_tokens || 0), subagentType: 'night-decider',
      nodeId: q.nodeId || null, stepKey, runModel: pair.model || null, effort: pair.effort || null };
    // A review settling after a resumed run took the row over: its sub_agents row (a random id) and its
    // ledger line (_recordCost) are kept, but this harness no longer speaks for the run (no state, no frames).
    const handedOff = host._rowHandedOff();
    if (!handedOff && !host.state.subAgents.some((s) => s.id === rec.id)) host.state.subAgents.push(rec);
    host._upsertSubAgent(rec);
    if (!handedOff) {
      host._subAgentTransition('spawn', rec);
      host._subAgentTransition('finish', rec);
    }
    host._recordCost(res.costUsd, stepKey, { aux: 'away' });
  }

  /** The step an Away mode review books on: the asking execution, else a running step, else the last row. */
  function nightStepKey(q) {
    return host._nightAskExecution(q) || host._runningStepKeys()[0] || host.state.steps.at(-1)?.key || 'x:preflight:1';
  }

  /** The execution an ask came from: the one it names, else its node's open row. A clarifier's asks name
   *  only their node (graph/executor.mjs), and _ask froze every running clock before the decision, so
   *  neither `_runningStepKeys()` nor the last row is the asker in a parallel graph. Null when unknown. */
  function nightAskExecution(q) {
    return q.executionId || (q.nodeId && host.state.steps.findLast((s) => s.nodeId === q.nodeId && s.status === 'start')?.key) || null;
  }

  /** A review that ended with no priced `result` (the user answered, a pause or stop, the 5-min
   *  timeout, a reply with no cost): a `stopped` row with its tokens and NO cost, and its list-price
   *  LOWER BOUND kept apart (I4: input/cache tokens are exact at message start, output is a placeholder
   *  ≤ the final count). The floor is priced at the decider pair's model; with none configured (the
   *  CLI's default model) at `turnModel`, the model the review's own messages named. Returns the floor:
   *  a number (0 for a {free} model or nothing streamed), or null when no model is known or it has no
   *  list price. */
  function nightBookStopped(id, q, startedAt, turnUsage, pair, turnModel = null) {
    const stepKey = host._nightStepKey(q);
    const tokens = (Number(turnUsage.input_tokens) || 0) + (Number(turnUsage.output_tokens) || 0);
    const rec = { id, label: `Away mode review (${q.kind})`, status: 'stopped', startedAt, finishedAt: new Date().toISOString(),
      costUsd: null, tokens, subagentType: 'night-decider', nodeId: q.nodeId || null, stepKey, runModel: pair.model || null, effort: pair.effort || null };
    // As _nightBookAnalysis: a harness a resumed run replaced keeps the row, never the state or a frame.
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
/** The desk of a run harness, made the first time it is asked for (the harness's constructor already asks). */
export function nightDeskOf(host) {
  let d = desks.get(host);
  if (!d) desks.set(host, d = createNightDesk(host));
  return d;
}
