import { jsonResult } from '../http.mjs';
import { notify } from '../feedback.mjs';
import { chipClass, workspaceReadinessAggregate } from '../readiness-chip.mjs';
import { READINESS_RUN_TITLES } from '../projects/readiness-menu.mjs';
import { basenameOf } from '../projects/projects-page.mjs';

const OFFERS = [['.ws-eval', 'check'], ['.ws-setup-ai', 'setup']];
const listOf = (v) => (Array.isArray(v) ? v : []);

export function createWorkspaceReadiness({ deps }) {
  const { state, localStorage, projectByKey, workspaceById, beginRun } = deps;
  const infos = {};

  function aggregateOf(w) {
    const keys = listOf(w.projectKeys);
    return workspaceReadinessAggregate(listOf(w.projectPaths).map((path, i) => {
      const p = (keys[i] && projectByKey(keys[i])) || state.projects.find((q) => q.path === path);
      return deps.readinessMenu.readinessOff || !p ? null : p.readiness || null;
    }));
  }

  function paintMembers(card, w) {
    if (!card || !w) return;
    const agg = aggregateOf(w);
    const head = card.querySelector('.wd-members-rd');
    if (head) {
      head.className = agg.level === 'unknown' ? 'wd-members-rd' : `wd-members-rd ${chipClass('pl-rd', agg.level)}`;
      head.textContent = agg.known ? `${agg.ready} of ${agg.total} agent-ready` : '';
    }
    deps.readinessMenu.paintMemberChips(card);
  }

  function paintActions() {
    const { wsDetail } = deps;
    if (!wsDetail || !wsDetail.screen) return;
    const info = infos[wsDetail.id];
    const w = workspaceById(wsDetail.id);
    const allReady = !!w && aggregateOf(w).level === 'ready';
    for (const [sel, kind] of OFFERS) {
      const b = wsDetail.screen.querySelector(sel);
      if (!b) continue;
      b.hidden = !(info && info.available && info.available[kind] && !info.live) || deps.readinessMenu.readinessOff || (kind === 'setup' && allReady);
      b.disabled = false;
    }
  }

  function paint() {
    const { wsDetail } = deps;
    if (!wsDetail || !wsDetail.screen) return;
    paintMembers(wsDetail.screen.querySelector('.wd-members'), workspaceById(wsDetail.id));
    paintActions();
  }

  async function refresh(id) {
    const { ok, data } = await jsonResult('GET', `/api/workspaces/${encodeURIComponent(id)}/readiness`);
    if (ok && data.available) infos[id] = data; else delete infos[id];
    paintActions();
    return infos[id] || null;
  }

  async function start(id, kind) {
    const w = workspaceById(id);
    const title = READINESS_RUN_TITLES[kind];
    const { ok, data } = await jsonResult('POST', `/api/workspaces/${encodeURIComponent(id)}/readiness-run`, { kind });
    if (!ok || !data.runId) { notify({ tone: 'err', title: data.error || `${title} could not be started` }); return false; }
    infos[id] = { ...(infos[id] || { available: { check: true, setup: true } }), live: { runId: data.runId, pipelineId: data.pipelineId || null, status: 'running', title, workspaceId: id } };
    paintActions();
    const paths = listOf(w && w.projectPaths);
    beginRun(data.runId, paths[0] || '', title, { workspaceId: id, workspaceName: w && w.name, projectNames: paths.map(basenameOf) });
    return true;
  }

  function wireActions(screen, id) {
    for (const [sel, kind] of OFFERS) {
      const b = screen.querySelector(sel);
      b?.addEventListener('click', async () => { b.disabled = true; if (!(await start(id, kind))) b.disabled = false; });
    }
    void refresh(id);
  }

  async function noticeAfterScan(id) {
    const { wsDetail } = deps;
    if (!wsDetail || deps.readinessMenu.readinessOff || wsDetail.id !== id) return;
    const w = workspaceById(id);
    if (!w) return;
    const levels = listOf(w.projectKeys).map((k) => projectByKey(k)?.readiness?.level);
    if (!levels.some((l) => l && l !== 'ready' && l !== 'unknown')) return;
    const info = await refresh(id);
    if (!info || !info.available.check || info.live) return;
    const seenKey = `readiness-ws-notice-seen:${id}`;
    try {
      if (localStorage.getItem(seenKey)) return;
      localStorage.setItem(seenKey, '1');
    } catch {}
    notify({ tone: 'warn', title: `${w.name || id}: some projects are not agent-ready`, action: { label: 'Evaluate with AI', run: () => void start(id, 'check') }, key: `readiness-ws-${id}` });
  }

  const shows = (key) => !!deps.wsDetail && listOf(workspaceById(deps.wsDetail.id)?.projectKeys).includes(key);
  const refreshShown = () => (deps.wsDetail ? refresh(deps.wsDetail.id) : null);

  return { paintMembers, paint, wireActions, noticeAfterScan, shows, refreshShown };
}
