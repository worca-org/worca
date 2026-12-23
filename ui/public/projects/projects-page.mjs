// ui/public/projects/projects-page.mjs — the Projects page: the list with its filters, one row per project.
import { kindChip, projectKind } from '../run-kind.mjs';
import { projectBarModel } from '../branch-sync.mjs';
import { GIT_DIALOG } from '../project-git.mjs';
import { tagLevel } from '../ui-level.mjs';
import { createProjectPage } from './project-page.mjs';
import { createReadinessMenu } from './readiness-menu.mjs';
import { appendBreakable, createSyncBar } from './sync-bar.mjs';
import { createAddDialogs } from './add-dialogs.mjs';
import { createBulkAdd } from './bulk-add.mjs';
import { cssEscape, reportStatus } from '../page-util.mjs';

// Folder basename, tolerant of trailing slashes and either separator.
export function basenameOf(p) {
  return String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '';
}

export const CHEVRON_RIGHT_SVG =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M9 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"></path></svg>';

/** The "Nested repo" badge (a repository an older worca git-inited inside the user's repository), or null. */
function nestedRepoBadge(p) {
  if (!p.nestedRepo) return null;
  const b = document.createElement('span');
  b.className = 'proj-missing proj-nested';
  b.textContent = 'Nested repo';
  b.title = p.nestedRepo.hint;
  return b;
}

/** Team memory E10: the "team memory available" chip of a project row whose origin has worca-memory while it is off
 *  (the Projects list after Add / Add projects, the workspace wizard's import list). The offer itself is on its Overview. */
export function teamMemoryMark() {
  return Object.assign(document.createElement('span'), { className: 'badge blue team-mem-mark', textContent: 'team memory available',
    title: 'Your team shares memory for this repository. Turn it on from the project\'s Overview.' });
}

// The head's counts double as filters (design 2026-10-01). A chip shows only while its state has a
// project; a filter whose last project leaves goes back to All. Rows without an answer count
// toward All only.
const PROJ_FILTERS = [
  ['behind', 'Behind', 'blue'], ['diverged', 'Diverged', 'amber'], ['dirty', 'Uncommitted', 'peach'],
  ['ok', 'Up to date', 'green'], ['offline', 'Offline', 'grey'], ['local', 'Local only', 'grey'],
  ['folder', 'Folder', 'teal'],
];

