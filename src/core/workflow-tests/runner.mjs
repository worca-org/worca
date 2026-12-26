import * as store from './store.mjs';
import { changedText, editedText, changedSinceStart, leftTries } from './changed.mjs';
import { tx } from '../db.mjs';
import { attachAnswerer } from './answers.mjs';
import { tryRunBody } from './try-body.mjs';
import { fmtUsd } from '../../shared/workflow-tests/checks.mjs';
import { REASON, REASON_CODES } from '../failure-policy.mjs';
import { setupFailedText, worcaTryText, worcaProblemText } from '../../shared/workflow-tests/project-text.mjs';
import { TRY_SETUP_STAGE, firstLine } from './shell-step.mjs';
import { PLUGINS_OFF_STAGE } from './project-claude-settings.mjs';
import { WORKTREE_STAGE } from '../setup-stages.mjs';
import { releaseCopy } from './project-copy.mjs';
import { beforeSpecOf } from './before-run.mjs';
import { CHECKING_TEXT } from '../../shared/workflow-tests/criteria-text.mjs';
import { TRIES_AT_ONCE as MAX_PARALLEL } from '../../shared/workflow-tests/compare.mjs';
import { errText } from '../../shared/error-text.mjs';

export { MAX_PARALLEL };
export const COST_POLL_MS = 2000;
export const BUSY_TEXT = 'A test of this workflow is running. Wait for it, or stop it first.';
export { CHECKING_TEXT };
export { changedText, editedText };
export const CLOSE_FAILED_TEXT = 'Worca could not save how this test ended';
const err = store.testError;
const SPENDING_RE = /cost limit|cost cap|total cap|spending/i;
const refusalOf = (code, body = {}) => (code === 503 ? 'drain'
  : code === 403 && (body.budget !== undefined || body.code === 'team_total' || SPENDING_RE.test(String(body.error || ''))) ? 'budget'
    : 'refused');
export const PAUSE_REFUSED_TEXT = Object.freeze({
  [REASON.USAGE_LIMIT]: 'the AI account reached its usage limit',
  [REASON.RECOVERABLE]: 'a step hit an error that Worca could retry',
  [REASON.TERMINATED]: 'the run was ended',
  [REASON.NIGHT_GUARDRAIL]: "Away mode's safety limit paused it",
});
export const PAUSE_REFUSED_OTHER = 'the try could not go on';
const COST_PAUSES = new Set([REASON.COST_PIPELINE, REASON.COST_TOTAL, REASON.COST_PIPELINE_POLICY, REASON.COST_TOTAL_POLICY]);
export function pauseVerdict(reason, detail = null) {
  if (reason === REASON.DRAIN) return { stop: 'drain', detail: null };
  if (COST_PAUSES.has(reason)) return { stop: 'budget', detail: null };
  if (reason != null && reason !== REASON.ERROR && REASON_CODES.includes(reason)) {
    return { stop: 'refused', detail: PAUSE_REFUSED_TEXT[reason] || PAUSE_REFUSED_OTHER };
  }
  const line = firstLine(detail).replace(/[\s.]+$/, '');
  return { fail: true, detail: `a step failed: ${line || 'the try paused'}` };
}
export function worcaProblemOf({ pause = null, liveState = null, outcome = null, failReason = null, checkErrors = [] } = {}) {
  const stage = liveState && typeof liveState.setupStage === 'string' && liveState.setupStage ? liveState.setupStage : null;
  if (pause && pause.fail && stage && stage !== TRY_SETUP_STAGE) return { kind: 'copy', detail: firstLine(pause.raw) || stage };
  if (outcome && !outcome.pipelineId) return { kind: 'start', detail: firstLine(outcome.facts && outcome.facts.failReason) || 'The try did not start.' };
  if (outcome && outcome.settingsIgnored === true) return { kind: 'settings', detail: 'Claude Code did not load Worca\'s settings for this try (an invalid settings file or a managed hooks policy).' };
  if (failReason && failReason.worca && failReason.reason) return { kind: 'answer', detail: firstLine(failReason.reason) };
  const bad = (Array.isArray(checkErrors) ? checkErrors : []).find((c) => c && c.worcaProblem);
  if (bad) return { kind: 'check', detail: firstLine(bad.error || bad.value) };
  return null;
}
const logProblem = (what, p) => { console.warn(`[workflow-tests] Worca could not run ${what} (${p.kind}): ${p.detail || 'no detail'}`); };
const sentence = (t) => `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}`;
const nowIso = () => new Date().toISOString();
const tick = (ms) => {
  let t = null;
  const p = new Promise((r) => { t = setTimeout(r, ms); if (t && t.unref) t.unref(); });
  return { p, cancel: () => clearTimeout(t) };
};
const quiet = (p) => { Promise.resolve(p).catch(() => {}); };
const capError = () => err('the cost limit must be more than $0 and at most $10,000', 'BAD_REQUEST');
const diskRefusal = (d, { once }) => Object.assign(err(once && d.once ? d.once : d.text, 'NO_DISK'),
  { disk: { needBytes: d.needBytes ?? null, freeBytes: d.freeBytes ?? null } });
