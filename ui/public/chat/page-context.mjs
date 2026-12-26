import { pageChips, pageScopeOf } from '../ask-page-chips.mjs';
import { parseHistDetailParam } from '../history/history-detail.mjs';
import { parseProjParam } from '../projects/project-page.mjs';
import { VIEW_NAMES } from '../router.mjs';
import { parseWsParam } from '../workspace-map/workspaces-page.mjs';

export function createPageContext({ deps, page }) {
  const {
    runs, state, detailTabsOf, parseHash, runDetailParts, projectByKey, selectedProjectPath, workspaceById, historyKeyForRun,
  } = deps;
  function runPagePart(screen, mode) {
    if (mode !== 'details') return 'glance';
    const tabs = screen ? detailTabsOf(screen) : null;
    if (tabs) for (const [key, cell] of tabs.cells) if (cell.btn.classList.contains('active')) return key;
    return 'overview';
  }

  function liveRunContext(ctx, r, screen, mode) {
    ctx.runId = r.runId;
    if (r.pipelineId) ctx.pipelineId = r.pipelineId;
    if (r.kind === 'workspace-run' && r.workspaceId) ctx.workspaceId = r.workspaceId;
    else if (r.projectDir) ctx.projectDir = r.projectDir;
    ctx.runPage = runPagePart(screen, mode);
    const diffSec = screen && screen.querySelector('.rd-sec[data-sec="diff"]:not([hidden])');
    const selected = ctx.runPage === 'diff' && diffSec ? diffSec.querySelector('.rd-diff-row.active') : null;
    if (selected && selected.dataset.path) {
      ctx.diffPath = selected.dataset.project
        ? `${selected.dataset.path} (member ${selected.dataset.project})`
        : selected.dataset.path;
    }
    return ctx;
  }

  function savedRunContext(ctx, p, screen, mode) {
    ctx.pipelineId = p.id;
    if (p.workspace) ctx.workspaceId = p.projectKey.slice('workspaces/'.length);
    else ctx.projectKey = p.projectKey;
    ctx.runPage = runPagePart(screen, mode);
    // Why: Hidden tabs keep their nodes: without :not([hidden]) the chat is told of a file no longer on screen.
    const diffSec = screen?.querySelector('.hd-sec[data-sec="diff"]:not([hidden])');
    const selected = diffSec?.querySelector('.hd-diff-file.active');
    if (selected && selected.dataset.path) {
      ctx.diffPath = selected.dataset.project
        ? `${selected.dataset.path} (member ${selected.dataset.project})`
        : selected.dataset.path;
    }
    return ctx;
  }

  function getPageContext() {
    const [view, param] = parseHash();
    const ctx = { view: VIEW_NAMES.includes(view) ? view : 'chat' };
    if (ctx.view === 'chat') return { view: 'chat' };
    if (ctx.view === 'running' && param) {
      const parts = runDetailParts(param);
      const runId = parts.runId;
      const r = runs.get(runId);
      if (r) return liveRunContext(ctx, r, deps.runDetailState && deps.runDetailState.screen, parts.mode);
    }
    if (ctx.view === 'history' && param) {
      const p = parseHistDetailParam(param);
      if (p) {
        ctx.view = 'history-detail';
        return savedRunContext(ctx, p, deps.historyDetail.histDetailState && deps.historyDetail.histDetailState.screen, p.mode);
      }
    }
    if (ctx.view === 'projects' && param) {
      const parsed = parseProjParam(param);
      if (parsed && projectByKey(parsed.key)) { ctx.view = 'project-detail'; ctx.projectKey = parsed.key; ctx.pageProjectKey = parsed.key; return ctx; }
    }
    if (ctx.view === 'new' && state.runTarget === 'workspace' && state.selectedWorkspaceId) {
      ctx.workspaceId = state.selectedWorkspaceId;
      return ctx;
    }
    if (ctx.view === 'new' && state.runTarget !== 'workspace') {
      const dir = selectedProjectPath();
      if (dir) ctx.projectDir = dir;
      return ctx;
    }
    if (ctx.view === 'workspaces' && param) {
      const ws = parseWsParam(param);
      if (ws && workspaceById(ws.id)) { ctx.workspaceId = ws.id; ctx.pageWorkspaceId = ws.id; return ctx; }
    }
    if (ctx.view === 'team-policy') {
      if (deps.tpState.scopeId) ctx.tpScope = deps.tpState.scopeId;
      return ctx;
    }
    if (ctx.view === 'team-metrics') {
      if (deps.tmState.scopeId) ctx.tmScope = deps.tmState.scopeId;
      ctx.tmRange = deps.tmState.range;
      ctx.tmGroupBy = deps.tmState.groupBy;
      const f = Object.entries(deps.tmState.filter || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}=${v}`).join(';');
      if (f) ctx.tmFilter = f.slice(0, 200);
      return ctx;
    }
    const dir = selectedProjectPath();
    if (dir) { ctx.projectDir = dir; ctx.projectSource = 'fallback'; }
    return ctx;
  }
  function toolPageContext() {
    const ctx = getPageContext();
    if (ctx.view === 'chat') {
      const sc = page.askPanel?.scope?.() || null;
      const chatId = page.askPanel?.threadId?.() || null;
      return { view: 'chat', chatId, chatProjectKey: sc && sc.pinned && sc.projectKey ? sc.projectKey : null, chatDesign: !!chatId && deps.designStudio?.threadId === chatId };
    }
    if (ctx.view === 'running' && ctx.runId && !ctx.projectKey && !ctx.workspaceId) {
      const r = runs.get(ctx.runId);
      const key = r ? historyKeyForRun(r) : '';
      if (key) ctx.projectKey = key;
    }
    return ctx;
  }
  function getPageChips() {
    const ctx = getPageContext();
    const names = {};
    if (ctx.runId || ctx.pipelineId) {
      const live = ctx.runId ? runs.get(ctx.runId) : null;
      const saved = !live && deps.historyDetail.histDetailState && deps.historyDetail.histDetailState.id === ctx.pipelineId ? deps.historyDetail.histDetailState.record : null;
      const row = live || saved;
      if (row && row.title) names.run = row.title;
      if (row && row.status) names.runStatus = row.status;
    }
    if (ctx.pageProjectKey) names.project = projectByKey(ctx.pageProjectKey)?.name || '';
    if (ctx.pageWorkspaceId) names.workspace = workspaceById(ctx.pageWorkspaceId)?.name || '';
    return pageChips(ctx, names);
  }
  function getPageScope(ctx) {
    return pageScopeOf(ctx && typeof ctx === 'object' ? ctx : getPageContext(), state.projects, state.workspaces);
  }

  return { getPageContext, toolPageContext, getPageChips, getPageScope };
}
