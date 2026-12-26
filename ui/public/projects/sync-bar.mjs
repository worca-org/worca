// ui/public/projects/sync-bar.mjs — how far a project's branch is behind its remote: the chips on the lists, the bar on a page, and
// Sync now.
import { failedTitle, lostAnswer } from '../action-errors.mjs';
import { jsonResult, refusalText } from '../http.mjs';
import { kindChip } from '../run-kind.mjs';
import { notify, projectSubject } from '../feedback.mjs';
import { ago, listRowModel, openSyncDialog, projectBarModel, wsRollupModel } from '../branch-sync.mjs';
import { gitOn } from '../git-gate.mjs';
import { cssEscape, wsBasename } from '../page-util.mjs';

/** A short name for the strip: "ACME Web" in workspace "ACME" reads "Web". */
export function wsShortName(full, wsName) {
  const pre = `${wsName || ''} `;
  return wsName && full.toLowerCase().startsWith(pre.toLowerCase()) && full.length > pre.length ? full.slice(pre.length) : full;
}

// ---- The Projects sync bar (design 2026-10-01): branch | origin status | action, one object
// tinted by state (projectBarModel). Every bar has the same inner columns, so Sync, Retry and
// Review… line up down the list. Text only ever via textContent.

/** Text that is never cut: it may break after / _ or -, and nowhere else unless it must. */
// Why: Branch names and paths may hold markup: build this from nodes, never through innerHTML.
export function appendBreakable(node, text) {
  for (const piece of String(text).split(/(?<=[/_-])/)) {
    node.append(piece);
    if (/[/_-]$/.test(piece)) node.append(document.createElement('wbr'));
  }
  return node;
}
/** A branch name never ends in "…" (design 2026-10-01). */
function projBranchName(name) {
  return appendBreakable(Object.assign(document.createElement('span'), { className: 'ps-bname' }), name);
}
// Coalesced: Sync all and the background refresh emit one project-sync-changed per project.
const SYNC_CHIPS_MS = 300;

