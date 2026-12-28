import { snapshotFromState, PROGRESS_CARD_TYPE } from '../ask-run-card.mjs';
import { isNoProjectRun } from '../run-kind.mjs';
import { NO_PROJECT_KEY, NO_PROJECT_NAME } from '../../../src/shared/no-project.mjs';
import { isObj } from '../../../src/shared/is.mjs';

export const RUN_REREAD_MS = 30_000;
const PIPELINE_ID_RE = /^[0-9a-f]{8}$/;
const LATE_STATUS = new Set(['done', 'complete', 'completed', 'stopped', 'error']);

export function progressIdent(block) {
  const card = (block && block.card) || {};
  const cardId = (block && block.id) || null;
  if (card.type === PROGRESS_CARD_TYPE) {
    return { cardId, pipelineId: card.pipelineId || null, runId: card.runId || null, projectKey: card.projectKey || null,
      workspaceId: card.workspaceId || null, title: card.title || '', label: card.label || '',
      ...(isObj(card.fix) ? { fix: card.fix } : {}),
      ...(isObj(card.feature) ? { feature: card.feature } : {}) };
  }
  const none = card.target === 'none';
  return { cardId, pipelineId: null, runId: (block && block.runId) || null, projectKey: none ? NO_PROJECT_KEY : (card.projectKey || null),
    workspaceId: card.workspaceId || null, title: card.title || card.brief || 'run', label: none ? NO_PROJECT_NAME : (card.workspaceName || card.projectName || '') };
}

export function runRefOf(ident, snap) {
  const s = snap || {};
  const i = ident || {};
  return {
    runId: s.runId || i.runId || null,
    pipelineId: s.pipelineId || i.pipelineId || null,
    projectKey: s.projectKey || i.projectKey || null,
    workspaceId: s.workspaceId || i.workspaceId || null,
    projectDir: s.projectDir || '',
    title: s.title || i.title || '',
    branch: s.branch || '',
    status: s.status || '',
  };
}

export function adoptLink(ident, link) {
  if (!ident || !isObj(link)) return;
  if (link.pipelineId) ident.pipelineId = link.pipelineId;
  if (link.runId && !PIPELINE_ID_RE.test(link.runId)) ident.runId = link.runId;
}

export function resolveRun({ store = null, ident, rest = null }) {
  let snap = null;
  if (store) {
    if (ident.pipelineId && typeof store.byPipeline === 'function') snap = store.byPipeline(ident.pipelineId);
    if (!snap && ident.runId && typeof store.get === 'function') snap = store.get(ident.runId);
  }
  if (!snap) return rest || null;
  if (snap.pipelineId && !ident.pipelineId) ident.pipelineId = snap.pipelineId;
  if (snap.runId) ident.runId = snap.runId;
  if (rest && rest.pipelineId && rest.pipelineId === snap.pipelineId) {
    if (snap.terminal && rest.terminal && rest.status === snap.status) return { ...rest, runId: snap.runId, branch: snap.branch || rest.branch };
    return { ...snap, results: rest.results, artifacts: rest.artifacts, moreArtifacts: rest.moreArtifacts, artifactsTotal: rest.artifactsTotal,
      pr: rest.pr, prUnknown: rest.prUnknown, branch: snap.branch || rest.branch, rounds: rest.rounds, watch: rest.watch,
      labels: rest.labels ?? snap.labels, ...(rest.workMode ? { workMode: rest.workMode, changes: rest.changes } : {}) };
  }
  return snap;
}

