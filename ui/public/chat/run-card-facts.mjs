// ui/public/chat/run-card-facts.mjs — the data of the run cards beside a chat (chat flow plan C11): one RunCard
// (src/shared/run-card.mjs) per run the chat follows; a run sequence's runs are followed one by one, each as a run. A
// run the tab holds is the run store's snapshot and moves with its frames; once it ended, the server's read adds what the
// tab never holds (its pull request, its results), and is the run itself when the tab's copy has no step rows (a page
// loaded since: the hello lists an ended run with its graph only). A run the tab does not hold is `GET /api/ask/runs/:id`, read again
// every 30 s while it works: its `live` (C7) fills the question, what each agent does now, the error and the wait. A 404
// for a run that has not ended is a run with no row yet: its card shows the Worca row and the read repeats after 2 s; so
// does a follow that names no run yet (a sequence's first run before it has a row). A planning run (`follow.plans`) also
// reads its tasks (`GET /api/runs/:id/tasks`): the rows of its Plans card (`plansOf`, C9's planRowsOf, D23). The newest
// file comes from the run's artifacts, every page of them, each with its kind (what a run is started with is not shown). The status line is runLine's, kept in a lineCache. One tick a
// second repaints the clocks, and picks up new activity, while a card that has not ended is shown. No DOM: the column
// paints (run-card-view.mjs).
import { snapshotFromState } from '../ask-run-card.mjs';
import { modelInput } from './run-model-input.mjs';
import { lineCache } from '../run-line.mjs';
import { runModel } from '../../../src/shared/run-model.mjs';
import { runLine } from '../../../src/shared/run-line.mjs';
import { lineEndFor, planRowsOf, runCardOf, workingAgentsOf } from '../../../src/shared/run-card.mjs';

const runUrl = (id) => `/api/ask/runs/${encodeURIComponent(id)}`;
const tasksUrl = (id) => `/api/runs/${encodeURIComponent(id)}/tasks`;
const filesUrl = (id, offset) => `/api/runs/${encodeURIComponent(id)}/artifacts${offset ? `?offset=${offset}` : ''}`;

/** The most pages of a run's artifacts one read follows (200 rows each). */
const FILE_PAGES = 10;

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v : '');

/** A card for a run whose row is gone (a link with no row, no live run, ended): its head only. */
const GONE = Object.freeze({ state: 'stopped', word: 'Deleted', sub: '', clock: null, line: null, strip: null, wait: null,
  agents: [], agentCount: 0, more: '', file: null, result: null });

/**
 * The ref the run controls and `openRun` read (chat/run-source.mjs runRefOf's shape): the snapshot's facts, else the
 * follow's.
 * @param {{run?:string|null, liveId?:string|null, title?:string}} ident
 * @param {object|null} snap
 * @returns {{runId:string|null, pipelineId:string|null, projectKey:string|null, workspaceId:string|null,
 *   projectDir:string, title:string, branch:string, status:string}}
 */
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

/**
 * @param {{runStore?:object|null, fetch:Function, now?:()=>number, onChange:()=>void, canCreatePr?:()=>boolean,
 *   shown?:(follow:object)=>boolean, doc?:Document|null, rereadMs?:number, missingMs?:number, tickMs?:number,
 *   debounceMs?:number}} deps `shown(follow)` says whether that follow's card is on screen now (the tick asks it).
 * @returns {{want:(follows:object[])=>void, cardOf:(follow:object)=>object|null, agentsOf:(follow:object)=>object[],
 *   plansOf:(follow:object)=>({sub:string, rows:Array<{mark:string, text:string, end:string}>}|null),
 *   refOf:(follow:object)=>object, runsOf:(follow:object)=>Set<string>, destroy:()=>void}}
 */
