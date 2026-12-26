import { isNoProjectRun, NO_PROJECT_KEY } from '../run-kind.mjs';
import { RD_TERMINAL, isTerminalStatus } from '../runs/step-model.mjs';
import { hdHash } from '../history/history-detail.mjs';
import { runDetailParts } from './live-page.mjs';

export function createHandOff({ deps }) {
  const { historyCache, paintRdActions, acknowledgeRun, replaceRoute, parseHash, runs, rdHistoryRecord, goRunsList } = deps;

  function historyKeyForRun(r) {
    if (isNoProjectRun(r)) return NO_PROJECT_KEY;
    const rows = Array.isArray(historyCache.historyAll) ? historyCache.historyAll : [];
    if (r.pipelineId) {
      const byId = rows.find((p) => p && p.id === r.pipelineId && p.projectKey);
      if (byId) return byId.projectKey;
    }
    if (r.projectDir) {
      const byDir = rows.find((p) => p && p.projectDir === r.projectDir && p.projectKey);
      if (byDir) return byDir.projectKey;
    }
    return '';
  }

  function paintRdTerminal(screen, r, m) {
    if (!screen) return;
    const terminal = RD_TERMINAL.includes(r.status);

    const pill = screen.querySelector('.rd-status');
    if (pill && terminal) pill.classList.add('parked');
    const graph = screen.querySelector('.rd-graph');
    if (graph) graph.classList.toggle('settled', terminal);
    screen.classList.toggle('rd-terminal', terminal);

    if (terminal) rdHandOffOpen();
    paintRdActions(screen, r, m);
  }

  function rdSavedRow(r) {
    if (!r || !RD_TERMINAL.includes(r.status) || !r.pipelineId) return null;
    const row = (historyCache.historyAll || []).find((p) => p && p.id === r.pipelineId && p.projectKey);
    if (!row || row.live || !isTerminalStatus(row.status)) return null;
    return row;
  }

  function rdSavedRoute(r, mode = 'glance', tab = '') {
    const row = rdSavedRow(r);
    return row ? hdHash({ projectKey: row.projectKey, id: r.pipelineId }, mode, tab) : '';
  }

  function rdHandOffToSaved(r, mode, tab) {
    const to = rdSavedRoute(r, mode, tab);
    if (!to) return false;
    acknowledgeRun(r.runId);
    replaceRoute(to);
    return true;
  }

  function rdHandOffOpen() {
    const [view, param] = parseHash();
    if (view !== 'running' || !deps.runDetailState || !deps.runDetailState.screen) return;
    const { runId, mode, tab } = runDetailParts(param);
    if (runId !== deps.runDetailState.runId) return;
    rdHandOffToSaved(runs.get(runId), mode, tab);
  }

  function rdArchiveRecord(r) {
    if (!r || !r.pipelineId) return null;
    const rec = rdHistoryRecord(r);
    if (rec) return rec;
    return r.workspaceId
      ? { id: r.pipelineId, title: r.title, projectKey: `workspaces/${r.workspaceId}`, target: 'workspace' }
      : { id: r.pipelineId, title: r.title, projectKey: historyKeyForRun(r), projectDir: r.projectDir };
  }

  function leaveLiveRun() {
    goRunsList();
  }

  return { historyKeyForRun, paintRdTerminal, rdHandOffToSaved, rdHandOffOpen, rdArchiveRecord, leaveLiveRun };
}
