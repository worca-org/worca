// ui/public/workspace-map/overview-tab.mjs — the first tab of a workspace: its projects and description, its numbers, the team repository
// it reports to, and the Team tab.
import { jsonResult, refusalText } from '../http.mjs';
import { kindChip } from '../run-kind.mjs';
import { paintMcpResolution } from '../mcp-view.mjs';
import { renderMetricsHomePicker, renderRouteResults, renderWsMetricsPending, renderWsMetricsRow, renderWsSummary } from '../team-metrics-surfaces.mjs';
import { mountWorkspacePrSetting } from '../pr-auto-view.mjs';
import { tagLevel } from '../ui-level.mjs';
import { setWdError } from './rescan.mjs';
import { basenameOf, CHEVRON_RIGHT_SVG } from '../projects/projects-page.mjs';
import { pdBranchCard, pdStatCard } from '../projects/project-page.mjs';
import { wsShortName } from '../projects/sync-bar.mjs';
import { fmtDate, mcpApi, oneWrite } from '../page-util.mjs';

export function createWorkspaceOverview({ deps }) {
  const {
    state, hdMarkdown, loadTmScopes, pluginModal, cancelPluginModal, closePluginModal, openTmEnableDialog,
    paintWsMetricsRows, bindMarkdown, bindMarkdownReady, renderWsRescan, projectByKey, paintPdBranchCards,
    refreshSyncChips, paintWsPolicyLines, wsParamFor, workspaceById,
  } = deps;

  // The open workspace page's metrics block (the members table with the home actions) and its
  // METRICS HOME card. `w` is the /scopes workspace entry, or undefined when the payload lacks it.
  function paintWdMetrics(w) {
    if (!deps.wsDetail || !deps.wsDetail.screen) return;
    const screen = deps.wsDetail.screen;
    const own = state.workspaces.find((x) => x && x.id === deps.wsDetail.id);
    const meta = screen.querySelector('.pd-meta .ws-projects');
    if (meta) meta.replaceChildren(renderWsSummary(w || { projectPaths: (own && own.projectPaths) || [], home: { state: 'unset' }, members: [] }, { doc: document }));
    const body = screen.querySelector('.wd-team-metrics .pd-team-body');
    if (body) {
      body.replaceChildren(w ? renderWsMetricsRow(w, { doc: document }) : renderWsMetricsRow({ projectPaths: (own && own.projectPaths) || [], home: { state: 'unset' }, members: [] }, { doc: document }));
      const saved = deps.wsRouteResults.get(deps.wsDetail.id);
      const out = body.querySelector('.ws-route-results');
      if (saved && out) {
        out.replaceChildren(saved.error
          ? Object.assign(document.createElement('small'), { className: 'hint err', textContent: saved.error })
          : renderRouteResults(saved, { doc: document }));
      }
    }
    const card = screen.querySelector('.pd-ov-card-metrics');
    if (card) {
      const home = (w && w.home) || { state: 'unset' };
      const silent = ((w && w.members) || []).filter((x) => x.state !== 'home' && !x.recordsOn).length;
      card.querySelector('.pd-ov-value').textContent = home.state === 'unset' ? 'No home' : home.slug;
      const sub = card.querySelector('.pd-ov-sub');
      sub.textContent = home.state === 'unset' ? 'workspace runs are not recorded'
        : home.state !== 'ok' ? (home.detail || 'the metrics home is stale')
          : [home.runs != null ? `${home.runs} workspace run${home.runs === 1 ? '' : 's'}` : '', silent ? `${silent} not recording` : ''].filter(Boolean).join(' · ') || 'recording';
      sub.classList.toggle('pd-ov-attn', home.state !== 'unset' && (home.state !== 'ok' || silent > 0));
    }
  }

  async function openWsHomeSheet(workspaceId) {
    const w = (await loadTmScopes({ force: true })).workspaces.find((x) => x.id === workspaceId);
    if (!w) return;
    // metrics-scan answers 400 when a member folder is missing — exactly when the page shows
    // "missing projects" — so an unchecked r.ok opened an empty picker with no explanation.
    const { ok, data: j } = await jsonResult('POST', '/api/workspaces/metrics-scan', { projectPaths: w.projectPaths });
    // Same defence renderWsMetricsRow applies (`const home = ws.home || { state: 'unset' }`): a
    // workspace with no home at all has no `home` object, and `w.home.path` would throw here.
    const home = w.home || { state: 'unset', path: null };
    const body = renderMetricsHomePicker(Array.isArray(j.members) ? j.members : [], { selectedPath: home.path ?? null, doc: document });
    if (!ok) {
      body.prepend(Object.assign(document.createElement('small'), { className: 'hint err', textContent: j.error || 'Could not check the members' }));
    }
    let chosen = home.path ?? null;
    body.addEventListener('change', (e) => { if (e.target.name === 'tm-home') chosen = e.target.value; });
    // "Enable now…" inside the sheet: enable, then reopen the sheet with fresh scan results.
    body.addEventListener('click', (e) => {
      const b = e.target.closest('.tm-enable-now');
      if (!b) return;
      const proj = state.projects.find((p) => p.path === b.closest('.wiz-row').dataset.path);
      if (!proj) { b.replaceWith(Object.assign(document.createElement('small'), { className: 'hint', textContent: 'Add this project on the Projects page to enable it' })); return; }
      closePluginModal();
      openTmEnableDialog(proj.key, { mode: 'here', onDone: () => openWsHomeSheet(workspaceId) });
    });
    const { busy, run } = oneWrite();
    pluginModal('Metrics home', body, [
      ['Clear home', 'btn btn-sm', run(() => patchWsHome(workspaceId, null))],
      ['Cancel', 'btn btn-sm', cancelPluginModal],
      ['Save', 'btn btn-primary btn-sm', run(() => patchWsHome(workspaceId, chosen))],
    ], { busy });
  }
  async function patchWsHome(id, metricsProject) {
    const { ok, status, data } = await jsonResult('PATCH', `/api/workspaces/${encodeURIComponent(id)}`, { metricsProject });
    if (ok) { closePluginModal(); await paintWsMetricsRows(true); return; }
    const list = document.querySelector('#plugin-modal .tm-home-list');
    if (!list) return;
    // One error line, reused, instead of a new node per failed save.
    let err = list.parentElement.querySelector('.tm-home-err');
    if (!err) { err = Object.assign(document.createElement('small'), { className: 'hint err tm-home-err' }); list.after(err); }
    err.textContent = status ? data.error || 'Could not save the metrics home.' : refusalText(status);
  }

  // ---- Overview tab: the stat cards, the projects, the description ----
  function buildWdOverview(sec, id) {
    sec.innerHTML = '';
    sec.classList.add('pd-sec-overview', 'wd-sec-overview');
    const w = workspaceById(id);
    if (!w) return;
    const paths = Array.isArray(w.projectPaths) ? w.projectPaths : [];
    const missing = Array.isArray(w.exists) ? w.exists.filter((e) => !e).length : 0;
    const grid = document.createElement('div');
    grid.className = 'pd-ov-grid';
    // "On disk" is the normal case, so the sub names the members instead and only a missing one is called out.
    const shortNames = paths.map((path, i) => {
      const k = Array.isArray(w.projectKeys) ? w.projectKeys[i] : null;
      const pr = k ? projectByKey(k) : null;
      return wsShortName((pr && pr.name) || basenameOf(path), w.name);
    });
    const projCard = pdStatCard('projects', 'Projects', String(paths.length), missing ? `${missing} missing on disk` : shortNames.join(' · '));
    if (missing) projCard.querySelector('.pd-ov-sub').classList.add('pd-ov-missing');
    grid.appendChild(projCard);
    // The Workspaces list's rollup sentence, as a card: the worst state up front, Sync all (N).
    grid.appendChild(pdBranchCard('branches', 'Branches'));
    // The team half: one card each, filled by the scopes painters; a click lands on the Team tab.
    for (const which of ['metrics', 'policy']) {
      const card = pdStatCard(which, which === 'metrics' ? 'Metrics home' : 'Policy home', '…', 'checking…', { tag: 'button' });
      card.classList.add('pd-ov-link');
      card.title = 'Open the Team tab';
      card.addEventListener('click', () => { location.hash = `workspaces/${wsParamFor(id, 'team')}`; });
      grid.appendChild(tagLevel(card, 'expert'));
    }
    // The date alone at card size (a full timestamp wraps to two lines); the time and the creation date ride the sub.
    const [upDate, upTime] = w.updatedAt ? String(fmtDate(w.updatedAt)).split(', ') : ['—', ''];
    grid.appendChild(pdStatCard('updated', 'Updated', upDate, [upTime, w.createdAt ? `created ${String(fmtDate(w.createdAt)).split(', ')[0]}` : ''].filter(Boolean).join(' · ')));
    sec.appendChild(grid);
    void mountWorkspacePrSetting(sec.appendChild(document.createElement('section')), { workspaceId: id });   // Pull requests: the workspace's own pr.open
    // wsDetail is set before the tab builds, so the card can paint at once (and again per status read).
    paintPdBranchCards();
    void refreshSyncChips();

    // Projects: every member once, each a hop to its project page (a registered one).
    const members = document.createElement('section');
    members.className = 'card wd-members';
    const mh = document.createElement('div');
    mh.className = 'card-head';
    const mb = document.createElement('b'); mb.textContent = 'Projects';
    const mc = document.createElement('span'); mc.className = 'badge'; mc.textContent = String(paths.length);
    const madd = document.createElement('button'); madd.type = 'button'; madd.className = 'btn btn-sm wd-members-add'; madd.textContent = 'Add projects';
    mh.append(mb, mc, madd);
    const mlist = document.createElement('div');
    mlist.className = 'wd-member-list';
    paths.forEach((path, i) => {
      const key = Array.isArray(w.projectKeys) ? w.projectKeys[i] : null;
      const proj = key ? projectByKey(key) : state.projects.find((p) => p.path === path);
      const exists = Array.isArray(w.exists) ? w.exists[i] !== false : true;
      const row = document.createElement(proj && proj.key ? 'button' : 'div');
      row.className = 'wd-member';
      if (row.tagName === 'BUTTON') { row.type = 'button'; row.dataset.key = proj.key; row.title = 'Open the project page'; }
      const name = document.createElement('div');
      name.className = 'wd-member-name';
      name.textContent = (proj && proj.name) || basenameOf(path);
      const kc = Array.isArray(w.vcs) ? kindChip(document, w.vcs[i] === 'none' ? 'folder' : 'git') : null;
      if (kc) name.append(' ', kc);
      if (!exists) { const miss = document.createElement('span'); miss.className = 'proj-missing'; miss.textContent = 'Missing'; name.append(' ', miss); }
      const p = document.createElement('div');
      p.className = 'proj-path';
      p.textContent = path;
      p.title = path;
      row.append(name, p);
      if (row.tagName === 'BUTTON') { const chev = document.createElement('span'); chev.className = 'wd-member-chev'; chev.innerHTML = CHEVRON_RIGHT_SVG; row.appendChild(chev); }
      // Remove sits BESIDE the row (the row itself is a button for a registered project).
      const item = document.createElement('div');
      item.className = 'wd-member-item';
      const rm = document.createElement('button');
      rm.type = 'button'; rm.className = 'btn btn-sm wd-member-remove'; rm.textContent = 'Remove';
      rm.dataset.path = path;
      rm.disabled = paths.length <= 2;
      rm.title = rm.disabled ? 'A workspace keeps at least two projects' : `Remove ${name.firstChild ? name.firstChild.textContent : basenameOf(path)} from this workspace`;
      item.append(row, rm);
      mlist.appendChild(item);
    });
    members.append(mh, mlist);
    const rescan = deps.wsRescans.get(id);
    if (rescan) members.appendChild(renderWsRescan(rescan));
    sec.appendChild(members);

    // Description: markdown by contract (the scanner template), edited in place.
    const desc = document.createElement('section');
    desc.className = 'card ws-desc wd-desc';
    const dh = document.createElement('div');
    dh.className = 'card-head';
    const db = document.createElement('b'); db.textContent = 'Description';
    const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'btn btn-sm ws-edit'; edit.textContent = 'Edit description';
    dh.append(db, edit);
    const view = document.createElement('div');
    view.className = 'ws-desc-view viewer';
    if (w.description) bindMarkdown(view, w.description);
    else { view.classList.remove('artifact-markdown'); view.textContent = '(no description yet: re-scan to generate one)'; }
    const pane = document.createElement('div');
    pane.className = 'ws-desc-edit';
    pane.hidden = true;
    pane.innerHTML = '<div class="md-tabs tabs" role="tablist" aria-label="Description editor">'
      + '<button type="button" class="md-tab tab ws-desc-tab" role="tab" data-mode="text" aria-selected="true">Text</button>'
      + '<button type="button" class="md-tab tab ws-desc-tab" role="tab" data-mode="preview" aria-selected="false">Preview</button></div>'
      + '<textarea class="ws-desc-input textarea" rows="10" spellcheck="false"></textarea>'
      + '<div class="ws-desc-preview md-preview viewer" hidden></div>'
      + '<div class="actions" style="justify-content:flex-end;margin-top:10px">'
      + '<button type="button" class="ws-desc-cancel btn btn-sm">Cancel</button>'
      + '<button type="button" class="ws-desc-save btn btn-primary btn-sm">Save</button></div>';   // static markup
    desc.append(dh, view, pane);
    sec.appendChild(desc);
    // Sets from member projects (docs/skills.md; a workspace attaches no sets of its own): the servers and skills a run on
    // this workspace gets — its members' sets and the workspace policy's Team set — each with the member(s) that bring it.
    const mcp = tagLevel(document.createElement('div'), 'advanced');
    mcp.className = 'wd-mcp';
    sec.appendChild(mcp);
    const memberProjects = paths.map((p, i) => {
      const k = Array.isArray(w.projectKeys) ? w.projectKeys[i] : null;
      const pr = k ? projectByKey(k) : null;
      return k ? { key: k, name: (pr && pr.name) || basenameOf(p) } : null;
    }).filter(Boolean);
    void paintMcpResolution(mcp, { target: { workspaceId: id }, title: w.name || w.id, members: memberProjects, api: mcpApi });
    if (!hdMarkdown.isReady()) void bindMarkdownReady().then((ok) => { if (ok) repaintWsDescription(); });
    void paintWsMetricsRows();
    void paintWsPolicyLines();
  }
  // The Overview reads the workspace row; repaint it (and the header) when the row changes and
  // the tab is built. Never while the editor holds a draft — the description panel would be lost.
  function refreshWdOverview() {
    if (!deps.wsDetail || !deps.wsDetail.screen) return;
    const sec = deps.wsDetail.screen.querySelector('.pd-sec[data-sec="overview"]');
    if (!sec || sec.dataset.loaded !== '1') return;
    const pane = sec.querySelector('.ws-desc-edit');
    if (pane && !pane.hidden) {
      // Never repaint under an open editor. When the description changed underneath the draft (a
      // scan finished), say so — Save would replace the new text with the draft.
      const w = workspaceById(deps.wsDetail.id);
      if (w && typeof deps.wsDetail.editBase === 'string' && (w.description || '') !== deps.wsDetail.editBase) {
        setWdError(deps.wsDetail.screen, 'The description changed while you were editing (a scan finished). Cancel shows it; Save replaces it with your draft.');
      }
      return;
    }
    buildWdOverview(sec, deps.wsDetail.id);
  }
  // The description is markdown; the bundle loads lazily, so the first paint may be plain. Repaint
  // the view alone once it is ready — not the page, so the editor state survives.
  function repaintWsDescription() {
    if (!deps.wsDetail || !deps.wsDetail.screen) return;
    const w = workspaceById(deps.wsDetail.id);
    const view = deps.wsDetail.screen.querySelector('.ws-desc-view');
    if (w && w.description && view && !view.classList.contains('artifact-markdown')) bindMarkdown(view, w.description);
  }

  // ---- Team tab: the members table with the metrics home, and the policy home line ----
  function buildWdTeam(sec, id) {
    sec.innerHTML = '';
    sec.classList.add('pd-sec-team', 'wd-sec-team');
    const panel = (which, title, hint) => {
      const card = document.createElement('section');
      card.className = `card pd-team-card wd-team-${which}`;
      card.dataset.workspaceId = id;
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
      panel('metrics', 'Team metrics', 'Where this workspace\'s runs are recorded, and what each member records.'),
      panel('policy', 'Team policy', 'The member whose policy governs workspace runs on this machine.'),
    );
    const own = workspaceById(id);
    const body = sec.querySelector('.wd-team-metrics .pd-team-body');
    if (body && own) body.replaceChildren(renderWsMetricsPending(own, { doc: document }));
    void paintWsMetricsRows();
    void paintWsPolicyLines();
  }

  return {
    paintWdMetrics, openWsHomeSheet, buildWdOverview, refreshWdOverview, buildWdTeam,
  };
}