const validCap = (v) => Number.isFinite(v) && v > 0 && v <= 10000;

export function createTestRunner(deps) {
  const live = new Map();
  // Why: start() waits before its run row exists: without this set, two starts at once would both run.
  const starting = new Set();
  const pollMs = deps.pollMs ?? COST_POLL_MS;
  const beforeKey = (exampleId, checkId) => `${exampleId}|${checkId}`;
  const notify = (run, extra = {}) => {
    // Why: A frame that cannot be sent must not stop the test that is running.
    try { if (deps.notify) deps.notify({ type: 'workflow-tests-changed', workflowId: run.workflowId, testRunId: run.id, ...extra }); } catch {}
  };

  function costOf(runId) {
    let usd = store.spentOfRun(runId);
    const st = live.get(Number(runId));
    for (const rec of st ? st.running.values() : []) if (!rec.costStored) usd += liveCost(rec.runKey);
    return usd;
  }

  const overCap = (run) => run.capUsd !== null && costOf(run.id) >= run.capUsd;
  const checkingCriteria = new Map();
  const busyCheck = (workflowId) => {
    if (checkingCriteria.has(workflowId)) throw err(CHECKING_TEXT, 'BUSY');
    if (starting.has(workflowId) || store.runningTestRun(workflowId)) throw err(BUSY_TEXT, 'BUSY');
  };
  function checkCriteriaLater(run) {
    busyCheck(run.workflowId);
    if (!deps.judgeMissing) throw err('this Worca cannot check criteria', 'BAD_REQUEST');
    const abort = new AbortController();
    const c = { id: Number(run.id), exampleIds: (run.exampleIds || []).map(Number), abort, done: null, reason: null, progress: null };
    checkingCriteria.set(run.workflowId, c);
    notify(run);
    const stopped = () => (abort.signal.aborted ? c.reason || 'person' : null);
    const onProgress = (p) => { if (p) c.progress = { ...p }; };
    c.done = Promise.resolve()
      .then(() => deps.judgeMissing(run, { stopped, overCap: () => overCap(run), signal: abort.signal, onProgress }))
      .catch((e) => console.error(`[workflow-tests] could not check the criteria of test ${run.id}: ${errText(e)}`))
      .finally(() => { if (checkingCriteria.get(run.workflowId) === c) checkingCriteria.delete(run.workflowId); notify(run); });
    return c.done;
  }
  const criteriaCheckOf = (runId) => [...checkingCriteria.values()].some((c) => c.id === Number(runId));
  const criteriaCheckingOf = (workflowId) => checkingCriteria.has(workflowId);
  const criteriaCheckCovers = (workflowId, exampleId) => !!(checkingCriteria.get(workflowId) || { exampleIds: [] }).exampleIds.includes(Number(exampleId));
  async function checkCriteria(run, st, example, tryId) {
    if (!deps.judgeCriteria || st.stopping) return;
    try {
      const t = store.readTry(tryId);
      await deps.judgeCriteria(example, t, { testRunId: run.id, mock: !!t.mock,
        stopped: () => st.stopping, overCap: () => overCap(run), signal: st.judgeAbort.signal });
    } catch (e) { console.error(`[workflow-tests] could not check the criteria of try ${tryId}: ${errText(e)}`); }
  }

  function requestStop(st, reason, detail = null) {
    if (st.stopping) return;
    st.stopping = reason;
    st.detail = detail;
    if (st.beforeAbort) st.beforeAbort.abort();
    st.judgeAbort.abort();
    for (const rec of st.running.values()) if (rec.runKey) stopQuietly(rec.runKey);
  }

  function closeAsError(runId) {
    return store.updateTestRun(runId, { status: 'stopped', stopReason: 'error', stopDetail: CLOSE_FAILED_TEXT, finishedAt: nowIso() });
  }

  function stopQuietly(runKey) { try { quiet(deps.stopRun(runKey)); } catch {} }
  function liveCost(runKey) {
    const l = runKey ? deps.liveRun(runKey) : null;
    return Number((l && l.orch && l.orch.state && l.orch.state.totalCostUsd) || 0);
  }

  const fingerprintNow = async (workflowId, use) => { try { return await deps.fingerprintOf(workflowId, use); } catch { return null; } };

  async function start({ workflowId, kind = 'compare', a = null, b, exampleIds = [], tries, reuseA = true, reuseB = false,
    quickCheck = false, capUsd = null, connectors = 'pretend', by = null }) {
    busyCheck(workflowId);
    starting.add(workflowId);
    try {
      if (kind !== 'compare' && kind !== 'once') throw err('kind must be "compare" or "once"', 'BAD_REQUEST');
      if (kind === 'compare' && a == null) throw err('pick the version to compare with', 'BAD_REQUEST');
      if (kind === 'once') a = null;
      b = store.parseUse(b);
      if (b === null || (a != null && store.parseUse(a) === null)) throw err('pick a saved version or your draft', 'BAD_REQUEST');
      if (a != null) a = store.parseUse(a);
      if (a != null && store.useRef(a) === store.useRef(b)) throw err('pick two different versions to compare', 'BAD_REQUEST');
      if (!(Number.isInteger(tries) && tries >= 1 && tries <= store.MAX_TRIES)) throw err(`tries must be 1 to ${store.MAX_TRIES}`, 'BAD_REQUEST');
      if (capUsd !== null && !validCap(capUsd)) throw capError();
      if (!store.CONNECTOR_MODES.includes(connectors)) throw err('connectors must be "pretend" or "real"', 'BAD_REQUEST');
      const ids = [...new Set((exampleIds || []).map(Number))];
      if (!ids.length) throw err('pick at least one example', 'BAD_REQUEST');
      const examples = ids.map((id) => store.readExample(workflowId, id));
      const gone = ids.find((_id, i) => !examples[i]);
      if (gone !== undefined) throw err(`no example ${gone}`, 'NOT_FOUND');
      const empty = examples.find((ex) => !ex.request.trim());
      if (empty) throw err(`Write the request of "${empty.name}" first.`, 'BAD_REQUEST');
      const sides = [...(a != null ? [['a', a, reuseA]] : []), ['b', b, reuseB]];
      const projects = deps.listProjects && (deps.targetOf || deps.diskCheck) ? await deps.listProjects() : null;
      if (deps.targetOf) {
        for (const ex of examples) {
          for (const [, use] of sides) {
            const t = await deps.targetOf(workflowId, use, ex, { projects });
            if (t && !t.ready) throw err(t.text, 'NOT_READY');
          }
        }
      }
      if (deps.diskCheck) {
        const d = await deps.diskCheck({ workflowId, examples, tries, uses: sides.map(([, use]) => use), projects });
        if (d && d.enough === false) throw diskRefusal(d, { once: kind === 'once' && examples.length === 1 && tries === 1 });
      }
      const fps = {};
      for (const [side, use] of sides) fps[side] = await deps.fingerprintOf(workflowId, use);
      const mock = !!(deps.mockMode && deps.mockMode());
      // Why: If only some tries were written, the workflow would stay busy with a test that nothing runs.
      const run = tx(() => {
        const row = store.createTestRun({ workflowId, kind, a, b, aFp: fps.a ?? null, bFp: fps.b, exampleIds: ids, tries,
          quick: quickCheck ? { status: 'waiting' } : null, capUsd, connectors, by });
        fillTries(row.id, { workflowId, examples, sides, fps, mock, connectors, tries });
        return row;
      });
      drive(run.id);
      return store.readTestRun(run.id);
    } finally { starting.delete(workflowId); }
  }

  function fillTries(runId, { workflowId, examples, sides, fps, mock, connectors, tries }) {
    for (const ex of examples) {
      for (const [side, use, reuse] of sides) {
        const kept = reuse
          ? store.reusableTries({ workflowId, exampleId: ex.id, use, fp: fps[side], exampleFp: ex.fingerprint, mock, connectors, limit: tries }) : [];
        for (const t of kept) store.linkTry(runId, t.id, side);
        for (let n = kept.length + 1; n <= tries; n += 1) {
          const t = store.insertTry({ runId, workflowId, exampleId: ex.id, use, fp: fps[side], exampleFp: ex.fingerprint, tryNo: n, mock, connectors });
          store.linkTry(runId, t.id, side);
        }
      }
    }
  }

  function drive(runId) {
    const st = { stopping: null, detail: null, running: new Map(), done: null, madeAgain: new Set(), before: null, beforeNow: null, beforeAbort: null,
      judgeAbort: new AbortController() };
    live.set(runId, st);
    st.freeAtStart = null;
    if (deps.freeDisk) Promise.resolve().then(() => deps.freeDisk()).then((n) => { st.freeAtStart = n; }, () => {});
    st.done = loop(runId, st)
      .catch((e) => { st.stopping = st.stopping || 'error'; st.detail = st.detail || errText(e); })
      .finally(() => {
        if (deps.leaveUnchecked) {
          try {
            const run = store.readTestRun(runId);
            if (run) deps.leaveUnchecked(run, { overCap: () => overCap(run), stopReason: st.stopping });
          } catch (e) { console.error(`[workflow-tests] could not record the criteria test ${runId} left unchecked: ${errText(e)}`); }
        }
        try {
          store.updateTestRun(runId, st.stopping
            ? { status: 'stopped', stopReason: st.stopping, stopDetail: st.detail, finishedAt: nowIso() }
            : { status: 'done', stopReason: null, stopDetail: null, finishedAt: nowIso() });
        } catch (e) {
          console.error(`[workflow-tests] could not close test ${runId}: ${errText(e)}`);
          try { closeAsError(runId); } catch {}
        } finally {
          live.delete(runId);
        }
        let run = null;
        // Why: Nothing catches st.done: a throw in this finally would end the server.
        try { run = store.readTestRun(runId); } catch {}
        if (run) notify(run, { finished: true, status: run.status });
      });
    return st.done;
  }

  function queueOf(run) {
    const order = new Map(run.exampleIds.map((id, i) => [id, i]));
    return store.triesOfRun(run.id).filter((t) => t.runId === run.id && t.status === 'waiting')
      .sort((x, y) => (order.get(x.exampleId) ?? 0) - (order.get(y.exampleId) ?? 0) || x.tryNo - y.tryNo
        || (x.side < y.side ? -1 : x.side > y.side ? 1 : 0));
  }

  async function loop(runId, st) {
    const run = store.readTestRun(runId);
    if (run.quick && run.quick.status === 'waiting') {
      store.updateTestRun(runId, { quick: { status: 'running' } });
      notify(run);
      const quick = await quickCheck(run, st);
      store.updateTestRun(runId, { quick });
      notify(run);
      if (quick.status === 'failed') { requestStop(st, 'quick-check', quick.detail); return; }
      if (st.stopping) return;
    }
    await beforePhase(run, st);
    if (st.stopping) return;
    const inflight = new Set();
    try {
      for (;;) {
        if (st.stopping) break;
        const waiting = queueOf(run);
        if (!waiting.length && !inflight.size) break;
        while (!st.stopping && inflight.size < MAX_PARALLEL && waiting.length) {
          if (run.capUsd !== null && costOf(runId) >= run.capUsd) { requestStop(st, 'cap'); break; }
          const p = runTry(run, st, waiting.shift()).finally(() => inflight.delete(p));
          inflight.add(p);
        }
        if (!inflight.size) continue;
        const t = tick(pollMs);
        try { await Promise.race([...inflight, t.p]); } finally { t.cancel(); }
        if (!st.stopping && run.capUsd !== null && costOf(runId) > run.capUsd) requestStop(st, 'cap');
      }
    } catch (e) {
      // Why: Without this stop the running tries go on and nothing watches the cost limit.
      requestStop(st, 'error', errText(e));
    } finally {
      await Promise.allSettled([...inflight]);
    }
    if (!st.stopping && deps.judgeMissing) {
      st.criteriaPhase = true;
      notify(run);
      const onProgress = (p) => { st.criteriaProgress = p; notify(run); };
      try { await deps.judgeMissing(run, { stopped: () => st.stopping, overCap: () => overCap(run), onProgress, signal: st.judgeAbort.signal }); }
      catch (e) { console.error(`[workflow-tests] could not check the criteria of test ${run.id}: ${errText(e)}`); }
      finally { st.criteriaPhase = false; st.criteriaProgress = null; notify(run); }
    }
  }

  async function beforePhase(run, st) {
    st.before = new Map();
    if (!deps.beforeRun) return;
    const ids = [...new Set(queueOf(run).map((t) => t.exampleId))];
    const jobs = [];
    for (const id of ids) {
      const ex = store.readExample(run.workflowId, id);
      if (!ex || !ex.project) continue;
      for (const c of ex.checks || []) {
        if (c.kind !== 'command') continue;
        const kept = deps.beforeKept ? await Promise.resolve().then(() => deps.beforeKept(beforeSpecOf(ex, c))).catch(() => null) : null;
        if (kept) st.before.set(beforeKey(ex.id, c.id), kept); else jobs.push({ ex, check: c });
      }
    }
    if (!jobs.length) return;
    st.beforeAbort = new AbortController();
    try {
      for (const [i, { ex, check }] of jobs.entries()) {
        if (st.stopping) return;
        st.beforeNow = { exampleId: ex.id, exampleName: ex.name, cmd: check.cmd, phase: 'copy', n: i + 1, of: jobs.length, startedMs: Date.now() };
        notify(run);
        let project;
        try { project = await deps.prepareProject(ex); } catch (e) {
          requestStop(st, e && e.code === 'NOT_READY' ? 'refused' : 'error', errText(e));
          return;
        }
        let rec;
        try {
          if (st.stopping) return;
          const spec = beforeSpecOf(ex, check, (project && project.startCommit) || ex.project.startCommit);
          const onPhase = (p) => { if (st.beforeNow && st.beforeNow.phase !== p) { st.beforeNow.phase = p; notify(run); } };
          rec = await deps.beforeRun(spec, { signal: st.beforeAbort.signal, onPhase });
        } catch (e) {
          rec = { ran: false, reason: 'error', text: errText(e) };
        } finally {
          if (project) releaseCopy(ex.project.key);
        }
        st.before.set(beforeKey(ex.id, check.id), rec);
        if (rec && rec.ran === false && rec.reason === 'error' && check.metWhen === 'breaks-nothing') {
          requestStop(st, 'worca-before', firstLine(String(rec.text || '')) || null);
          return;
        }
      }
    } finally {
      st.beforeNow = null;
      st.beforeAbort = null;
      notify(run);
    }
  }

  async function settleRun(st, rec, out, notStarted, onStarted = () => {}) {
    if (!out || out.status !== 200 || !out.body || !out.body.runId) {
      const body = (out && out.body) || {};
      requestStop(st, refusalOf(out ? out.status : 0, body), body.error || notStarted);
      return { refused: true };
    }
    rec.runKey = out.body.runId;
    onStarted(rec.runKey, out.body.pipelineId || null);
    if (st.stopping) stopQuietly(rec.runKey);
    let l = deps.liveRun(rec.runKey);
    if (l && l.launch) await Promise.resolve(l.launch).catch(() => {});
    l = deps.liveRun(rec.runKey);
    const pipelineId = out.body.pipelineId || (l && l.pipelineId) || null;
    if (!(l && String(l.status) === 'paused')) return { refused: false, pipelineId, pause: null, liveState: null };
    // Why: Read before the stop: afterwards the live run no longer has the setup stage it paused in.
    const liveState = { setupStage: (l.orch && l.orch.state && l.orch.state.setupStage) || null };
    await Promise.resolve().then(() => deps.stopRun(rec.runKey)).catch(() => {});
    const pause = { ...pauseVerdict(l.pauseReason ?? null, l.pauseDetail ?? null), raw: l.pauseDetail ?? null };
    if (pause.stop) requestStop(st, pause.stop, pause.detail);
    return { refused: false, pipelineId, pause, liveState };
  }

  async function runTry(run, st, t) {
    const rec = { runKey: null, pipelineId: null, help: [], asked: [], failReason: null, loopLimit: null, detach: null, outcome: null, project: null,
      phase: 'preparing', checking: null, startedMs: Date.now() };
    const detach = () => { const d = rec.detach; rec.detach = null; if (d) d(); };
    const notePipelineId = (id) => {
      if (typeof id !== 'string' || !id || rec.pipelineId) return;
      rec.pipelineId = id;
      store.updateTry(t.id, { pipelineId: id });
    };
    st.running.set(t.id, rec);
    store.updateTry(t.id, { status: 'running', startedAt: nowIso() });
    const t0 = Date.now();
    try {
      const example = store.readExample(run.workflowId, t.exampleId);
      if (!example) { store.updateTry(t.id, { status: 'stopped', finishedAt: nowIso() }); return; }
      const changed = example.fingerprint !== t.exampleFp ? editedText(example.name)
        : (await fingerprintNow(run.workflowId, t.use)) !== t.fp ? changedText(t.use) : null;
      if (changed) {
        store.updateTry(t.id, { status: 'waiting', startedAt: null });
        requestStop(st, 'changed', changed);
        return;
      }
      if (st.stopping) { store.updateTry(t.id, { status: 'waiting', startedAt: null }); return; }
      notify(run);
      const fail = (reason, o = null) => {
        if (rec.failReason) return;
        rec.failReason = reason;
        rec.failWorca = !!(o && o.worca);
        if (rec.runKey) stopQuietly(rec.runKey);
      };
      if (example.project) {
        rec.phase = 'preparing';
        rec.project = await deps.prepareProject(example);
        if (rec.project) rec.copyKey = example.project.key;
        if (st.stopping) { store.updateTry(t.id, { status: 'waiting', startedAt: null }); return; }
      }
      rec.phase = 'working';
      rec.startedMs = Date.now();
      const body = tryRunBody(example, store.readExampleFiles(example.id), { workflowId: run.workflowId, tryNo: t.tryNo, mock: t.mock,
        ...(rec.project ? { project: rec.project } : {}) });
      const out = await deps.startRun(body, {
        startedBy: run.startedBy,
        workflowTest: {
          use: t.use,
          connectors: t.connectors,
          ...(example.project ? { project: { key: example.project.key, setupCmd: example.project.setupCmd } } : {}),
          onOrch: (orch, { runKey }) => {
            rec.runKey = runKey;
            const off = attachAnswerer(orch, example, { answer: (id, payload) => deps.answer(runKey, id, payload), onHelp: (x) => rec.help.push(x), onFail: fail,
              onLoopLimit: (l) => { if (!rec.loopLimit) rec.loopLimit = l; },
              onAsked: (a) => { if (!rec.failReason) rec.asked.push(a); } });
            const onState = (p) => notePipelineId((p && typeof p.id === 'string' && p.id) || (deps.liveRun(runKey) || {}).pipelineId || null);
            if (typeof orch.on === 'function') orch.on('state', onState);
            rec.detach = () => { off(); if (typeof orch.off === 'function') orch.off('state', onState); };
          },
        },
      });
      const s = await settleRun(st, rec, out, 'the try did not start',
        (runKey, pipelineId) => { store.updateTry(t.id, { runKey }); notePipelineId(pipelineId); });
      if (s.refused) {
        detach();
        rec.runKey = null;
        store.updateTry(t.id, { status: 'waiting', startedAt: null });
        return;
      }
      notePipelineId(s.pipelineId);
      if (s.pause && s.pause.fail && !rec.failReason) rec.failReason = sentence(s.pause.detail);
      const unfinished = !!(s.pause && s.pause.stop);
      detach();
      rec.outcome = await deps.outcomeOf(s.pipelineId, { help: rec.help, failReason: rec.failReason, loopLimit: rec.loopLimit, asked: rec.asked,
        durationMs: Date.now() - t0 });
      const outcome = rec.outcome;
      const facts = outcome.project ? projectFacts(rec, outcome) : {};
      if (outcome.setup && outcome.setup.ok === false) {
        store.updateTry(t.id, { status: 'stopped', costUsd: outcome.facts.costUsd, finishedAt: nowIso(), ...facts });
        rec.costStored = true;
        requestStop(st, 'setup', setupFailedText(outcome.setup.cmd));
        return;
      }
      const problem = unfinished || st.stopping ? null
        : worcaProblemOf({ pause: s.pause, liveState: s.liveState, outcome, failReason: { reason: rec.failReason, worca: rec.failWorca } });
      if (problem) { setAside(run, st, t, problem, { costUsd: outcome.facts.costUsd, ...facts }); rec.costStored = true; return; }
      if ((unfinished || st.stopping) && !rec.failReason && outcome.facts.status !== 'done') {
        store.updateTry(t.id, { status: 'stopped', costUsd: outcome.facts.costUsd, finishedAt: nowIso(), ...facts });
        rec.costStored = true;
        return;
      }
      rec.phase = 'checking';
      const verdict = await deps.judge(example, outcome, { onCommand: (cmd) => { rec.checking = cmd; },
        beforeOf: (check) => (st.before ? st.before.get(beforeKey(example.id, check.id)) ?? null : null) });
      const checkProblem = worcaProblemOf({ checkErrors: verdict && verdict.checks });
      if (checkProblem) { setAside(run, st, t, checkProblem, { costUsd: outcome.facts.costUsd, ...facts }); rec.costStored = true; return; }
      const diskBytes = outcome.project && outcome.project.checkoutDir && deps.measureDisk && facts.startCommit
        && store.lastDiskBytes(example.id, facts.startCommit) === null ? await deps.measureDisk(outcome.project.checkoutDir) : null;
      store.updateTry(t.id, { status: verdict.passed ? 'passed' : 'failed', verdict, costUsd: outcome.facts.costUsd, finishedAt: nowIso(),
        ...facts, ...(diskBytes != null ? { diskBytes } : {}) });
      rec.costStored = true;
      await checkCriteria(run, st, example, t.id);
    } catch (e) {
      if (rec.runKey) {
        stopQuietly(rec.runKey);
        const cost = rec.outcome ? rec.outcome.facts.costUsd : liveCost(rec.runKey);
        store.updateTry(t.id, { status: 'stopped', costUsd: cost, finishedAt: nowIso() });
        rec.costStored = true;
      } else {
        store.updateTry(t.id, { status: 'waiting', startedAt: null });
      }
      requestStop(st, e && e.code === 'NOT_READY' ? 'refused' : 'error', errText(e));
    } finally {
      detach();
      if (rec.project) await cleanUp(rec);
      st.running.delete(t.id);
      notify(run);
    }
  }

  function setAside(run, st, t, problem, patch) {
    logProblem(`try ${t.id} of test ${run.id}`, problem);
    const verdict = { worcaProblem: worcaTryText(problem.kind), ...(problem.detail ? { worcaProblemDetail: problem.detail } : {}) };
    const slot = `${t.exampleId}:${t.side}:${t.tryNo}`;
    const again = !st.stopping && !st.madeAgain.has(slot);
    tx(() => {
      store.updateTry(t.id, { status: 'stopped', verdict, finishedAt: nowIso(), ...patch });
      if (!again) return;
      store.unlinkTry(run.id, t.id);
      const fresh = store.insertTry({ runId: run.id, workflowId: t.workflowId, exampleId: t.exampleId, use: t.use, fp: t.fp,
        exampleFp: t.exampleFp, tryNo: t.tryNo, mock: t.mock, connectors: t.connectors });
      store.linkTry(run.id, fresh.id, t.side);
    });
    if (again) st.madeAgain.add(slot);
    else requestStop(st, 'worca', worcaProblemText(problem.kind));
  }

  function projectFacts(rec, outcome) {
    const { files, total, counts, added, removed } = outcome.project;
    return { startCommit: rec.project ? rec.project.startCommit : null, changes: { files, total, counts, added, removed },
      ...(outcome.setup ? { setup: outcome.setup } : {}) };
  }

  // Why: A clean-up that fails must not stop the test: the start-up sweep removes what is left.
  async function cleanUp(rec) {
    try {
      if (rec.runKey) { const l = deps.liveRun(rec.runKey); if (l && l.launch) await Promise.resolve(l.launch).catch(() => {}); }
      const o = rec.outcome || (rec.pipelineId ? await deps.outcomeOf(rec.pipelineId, {}) : null);
      if (o && o.project && deps.cleanupTry) await deps.cleanupTry(o);
    } catch {} finally {
      if (rec.copyKey) { releaseCopy(rec.copyKey); rec.copyKey = null; }
    }
  }

  async function quickCheck(run, st) {
    const example = store.readExample(run.workflowId, run.exampleIds[0]);
    if (!example) return { status: 'failed', detail: 'the first example was deleted' };
    const uses = [...new Map(store.triesOfRun(run.id).filter((t) => t.runId === run.id && t.status === 'waiting')
      .map((t) => [store.useRef(t.use), t.use])).values()];
    for (const use of uses) {
      for (let attempt = 1; ; attempt += 1) {
        if (st.stopping) return { status: 'waiting' };
        const r = await quickOnce(run, st, example, use);
        if (!r.worca) { if (r.status !== 'passed') return r; break; }
        logProblem(`the quick check of test ${run.id}`, r.worca);
        if (attempt >= 2) { requestStop(st, 'worca', worcaProblemText(r.worca.kind)); return { status: 'waiting' }; }
      }
    }
    return { status: 'passed' };
  }

  async function quickOnce(run, st, example, use) {
    const rec = { runKey: null, pipelineId: null, failReason: null, failWorca: false, detach: null, outcome: null, project: null };
    const key = `quick:${store.useRef(use)}`;
    st.running.set(key, rec);
    try {
      const project = example.project ? await deps.prepareProject(example) : null;
      rec.project = project;
      if (project) rec.copyKey = example.project.key;
      const out = await deps.startRun(tryRunBody(example, store.readExampleFiles(example.id), { workflowId: run.workflowId, tryNo: 0, quick: true,
        ...(project ? { project } : {}) }), {
        startedBy: run.startedBy,
        workflowTest: {
          use,
          connectors: 'pretend',
          ...(example.project ? { project: { key: example.project.key, setupCmd: null } } : {}),
          onOrch: (orch, { runKey }) => {
            rec.runKey = runKey;
            rec.detach = attachAnswerer(orch, { ...example, otherwise: 'pick' }, {
              answer: (id, payload) => deps.answer(runKey, id, payload),
              onFail: (r, o) => { if (!rec.failReason) { rec.failReason = r; rec.failWorca = !!(o && o.worca); stopQuietly(runKey); } },
            });
          },
        },
      });
      const s = await settleRun(st, rec, out, 'the quick check did not start', (runKey, pipelineId) => { rec.pipelineId = pipelineId; });
      if (s.refused || (s.pause && s.pause.stop)) return { status: 'waiting' };
      const setupProblem = st.stopping ? null : worcaProblemOf({ pause: s.pause, liveState: s.liveState });
      if (setupProblem) return { worca: setupProblem };
      if (s.pause && s.pause.fail) return { status: 'failed', detail: s.pause.detail };
      if (rec.detach) { rec.detach(); rec.detach = null; }
      const o = await deps.outcomeOf(s.pipelineId, { failReason: rec.failReason });
      rec.outcome = o;
      if (st.stopping) return { status: 'waiting' };
      const problem = worcaProblemOf({ outcome: o, failReason: { reason: rec.failReason, worca: rec.failWorca } });
      if (problem) return { worca: problem };
      if (o.facts.status !== 'done' || o.facts.failReason) return { status: 'failed', detail: o.facts.failReason || `the quick check ended as ${o.facts.status}` };
      return { status: 'passed' };
    } catch (e) {
      if (rec.runKey) stopQuietly(rec.runKey);
      requestStop(st, e && e.code === 'NOT_READY' ? 'refused' : 'error', errText(e));
      return { status: 'waiting' };
    } finally {
      if (rec.detach) rec.detach();
      if (rec.project) await cleanUp(rec);
      st.running.delete(key);
    }
  }

  async function stop(runId, { reason = 'person', only = null } = {}) {
    const run = store.readTestRun(runId);
    if (!run) throw err(`no test ${runId}`, 'NOT_FOUND');
    const st = live.get(run.id);
    const checking = [...checkingCriteria.values()].find((c) => c.id === run.id);
    if (!st && checking) {
      checking.reason = checking.reason || reason;
      checking.abort.abort();
      await checking.done;
      const p = checking.progress;
      return { ...store.readTestRun(run.id), checked: p && p.done < p.of ? { ...p } : null };
    }
    if (only === 'criteria') return run;
    if (!st) {
      if (run.status !== 'running') return run;
      const closed = closeAsError(run.id);
      notify(closed, { finished: true, status: closed.status });
      return closed;
    }
    requestStop(st, reason);
    await st.done;
    return store.readTestRun(run.id);
  }

  async function continueRun(runId, { capUsd } = {}) {
    const run = store.readTestRun(runId);
    if (!run) throw err(`no test ${runId}`, 'NOT_FOUND');
    if (run.status !== 'stopped' || live.has(run.id)) throw err('only a stopped test can be finished', 'BAD_REQUEST');
    busyCheck(run.workflowId);
    starting.add(run.workflowId);
    try {
      const left = leftTries(run);
      const leftExamples = new Map();
      const leftCounts = {};
      const refusal = await changedSinceStart(run, { fingerprintNow, left, examples: leftExamples });
      if (refusal) throw err(refusal, 'BAD_REQUEST');
      for (const t of left) { const ex = leftExamples.get(t.exampleId); if (ex) leftCounts[ex.id] = (leftCounts[ex.id] || 0) + 1; }
      for (const [id, ex] of [...leftExamples]) if (!ex) leftExamples.delete(id);
      if (deps.diskCheck && leftExamples.size) {
        const projects = deps.listProjects ? await deps.listProjects() : null;
        const d = await deps.diskCheck({ workflowId: run.workflowId, examples: [...leftExamples.values()], tries: run.tries,
          uses: [run.a, run.b].filter((u) => u != null), counts: leftCounts, projects });
        if (d && d.enough === false) throw diskRefusal(d, { once: run.kind === 'once' && left.length === 1 });
      }
      if (capUsd !== undefined && capUsd !== null && !validCap(capUsd)) throw capError();
      const cap = capUsd !== undefined && capUsd !== null ? capUsd : run.capUsd;
      const spent = store.spentOfRun(run.id);
      if (cap !== null && cap <= spent) throw err(`Raise the cost limit above ${fmtUsd(spent)} to finish the rest.`, 'BAD_REQUEST');
      tx(() => {
        for (const t of left.filter((x) => x.status === 'stopped')) {
          store.unlinkTry(run.id, t.id);
          const fresh = store.insertTry({ runId: run.id, workflowId: t.workflowId, exampleId: t.exampleId, use: t.use, fp: t.fp,
            exampleFp: t.exampleFp, tryNo: t.tryNo, mock: t.mock, connectors: t.connectors });
          store.linkTry(run.id, fresh.id, t.side);
        }
        store.updateTestRun(run.id, { status: 'running', stopReason: null, stopDetail: null, finishedAt: null, capUsd: cap,
          ...(run.quick && run.quick.status !== 'passed' ? { quick: { status: 'waiting' } } : {}) });
      });
      drive(run.id);
      return store.readTestRun(run.id);
    } finally { starting.delete(run.workflowId); }
  }

  function recover() { return store.recoverInterruptedTestRuns().runs; }

  function idle(runId) { const st = live.get(Number(runId)); return st ? st.done : Promise.resolve(); }

  function phaseOf(runId, tryId) {
    const st = live.get(Number(runId));
    const rec = st ? st.running.get(Number(tryId)) : null;
    if (!rec) return null;
    let phase = rec.phase;
    if (phase === 'working' && rec.runKey) {
      const l = deps.liveRun(rec.runKey);
      const stage = l && l.orch && l.orch.state ? l.orch.state.setupStage : null;
      if (stage === TRY_SETUP_STAGE) phase = 'setup';
      else if (stage === WORKTREE_STAGE || stage === PLUGINS_OFF_STAGE) phase = 'preparing';
    }
    return { phase, checking: rec.checking, startedMs: rec.startedMs };
  }

  function diskOf(runId) { const st = live.get(Number(runId)); return st ? { freeAtStart: st.freeAtStart ?? null } : null; }

  function beforeNowOf(runId) { const st = live.get(Number(runId)); return st && st.beforeNow ? { ...st.beforeNow } : null; }

  function stoppingOf(runId) { const st = live.get(Number(runId)); return st ? st.stopping : null; }

  function criteriaPhaseOf(runId) { const st = live.get(Number(runId)); return !!(st && st.criteriaPhase); }
  function criteriaProgressOf(runId) {
    const st = live.get(Number(runId));
    const p = st && st.criteriaPhase ? st.criteriaProgress : null;
    return p && p.of > 0 ? { ...p } : null;
  }

  return { start, stop, continueRun, recover, idle, costOf, phaseOf, diskOf, beforeNowOf, stoppingOf, criteriaPhaseOf, criteriaProgressOf, checkCriteriaLater, criteriaCheckOf, criteriaCheckingOf,
    criteriaCheckCovers };
}
