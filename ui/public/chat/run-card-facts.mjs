import { TERMINAL_RUN_STATUS, snapshotFromState } from '../ask-run-card.mjs';
import { modelInput } from './run-model-input.mjs';
import { createRunReads } from './run-source.mjs';
import { lineCache } from '../run-line.mjs';
import { runModel } from '../../../src/shared/run-model.mjs';
import { runLine } from '../../../src/shared/run-line.mjs';
import { lineEndFor, planRowsOf, runCardOf, workingAgentsOf } from '../../../src/shared/run-card.mjs';
import { taskOfStepKey } from '../../../src/shared/chat-widgets/facts.mjs';
import { readsLikeDocument } from '../../../src/shared/artifact-kinds.mjs';
import { isObj } from '../../../src/shared/is.mjs';
import { dueTime } from '../../../src/shared/format.mjs';
import { whenLabel } from '../runs-list.mjs';

const tasksUrl = (id) => `/api/runs/${encodeURIComponent(id)}/tasks`;
const filesUrl = (id, offset) => `/api/runs/${encodeURIComponent(id)}/artifacts${offset ? `?offset=${offset}` : ''}`;

const FILE_PAGES = 10;

const ENDED_RUN = new Set([...TERMINAL_RUN_STATUS].filter((st) => st !== 'interrupted'));
const str = (v) => (typeof v === 'string' ? v : '');

const GONE = Object.freeze({ state: 'stopped', word: 'Deleted', short: 'Deleted', sub: '', clock: null, line: null, strip: null, wait: null,
  agents: [], agentCount: 0, more: '', file: null, result: null });

function refFrom(ident, snap) {
  const s = snap || {};
  const i = ident || {};
  return {
    runId: s.runId || i.liveId || null,
    pipelineId: s.pipelineId || i.run || null,
    projectKey: s.projectKey || null,
    workspaceId: s.workspaceId || null,
    projectDir: s.projectDir || '',
    title: s.title || i.title || '',
    branch: s.branch || '',
    status: s.status || '',
  };
}