export function createProjectsView({ host: el, deps }) {
  const {
    state, localStorage, router, parseHash, showView, openPolicyEnableDialog, ensureHistoryLoaded, memoryApi,
    createMemoryController, createTeamMemoryController, confirmModal, renderProjectOptions, setRunTarget,
    workspaceById, paintProjectCells, openTmEnableDialog, buildPdActions, histDetailParam, projectRunsLine,
    histStatusMeta, detailTabsOf, initDetailTabs, openRunsForProject, buildPdAutomations, projectSyncPrefs,
    openFolderBrowser, loadProjects,
  } = deps;

  const projectPage = createProjectPage({
    host: el,
    deps: {
      state, localStorage,
      setProjectsMsg: (...a) => setProjectsMsg(...a), openProjectGitModal: (...a) => openProjectGitModal(...a),
      openRunsForProject: (...a) => openRunsForProject(...a), paintReadinessHeadChip: (...a) => paintReadinessHeadChip(...a),
      nestedRepoBadge: (...a) => nestedRepoBadge(...a), confirmModal: (...a) => confirmModal(...a),
      renderProjectOptions: (...a) => renderProjectOptions(...a), setRunTarget: (...a) => setRunTarget(...a),
      buildPdActions: (...a) => buildPdActions(...a), buildPdAutomations: (...a) => buildPdAutomations(...a),
      initDetailTabs: (...a) => initDetailTabs(...a), detailTabsOf: (...a) => detailTabsOf(...a), refreshSyncChips: (...a) => refreshSyncChips(...a),
      ensureHistoryLoaded: (...a) => ensureHistoryLoaded(...a), paintProjectCells: (...a) => paintProjectCells(...a),
      histDetailParam: (...a) => histDetailParam(...a), projectRunsLine: (...a) => projectRunsLine(...a),
      histStatusMeta: (...a) => histStatusMeta(...a), memoryApi: (...a) => memoryApi(...a), refreshProjectsPage: (...a) => refreshProjectsPage(...a),
      wsIcon: (...a) => wsIcon(...a), syncRowCells: (...a) => syncRowCells(...a), syncBehindProjects: (...a) => syncBehindProjects(...a),
      workspaceById: (...a) => workspaceById(...a), buildReadinessSettingsCard: (...a) => buildReadinessSettingsCard(...a),
      createMemoryController: (...a) => createMemoryController(...a), createTeamMemoryController: (...a) => createTeamMemoryController(...a),
      renderProjectsList: (...a) => renderProjectsList(...a), openPolicyEnableDialog: (...a) => openPolicyEnableDialog(...a),
      openTmEnableDialog: (...a) => openTmEnableDialog(...a),
      get historyCache() { return deps.historyCache; }, get toolPanel() { return deps.toolPanel; }, get syncBar() { return syncBar; },
      get runs() { return deps.runs; }, get syncChipsAwait() { return syncChipsAwait; }, get wsDetail() { return deps.wsDetail; },
      get awayCard() { return deps.awayCard; }, get tmCache() { return deps.tmCache; },
    },
  });
  const {
    paintPdTeam, projectByKey, projectHistoryRows, routeProjectDetail, paintProjHeader, paintProjGitButton, leaveProjDetail, closeProjDetail,
    paintPdBranchCards, refreshProjOverview, deleteProject,
  } = projectPage;

  const readinessMenu = createReadinessMenu({
    deps: {
      state, router,
      projectByKey: (...a) => projectByKey(...a),
      get projDetail() { return projectPage.projDetail; },
    },
  });
  const {
    warmReadiness, refreshReadiness, openReadinessBreakdown, paintReadinessChips, paintReadinessHeadChip, openReadinessSettings,
    buildReadinessSettingsCard,
  } = readinessMenu;

  const syncBar = createSyncBar({
    host: el,
    deps: {
      state,
      paintProjFilters: (...a) => paintProjFilters(...a), projectByKey: (...a) => projectByKey(...a),
      paintProjGitButton: (...a) => paintProjGitButton(...a), paintPdBranchCards: (...a) => paintPdBranchCards(...a),
      projectSyncPrefs: (...a) => projectSyncPrefs(...a),
      get projDetail() { return projectPage.projDetail; }, get OUTCOME_ICONS() { return deps.OUTCOME_ICONS; }, get wsTableOpen() { return deps.wsTableOpen; },
    },
  });
  const {
    paintSyncChips, wsIcon, paintWsSyncItem, syncRowCells, syncCheckedNodes, syncChipsWaiters, syncChipsAwait, refreshSyncChips, syncBehindProjects,
  } = syncBar;

  const addDialogs = createAddDialogs({
    host: el,
    deps: {
      state, localStorage,
      projectByKey: (...a) => projectByKey(...a), renderProjectOptions: (...a) => renderProjectOptions(...a),
      setProjectsMsg: (...a) => setProjectsMsg(...a), refreshSyncChips: (...a) => refreshSyncChips(...a),
      renderProjectsList: (...a) => renderProjectsList(...a), paintProjHeader: (...a) => paintProjHeader(...a),
      refreshProjOverview: (...a) => refreshProjOverview(...a), basenameOf: (...a) => basenameOf(...a), wsIcon: (...a) => wsIcon(...a),
      openProjectBulkModal: (...a) => openProjectBulkModal(...a), onProjectsBulkDone: (...a) => onProjectsBulkDone(...a),
      openFolderBrowser: (...a) => openFolderBrowser(...a),
      get syncChipsAwait() { return syncChipsAwait; }, get projDetail() { return projectPage.projDetail; },
    },
  });
  const { openProjectGitModal, saveProjectGit, openProjectAddModal, setProjAddMode, onCloneJob, addProjectFlow, saveProjectAdd } = addDialogs;

  const bulkAdd = createBulkAdd({
    host: el,
    deps: {
      state, localStorage,
      basenameOf: (...a) => basenameOf(...a), renderProjectOptions: (...a) => renderProjectOptions(...a),
      setProjectsMsg: (...a) => setProjectsMsg(...a), renderProjectsList: (...a) => renderProjectsList(...a),
    },
  });
  const { openProjectBulkModal, saveProjectBulk, closeProjectBulkModal, onProjectsBulkDone } = bulkAdd;

  // ---------------------------------------------------------------------------
  // Projects management view (sidebar peer of Workspaces / Agents).
  // Read-only list of {name, path, exists}; add via the Add project dialog, delete via a
  // custom confirm modal. Shares state.projects with the New-pipeline dropdown.
  // ---------------------------------------------------------------------------

  function setProjectsMsg(text, kind) {
    reportStatus(el.projectsMsg, 'form-msg', text, kind);
  }

  // #projects entry: refetch the registry, paint the list, then route the detail half of the hash
  // (#projects/<key>[/memory[/<name>]]). In-view hops (list <-> page, tab <-> tab, the hashchange
  // echo of a route the page itself wrote) skip the fetch — showView calls routeProjectDetail
  // directly for those. The user may leave the view or hop within it while /api/projects is in
  // flight: a superseded entry paints nothing (loadHistoryView's historyLoadToken idiom), a reply
  // landing behind another view paints nothing, and the route half follows the hash as it is NOW,
  // not the param captured at entry — an in-view hop already routed that one, and re-routing the
  // same key is a no-op.
  let projectsLoadToken = 0;
  async function loadProjectsView() {
    const token = ++projectsLoadToken;
    await loadProjects();      // refresh shared state.projects from /api/projects
    if (token !== projectsLoadToken || router.currentShownView !== 'projects') return;
    renderProjectsList();
    const [view, param] = parseHash();
    if (view === 'projects') routeProjectDetail(param, { instant: true });
  }

  // A projects-changed frame while the page is open: rebuild the list under the user and keep
  // the open page — unless its project left the registry, which closes it with a note. The
  // header repaints from the NEW row (`exists` can flip). showView('projects', '') is called
  // directly (not via the hash) so its own setProjectsMsg('') runs BEFORE the note is set.
  // No entry token here: a frame reply that outlived a view entry must not cancel that entry's
  // route, and everything below reads live state (never the reply), so a late one is harmless.
  async function refreshProjectsPage() {
    await loadProjects();
    if (router.currentShownView !== 'projects') return;
    renderProjectsList();
    if (!projectPage.projDetail) return;
    const p = projectByKey(projectPage.projDetail.key);
    if (p) { paintProjHeader(projectPage.projDetail.screen, p); refreshProjOverview(); return; }
    const name = projectPage.projDetail.name;
    showView('projects', '');
    setProjectsMsg(`project "${name}" was removed`, 'err');
  }

  function buildProjectRow(p) {
    const item = document.createElement('div');
    item.className = 'pl-item';
    item.dataset.name = p.name;
    if (p.key) item.dataset.key = p.key;

    const row = document.createElement('div');
    row.className = 'pl-row';
    const kind = projectKind(p);   // 'git' | 'folder' | '': the chip, the No git box, the Folder filter
    if (p.vcs) item.dataset.vcs = p.vcs;

    const main = document.createElement('div');
    main.className = 'pl-main';
    const name = document.createElement('div');
    name.className = 'pl-name';
    name.textContent = p.name;
    if (kind) name.append(' ', kindChip(document, kind));
    if (!p.exists) {
      const miss = document.createElement('span');
      miss.className = 'proj-missing';
      miss.textContent = 'Missing';
      name.append(' ', miss);
    }
    const nestedBadge = nestedRepoBadge(p);
    if (nestedBadge) name.append(' ', nestedBadge);
    if (p.teamMemoryOffer) name.append(' ', tagLevel(teamMemoryMark(), 'advanced'));
    const path = document.createElement('div');
    path.className = 'proj-path';
    appendBreakable(path, p.displayPath || p.path);   // a narrow column breaks it after a /, not mid-name
    path.title = p.path;
    // The title line: the name, then the readiness chip (paintReadinessChips fills the slot). A long name pushes
    // the chip onto the next line instead of cutting the name.
    const title = document.createElement('div');
    title.className = 'pl-title';
    const rdSlot = document.createElement('span');
    rdSlot.className = 'pl-rd-slot';
    title.append(name, rdSlot);
    main.append(title, path);
    row.appendChild(main);
    // The sync bar's own column (branch | origin status | action). A keyed
    // row's bar is always there; paintSyncChips fills it, and hides it only for a project the
    // status read skips (a folder that is gone).
    const sync = document.createElement('div');
    sync.className = 'pl-sync';
    sync.dataset.needsGit = '';
    if (kind === 'folder') {
      // A plain folder has no branch or origin: the bar's column says so (Projects board).
      const nogit = document.createElement('div');
      nogit.className = 'proj-nogit';
      nogit.append(wsIcon('folder', 15), Object.assign(document.createElement('span'), { className: 'proj-nogit-txt', textContent: 'No git' }));
      if (p.key && p.exists) {
        const use = document.createElement('button');
        use.type = 'button';
        use.className = 'btn btn-sm proj-nogit-act';
        use.textContent = GIT_DIALOG.init.button;
        use.setAttribute('aria-label', `Use git for ${p.name}`);
        const key = p.key;
        use.addEventListener('click', (e) => {
          e.stopPropagation();   // the row opens its page on click
          openProjectGitModal(key, 'init', () => document.querySelector(`#projects-list .pl-item[data-key="${cssEscape(key)}"] .proj-nogit-act`));
        });
        use.addEventListener('keydown', (e) => e.stopPropagation());   // Enter / Space press this button, not the row
        nogit.append(use);
      }
      sync.appendChild(nogit);
    } else if (p.key) {
      const syncSlot = document.createElement('div');
      syncSlot.className = 'proj-sync';
      syncSlot.dataset.key = p.key;
      syncSlot.hidden = true;
      sync.appendChild(syncSlot);
    }
    row.appendChild(sync);

    // The team column: two one-line chips (metrics, policy) that paintProjectCells fills
    // from the scopes payloads. Status only — every control and
    // every sentence behind a status lives on the project page's Team tab, so the row stays a
    // row and the whole of it opens the page. Team setup is expert (docs/ui-levels.md).
    const team = document.createElement('div');
    team.className = 'pl-team';
    tagLevel(team, 'expert');
    team.dataset.key = p.key;
    const tmChip = document.createElement('span'); tmChip.className = 'pl-team-item pl-tm';
    const tpChip = document.createElement('span'); tpChip.className = 'pl-team-item pl-tp';
    team.append(tmChip, tpChip);
    row.appendChild(team);
    // A keyed row IS the control (click / Enter / Space open the project page — the History
    // card's .hist-head idiom) and carries the chevron. A keyless row (a project registered
    // outside worca's store) has no page: no role, no chevron, default cursor.
    if (p.key) {
      row.setAttribute('role', 'button');
      row.classList.add('row-btn');
      row.tabIndex = 0;
      row.setAttribute('aria-label', `Open ${p.name}`);
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn btn-sm btn-quiet btn-icon proj-open';
      open.setAttribute('aria-label', 'Open project details');
      open.innerHTML = CHEVRON_RIGHT_SVG;   // static markup
      row.appendChild(open);
    }
    item.appendChild(row);
    return item;
  }
  let projFilter = 'all';
  function paintProjFilters() {
    const card = el.projectsList && el.projectsList.querySelector('.proj-card');
    if (!card) return;
    const items = [...card.querySelectorAll('.pl-item')];
    const groups = items.map((it) => {
      if (it.dataset.vcs === 'none') return 'folder';
      const b = it.dataset.key ? state.syncChips[it.dataset.key] : undefined;
      return b === undefined ? null : projectBarModel(b).group;
    });
    const counts = {};
    for (const g of groups) if (g) counts[g] = (counts[g] || 0) + 1;
    if (projFilter !== 'all' && !counts[projFilter]) projFilter = 'all';
    const defs = PROJ_FILTERS.filter(([k]) => counts[k]);
    const host = card.querySelector('.proj-filters');
    host.hidden = !defs.length;
    host.replaceChildren(...[['all', 'All', '']].concat(defs).map(([k, label, dot]) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'filter-chip';
      chip.dataset.filter = k;
      chip.setAttribute('aria-pressed', String(projFilter === k));
      if (dot) chip.append(Object.assign(document.createElement('span'), { className: `proj-fdot ${dot}` }));
      chip.append(`${label} `, Object.assign(document.createElement('span'), { className: 'n', textContent: String(k === 'all' ? items.length : counts[k]) }));
      chip.addEventListener('click', () => {
        projFilter = k;
        paintProjFilters();
        host.querySelector(`.filter-chip[data-filter="${k}"]`)?.focus();
      });
      return chip;
    }));
    let shown = 0;
    items.forEach((it, i) => {
      it.hidden = projFilter !== 'all' && groups[i] !== projFilter;
      if (!it.hidden) shown++;
    });
    card.querySelector('.proj-empty').hidden = shown > 0;
  }

  function renderProjectsList() {
    const host = el.projectsList;
    if (!host) return;
    // A rebuild (a projects-changed broadcast after Use git, say) must not drop a focused row to <body>.
    const focusKey = host.contains(document.activeElement) ? document.activeElement.closest('.pl-item')?.dataset.key : null;
    host.innerHTML = '';
    if (!state.projects.length) {
      const zero = document.createElement('section');
      zero.className = 'card saved-card proj-zero';
      const add = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-primary btn-sm proj-zero-add', textContent: 'Add project' });
      add.addEventListener('click', () => { void addProjectFlow(); });
      zero.append(Object.assign(document.createElement('span'), { className: 'proj-zero-txt', textContent: 'No projects yet' }), add);
      host.appendChild(zero);
      return;
    }
    const card = document.createElement('section');
    card.className = 'card saved-card proj-card';

    // Design 2026-10-01: title · state filters (paintProjFilters) · "Checked … ↻" and Sync all.
    const head = document.createElement('div');
    head.className = 'saved-head';
    const title = document.createElement('div');
    title.className = 'proj-head-title';
    const b = document.createElement('b');
    b.textContent = 'Projects';
    const cnt = document.createElement('span');
    cnt.className = 'cnt';
    cnt.textContent = String(state.projects.length);
    title.append(b, cnt);
    const filters = document.createElement('div');
    filters.className = 'proj-filters';
    filters.setAttribute('role', 'group');
    filters.setAttribute('aria-label', 'Filter projects');
    filters.hidden = true;
    filters.dataset.needsGit = '';
    const tools = document.createElement('div');
    tools.className = 'proj-head-tools';
    el.projectsSyncAll.dataset.needsGit = '';
    tools.append(syncCheckedNodes(), el.projectsSyncAll);
    head.append(title, filters, tools);

    // Column header, wide cards only; its sync cell shares the bars' inner columns.
    const cols = document.createElement('div');
    cols.className = 'proj-cols';
    cols.setAttribute('aria-hidden', 'true');
    const colSync = document.createElement('span');
    colSync.className = 'proj-cols-sync';
    colSync.dataset.needsGit = '';
    colSync.append(...['Branch', 'Origin', ''].map((t) => Object.assign(document.createElement('span'), { textContent: t })));
    const colTeam = Object.assign(document.createElement('span'), { textContent: 'Team' });
    tagLevel(colTeam, 'expert');
    cols.append(Object.assign(document.createElement('span'), { textContent: 'Project' }), colSync, colTeam, document.createElement('span'));

    const list = document.createElement('div');
    list.className = 'saved-list';   // real, styled class
    for (const p of state.projects) list.appendChild(buildProjectRow(p));
    const empty = Object.assign(document.createElement('div'), { className: 'proj-empty', textContent: 'No projects in this state.', hidden: true });

    card.append(head, cols, list, empty);
    host.appendChild(card);
    if (focusKey) host.querySelector(`.pl-item[data-key="${cssEscape(focusKey)}"] .pl-row`)?.focus({ preventScroll: true });
    paintProjectCells('metrics');
    paintProjectCells('policy');
    paintSyncChips();
    void refreshSyncChips();
    paintReadinessChips();
    void warmReadiness();
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    syncBar.wire();

    readinessMenu.wire();

    // ---- Event wiring (guarded so non-UI test imports don't throw) --------------
    if (el.projectsList) {
      const openRow = (row) => {
        const item = row.closest('.pl-item');
        if (!item || !item.dataset.key) return;
        projectPage.projReturnFocus = item.dataset.key;                 // Back / Esc come home to this row
        location.hash = `projects/${item.dataset.key}`;
      };
      el.projectsList.addEventListener('click', (e) => {
        const row = e.target.closest && e.target.closest('.pl-row[role="button"]');
        if (row) openRow(row);                              // a chevron click bubbles here too — one open
      });
      el.projectsList.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
        const row = e.target.closest && e.target.closest('.pl-row[role="button"]');
        if (!row || e.target !== row) return;               // the chevron's own Enter/Space arrives as a click
        e.preventDefault();
        openRow(row);
      });

    }

    projectPage.wire();

    addDialogs.wire();

    bulkAdd.wire();
  }

  /** Stop what outlives the page: the minute line, the add dialog's checks and polls, the popovers' route watch. */
  function destroy() {
    closeProjDetail({ instant: true });
    readinessMenu.destroy();
    syncBar.destroy();
    addDialogs.destroy();
  }

  return {
    projectPage, paintPdTeam, projectByKey, projectHistoryRows, routeProjectDetail, leaveProjDetail, closeProjDetail,
    paintPdBranchCards, refreshProjOverview, deleteProject, refreshReadiness, openReadinessBreakdown,
    openReadinessSettings, syncBar, paintSyncChips, paintWsSyncItem, syncCheckedNodes, syncChipsWaiters,
    refreshSyncChips, addDialogs, openProjectGitModal, saveProjectGit, openProjectAddModal, setProjAddMode,
    onCloneJob, addProjectFlow, saveProjectAdd, openProjectBulkModal, saveProjectBulk, closeProjectBulkModal,
    setProjectsMsg, loadProjectsView, refreshProjectsPage, buildProjectRow, paintProjFilters, renderProjectsList,
    wire, load: loadProjectsView, paint: renderProjectsList, show: routeProjectDetail, destroy,
    get projFilter() { return projFilter; }, set projFilter(v) { projFilter = v; },
  };
}