export function createRunCardFacts({ runStore = null, fetch, now = () => Date.now(), onChange, canCreatePr = () => false,
  shown = () => true, doc = null, rereadMs = 30000, missingMs = 2000, tickMs = 1000, debounceMs = 400 }) {
  let destroyed = false;
  let wanted = [];                // the follows, in the column's order
  let ids = new Set();            // every run id (pipeline or live) a wanted follow names
  const rest = new Map();         // run id → { snap: undefined|null|object, reads, readFor, want, missing, inflight, timer }
  const files = new Map();        // pipeline id → { list: null|array, inflight, readFor, again, timer }
  const tasks = new Map();        // pipeline id → { value: null|array, readFor, want, inflight }
  const readNo = new WeakMap();   // a REST snapshot → its read's number (the line cache's sequence)
  let reads = 0;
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

  // ---- a run over REST (GET /api/ask/runs/:id) ----

  async function readRun(id, e) {
    e.inflight = true;
    const forStatus = e.want;
    const { status, body } = await getJson(runUrl(id));
    if (destroyed || rest.get(id) !== e) return;
    e.inflight = false;
    clearTimeout(e.timer);
    e.timer = null;
    const snap = status === 200 && isObj(body)
      ? snapshotFromState(body.state, { now: now(), extras: body.extras || null, live: body.live || null }) : null;
    let after = 0;
    if (status === 404) {
      e.snap = null;
      if (e.missing) after = missingMs;                 // no row yet: it comes with the run's first frame
    } else if (!snap) {
      after = rereadMs;                                 // offline or refused: keep what is known, ask again later
    } else {
      e.snap = snap;
      reads += 1;
      readNo.set(snap, reads);
      e.readFor = forStatus;
      if (!snap.terminal) after = rereadMs;
    }
    if (after) {
      e.timer = setTimeout(() => {
        e.timer = null;
        if (!destroyed && rest.get(id) === e && ids.has(id) && !e.inflight) readRun(id, e);
      }, after);
    }
    changed();
  }

  /** The REST entry of a run: read when nothing is known, or when `forStatus` (a finished status) is new. */
  function restRun(id, { forStatus = null, missing = false } = {}) {
    let e = rest.get(id);
    if (!e) {
      e = { snap: undefined, readFor: null, want: null, missing, inflight: false, timer: null };
      rest.set(id, e);
    }
    e.missing = missing;
    if (e.inflight || e.timer) return e;
    if (e.snap === undefined || (forStatus && e.snap !== null && e.readFor !== forStatus)) {
      e.want = forStatus;
      readRun(id, e);
    }
    return e;
  }

  // ---- a run's files (GET /api/runs/:id/artifacts, oldest first, every page) ----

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
      for (const a of body.artifacts) if (isObj(a) && str(a.relPath)) list.push({ relPath: a.relPath, kind: str(a.kind) });
      if (!Number.isInteger(body.nextOffset) || body.nextOffset <= offset) break;
      offset = body.nextOffset;
    }
    e.inflight = false;
    if (ok) e.list = list;
    e.readFor = forKey;                                 // a failed read waits for the next frame or status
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

  /** A run's files, read when first wanted and again when `key` moves (a REST read, a new status); an artifact frame
   *  of a held run reads them again a moment later (filesSoon). */
  function filesOf(pid, key) {
    let e = files.get(pid);
    if (!e) {
      e = { list: null, inflight: false, readFor: undefined, want: key, again: false, timer: null };
      files.set(pid, e);
    }
    e.want = key;
    if (!e.inflight && !e.timer && e.readFor !== key) readFiles(pid, e);
    return e.list;
  }

  // ---- the plans a planning run's step with task cells lists (GET /api/runs/:id/tasks) ----

  async function readTasks(pid, e) {
    e.inflight = true;
    const forTotal = e.want;
    const { status, body } = await getJson(tasksUrl(pid));
    if (destroyed || tasks.get(pid) !== e) return;
    e.inflight = false;
    if (status === 200 && isObj(body) && Array.isArray(body.tasks)) e.value = body.tasks.filter(isObj);
    else if (status === 404) e.value = [];
    e.readFor = forTotal;                              // a failed read waits for the next total
    if (e.readFor !== e.want) readTasks(pid, e);       // a total changed while this read was out
    changed();
  }

  /** The plans the step with task cells lists, each its title and its task's state (the engine's status), read when its
   *  total first shows and when it changes. */
  function tasksOf(pid, line) {
    const step = line && Array.isArray(line.steps)
      ? line.steps.find((s) => isObj(s) && isObj(s.tasks) && Number(s.tasks.total) > 0) : null;
    if (!step) return null;
    let e = tasks.get(pid);
    if (!e) {
      e = { value: null, readFor: null, want: null, inflight: false };
      tasks.set(pid, e);
    }
    e.want = `${step.id}:${step.tasks.total}`;
    if (!e.inflight && e.readFor !== e.want) readTasks(pid, e);
    return (e.value || []).filter((t) => t.node === step.id).map((t) => ({ title: str(t.title), state: str(t.status) }));
  }

  // ---- the cards ----

  /** The server's read of an ended run, standing in for the tab's copy of it. The reason a run failed is the one fact
   *  only the tab may hold (the server's entry is gone after a restart): it is kept. */
  function serverRun(held, r) {
    const why = str(held.run.error);
    if (!why || str(r.run.error)) return r;
    const s = { ...r, run: { ...r.run, error: why } };
    readNo.set(s, readNo.get(r) || 0);                  // the line cache's sequence is the read's
    return s;
  }

  /** A run's snapshot: the tab's own (with the server's read once it ended), else the REST one; undefined while it
   *  is read, null when the server has no row. */
  function snapOf(pid, liveId, missing) {
    const held = heldOf(pid, liveId);
    if (held) {
      const id = held.pipelineId || pid;
      if (held.terminal && id) {
        const e = restRun(id, { forStatus: held.status });
        const r = e.snap;
        // A tab that got the run from a hello after it ended (a page loaded since) holds its graph and none of what
        // it did: no step rows, no clock. The server's read of this ending is the run then; while the first read is
        // out there is nothing to draw, as for a run the tab does not hold (a failed read leaves the tab's copy).
        const empty = isObj(held.run) && Array.isArray(held.run.steps) && !held.run.steps.length;
        if (empty && r === undefined && e.inflight) return undefined;
        if (isObj(r)) {
          if (empty && r.terminal && r.status === held.status && isObj(r.run)) return serverRun(held, r);
          return { ...held, pr: held.pr || r.pr, results: held.results || r.results, watch: held.watch || r.watch,
            ...(r.prUnknown ? { prUnknown: true } : {}) };
        }
      }
      return held;
    }
    const id = pid || liveId;
    if (!id) return undefined;
    return restRun(id, { missing }).snap;
  }

  /** What a snapshot's words are built from: runModel's input and model, and the run's status line. */
  function partsFrom(s, key) {
    const input = modelInput(s, s.status, null, doc);
    const t = now();
    const model = runModel(input, { now: t });
    const end = lineEndFor({ run: input, model });
    const r = isObj(s.run) ? s.run : {};
    // The line is built again on a new read or a run frame (`_decorSeq`), and when what the model adds moves.
    const seq = s.source === 'rest' ? `rest:${readNo.get(s) || 0}` : `live:${r._decorSeq || 0}`;
    const steps = Array.isArray(input.steps) ? input.steps : [];
    const sig = [input.status, steps.length, steps.length ? steps[steps.length - 1].status : '', model.state,
      model.pr ? model.pr.id : '', end ? end.key : ''].join('|');
    const line = lines.get(key, seq, sig, () => runLine({ run: input, model, end }));
    return { input, model, line, t };
  }

  function cardFrom(s, key) {
    const { input, model, line, t } = partsFrom(s, key);
    const pid = str(s.pipelineId);
    const fileKey = s.source === 'rest' ? `${input.status}|${readNo.get(s) || 0}` : input.status;
    const card = runCardOf({ run: input, model, line, activity: isObj(input.activity) ? input.activity : {},
      files: pid ? filesOf(pid, fileKey) : null, canCreatePr: !!canCreatePr(), now: t });
    // The server words a question it holds (askWordsOf, `live.asking`): its own text, which the bare words lose.
    const pq = s.source === 'rest' && isObj(input.pendingQuestion) ? input.pendingQuestion : null;
    if (pq && card.wait && card.wait.kind === 'ask') {
      return { ...card, wait: { ...card.wait, title: str(pq.heading) || card.wait.title, text: typeof pq.text === 'string' ? pq.text : card.wait.text } };
    }
    return card;
  }

  /** A run with no row yet: the Worca row. */
  function startingCard() {
    const input = { status: 'starting' };
    const model = runModel(input, { now: now() });
    return runCardOf({ run: input, model, line: null, now: now() });
  }

  function runCard(pid, liveId, { ended = false, key = pid || liveId } = {}) {
    if (!pid && !liveId) return ended ? GONE : startingCard();   // no run yet (a sequence's first run before its row)
    const s = snapOf(pid, liveId, !ended);
    if (s === undefined) return null;
    if (s === null) return ended ? GONE : startingCard();
    return cardFrom(s, key);
  }

  /** A planning run's plans (D23), one row each from the tasks of its step with task cells: a plan is done once it
   *  is written, whatever builds it later. null for any other run, or while no plan is known. */
  function plansOf(follow) {
    if (destroyed || !isObj(follow) || follow.plans !== true || !str(follow.run)) return null;
    try {
      const card = runCard(follow.run, follow.liveId, { ended: !!follow.ended, key: follow.key });
      const list = card && card.line ? tasksOf(follow.run, card.line) : null;
      return list && list.length ? planRowsOf({ tasks: list }) : null;
    } catch {
      return null;
    }
  }

  function cardOf(follow) {
    if (destroyed || !isObj(follow)) return null;
    try {
      return runCard(follow.run, follow.liveId, { ended: !!follow.ended, key: follow.key });
    } catch {
      return null;
    }
  }

  /** Who works now in a followed run that has not ended (workingAgentsOf: each agent, its newest tool line and its
   *  helpers at work), for the chat's agents line; none while the run is read, has no row or nobody works. */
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
    const s = heldOf(follow.run, follow.liveId) || (rest.get(follow.run || follow.liveId) || {}).snap;
    return refFrom(follow, isObj(s) ? s : null);
  }

  /** Every run id (pipeline and live) the follow stands for. */
  function runsOf(follow) {
    const out = new Set();
    if (!isObj(follow)) return out;
    if (str(follow.run)) out.add(follow.run);
    if (str(follow.liveId)) out.add(follow.liveId);
    const h = follow.liveId ? heldOf(null, follow.liveId) : null;
    if (h && h.pipelineId) out.add(h.pipelineId);
    return out;
  }

  // ---- what is wanted, the store's frames, the tick ----

  function reindex() {
    const next = new Set();
    for (const f of wanted) {
      if (f.run) next.add(f.run);
      if (f.liveId) next.add(f.liveId);
      const h = f.liveId ? heldOf(null, f.liveId) : null;   // a run linked before its pipeline id: the held one's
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
    // Start the reads now: the first paint then often has its facts.
    for (const f of wanted) snapOf(f.run, f.liveId, !f.ended);
    const keep = new Set(ids);
    for (const [id, e] of rest) if (!keep.has(id)) { clearTimeout(e.timer); rest.delete(id); }
    for (const [id, e] of files) if (!keep.has(id)) { clearTimeout(e.timer); files.delete(id); }
    for (const id of tasks.keys()) if (!keep.has(id)) tasks.delete(id);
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
    if (type === 'run-created') reindex();             // a run linked by its live id now has a pipeline id
    changed();
  }) : null;

  function destroy() {
    destroyed = true;
    if (ticker) clearInterval(ticker);
    ticker = null;
    for (const e of rest.values()) clearTimeout(e.timer);
    for (const e of files.values()) clearTimeout(e.timer);
    if (typeof unsubscribe === 'function') unsubscribe();
  }

  return { want, cardOf, plansOf, agentsOf, refOf, runsOf, destroy };
}