export function createRunCardFacts({ runStore = null, fetch, reads = null, now = () => Date.now(), onChange, canCreatePr = () => false,
  shown = () => true, doc = null, rereadMs = 30000, missingMs = 2000, tickMs = 1000, debounceMs = 400 }) {
  const reader = (reads || createRunReads({ fetch, now, rereadMs })).reader();
  let destroyed = false;
  let wanted = [];
  let ids = new Set();
  const rest = new Map();
  const files = new Map();
  const tasks = new Map();
  const readNo = new WeakMap();
  let readCount = 0;
  const lines = lineCache(32);
  let queued = false;
  let ticker = null;

  const store = runStore && typeof runStore.get === 'function' ? runStore : null;
  const heldOf = (pid, liveId) => (store ? ((pid && store.byPipeline(pid)) || (liveId && store.get(liveId)) || null) : null);

  function changed() {
    if (queued || destroyed) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (!destroyed) onChange();
    });
  }

  async function getJson(url) {
    try {
      const res = await fetch(url);
      const body = res && res.ok ? await res.json() : null;
      return { status: res ? res.status : 0, body };
    } catch {
      return { status: 0, body: null };
    }
  }

  async function readRun(id, e, how = 'fresh') {
    e.inflight = true;
    e.again = false;
    // Why: Take the key before the await: a run resumed meanwhile would show its old ending as the new one.
    const forStatus = e.want;
    const { status, body } = await reader[how](id);
    if (destroyed || rest.get(id) !== e) return;
    e.inflight = false;
    clearTimeout(e.timer);
    e.timer = null;
    const read = status === 200 && isObj(body)
      ? snapshotFromState(body.state, { now: now(), extras: body.extras || null, live: body.live || null }) : null;
    const snap = read ? { ...read, finishing: body.finishing === true } : null;
    let after = 0;
    let next = 'fresh';
    if (status === 404) {
      e.snap = null;
      e.failed = false;
      e.readFor = forStatus;
      if (e.missing) after = missingMs;
    } else if (!snap) {
      e.failed = true;
      after = e.soon || (isObj(e.snap) && e.snap.finishing === true) ? missingMs : rereadMs;
    } else {
      e.failed = false;
      e.snap = snap;
      readCount += 1;
      readNo.set(snap, readCount);
      e.readFor = forStatus;
      if (!snap.terminal) { after = rereadMs; next = 'due'; }
      else if (snap.finishing) after = missingMs;
    }
    if (e.again || e.want !== forStatus) {
      readRun(id, e);
      changed();
      return;
    }
    if (after) {
      e.timer = setTimeout(() => {
        e.timer = null;
        if (!destroyed && rest.get(id) === e && ids.has(id) && !e.inflight) readRun(id, e, next);
      }, after);
    }
    changed();
  }

  function restRun(id, { forStatus = null, missing = false } = {}) {
    let e = rest.get(id);
    if (!e) {
      e = { snap: undefined, readFor: null, want: null, missing, inflight: false, timer: null, failed: false, again: false, soon: false };
      rest.set(id, e);
    }
    e.missing = missing;
    if (forStatus) {
      const moved = e.want !== forStatus;
      e.want = forStatus;
      if (e.inflight) return e;
      if (e.timer) {
        if (!moved || e.readFor === forStatus) return e;
        clearTimeout(e.timer);
        e.timer = null;
      }
      if (e.readFor !== forStatus) readRun(id, e);
      return e;
    }
    if (e.inflight || e.timer) return e;
    if (e.snap === undefined) readRun(id, e, 'first');
    return e;
  }

  function again(id) {
    if (destroyed || !str(id)) return;
    const h = store ? store.get(id) : null;
    const pid = h && h.pipelineId ? h.pipelineId : id;
    if (!ids.has(id) && !ids.has(pid)) return;
    const key = rest.has(pid) ? pid : rest.has(id) ? id : null;
    if (!key) return;
    const e = rest.get(key);
    if (e.inflight) { e.again = true; return; }
    clearTimeout(e.timer);
    e.timer = null;
    readRun(key, e);
  }

  async function readFiles(pid, e) {
    e.inflight = true;
    e.again = false;
    const forKey = e.want;
    const list = [];
    let offset = 0;
    let ok = true;
    for (let page = 0; page < FILE_PAGES; page += 1) {
      const { status, body } = await getJson(filesUrl(pid, offset));
      if (destroyed || files.get(pid) !== e) return;
      if (status !== 200 || !isObj(body) || !Array.isArray(body.artifacts)) { ok = status === 404; break; }
      for (const a of body.artifacts) {
        if (isObj(a) && str(a.relPath)) {
          list.push({ relPath: a.relPath, kind: str(a.kind), nodeId: a.nodeId ?? null, stepKey: a.stepKey ?? null, cycle: a.cycle ?? null });
        }
      }
      if (!Number.isInteger(body.nextOffset) || body.nextOffset <= offset) break;
      offset = body.nextOffset;
    }
    e.inflight = false;
    clearTimeout(e.retry);
    e.retry = null;
    if (ok) {
      e.list = list;
      e.readFor = forKey;
    } else {
      e.retry = setTimeout(() => {
        e.retry = null;
        if (!destroyed && files.get(pid) === e && !e.inflight) readFiles(pid, e);
      }, rereadMs);
    }
    if (e.again) filesSoon(pid, e);
    changed();
  }

  function filesSoon(pid, e) {
    clearTimeout(e.timer);
    e.timer = setTimeout(() => {
      e.timer = null;
      if (destroyed || files.get(pid) !== e) return;
      if (e.inflight) e.again = true;
      else readFiles(pid, e);
    }, debounceMs);
  }

  function filesOf(pid, key) {
    let e = files.get(pid);
    if (!e) {
      e = { list: null, inflight: false, readFor: undefined, want: key, again: false, timer: null, retry: null };
      files.set(pid, e);
    }
    e.want = key;
    if (!e.inflight && !e.timer && !e.retry && e.readFor !== key) readFiles(pid, e);
    return e.list;
  }

  async function readTasks(pid, e) {
    e.inflight = true;
    const forKey = e.want;
    const { status, body } = await getJson(tasksUrl(pid));
    if (destroyed || tasks.get(pid) !== e) return;
    e.inflight = false;
    clearTimeout(e.timer);
    e.timer = null;
    const ok = status === 200 && isObj(body) && Array.isArray(body.tasks);
    if (ok || status === 404) {
      e.value = ok ? body.tasks.filter(isObj) : [];
      e.readFor = forKey;
      if (forKey !== e.want) readTasks(pid, e);
    } else {
      e.timer = setTimeout(() => {
        e.timer = null;
        if (!destroyed && tasks.get(pid) === e && !e.inflight) readTasks(pid, e);
      }, rereadMs);
    }
    changed();
  }

  function taskFile(list, node, id) {
    let newest = '';
    for (let i = (Array.isArray(list) ? list.length : 0) - 1; i >= 0; i -= 1) {
      const f = list[i];
      const k = isObj(f) ? taskOfStepKey(f.stepKey) : null;
      if (!k || k.node !== node || k.task !== id) continue;
      if (readsLikeDocument(f.relPath)) return f.relPath;
      if (!newest) newest = f.relPath;
    }
    return newest;
  }

  function tasksOf(pid, line, ended) {
    const step = line && Array.isArray(line.steps)
      ? line.steps.find((s) => isObj(s) && isObj(s.tasks) && Number(s.tasks.total) > 0) : null;
    if (!step) return null;
    let e = tasks.get(pid);
    if (!e) {
      e = { value: null, readFor: null, want: null, inflight: false, timer: null };
      tasks.set(pid, e);
    }
    const cells = Array.isArray(step.tasks.cells) ? step.tasks.cells.join(',') : '';
    e.want = `${step.id}:${step.tasks.total}:${step.tasks.done}:${cells}:${ended === true}`;
    if (!e.inflight && !e.timer && e.readFor !== e.want) readTasks(pid, e);
    const list = (files.get(pid) || {}).list;
    return (e.value || []).filter((t) => t.node === step.id)
      .map((t) => ({ title: str(t.title), state: str(t.status), file: taskFile(list, step.id, str(t.id)) }));
  }

  function serverRun(held, r) {
    const why = str(held.run.error);
    const stop = held.run.reviewStop && str(held.run.reviewStop.reason) && !r.run.reviewStop ? held.run.reviewStop : null;
    const keepWhy = why && !str(r.run.error);
    if (!keepWhy && !stop) return r;
    const s = { ...r, run: { ...r.run, ...(keepWhy ? { error: why } : {}), ...(stop ? { reviewStop: stop } : {}) } };
    readNo.set(s, readNo.get(r) || 0);
    return s;
  }

  const merged = (held, r) => ({ ...held, pr: held.pr || r.pr, results: held.results || r.results, watch: held.watch || r.watch,
    ...(r.prUnknown ? { prUnknown: true } : {}) });

  function endedSnap(held, e, key) {
    const r = e.snap;
    const run = isObj(held.run) ? held.run : {};
    const settled = run.settled === true;
    const own = Array.isArray(run.steps) && run.steps.length > 0;
    const finishing = (s) => (settled ? s : { ...s, finishing: true });
    const ofThis = e.readFor === key;
    e.soon = !settled;
    if (ofThis && isObj(r) && r.terminal && r.status === held.status && isObj(r.run)) {
      const s = { ...serverRun(held, r), runId: held.runId, finishing: r.finishing === true };
      // Why: Without the read's number, a later ending can show the steps and files of the one before.
      readNo.set(s, readNo.get(r) || 0);
      return s;
    }
    if (ofThis && r === null) return finishing(held);
    if (ofThis && isObj(r)) return finishing(merged(held, r));
    if (e.failed) return finishing(held);
    return !settled && own ? { ...held, finishing: true } : undefined;
  }

  function snapOf(pid, liveId, missing) {
    const held = heldOf(pid, liveId);
    if (held) {
      const id = held.pipelineId || pid;
      if (held.terminal && id) {
        const key = `${held.runId}|${held.status}`;
        const e = restRun(id, { forStatus: key });
        if (ENDED_RUN.has(str(held.status))) return endedSnap(held, e, key);
        e.soon = false;
        const r = e.snap;
        const empty = isObj(held.run) && Array.isArray(held.run.steps) && !held.run.steps.length;
        if (empty && r === undefined && e.inflight) return undefined;
        if (isObj(r)) {
          if (empty && r.terminal && r.status === held.status && isObj(r.run)) return serverRun(held, r);
          const out = merged(held, r);
          if (held.status === 'interrupted' && e.readFor === key && r.status === 'interrupted' && isObj(r.run)
            && typeof r.run.resumable === 'boolean') {
            out.run = { ...(isObj(held.run) ? held.run : {}), resumable: r.run.resumable };
          }
          return out;
        }
      }
      return held;
    }
    const id = pid || liveId;
    if (!id) return undefined;
    return restRun(id, { missing }).snap;
  }

  function partsFrom(s, key) {
    const input = modelInput(s, s.status, null, doc);
    input.finishing = s.finishing === true;
    const t = now();
    const model = runModel(input, { now: t });
    const end = lineEndFor({ run: input, model });
    const r = isObj(s.run) ? s.run : {};
    const seq = s.source === 'rest' ? `rest:${readNo.get(s) || 0}` : `live:${r._decorSeq || 0}`;
    const steps = Array.isArray(input.steps) ? input.steps : [];
    const sig = [input.status, steps.length, steps.length ? steps[steps.length - 1].status : '', model.state,
      model.pr ? model.pr.id : '', end ? end.key : '', model.line].join('|');
    const line = lines.get(key, seq, sig, () => runLine({ run: input, model, end }));
    return { input, model, line, t };
  }

  function cardFrom(s, key, fileTaken = false) {
    const { input, model, line, t } = partsFrom(s, key);
    const pid = str(s.pipelineId);
    const fileKey = s.source === 'rest' ? `${input.status}|${readNo.get(s) || 0}` : input.status;
    const card = runCardOf({ run: input, model, line, activity: isObj(input.activity) ? input.activity : {},
      files: pid ? filesOf(pid, fileKey) : null, fileTaken, canCreatePr: !!canCreatePr(), now: t,
      at: (iso) => (new Date(iso).getTime() > t ? dueTime : whenLabel)(iso, t), results: isObj(s.results) ? s.results : null });
    const pq = s.source === 'rest' && isObj(input.pendingQuestion) ? input.pendingQuestion : null;
    if (pq && card.wait && card.wait.kind === 'ask') {
      return { ...card, wait: { ...card.wait, title: str(pq.heading) || card.wait.title, text: typeof pq.text === 'string' ? pq.text : card.wait.text } };
    }
    return card;
  }

  function startingCard() {
    const input = { status: 'starting' };
    const model = runModel(input, { now: now() });
    return runCardOf({ run: input, model, line: null, now: now() });
  }

  function runCard(pid, liveId, { ended = false, key = pid || liveId, fileTaken = false } = {}) {
    if (!pid && !liveId) return ended ? GONE : startingCard();
    const s = snapOf(pid, liveId, !ended);
    if (s === undefined) return null;
    if (s === null) return ended ? GONE : startingCard();
    return cardFrom(s, key, fileTaken);
  }

  function plansOf(follow) {
    if (destroyed || !isObj(follow) || follow.plans !== true || !str(follow.run)) return null;
    try {
      const card = runCard(follow.run, follow.liveId, { ended: !!follow.ended, key: follow.key });
      if (!card || !card.line) return null;
      const s = snapOf(follow.run, follow.liveId, !follow.ended);
      const ended = !!follow.ended || (isObj(s) && TERMINAL_RUN_STATUS.has(str(s.status)));
      const list = tasksOf(follow.run, card.line, ended);
      return list && list.length ? planRowsOf({ tasks: list, run: follow.run }) : null;
    } catch {
      return null;
    }
  }

  function cardOf(follow, { fileTaken = false } = {}) {
    if (destroyed || !isObj(follow)) return null;
    try {
      return runCard(follow.run, follow.liveId, { ended: !!follow.ended, key: follow.key, fileTaken: fileTaken === true });
    } catch {
      return null;
    }
  }

  function agentsOf(follow) {
    if (destroyed || !isObj(follow) || follow.ended || (!str(follow.run) && !str(follow.liveId))) return [];
    try {
      const s = snapOf(follow.run, follow.liveId, true);
      if (!isObj(s)) return [];
      const { input, line } = partsFrom(s, follow.key);
      return workingAgentsOf({ run: input, line, activity: isObj(input.activity) ? input.activity : {} });
    } catch {
      return [];
    }
  }

  function refOf(follow) {
    if (!isObj(follow)) return refFrom(null, null);
    let s = null;
    if (!destroyed) { try { s = snapOf(follow.run, follow.liveId, !follow.ended); } catch { s = null; } }
    if (!isObj(s)) s = heldOf(follow.run, follow.liveId) || (rest.get(follow.run || follow.liveId) || {}).snap;
    return refFrom(follow, isObj(s) ? s : null);
  }

  function runsOf(follow) {
    const out = new Set();
    if (!isObj(follow)) return out;
    if (str(follow.run)) out.add(follow.run);
    if (str(follow.liveId)) out.add(follow.liveId);
    const h = follow.liveId ? heldOf(null, follow.liveId) : null;
    if (h && h.pipelineId) out.add(h.pipelineId);
    return out;
  }

  function reindex() {
    const next = new Set();
    for (const f of wanted) {
      if (f.run) next.add(f.run);
      if (f.liveId) next.add(f.liveId);
      // Why: Without the held run's pipeline id, its ended card is not read again and can stay Finishing.
      const h = f.liveId ? heldOf(null, f.liveId) : null;
      if (h && h.pipelineId) next.add(h.pipelineId);
    }
    ids = next;
  }

  function tick() {
    if (destroyed) return;
    if (wanted.some((f) => !f.ended && safeShown(f))) changed();
  }
  const safeShown = (f) => { try { return !!shown(f); } catch { return false; } };

  function want(follows) {
    if (destroyed) return;
    wanted = (Array.isArray(follows) ? follows : []).filter(isObj);
    reindex();
    for (const f of wanted) snapOf(f.run, f.liveId, !f.ended);
    const keep = new Set(ids);
    for (const [id, e] of rest) if (!keep.has(id)) { clearTimeout(e.timer); rest.delete(id); }
    for (const [id, e] of files) if (!keep.has(id)) { clearTimeout(e.timer); clearTimeout(e.retry); files.delete(id); }
    for (const [id, e] of tasks) if (!keep.has(id)) { clearTimeout(e.timer); tasks.delete(id); }
    const live = wanted.some((f) => !f.ended);
    if (live && !ticker) ticker = setInterval(tick, tickMs);
    else if (!live && ticker) { clearInterval(ticker); ticker = null; }
  }

  const unsubscribe = store && typeof store.subscribe === 'function' ? store.subscribe((runId, type) => {
    if (destroyed || type === 'log' || !wanted.length) return;
    if (!runId) { changed(); return; }
    const s = store.get(runId);
    const pid = s && s.pipelineId ? s.pipelineId : null;
    if (!ids.has(runId) && !(pid && ids.has(pid))) return;
    if ((type === 'artifact' || type === 'artifact-gone') && pid && files.has(pid)) filesSoon(pid, files.get(pid));
    if (type === 'run-created') reindex();
    changed();
  }) : null;

  function destroy() {
    destroyed = true;
    if (ticker) clearInterval(ticker);
    ticker = null;
    for (const e of rest.values()) clearTimeout(e.timer);
    for (const e of files.values()) { clearTimeout(e.timer); clearTimeout(e.retry); }
    for (const e of tasks.values()) clearTimeout(e.timer);
    if (typeof unsubscribe === 'function') unsubscribe();
  }

  return { want, cardOf, plansOf, agentsOf, refOf, runsOf, again, destroy };
}
