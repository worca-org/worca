// ui/public/run-page/hand-off.mjs — a live run that is over: its page points to the saved one, or gives way to it.
import { isNoProjectRun, NO_PROJECT_KEY } from '../run-kind.mjs';
import { RD_TERMINAL, isTerminalStatus } from '../runs/step-model.mjs';
import { hdHash } from '../history/history-detail.mjs';
import { runDetailParts } from './live-page.mjs';

export function createHandOff({ deps }) {
  const { historyCache, paintRdActions, acknowledgeRun, replaceRoute, parseHash, runs, rdHistoryRecord, goRunsList } = deps;

  // ── Terminal state + the hand-over to the saved run (§5.2) ──────────────────

  // The projectKey half of `#history/<projectKey>/<pipelineId>`. A live run carries
  // only projectDir, and projectKey is a server-side slug+sha1(canonicalProjectRoot)
  // (src/core/store.mjs) that /api/projects never exposes. The History dataset is
  // the one client-side mapping — its rows carry {id, projectKey, projectDir} and it
  // is background-loaded on the first hello. Exact id match first; then ANY row from
  // the same projectDir, which is what covers a pipeline created after this tab
  // loaded. '' when neither resolves — the caller omits the link rather than
  // inventing a key.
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

  // Flip the open screen between live and terminal. Idempotent and called on EVERY
  // repaint (including the first), so opening an already-finished lingering run
  // (D16) lands in the terminal state directly rather than flashing live controls.
  function paintRdTerminal(screen, r, m) {
    if (!screen) return;
    const terminal = RD_TERMINAL.includes(r.status);

    const pill = screen.querySelector('.rd-status');
    // ADD only, never toggle off: paintRdHeader sets `.parked` for
    // `terminal || isPaused(r) || pausing || interrupted`, and this function runs
    // AFTER it. A toggle would strip the class from a PAUSED, non-terminal run and
    // restart the pulsing dot on a run where nothing is running.
    if (pill && terminal) pill.classList.add('parked');
    const graph = screen.querySelector('.rd-graph');
    if (graph) graph.classList.toggle('settled', terminal);
    // Drives `.rd-terminal .rd-sec-logs .log::after{display:none}` — the blinking
    // green caret is the visual half of "the log stops growing" (D8, §9's wr-blink).
    screen.classList.toggle('rd-terminal', terminal);

    if (terminal) rdHandOffOpen();
    paintRdActions(screen, r, m);                    // slice 4 (D4): the model decides which bar buttons show
  }

  // A finished run IS its saved run: once History has its finished row, the Running page
  // hands over on the same glance or Details tab (the tab keys match). replaceRoute, so
  // Back skips the live page. '' while the run is live or paused, or before its row lands —
  // a row that is still `live` may not have the final state on disk yet.
  // The finished History row a finished live run hands over to, or null.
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
    acknowledgeRun(r.runId);   // its result is on screen: the live row gives way to the saved one
    replaceRoute(to);
    return true;
  }

  // The open Running page: called when its run finishes and whenever History's rows change.
  function rdHandOffOpen() {
    const [view, param] = parseHash();
    if (view !== 'running' || !deps.runDetailState || !deps.runDetailState.screen) return;
    const { runId, mode, tab } = runDetailParts(param);
    if (runId !== deps.runDetailState.runId) return;
    rdHandOffToSaved(runs.get(runId), mode, tab);
  }

  // What the live Archive's DELETE is addressed by: the History row, else the run itself. A finished run's row turns
  // terminal and the page hands off to the saved run (rdSavedRow) about as soon as History lists it, so waiting for the
  // row would leave the live Archive all but unreachable.
  function rdArchiveRecord(r) {
    if (!r || !r.pipelineId) return null;
    const rec = rdHistoryRecord(r);
    if (rec) return rec;
    return r.workspaceId
      ? { id: r.pipelineId, title: r.title, projectKey: `workspaces/${r.workspaceId}`, target: 'workspace' }
      : { id: r.pipelineId, title: r.title, projectKey: historyKeyForRun(r), projectDir: r.projectDir };
  }

  // After Archive on the live page: the Runs page shows the list itself.
  function leaveLiveRun() {
    goRunsList();
  }

  return { historyKeyForRun, paintRdTerminal, rdHandOffToSaved, rdHandOffOpen, rdArchiveRecord, leaveLiveRun };
}