export function createRunReads({ fetch = null, now = () => Date.now(), rereadMs = RUN_REREAD_MS } = {}) {
  const newest = new Map();
  let sent = 0;

  const young = (r) => now() - r.at < rereadMs;

  async function get(id, r) {
    let answer = { status: 0, ok: false, body: null };
    try {
      const res = await fetch(`/api/ask/runs/${encodeURIComponent(id)}`);
      if (res) answer = { status: res.status, ok: !!res.ok, body: res.ok ? await res.json() : null };
    } catch {}
    r.out = false;
    r.failed = !answer.ok && answer.status !== 404;
    return answer;
  }
  function send(id) {
    for (const [key, old] of newest) if (!old.out && !young(old)) newest.delete(key);
    sent += 1;
    const r = { no: sent, at: now(), out: true, failed: false, answer: null };
    newest.set(id, r);
    r.answer = get(id, r);
    return r;
  }

  function reader() {
    const had = new Map();
    const take = (id, r) => {
      had.set(id, Math.max(had.get(id) || 0, r.no));
      return r.answer;
    };
    return {
      first(id) {
        const r = newest.get(id);
        return take(id, r && r.out && young(r) ? r : send(id));
      },
      due(id) {
        const r = newest.get(id);
        return take(id, r && !r.failed && young(r) && r.no > (had.get(id) || 0) ? r : send(id));
      },
      fresh: (id) => take(id, send(id)),
    };
  }
  return { reader };
}

export function createRunSource({ store = null, fetch = null, reads = null, ident, now = () => Date.now(), rereadMs = RUN_REREAD_MS, onChange = () => {} }) {
  const id = ident;
  const shared = reads || (typeof fetch === 'function' ? createRunReads({ fetch, now, rereadMs }) : null);
  const reader = shared ? shared.reader() : null;
  let rest = null;
  let gone = false;
  let answered = false;
  let reading = false;
  let again = false;
  let nextAt = 0;
  let dead = false;
  const tried = new Set();

  const snap = () => resolveRun({ store, ident: id, rest });

  async function read(how = 'first') {
    const pid = id.pipelineId || null;
    const key = pid || id.runId;
    if (dead || !key || !reader) return;
    if (reading) { again = true; return; }
    reading = true;
    const { status, ok, body } = await reader[how](key);
    const state = ok && body ? body.state : null;
    if (status === 404) gone = !answered;
    else if (state && typeof state.status === 'string' && typeof state.id === 'string' && (!pid || state.id === pid)) {
      rest = snapshotFromState(state, { now: now(), extras: body.extras || null, live: body.live || null });
      answered = true;
      gone = false;
      if (!id.pipelineId) id.pipelineId = state.id;
      if (body.live && body.live.runId) id.runId = body.live.runId;
      tried.add(`${state.id}:${rest.status}`);
    }
    reading = false;
    nextAt = now() + rereadMs;
    if (dead) return;
    onChange();
    if (again) { again = false; read('fresh'); }
  }

  function settle() {
    const s = snap();
    if (!s || !s.terminal || !id.pipelineId) return;
    const key = `${id.pipelineId}:${s.status}`;
    if (!tried.has(key)) { tried.add(key); read('fresh'); }
  }

  function tick(shown = true) {
    if (dead || !shown || reading) return;
    const s = snap();
    if (s && s.source === 'live' && !s.terminal) return;
    if (!(id.pipelineId || id.runId) || now() < nextAt) return;
    if (!(s && s.terminal)) { read('due'); return; }
    const late = `${id.pipelineId}:late`;
    if (id.pipelineId && LATE_STATUS.has(String(s.status || '')) && !s.results && !tried.has(late)) { tried.add(late); read('fresh'); }
  }

  function frame(runId, type) {
    if (dead || runId !== id.runId) return;
    if (type === 'done') { tried.clear(); if (reading) again = true; }
    if (type === 'artifact') {
      const s = snap();
      if (s && s.terminal && isNoProjectRun(s)) { tried.clear(); if (reading) again = true; }
    }
  }

  function refresh() {
    if (dead) return;
    tried.clear();
    nextAt = 0;
    if (reading) again = true;
    else read('fresh');
  }

  return {
    ident: id,
    snap,
    read,
    settle,
    tick,
    frame,
    refresh,
    adopt: (link) => adoptLink(id, link),
    get gone() { return gone && !snap(); },
    get answered() { return answered; },
    get reading() { return reading; },
    get due() { return !reading && now() >= nextAt; },
    destroy() { dead = true; },
  };
}
