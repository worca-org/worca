import { setRunButton } from '../icons.mjs';
import { copyFromButton } from '../copy-button.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { kindChip, projectKind } from '../run-kind.mjs';
import { MEMORY_TEAM_SUB, renderMemoryViews, renderTeamAvailableLine } from '../memory-view.mjs';
import { mountProjectMcp } from '../mcp-view.mjs';
import { BUTTON_DONE_MS, notify, withButton } from '../feedback.mjs';
import { createSlideDetail } from '../detail-shell.mjs';
import { mountProjectSettings } from '../project-settings-view.mjs';
import { mountHouseBrief } from '../house-brief-view.mjs';
import { projectTpSummary, renderProjectTpCell } from '../team-policy-view.mjs';
import { projectTmSummary, renderProjectTmCell } from '../team-metrics-surfaces.mjs';
import { ago, fetchedAgo, listRowModel, NO_COMMITS_HINT, wsRollupModel } from '../branch-sync.mjs';
import { GIT_DIALOG, gitActionFor } from '../project-git.mjs';
import { tagLevel } from '../ui-level.mjs';
import { gitOn } from '../git-gate.mjs';
import { readNightForm, renderNightForm } from '../night-mode-form.mjs';
import { tmPost } from '../team-metrics/metrics-page.mjs';
import { fetchAwayMode } from '../settings/away-card.mjs';
import { fetchTitleModelCatalog, testModelRow } from '../models/model-lists.mjs';
import { $, cssEscape, fmtDate, holdAnim, mcpApi } from '../page-util.mjs';
import { failedTitle } from '../action-errors.mjs';
import { safeDecode } from '../settings/memory-controllers.mjs';
import { LAST_PROJECT_KEY } from './folder-browser.mjs';

const capFirst = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

const PROJ_TABS = ['overview', 'team', 'memory', 'settings', 'away', 'mcp', 'actions', 'automations'];
export function parseProjParam(param = '') {
  const s = String(param || '');
  if (!s) return null;
  const i = s.indexOf('/');
  const key = i === -1 ? s : s.slice(0, i);
  const rest = i === -1 ? '' : s.slice(i + 1);
  const j = rest.indexOf('/');
  const tab = j === -1 ? rest : rest.slice(0, j);
  const sub = j === -1 ? '' : rest.slice(j + 1);
  if (tab === 'memory') return { key, tab, sub };
  return { key, tab: tab === 'away' ? 'settings' : (PROJ_TABS.includes(tab) && tab !== 'overview' ? tab : 'overview'), sub: '', redirected: tab === 'away' };
}
export function projParamFor(key, tab = 'overview', sub = '') {
  if (tab === 'team' || tab === 'settings' || tab === 'mcp' || tab === 'actions' || tab === 'automations') return `${key}/${tab}`;
  if (tab !== 'memory') return key;
  return sub ? `${key}/memory/${encodeURIComponent(sub)}` : `${key}/memory`;
}

export const PD_TAB_ICONS = {
  overview: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect></svg>',
  memory: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"></path><path d="M4 20.5V5.5M8 7h8M8 10.5h6"></path></svg>',
  map: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="2.5"></circle><circle cx="19" cy="5" r="2.5"></circle><circle cx="19" cy="19" r="2.5"></circle><path d="M7.3 10.9l9.4-4.8M7.3 13.1l9.4 4.8"></path></svg>',
  away: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4"></path><path d="M10 16l-4-4 4-4M6 12h9"></path></svg>',
  settings: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h16M4 12h16M4 18h16"></path></svg>',
  team: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"></circle><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6S13.9 16 14.5 19"></path><circle cx="17.5" cy="9.5" r="2.4"></circle><path d="M15.5 14.6c2.7 0 4.4 1.4 5 4.4"></path></svg>',
  mcp: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3v5M15 3v5"></path><path d="M6 8h12v3a6 6 0 0 1-12 0z"></path><path d="M12 17v4"></path></svg>',
  actions: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5l11 7-11 7z"></path></svg>',
  automations: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3 5 14h6l-1 7 8-11h-6l1-7z"></path></svg>',
};

export function pdStatCard(kind, label, value, sub, { tag = 'div', mono = false } = {}) {
  const card = document.createElement(tag);
  card.className = `pd-ov-card pd-ov-card-${kind}`;
  if (tag === 'button') card.type = 'button';
  const l = document.createElement('div'); l.className = 'pd-ov-label'; l.textContent = label;
  const v = document.createElement('div'); v.className = mono ? 'pd-ov-value mono' : 'pd-ov-value'; v.textContent = value;
  card.append(l, v);
  if (sub) { const s = document.createElement('div'); s.className = 'pd-ov-sub'; s.textContent = sub; card.appendChild(s); }
  return card;
}
const histTs = (v) => (typeof v === 'number' ? v : (Date.parse(String(v || '')) || 0));