export function createSyncBar({ host: el, deps }) {
  const { state, paintProjFilters, projectByKey, paintProjGitButton, paintPdBranchCards, projectSyncPrefs } = deps;

  // ---- Sync chips: filled in place, like the team-metrics cells --------------
  // Render creates empty slots; paintSyncChips() fills them from state.syncChips (no fetch);
  // refreshSyncChips() is a coalesced local status read. They never refresh by polling.

  function syncProjectName(key) {
    const p = state.projects.find((x) => x && x.key === key);
    return (p && p.name) || key;
  }
  function projBehindCount() {
    return Object.values(state.syncChips || {}).filter((b) => b && listRowModel(b).action === 'sync').length;
  }
  function paintSyncChips() {
    for (const slot of document.querySelectorAll('.proj-sync[data-key]')) paintProjSyncBar(slot);
    paintProjFilters();
    if (el.projectsSyncAll && !el.projectsSyncAll.classList.contains('busy')) {
      const behind = projBehindCount();
      el.projectsSyncAll.hidden = !behind;
      el.projectsSyncAll.textContent = `Sync all (${behind})`;
    }
    paintSyncChecked();
    for (const item of document.querySelectorAll('.ws-item[data-workspace-id]')) paintWsSyncItem(item);
    paintPdBranchCards();
    if (deps.projDetail) paintProjGitButton(deps.projDetail.screen, projectByKey(deps.projDetail.key));   // Link remote follows the chips
  }
  function wsIcon(kind, size) {
    const span = document.createElement('span');
    span.className = 'ws-icon';
    if (deps.OUTCOME_ICONS[kind]) span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${deps.OUTCOME_ICONS[kind]}</svg>`;   // static markup
    return span;
  }
  function paintWsSyncItem(item) {
    const w = state.workspaces.find((x) => x && x.id === item.dataset.workspaceId);
    if (!w) return;
    const keys = Array.isArray(w.projectKeys) ? w.projectKeys : [];
    // Annotated vcs (aligned with projectPaths) marks a Folder member: no branch, no sync status, never counted.
    // A list without vcs (an older server) paints as before: every member syncs, no kind chips.
    const kinds = Array.isArray(w.vcs) ? w.vcs : null;
    const rows = keys.map((k, i) => {
      const b = state.syncChips[k];
      const name = syncProjectName(k) === k && Array.isArray(w.projectPaths) ? wsBasename(w.projectPaths[i]) : syncProjectName(k);
      const folder = !!kinds && kinds[i] === 'none';
      return { key: k, name, short: wsShortName(name, w.name), folder, kind: kinds ? (folder ? 'folder' : 'git') : '', branch: folder ? '' : (b && b.base) || '',
        m: folder ? null : b === undefined ? { icon: 'none', tone: 'muted', label: 'Checking…', hint: '', action: null, state: 'none' } : listRowModel(b) };
    });
    const gitRows = rows.filter((r) => !r.folder);
    const roll = wsRollupModel(gitRows.map((r) => r.m));
    const rollEl = item.querySelector('.ws-rollup');
    if (rollEl) { rollEl.hidden = !gitRows.length; rollEl.className = `ws-rollup tone-${roll.tone}`; rollEl.querySelector('.ws-rollup-txt').textContent = roll.text; }
    const strip = item.querySelector('.ws-strip-members');
    if (strip) {
      const git = gitOn();
      strip.replaceChildren(...rows.map((r) => {
        const s = document.createElement('span');
        const nm = document.createElement('span'); nm.className = 'ws-strip-name'; nm.textContent = r.short;
        if (r.folder || !git) {   // no status exists: the name and its kind chip, no sync icon
          s.className = 'ws-strip-member tone-muted';
          s.title = r.name;
          const chip = kindChip(document, r.kind);
          s.append(...(chip ? [nm, chip] : [nm]));
          return s;
        }
        s.className = `ws-strip-member tone-${r.m.tone}`;
        s.title = `${r.name}: ${r.m.label}`;
        s.append(wsIcon(r.m.icon, 14), nm);
        return s;
      }));
    }
    const behind = gitRows.filter((r) => r.m.action === 'sync').map((r) => r.key);
    const syncAll = item.querySelector('.ws-sync-all');
    if (syncAll && !syncAll.classList.contains('busy')) {
      syncAll.hidden = !behind.length;
      syncAll.textContent = `Sync all (${behind.length})`;
      syncAll.onclick = async (e) => {
        e.stopPropagation();
        syncAll.disabled = true; syncAll.classList.add('busy');
        await syncBehindProjects(behind);
        syncAll.disabled = false; syncAll.classList.remove('busy');
        paintWsSyncItem(item);
      };
    }
    const open = deps.wsTableOpen.has(w.id) ? deps.wsTableOpen.get(w.id) : gitRows.some((r) => r.m.state === 'diverged');
    const toggle = item.querySelector('.ws-toggle');
    const table = item.querySelector('.ws-table');
    if (toggle) {
      toggle.setAttribute('aria-expanded', String(open));
      toggle.replaceChildren(open ? 'Hide projects' : `Show ${rows.length} project${rows.length === 1 ? '' : 's'}`, wsIcon(open ? 'chevUp' : 'chevDown', 14));
      toggle.onclick = (e) => { e.stopPropagation(); deps.wsTableOpen.set(w.id, !open); paintWsSyncItem(item); };
    }
    if (!table) return;
    table.hidden = !open;
    if (!open) return;
    // The member table is the shared table; `table` is the persistent .ws-table host. A Folder member keeps
    // its kind chip and the folder glyph in the icon column, and has no branch, status or action.
    const t = document.createElement('table');
    t.className = 'table ws-members';
    const hr = t.createTHead().insertRow();
    for (const label of ['', 'Project', 'Branch', 'Status', 'Action']) {
      const th = document.createElement('th'); th.textContent = label; hr.appendChild(th);
    }
    const body = t.createTBody();
    for (const r of rows) {
      const tr = body.insertRow();
      tr.dataset.key = r.key;
      const cell = (cls, label, ...kids) => {
        const td = tr.insertCell(); td.className = cls;
        if (label) td.dataset.label = label;
        td.append(...kids);
        return td;
      };
      const nm = document.createElement('span'); nm.className = 'ws-tname-text'; nm.textContent = r.name;
      const chip = kindChip(document, r.kind);
      const name = chip ? [nm, ' ', chip] : [nm];
      if (r.folder) {
        tr.className = 'ws-trow tone-muted';
        cell('ws-icon-cell', '', wsIcon('folder', 18)).setAttribute('aria-hidden', 'true');
        cell('ws-tname table-main', '', ...name);
        cell('ws-tbranch-cell', 'Branch'); cell('ws-tstatus-cell', 'Status'); cell('ws-tact-cell', 'Action');
        continue;
      }
      tr.className = `ws-trow tone-${r.m.tone}`;
      const c = syncRowCells(r.key, r.m, r.branch, r.name);   // unchanged: { icon, branch, status, action } spans
      cell('ws-icon-cell', '', c.icon).setAttribute('aria-hidden', 'true');
      cell('ws-tname table-main', '', ...name);
      cell('ws-tbranch-cell', 'Branch', c.branch);
      cell('ws-tstatus-cell', 'Status', c.status);
      cell('ws-tact-cell', 'Action', c.action);
    }
    table.replaceChildren(t);
  }
  /** The cells of a Workspaces table sync row: icon, branch, status + hint, and the one action Worca
   *  can take — Sync (behind), Details… (diverged), Retry (offline). The Projects list draws its own
   *  bar (paintProjSyncBar). */
  function syncRowCells(key, m, branchName, name) {
    const branch = document.createElement('span'); branch.className = 'ws-tbranch';
    if (branchName) { branch.append(wsIcon('branch', 14)); const t = document.createElement('span'); t.textContent = branchName; branch.append(t); }
    const status = document.createElement('span'); status.className = 'ws-tstatus';
    const lab = document.createElement('span'); lab.className = 'ws-tlabel'; lab.textContent = m.label;
    status.append(lab);
    if (m.hint) { const hint = document.createElement('span'); hint.className = 'ws-thint'; hint.textContent = m.hint; status.append(hint); }
    const action = document.createElement('span'); action.className = 'ws-tact';
    if (m.action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn btn-sm ws-tbtn ws-tbtn-${m.action}`;
      btn.textContent = m.action === 'details' ? 'Details…' : m.action === 'retry' ? 'Retry' : 'Sync';
      btn.dataset.syncKey = key;
      btn.setAttribute('aria-label', `${btn.textContent.replace('…', '')} ${name}`);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();   // a workspace row opens its page on click
        if (m.action === 'details') void openChipSyncDialog(key, btn);
        else void syncChipNow(key, btn);
      });
      action.append(btn);
    }
    return { icon: wsIcon(m.icon, 18), branch, status, action };
  }
  // Keys whose row Sync / Retry is in flight: a repaint under it keeps the spinner.
  const projSyncBusy = new Set();
  async function projSyncNow(key) {
    if (projSyncBusy.has(key)) return;
    projSyncBusy.add(key);
    const repaint = () => {
      const slot = document.querySelector(`.proj-sync[data-key="${cssEscape(key)}"]`);
      if (slot) paintProjSyncBar(slot);
      return slot;
    };
    repaint();
    let synced = false;
    try { await postProjectSync(key); synced = true; } catch (e) {   // the bar keeps its last state
      notify({ tone: 'err', title: failedTitle(e, 'Sync failed', 'The project may not have been synced'), detail: e.message, key: `sync-${key}`, subject: projectSubject(key) });
    }
    projSyncBusy.delete(key);
    const slot = repaint();
    if (synced && slot) slot.querySelector('.ps-pill')?.classList.add('ps-flash');
    // Keyboard focus was on the button the repaint replaced: hand it to the new one, else the row.
    if (slot && document.activeElement === document.body) (slot.querySelector('.ps-btn') || slot.closest('.pl-row'))?.focus();
  }
  function paintProjSyncBar(slot) {
    const key = slot.dataset.key;
    const b = state.syncChips[key];
    // No answer after the first read: the status read skips a folder that is gone.
    if (b === undefined && syncChipsLoaded) { slot.hidden = true; slot.className = 'proj-sync'; slot.replaceChildren(); return; }
    const m = projectBarModel(b);
    slot.hidden = false;
    slot.className = `proj-sync tone-${m.tone}`;
    if (m.tone === 'none') {
      const empty = document.createElement('div');
      empty.className = 'ps-empty';
      const what = document.createElement('b');
      what.append(wsIcon(m.icon, 15), m.label);
      empty.append(what, m.hint);
      slot.replaceChildren(empty);
      return;
    }
    const branch = document.createElement('div');
    branch.className = 'ps-branch';
    if (b && b.base) {
      const line = document.createElement('div');
      line.className = 'ps-bline';
      line.title = b.base;
      line.append(wsIcon('branch', 15), projBranchName(b.base));
      branch.append(line);
      if (m.vs) {
        const vs = document.createElement('div');
        vs.className = 'ps-vs';
        const code = document.createElement('code');
        code.textContent = m.vs;
        vs.append('vs ', code);
        branch.append(vs);
      }
    } else {
      branch.append(Object.assign(document.createElement('span'), { className: 'ps-bnone', textContent: '—' }));
    }
    const status = document.createElement('div');
    status.className = 'ps-status';
    const pill = document.createElement('span');
    pill.className = 'ps-pill';
    const icon = wsIcon(m.icon, 15);
    if (m.icon === 'spin') icon.classList.add('ps-spin');
    pill.append(icon, Object.assign(document.createElement('span'), { className: 'ps-label', textContent: m.label }));
    status.append(pill);
    if (m.hint) status.append(Object.assign(document.createElement('div'), { className: 'ps-hint', textContent: m.hint }));
    const action = document.createElement('div');
    action.className = 'ps-act';
    if (m.action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-sm ps-btn';
      btn.dataset.syncKey = key;
      btn.setAttribute('aria-label', `${m.actionLabel.replace('…', '')} ${syncProjectName(key)}`);
      if (projSyncBusy.has(key)) {
        btn.disabled = true;
        btn.classList.add('busy');
        btn.append(wsIcon('spin', 14), m.action === 'retry' ? 'Retrying' : 'Syncing');
      } else {
        btn.textContent = m.actionLabel;
      }
      btn.addEventListener('click', (e) => {
        e.stopPropagation();   // the row opens its page on click
        if (m.action === 'details') void openChipSyncDialog(key, btn);
        else void projSyncNow(key);
      });
      action.append(btn);
    }
    slot.replaceChildren(branch, status, action);
  }

  // One "Checked 1 min ago ↻" per list: the oldest fetch among the shown projects,
  // and a button that fetches every project and moves nothing (POST /api/sync/all mode 'fetch').
  function syncCheckedNodes() {
    const wrap = document.createElement('span');
    wrap.className = 'sync-checked';
    wrap.dataset.needsGit = '';
    const txt = document.createElement('span');
    txt.className = 'sync-checked-txt';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-icon sync-check-now';
    btn.setAttribute('aria-label', 'Check origin now');
    btn.title = 'Fetch every project now; moves nothing';
    btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/></svg>';   // static markup
    btn.addEventListener('click', async () => {
      if (btn.disabled) return;
      btn.disabled = true; btn.classList.add('busy');
      try {
        const { ok, status, data } = await jsonResult('POST', '/api/sync/all', { mode: 'fetch' });
        if (ok && data.projects && typeof data.projects === 'object') { state.syncChips = data.projects; paintSyncChips(); }
        else throw new Error(refusalText(status, data, 'GET'));   // a fetch moves nothing
      } catch (e) {   // the rows keep their last state
        notify({ tone: 'err', title: 'Check origin failed', detail: e.message, key: 'check-origin' });
      }
      finally { btn.disabled = false; btn.classList.remove('busy'); }
    });
    wrap.append(txt, btn);
    return wrap;
  }
  function paintSyncChecked() {
    for (const wrap of document.querySelectorAll('.sync-checked')) {
      const blocks = Object.values(state.syncChips || {}).filter((b) => b && b.remote);
      const times = blocks.map((b) => Date.parse(b.fetchedAt || '')).filter(Number.isFinite);
      wrap.hidden = !blocks.length;
      const txt = wrap.querySelector('.sync-checked-txt');
      if (txt) txt.textContent = times.length ? `Checked ${ago(new Date(Math.min(...times)).toISOString())}` : 'Not checked yet';
    }
  }
  let checkedTick = null;
  let syncChipsTimer = null;
  const syncChipsWaiters = new Set();   // open run heads waiting for the first status read
  let syncChipsLoaded = false;   // the Branch cards say "checking…" until the first status read lands
  const syncChipsAwait = new Set();   // keys converted by Use git whose new block has not landed yet
  let syncChipsBusy = false;
  let syncChipsQueued = false;
  function refreshSyncChips() {
    if (!gitOn()) return;
    if (syncChipsTimer) return;
    syncChipsTimer = setTimeout(async () => {
      syncChipsTimer = null;
      if (syncChipsBusy) { syncChipsQueued = true; return; }
      syncChipsBusy = true;
      try {
        const { status, data } = await jsonResult('GET', '/api/sync/projects');
        if (!status) return;   // no answer: the chips keep their last state
        // The server's status read reports a standing fetch failure (background or Sync) as stale.
        state.syncChips = data.projects && typeof data.projects === 'object' ? data.projects : {};
        syncChipsLoaded = true;
        syncChipsAwait.clear();
        paintSyncChips();
        for (const repaint of syncChipsWaiters) repaint();
        syncChipsWaiters.clear();
      } finally {
        syncChipsBusy = false;
        if (syncChipsQueued) { syncChipsQueued = false; refreshSyncChips(); }
      }
    }, SYNC_CHIPS_MS);
  }
  async function postProjectSync(key) {
    const { ok, status, data } = await jsonResult('POST', `/api/projects/${encodeURIComponent(key)}/sync`, { mode: 'ff' });
    if (!ok || !data.sync) throw new Error(refusalText(status, data));
    state.syncChips[key] = data.sync;
    paintSyncChips();
    return data.sync;
  }
  /** Sync the behind projects of a workspace or project page; one toast tells how it went. */
  async function syncBehindProjects(behind) {
    const results = await Promise.allSettled(behind.map((k) => postProjectSync(k)));
    const failed = results.filter((x) => x.status === 'rejected');
    const lost = failed.find((x) => lostAnswer(x.reason));   // one without an answer: "could not" would be a claim about it
    if (failed.length) notify({ tone: 'err', title: `${failed.length} of ${behind.length} ${lost ? 'may not have synced' : 'could not sync'}`, detail: (lost || failed[0]).reason?.message || '', key: 'ws-sync' });
    else if (behind.length) notify({ tone: 'ok', title: `Synced ${behind.length} ${behind.length === 1 ? 'project' : 'projects'}`, key: 'ws-sync' });
  }
  async function syncChipNow(key, btn) {
    btn.disabled = true;
    btn.classList.add('busy');
    try { await postProjectSync(key); } catch (e) {   // the chip keeps its last state
      notify({ tone: 'err', title: failedTitle(e, 'Sync failed', 'The project may not have been synced'), detail: e.message, key: `sync-${key}`, subject: projectSubject(key) });
    }
    // The chip was repainted (a new button) on success; this one only matters on failure.
    btn.disabled = false;
    btn.classList.remove('busy');
  }
  async function openChipSyncDialog(key, opener) {
    const { ok, data } = await jsonResult('GET', `/api/projects/${encodeURIComponent(key)}/sync?details=1`);
    const sync = (ok && data.sync) || state.syncChips[key];   // the cached block is still worth showing
    if (!sync) return;
    await openSyncDialog({
      title: 'Sync status', subtitle: `${syncProjectName(key)} · ${sync.base || ''}`, sync,
      autoSync: sync.settings ? sync.settings.beforeRun !== false : true, opener,
      // A project-sync-changed repaint can replace the opener while the dialog is open.
      fallbackFocus: () => document.querySelector(`.pl-item[data-key="${cssEscape(key)}"] .pl-row`),
      onSync: async () => {
        try { return await postProjectSync(key); } catch (e) {
          notify({ tone: 'err', title: failedTitle(e, 'Sync failed', 'The project may not have been synced'), detail: e.message, key: `sync-${key}`, subject: projectSubject(key) });
          return null;
        }
      },
      // The server's project-sync-changed frame repaints the chip after a save.
      prefs: projectSyncPrefs(key),
    });
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    // unref: under Node (the jsdom tests) a bare interval would keep the process alive.
    checkedTick = setInterval(() => { if (document.querySelector('.sync-checked:not([hidden])')) paintSyncChecked(); }, 30000);
    checkedTick.unref?.();
    if (el.projectsSyncAll) {
      el.projectsSyncAll.addEventListener('click', async () => {
        const btn = el.projectsSyncAll;
        if (btn.disabled) return;
        btn.disabled = true;
        btn.classList.add('busy');
        btn.textContent = `Syncing ${projBehindCount()}…`;
        const before = projBehindCount();
        const retry = { label: 'Retry', run: () => el.projectsSyncAll.click() };
        try {
          const { ok, status, data } = await jsonResult('POST', '/api/sync/all', { mode: 'ff' });
          if (ok && data.projects && typeof data.projects === 'object') {
            state.syncChips = data.projects;
            const left = projBehindCount();
            notify({ tone: left ? 'warn' : 'ok', title: `Synced ${before - left} ${before - left === 1 ? 'project' : 'projects'}`,
              detail: left ? `${left} could not be fast-forwarded. Open a project to see why.` : '', key: 'sync-all' });
          } else {
            notify({ tone: 'err', title: failedTitle(status, 'Sync all failed', 'The projects may not have been synced'), detail: refusalText(status, data), key: 'sync-all', action: retry });
          }
        } finally {
          btn.disabled = false;
          btn.classList.remove('busy');
          paintSyncChips();   // the label and count come back with the rows
        }
      });
    }
  }

  function destroy() {
    clearInterval(checkedTick);
    clearTimeout(syncChipsTimer);
  }

  return {
    paintSyncChips, wsIcon, paintWsSyncItem, syncRowCells, syncCheckedNodes, syncChipsWaiters, syncChipsAwait,
    refreshSyncChips, syncBehindProjects, wire, destroy,
    get syncChipsLoaded() { return syncChipsLoaded; },
  };
}
