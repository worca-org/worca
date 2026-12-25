// ui/public/chat/page-context.mjs — what the chat and the tool panel are told about the page on screen: its ids, its chips and its scope.
import { pageChips, pageScopeOf } from '../ask-page-chips.mjs';
import { parseHistDetailParam } from '../history/history-detail.mjs';
import { parseProjParam } from '../projects/project-page.mjs';
import { VIEW_NAMES } from '../router.mjs';
import { parseWsParam } from '../workspace-map/workspaces-page.mjs';

export function createPageContext({ deps, page }) {
  const {
    runs, state, detailTabsOf, parseHash, runDetailParts, projectByKey, selectedProjectPath, workspaceById, historyKeyForRun,
  } = deps;
  // Server-resolvable page context only (§6.5 keys); the server re-validates and
  // resolves every id against its own rows — never send titles or names.
  // Which part of an open run page is showing: 'glance', or the active Details tab's key
  // (prompt.mjs RUN_PAGE_PARTS). Read from the live screen, since a tab click only
  // replaceState()s the hash.
  function runPagePart(screen, mode) {
    if (mode !== 'details') return 'glance';
    const tabs = screen ? detailTabsOf(screen) : null;
    if (tabs) for (const [key, cell] of tabs.cells) if (cell.btn.classList.contains('active')) return key;
    return 'overview';
  }

  // The run-page half of the page context for an open live screen: its ids, the part on screen and the
  // Diff file (#running/…).
  function liveRunContext(ctx, r, screen, mode) {
    ctx.runId = r.runId;
    if (r.pipelineId) ctx.pipelineId = r.pipelineId;
    if (r.kind === 'workspace-run' && r.workspaceId) ctx.workspaceId = r.workspaceId;
    else if (r.projectDir) ctx.projectDir = r.projectDir;
    ctx.runPage = runPagePart(screen, mode);
    // The file open in the (live) Diff tab, as on History below.
    const diffSec = screen && screen.querySelector('.rd-sec[data-sec="diff"]:not([hidden])');
    const selected = ctx.runPage === 'diff' && diffSec ? diffSec.querySelector('.rd-diff-row.active') : null;
    if (selected && selected.dataset.path) {
      ctx.diffPath = selected.dataset.project
        ? `${selected.dataset.path} (member ${selected.dataset.project})`
        : selected.dataset.path;
    }
    return ctx;
  }

  // The saved screen's twin; `p` = { projectKey, id, workspace } (parseHistDetailParam's shape).
  function savedRunContext(ctx, p, screen, mode) {
    ctx.pipelineId = p.id;
    if (p.workspace) ctx.workspaceId = p.projectKey.slice('workspaces/'.length);
    else ctx.projectKey = p.projectKey;
    ctx.runPage = runPagePart(screen, mode);
    // The file open in the Diff tab, so "this file" / "the comments here" resolve
    // without the user naming a path. A repo-relative path is server-resolvable
    // data — the "never a title, never a name" rule above holds.
    // Scoped to the LIVE screen, not a global selector: getPageContext reads the
    // hash, which can already name a detail that is mid-teardown.
    // The VISIBLE Diff section only: initDetailTabs hides sections with
    // `sec.hidden`, it never tears them down, so an unscoped query would report
    // a file the user last looked at three tabs ago.
    const diffSec = screen?.querySelector('.hd-sec[data-sec="diff"]:not([hidden])');
    const selected = diffSec?.querySelector('.hd-diff-file.active');
    if (selected && selected.dataset.path) {
      // The member key rides along on a workspace run: add_diff_comment needs
      // memberProjectKey and never guesses it, so a bare path is unusable.
      ctx.diffPath = selected.dataset.project
        ? `${selected.dataset.path} (member ${selected.dataset.project})`
        : selected.dataset.path;
    }
    return ctx;
  }

  function getPageContext() {
    const [view, param] = parseHash();
    const ctx = { view: VIEW_NAMES.includes(view) ? view : 'chat' };
    // worca Chat R4: the Chat page has no page context (a run opens on the Runs page, C14) — never the dropdown
    // fallback below.
    if (ctx.view === 'chat') return { view: 'chat' };
    if (ctx.view === 'running' && param) {
      const parts = runDetailParts(param);   // `<id>` or `<id>/details/<tab>`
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
    // A project page names its project (spec D12): the context header carries it and the Ask memory
    // tools' page-following project resolves to it.
    if (ctx.view === 'projects' && param) {
      const parsed = parseProjParam(param);
      // Ask worca beside the page: pageProjectKey names the page on screen even when the chat's scope is elsewhere
      // (projectKey is a target key the panel replaces with the scope's).
      if (parsed && projectByKey(parsed.key)) { ctx.view = 'project-detail'; ctx.projectKey = parsed.key; ctx.pageProjectKey = parsed.key; return ctx; }
    }
    if (ctx.view === 'new' && state.runTarget === 'workspace' && state.selectedWorkspaceId) {
      ctx.workspaceId = state.selectedWorkspaceId;
      return ctx;
    }
    // The New Pipeline page is ABOUT its project target (MCP registry §9.1): untagged, unlike the fallback below.
    if (ctx.view === 'new' && state.runTarget !== 'workspace') {
      const dir = selectedProjectPath();
      if (dir) ctx.projectDir = dir;
      return ctx;
    }
    // A workspace page names its workspace (§9.1), like a project page names its project.
    if (ctx.view === 'workspaces' && param) {
      const ws = parseWsParam(param);
      if (ws && workspaceById(ws.id)) { ctx.workspaceId = ws.id; ctx.pageWorkspaceId = ws.id; return ctx; }
    }
    // The Team metrics page's selection: scope id, range, group-by and the active filters, so
    // "why did spend jump?" refers to the chart on screen. Ids and enum slugs only — the server
    // validates each and resolves the scope name itself.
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
    // The generic fallback: the dropdown's project on a page that is not about one. Tagged, so the server
    // ignores it for MCP servers, the context header and the memory mount (§9.1).
    const dir = selectedProjectPath();
    if (dir) { ctx.projectDir = dir; ctx.projectSource = 'fallback'; }
    return ctx;
  }
  /** The tool panel's page context (issue 1064): getPageContext plus what it needs and the Chat page does not carry.
   *  On Chat the scope is the chat itself (its id and pinned project), never the run in its panel. A live project run
   *  names only its folder: the project key comes from the run (historyKeyForRun). */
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
  /** Ask worca beside the page: the composer's chips for the page on screen (ask-page-chips.mjs), named with what this
   *  tab knows — the live run's or the open saved run's title and status, the project's or the workspace's name. */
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
  /** The project or workspace the page on screen is about: a new chat in the side column starts there (pageScopeOf).
   *  The panel passes the page minus the chips the person left out; no argument = the whole page. */
  function getPageScope(ctx) {
    return pageScopeOf(ctx && typeof ctx === 'object' ? ctx : getPageContext(), state.projects, state.workspaces);
  }

  return { getPageContext, toolPageContext, getPageChips, getPageScope };
}