export function pdBranchCard(kind, label) {
  const card = pdStatCard(kind, label, '…', 'checking…');
  card.classList.add('pd-ov-branch');
  card.dataset.needsGit = '';
  const value = card.querySelector('.pd-ov-value');
  value.classList.remove('mono');
  const status = document.createElement('div');
  status.className = 'pd-ov-status';
  card.insertBefore(status, card.querySelector('.pd-ov-sub'));
  const act = document.createElement('div');
  act.className = 'pd-ov-actrow';
  card.appendChild(act);
  return card;
}

const readDependents = async (query) => {
  const { ok, data } = await jsonResult('GET', `/api/schedules/dependents?${query}`);
  return ok && Array.isArray(data.dependents) ? data.dependents : [];
};
export async function scheduleDependentsNote(query, consequence) {
  const dependents = await readDependents(query);
  if (!dependents.length) return '';
  const names = dependents.slice(0, 4).map((d) => `“${d.title || (d.kind === 'recurring' ? 'repeating schedule' : 'scheduled run')}”`).join(', ');
  const more = dependents.length > 4 ? ` and ${dependents.length - 4} more` : '';
  return `\n\n${dependents.length === 1 ? 'A scheduled run depends' : `${dependents.length} scheduled runs depend`} on it: ${names}${more}. ${consequence}`;
}

export async function afterDependentsNote(query) {
  const dependents = await readDependents(query);
  if (!dependents.length) return '';
  const names = dependents.slice(0, 4).map((d) => `“${d.title || 'Scheduled run'}”`).join(', ');
  const more = dependents.length > 4 ? ` and ${dependents.length - 4} more` : '';
  return `\n\n${names}${more} ${dependents.length === 1 ? 'waits' : 'wait'} for this run and will be marked missed.`;
}

export function createProjectPage({ host: el, deps }) {
  const {
    state, localStorage, setProjectsMsg, openProjectGitModal, openRunsForProject, paintReadinessHeadChip,
    nestedRepoBadge, confirmModal, renderProjectOptions, setRunTarget, buildPdActions, buildPdAutomations,
    initDetailTabs, detailTabsOf, refreshSyncChips, ensureHistoryLoaded, paintProjectCells, histDetailParam,
    projectRunsLine, histStatusMeta, memoryApi, refreshProjectsPage, wsIcon, syncRowCells, syncBehindProjects,
    workspaceById, buildReadinessSettingsCard, createMemoryController, createTeamMemoryController, renderProjectsList,
    openPolicyEnableDialog, openTmEnableDialog,
  } = deps;

  function paintPdTeam(which, s) {
    if (!projDetail || !projDetail.screen) return;
    const screen = projDetail.screen;
    const body = screen.querySelector(`.pd-team-${which} .pd-team-body`);
    if (body) {
      if (s) body.replaceChildren(which === 'metrics' ? renderProjectTmCell(s, { doc: document, heading: false }) : renderProjectTpCell(s, { doc: document, heading: false }));
      else body.replaceChildren(Object.assign(document.createElement('small'), { className: 'hint', textContent: which === 'metrics' ? 'Team metrics is not available for this project.' : 'Team policy is not available for this project.' }));
    }
    const card = screen.querySelector(`.pd-ov-card-${which}`);
    if (card) {
      const sum = s ? (which === 'metrics' ? projectTmSummary(s) : projectTpSummary(s)) : null;
      card.querySelector('.pd-ov-value').textContent = sum ? capFirst(sum.short) : '—';
      const sub = card.querySelector('.pd-ov-sub');
      if (sub) { sub.textContent = sum ? (sum.detail || 'Open the Team tab') : 'Not available here'; sub.classList.toggle('pd-ov-attn', !!sum && (sum.tone === 'red' || sum.tone === 'amber')); }
      card.dataset.kind = sum ? sum.kind : '';
    }
  }
  const projectByKey = (key) => state.projects.find((x) => x && x.key === key) || null;
  const projectHistoryRows = (key) => (deps.historyCache.historyAll || []).filter((r) => r && r.projectKey === key);

  let projDetail = null;
  let projReturnFocus = '';

  function routeProjectDetail(param, { instant = false } = {}) {
    const parsed = parseProjParam(param);
    if (!parsed) { closeProjDetail({ instant }); return; }
    if (parsed.redirected) { try { window.history.replaceState(null, '', `#projects/${projParamFor(parsed.key, parsed.tab)}`); } catch {} }
    const p = projectByKey(parsed.key);
    if (!p) {
      closeProjDetail({ instant });
      setProjectsMsg(`project "${parsed.key}" is not registered here`, 'err');
      return;
    }
    if (projDetail && projDetail.key === parsed.key) { activateProjTab(parsed.tab, parsed.sub); return; }
    openProjDetail(p, parsed, { instant });
  }

  const projSlide = createSlideDetail({
    shell: () => el.projShell, host: () => el.projDetail, slider: () => el.projDetail, list: () => el.projShell.querySelector('.proj-screen-list'),
    backSel: '.pd-back', isOpen: () => !!projDetail, hold: () => holdAnim(el.projShell),
  });
  function openProjDetail(p, parsed, { instant = false } = {}) {
    const host = el.projDetail;
    const shell = el.projShell;
    if (!host || !shell) return;
    teardownProjDetail();
    host.innerHTML = '';
    host.scrollTop = 0;
    const screen = $('#proj-detail-tpl').content.firstElementChild.cloneNode(true);
    host.appendChild(screen);
    projDetail = { key: p.key, name: p.name, screen, memCtl: null, teamCtl: null, memView: 'notes' };

    screen.querySelector('.pd-back').addEventListener('click', () => { void leaveProjDetail(); });
    screen.querySelector('.pd-new').addEventListener('click', () => { newPipelineForProject(p.key); });
    screen.querySelector('.pd-history').addEventListener('click', () => { openRunsForProject(p.key); });
    screen.querySelector('.pd-remove').addEventListener('click', () => { void removeProjectFromPage(p.key); });
    screen.querySelector('.pd-git').addEventListener('click', (e) => {
      const action = e.currentTarget.dataset.action;
      if (action) openProjectGitModal(p.key, action, () => projDetail && projDetail.screen.querySelector('.pd-git'));
    });
    paintProjHeader(screen, p);
    deps.toolPanel?.syncIcons();
    initPdTabs(screen, p);
    activateProjTab(parsed.tab, parsed.sub);

    projSlide.open(screen, { instant });
  }

  function paintProjHeader(screen, p) {
    const title = screen.querySelector('.pd-title');
    title.textContent = p.name;
    if (!p.exists) {
      const miss = document.createElement('span');
      miss.className = 'proj-missing';
      miss.textContent = 'Missing';
      title.append(' ', miss);
    }
    const nestedBadge = nestedRepoBadge(p);
    if (nestedBadge) title.append(' ', nestedBadge);
    const nestedHint = screen.querySelector('.pd-nested-hint');
    if (nestedHint) { nestedHint.hidden = !p.nestedRepo; nestedHint.textContent = p.nestedRepo ? p.nestedRepo.hint : ''; }
    const kc = kindChip(document, projectKind(p));
    screen.querySelector('.pd-kind')?.replaceChildren(...(kc ? [kc] : []));
    const path = screen.querySelector('.pd-path');
    path.textContent = p.path;
    path.title = p.path;
    const copy = screen.querySelector('.pd-path-copy');
    if (copy && !copy.dataset.wired) {
      copy.dataset.wired = '1';
      copy.addEventListener('click', () => copyFromButton(copy, (projectByKey(projDetail && projDetail.key) || p).path));
    }
    paintReadinessHeadChip(screen, p.key);
    const fresh = screen.querySelector('.pd-new');
    fresh.disabled = !p.exists;
    fresh.title = p.exists ? 'Start a pipeline in this project' : 'The folder is missing on disk';
    syncProjHistoryButton(screen, p.key);
    paintProjGitButton(screen, p);
  }

  function paintProjGitButton(screen, p) {
    const btn = screen && screen.querySelector('.pd-git');
    if (!btn) return;
    const action = gitActionFor(p, p ? state.syncChips[p.key] : undefined, deps.syncBar.syncChipsLoaded);
    btn.hidden = !action;
    btn.dataset.action = action || '';
    if (action) btn.querySelector('.pd-git-label').textContent = GIT_DIALOG[action].button;
  }

  function syncProjHistoryButton(screen, key) {
    const btn = screen.querySelector('.pd-history');
    if (!btn) return;
    const n = projectHistoryRows(key).length;
    btn.disabled = n === 0;
    btn.title = n === 0 ? 'No runs yet' : `${n} run${n === 1 ? '' : 's'} in Runs`;
  }

  function teardownProjDetail() {
    if (projDetail && projDetail.memCtl) projDetail.memCtl.destroy();
    if (projDetail && projDetail.teamCtl) projDetail.teamCtl.destroy();
    projDetail = null;
  }

  async function leaveProjDetail() {
    const ctl = projDetail && projDetail.memCtl;
    if (ctl && ctl.dirty()) {
      await new Promise((r) => setTimeout(r, 0));
      if (!projDetail || projDetail.memCtl !== ctl) return;
      const ok = await confirmModal({
        title: 'Discard changes',
        message: 'The memory editor has unsaved changes. Leave the page and discard them?',
        confirmLabel: 'Discard', danger: true,
      });
      if (!ok || !projDetail) return;
    }
    location.hash = 'projects';
  }

  function closeProjDetail({ instant = false } = {}) {
    const shell = el.projShell;
    if (!shell || !el.projDetail) return;
    if (!shell.classList.contains('detail-open')) { projReturnFocus = ''; teardownProjDetail(); return; }
    const { memCtl, teamCtl } = projDetail || {};
    projDetail = null;
    const back = projReturnFocus;
    projReturnFocus = '';
    projSlide.close({
      instant,
      focusBack: () => {
        const row = back && el.projectsList && el.projectsList.querySelector(`.pl-item[data-key="${cssEscape(back)}"] .pl-row`);
        if (row) row.focus({ preventScroll: true });
      },
      onClosed: () => { if (memCtl) memCtl.destroy(); if (teamCtl) teamCtl.destroy(); },
    });
  }

  function newPipelineForProject(key) {
    const p = projectByKey(key);
    if (!p) return;
    if (state.runTarget !== 'project') setRunTarget('project');
    renderProjectOptions(p.name, { anew: true });
    location.hash = 'new';
  }
  async function removeProjectFromPage(key) {
    const p = projectByKey(key);
    if (!p || !projDetail) return;
    const screen = projDetail.screen;
    const btn = screen.querySelector('.pd-remove');
    btn.disabled = true;
    try {
      const removed = await deleteProject(p, screen.querySelector('.pd-error'));
      if (removed) location.hash = 'projects';
    } finally {
      if (btn.isConnected) btn.disabled = false;
    }
  }
  const PD_TABS = [
    { key: 'overview', label: 'Overview', level: 'simple', badge: () => null, visible: () => true, build: (sec, key) => buildPdOverview(sec, key) },
    { key: 'team', label: 'Team', level: 'expert', badge: () => null, visible: () => true, build: (sec, key) => buildPdTeam(sec, key) },
    { key: 'memory', label: 'Memory', level: 'advanced', badge: () => null, visible: () => true, build: (sec, key) => buildPdMemory(sec, key) },
    { key: 'settings', label: 'Settings', level: 'simple', badge: () => null, visible: () => true, build: (sec, key) => buildPdSettings(sec, key) },
    { key: 'mcp', label: 'Sets', level: 'advanced', badge: () => null, visible: () => true, build: (sec, key) => buildPdMcp(sec, key) },
    { key: 'actions', needsGit: true, label: 'Actions', level: 'advanced', badge: () => null, visible: () => true, build: (sec, key) => buildPdActions(sec, key) },
    { key: 'automations', needsGit: true, label: 'Automations', level: 'advanced', badge: () => null, visible: () => true, build: (sec, key) => buildPdAutomations(sec, key) },
  ];
  function initPdTabs(screen, p) {
    initDetailTabs(screen, PD_TABS.map((t) => ({ ...t, icon: PD_TAB_ICONS[t.key] })), p, {
      tabsSel: '.pd-tabs', secsSel: '.pd-sections',
      tabClass: 'pd-tab', secClass: 'pd-sec', badgeClass: 'pd-tab-badge',
      idPrefix: 'pd',
      buildArgs: () => [p.key],
      initial: () => 'overview',
    });
    screen.querySelector('.pd-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('button[data-sec]');
      if (!btn || !projDetail) return;
      const sub = btn.dataset.sec === 'memory' && projDetail.memCtl ? (projDetail.memView === 'team' ? MEMORY_TEAM_SUB : projDetail.memCtl.selectedName()) : '';
      const target = `projects/${projParamFor(projDetail.key, btn.dataset.sec, sub)}`;
      if (location.hash.slice(1) !== target) location.hash = target;
    });
  }
  function activateProjTab(tab, sub = '') {
    const tabs = detailTabsOf(projDetail && projDetail.screen);
    if (!tabs) return;
    tabs.activate(tabs.cells.has(tab) && (gitOn() || !tabs.cells.get(tab).tab.needsGit) ? tab : 'overview');
    if (tab !== 'memory' || !projDetail.memCtl) return;
    const name = sub ? safeDecode(sub) : '';
    if (name === MEMORY_TEAM_SUB) { showProjMemoryView('team'); if (projDetail.teamCtl) void projDetail.teamCtl.load(); return; }
    showProjMemoryView('notes');
    const ctl = projDetail.memCtl;
    void ctl.load(name, { keepDraft: ctl.loaded() && name === ctl.selectedName() });
  }

  function buildPdOverview(sec, key) {
    sec.innerHTML = '';
    sec.classList.add('pd-sec-overview');
    const p = projectByKey(key);
    if (!p) return;
    if (p.teamMemoryOffer) sec.appendChild(tagLevel(pdTeamAvailableLine(key), 'advanced'));
    const grid = document.createElement('div');
    grid.className = 'pd-ov-grid';

    if (projectKind(p) !== 'folder') grid.appendChild(pdBranchCard('branch', 'Branch'));

    const rows = projectHistoryRows(key);
    const live = [...deps.runs.values()].filter((r) => r && r.projectDir === p.path && (r.status === 'running' || r.status === 'starting')).length;
    if (!rows.length && !live) {
      const card = pdStatCard('runs', 'Runs', 'No runs yet', p.exists ? 'Runs started here show up on this page.' : 'The folder is missing on disk.');
      card.classList.add('pd-ov-wide');
      const start = document.createElement('button');
      start.type = 'button';
      start.className = 'btn btn-sm pd-ov-act pd-ov-start';
      setRunButton(start, 'Start one');
      start.disabled = !p.exists;
      start.addEventListener('click', () => { newPipelineForProject(key); });
      card.appendChild(start);
      grid.appendChild(card);
    } else {
      grid.appendChild(pdStatCard('runs', 'Runs', String(rows.length), projectRunsLine(rows, live)));
      let last = null;
      for (const r of rows) { const t = histTs(r.startedAt || r.mtime); if (!last || t > last.t) last = { t, r }; }
      if (last) {
        const when = Number.isFinite(last.t) && last.t ? ago(new Date(last.t).toISOString()) : fmtDate(last.r.startedAt || last.r.mtime);
        const card = pdStatCard('last', 'Last run', when, [last.r.title || last.r.id, histStatusMeta(last.r).family].filter(Boolean).join(' · '), { tag: 'button' });
        card.classList.add('pd-ov-link');
        card.title = `Open this run · ${fmtDate(last.r.startedAt || last.r.mtime)}`;
        card.addEventListener('click', () => { location.hash = `history/${histDetailParam(last.r)}`; });
        grid.appendChild(card);
      }
    }
    grid.appendChild(tagLevel(pdStatCard('key', 'Key', p.key, `memory scope projects/${p.key}`, { mono: true }), 'expert'));
    for (const which of ['metrics', 'policy']) {
      const card = pdStatCard(which, which === 'metrics' ? 'Team metrics' : 'Team policy', '…', 'checking…', { tag: 'button' });
      card.classList.add('pd-ov-link');
      card.title = 'Open the Team tab';
      card.addEventListener('click', () => { location.hash = `projects/${projParamFor(key, 'team')}`; });
      grid.appendChild(tagLevel(card, 'expert'));
    }
    sec.appendChild(grid);
    ensureHistoryLoaded();
    void paintProjectCells('metrics');
    void paintProjectCells('policy');
    paintPdBranchCards();
    void refreshSyncChips();
  }

  function pdTeamAvailableLine(key) {
    const line = renderTeamAvailableLine();
    const fail = (r) => (r.data && r.data.error) || `HTTP ${r.status}`;
    const busy = (on) => { for (const b of line.querySelectorAll('button')) b.disabled = on; };
    line.addEventListener('click', async (e) => {
      const on = e.target.closest && e.target.closest('.mem-team-turn-on');
      const later = e.target.closest && e.target.closest('.mem-team-not-now');
      if (!on && !later) return;
      busy(true);
      const r = on
        ? await memoryApi('PATCH', `/api/projects/${encodeURIComponent(key)}/settings`, { 'memory.team': true })
        : await memoryApi('POST', `/api/memory/team/${encodeURIComponent(key)}/available/dismiss`);
      if (!r.ok) {
        busy(false);
        const title = on ? failedTitle(r.status, 'Team memory is still off', 'Team memory may not have changed')
          : failedTitle(r.status, 'Not dismissed', 'It may not have been dismissed');
        notify({ tone: 'err', title, detail: fail(r) });
        return;
      }
      if (on) notify({ tone: 'ok', title: 'Team memory is on', detail: 'Teammates\' notes load into runs and chats. Memory › Team shows them.' });
      line.remove();
      void refreshProjectsPage();
    });
    return line;
  }
  function paintPdBranchCards() {
    const pcard = projDetail && projDetail.screen && projDetail.screen.querySelector('.pd-ov-card-branch');
    if (pcard) {
      const key = projDetail.key;
      const b = state.syncChips[key];
      const value = pcard.querySelector('.pd-ov-value');
      const status = pcard.querySelector('.pd-ov-status');
      const sub = pcard.querySelector('.pd-ov-sub');
      const act = pcard.querySelector('.pd-ov-actrow');
      if (!deps.syncBar.syncChipsLoaded || deps.syncChipsAwait.has(key)) {
        value.textContent = '…'; status.replaceChildren(); sub.textContent = 'checking…'; act.replaceChildren();
      } else if (!b || !b.remote) {
        value.textContent = (b && b.base) || '—';
        status.replaceChildren(); sub.textContent = b && b.noCommits ? NO_COMMITS_HINT : 'No remote · runs use your local copy'; act.replaceChildren();
      } else {
        const m = listRowModel(b);
        const c = syncRowCells(key, m, '', projDetail.name);
        value.replaceChildren(wsIcon('branch', 18), Object.assign(document.createElement('span'), { className: 'mono', textContent: b.base || '—' }));
        status.className = `pd-ov-status tone-${m.tone}`;
        status.replaceChildren(c.icon, c.status.querySelector('.ws-tlabel'));
        sub.textContent = m.hint || `Checked ${fetchedAgo(b)}`;
        act.replaceChildren(...c.action.childNodes);
      }
    }
    const wcard = deps.wsDetail && deps.wsDetail.screen && deps.wsDetail.screen.querySelector('.pd-ov-card-branches');
    if (wcard) {
      const w = workspaceById(deps.wsDetail.id);
      const all = w && Array.isArray(w.projectKeys) ? w.projectKeys : [];
      const keys = all.filter((k, i) => !(Array.isArray(w.vcs) && w.vcs[i] === 'none'));
      wcard.hidden = !keys.length && all.length > 0;
      const value = wcard.querySelector('.pd-ov-value');
      const status = wcard.querySelector('.pd-ov-status');
      const sub = wcard.querySelector('.pd-ov-sub');
      const act = wcard.querySelector('.pd-ov-actrow');
      if (!deps.syncBar.syncChipsLoaded) { value.textContent = '…'; sub.textContent = 'checking…'; status.replaceChildren(); act.replaceChildren(); return; }
      const models = keys.map((k) => (state.syncChips[k] ? listRowModel(state.syncChips[k]) : { state: 'none', action: null }));
      const roll = wsRollupModel(models);
      const [head, ...rest] = roll.text.split(' · ');
      value.textContent = head;
      value.className = `pd-ov-value tone-${roll.tone}`;
      status.replaceChildren();
      sub.textContent = rest.join(' · ') || (models.some((x) => x.state === 'none') ? 'Some projects have no remote' : '');
      const behind = keys.filter((k, i) => models[i].action === 'sync');
      if (!behind.length) { act.replaceChildren(); return; }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm pd-ov-act';
      btn.textContent = `Sync all (${behind.length})`;
      btn.addEventListener('click', async () => {
        btn.disabled = true; btn.classList.add('busy');
        await syncBehindProjects(behind);
        if (btn.isConnected) { btn.disabled = false; btn.classList.remove('busy'); }
      });
      act.replaceChildren(btn);
    }
  }

  function buildPdMcp(sec, key) {
    sec.innerHTML = '';
    sec.classList.add('pd-sec-mcp');
    const p = projectByKey(key);
    void mountProjectMcp(sec, { key, name: p ? p.name : key, api: mcpApi });
  }

  function buildPdSettings(sec, key) {
    sec.innerHTML = '';
    sec.classList.add('pd-sec-settings');
    const p = projectByKey(key);
    if (!p) return;
    const host = document.createElement('div'); host.className = 'pd-settings'; sec.appendChild(host);
    mountProjectSettings(host, { projectKey: p.key, projectDir: p.path, onTest: testModelRow, confirm: (o) => confirmModal({ ...o, danger: true }) });
    const brief = tagLevel(document.createElement('div'), 'advanced'); brief.className = 'pd-house-brief'; sec.appendChild(brief);
    mountHouseBrief(brief, { projectKey: p.key });
    sec.appendChild(tagLevel(buildPdNightCard(p), 'advanced'));
    sec.appendChild(tagLevel(buildReadinessSettingsCard(p.key), 'advanced'));
  }

  function buildPdNightCard(p) {
    const card = document.createElement('section');
    card.className = 'card pd-night-card';
    const head = document.createElement('div');
    head.className = 'card-head';
    const b = document.createElement('b'); b.textContent = 'Away mode for this project';
    const h = document.createElement('small'); h.className = 'hint';
    h.textContent = 'Anything left as "Same as my settings" uses your Settings page. Set a value here to override it for this project only.';
    head.append(b, h);
    const host = document.createElement('div');
    host.className = 'pd-night-form';
    const global = Object.assign(document.createElement('small'), { className: 'hint', textContent: '"I\'m away now" and "Pause" are global. Change them in Settings › Away mode.' });
    const actions = document.createElement('div');
    actions.className = 'add-project-actions';
    const reset = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-sm pd-night-reset', textContent: 'Use my settings' });
    const save = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-primary btn-sm pd-night-save', textContent: 'Save' });
    actions.append(reset, save);
    const msg = Object.assign(document.createElement('small'), { className: 'hint pd-night-msg' });
    card.append(head, host, global, actions, msg);
    let seq = 0;
    const load = async () => {
      const mine = ++seq;
      const [d, models] = await Promise.all([fetchAwayMode(p.path), fetchTitleModelCatalog()]);
      if (mine !== seq || !d) return;
      deps.awayCard.awayModelCatalog = models;
      renderNightForm(host, { level: 'project', values: d.project || {}, effective: d.config, sources: d.sources, inherited: d.inherited, toggle: d.toggle, hereSince: d.hereSince ?? null, now: Date.now(), projectName: p.name, models });
    };
    const send = async (nightMode) => {
      msg.textContent = ''; msg.className = 'hint pd-night-msg';
      try {
        await jsonFetch('PATCH', '/api/config', { projectDir: p.path, nightMode });
        delete state.awayModeByDir[p.path];
        await load();
        msg.textContent = 'Saved.';
      } catch (err) { msg.textContent = err.message; msg.className = 'hint pd-night-msg err'; }
    };
    save.addEventListener('click', () => send(readNightForm(host, { level: 'project' })));
    reset.addEventListener('click', () => send(null));
    renderNightForm(host, { level: 'project', values: {}, inherited: { config: null, sources: {} }, projectName: p.name, models: deps.awayCard.awayModelCatalog });
    void load().catch(() => {});
    return card;
  }

  function buildPdTeam(sec, key) {
    sec.innerHTML = '';
    sec.classList.add('pd-sec-team');
    const panel = (which, title, hint) => {
      const card = document.createElement('section');
      card.className = `card pd-team-card pd-team-${which}`;
      card.dataset.key = key;
      const head = document.createElement('div');
      head.className = 'card-head';
      const b = document.createElement('b'); b.textContent = title;
      const h = document.createElement('small'); h.className = 'hint'; h.textContent = hint;
      head.append(b, h);
      const body = document.createElement('div');
      body.className = 'pd-team-body';
      body.appendChild(Object.assign(document.createElement('small'), { className: 'hint', textContent: 'checking…' }));
      card.append(head, body);
      return card;
    };
    sec.append(
      panel('metrics', 'Team metrics', 'Finished runs recorded on a shared worca-metrics branch, for the whole team.'),
      panel('policy', 'Team policy', 'Caps, plugins and models the team expects, read from a worca-policy branch.'),
    );
    void paintProjectCells('metrics');
    void paintProjectCells('policy');
  }

  function refreshProjOverview() {
    if (!projDetail || !projDetail.screen) return;
    const p = projectByKey(projDetail.key);
    if (!p) return;
    syncProjHistoryButton(projDetail.screen, p.key);
    const sec = projDetail.screen.querySelector('.pd-sec[data-sec="overview"]');
    if (sec && sec.dataset.loaded === '1') buildPdOverview(sec, p.key);
  }

  function buildPdMemory(sec, key) {
    sec.innerHTML = '';
    sec.classList.add('pd-sec-memory');
    const msg = document.createElement('p');
    msg.className = 'form-msg';
    msg.setAttribute('aria-live', 'polite');
    const views = renderMemoryViews('notes');
    const host = document.createElement('div');
    host.className = 'mem-host';
    const teamHost = document.createElement('div');
    teamHost.className = 'mem-team-host';
    teamHost.hidden = true;
    sec.append(msg, views, host, teamHost);
    if (!projDetail) return;
    if (projDetail.memCtl) projDetail.memCtl.destroy();
    ensureHistoryLoaded();
    if (projDetail.teamCtl) projDetail.teamCtl.destroy();
    projDetail.memCtl = createMemoryController({ host, msgEl: msg, scopeKey: `projects/${key}`, navigate: true });
    projDetail.teamCtl = createTeamMemoryController({ host: teamHost, msgEl: msg, projectKey: key, current: () => projDetail && projDetail.teamCtl });
    projDetail.memView = 'notes';
    views.addEventListener('click', (e) => {
      const b = e.target.closest && e.target.closest('.mem-view');
      if (!b || !projDetail || !projDetail.memCtl) return;
      const sub = b.dataset.view === 'team' ? MEMORY_TEAM_SUB : projDetail.memCtl.selectedName();
      const target = `projects/${projParamFor(projDetail.key, 'memory', sub)}`;
      if (location.hash.slice(1) !== target) location.hash = target;
    });
  }
  function showProjMemoryView(view) {
    const sec = projDetail && projDetail.screen && projDetail.screen.querySelector('.pd-sec[data-sec="memory"]');
    if (!sec || !sec.querySelector('.mem-team-host')) return;
    projDetail.memView = view;
    // Why: Only hidden, never emptied: an unsaved note would be lost by a look at Team.
    sec.querySelector('.mem-host').hidden = view === 'team';
    sec.querySelector('.mem-team-host').hidden = view !== 'team';
    for (const b of sec.querySelectorAll('.mem-view')) { const on = b.dataset.view === view; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); }
  }

  async function deleteProject(p, errEl = null) {
    const schedNote = await scheduleDependentsNote(`projectDir=${encodeURIComponent(p.path || '')}`, 'Removing the project cancels them.');
    const owned = p.ownedFolder === true;
    const ok = await confirmModal(owned ? {
      title: 'Remove project and folder',
      message: [`Remove “${p.name}” and delete its folder?\n`, { strong: p.displayPath || p.path || '' },
        `\nThe folder and every file in it will be deleted permanently. This cannot be undone. Run history stays.${schedNote}`],
      confirmLabel: 'Delete folder and remove',
      danger: true,
    } : {
      title: 'Remove project',
      message: `Remove “${p.name}” from the list?\nThe folder on disk and its run history are left untouched.${schedNote}`,
      confirmLabel: 'Remove project',
    });
    if (!ok) return false;
    const say = (text) => {
      if (errEl) { errEl.hidden = !text; errEl.textContent = text || ''; }
      else setProjectsMsg(text, text ? 'err' : '');
    };
    say('');
    const res = await jsonResult('DELETE', `/api/projects?name=${encodeURIComponent(p.name)}${owned ? '&deleteFolder=1' : ''}`);
    const { data } = res;
    if (res.status === 409 && data.code === 'DELETE_FOLDER_REQUIRED' && !owned) {
      return deleteProject({ ...p, ownedFolder: true, displayPath: data.displayPath || p.displayPath }, errEl);
    }
    if (!res.ok) { say(refusalText(res.status, data)); return false; }
    state.projects = Array.isArray(data.projects) ? data.projects : [];
    if (localStorage.getItem(LAST_PROJECT_KEY) === p.name) localStorage.removeItem(LAST_PROJECT_KEY);
    renderProjectsList();
    renderProjectOptions(localStorage.getItem(LAST_PROJECT_KEY) || '');
    if (data.warning) setProjectsMsg(data.warning, 'err');
    else if (data.notice) setProjectsMsg(data.notice, 'warn');
    return true;
  }

  function wire() {
    if (el.projDetail) {
      el.projDetail.addEventListener('click', async (e) => {
        const tpCell = e.target.closest && e.target.closest('.tp-cell');
        if (tpCell) {
          const key = tpCell.dataset.key;
          if (e.target.closest('.tp-enable')) return void openPolicyEnableDialog(key, { mode: 'here' });
          if (e.target.closest('.tp-change')) return void openPolicyEnableDialog(key, { mode: 'follow', change: true });
          if (e.target.closest('.tp-open')) { location.hash = `team-policy/project:${key}`; return; }
          return;
        }
        const tmCell = e.target.closest && e.target.closest('.tm-cell');
        if (!tmCell) return;
        const key = tmCell.dataset.key;
        if (e.target.closest('.tm-enable')) return void openTmEnableDialog(key, { mode: 'here' });
        if (e.target.closest('.tm-change')) return void openTmEnableDialog(key, { mode: 'delegate', change: true });
        if (e.target.closest('.tm-push')) {
          const s = deps.tmCache.data?.projects.find((x) => x.key === key);
          const btnEl = e.target.closest('.tm-push');
          const res = await withButton(btnEl, async () => {
            const m = await tmPost('/api/team-metrics/flush', s?.sinkSlug ? { slug: s.sinkSlug } : { scope: `project:${key}` });
            return m ? { ok: false, error: m } : { ok: true };
          }, { busy: 'Pushing…', done: 'Pushed' });
          if (res.skipped) return;
          if (res.ok) setTimeout(() => paintProjectCells('metrics', true), BUTTON_DONE_MS);
          else {
            await paintProjectCells('metrics', true);
            notify({ tone: 'err', title: failedTitle(res.error, 'Push failed', 'It may not have been pushed'), detail: res.error, key: 'tm-push',
              action: { label: 'Retry', run: () => document.querySelector(`#proj-detail .tm-cell[data-key="${cssEscape(key)}"] .tm-push`)?.click() } });
          }
          return;
        }
      });
      el.projDetail.addEventListener('change', async (e) => {
        const cb = e.target.closest && e.target.closest('input.tm-record');
        if (!cb) return;
        cb.disabled = true;
        const { ok, status, data } = await jsonResult('PATCH', `/api/projects/${encodeURIComponent(cb.dataset.key)}/team-metrics`, { record: cb.checked });
        if (!ok) cb.checked = !cb.checked;
        cb.disabled = false;
        paintProjectCells('metrics', true);
        if (!ok) {
          notify({ tone: 'err', title: failedTitle(status, 'Could not change “Include my runs”', '“Include my runs” may not have changed'),
            detail: refusalText(status, data), key: `tm-record-${cb.dataset.key}` });
        }
      });
    }
  }

  return {
    paintPdTeam, projectByKey, projectHistoryRows, routeProjectDetail, paintProjHeader, paintProjGitButton,
    leaveProjDetail, closeProjDetail, paintPdBranchCards, refreshProjOverview, deleteProject, wire,
    get projDetail() { return projDetail; }, get projReturnFocus() { return projReturnFocus; },
    set projReturnFocus(v) { projReturnFocus = v; },
  };
}
