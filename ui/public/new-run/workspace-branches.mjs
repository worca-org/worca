// ui/public/new-run/workspace-branches.mjs — a workspace in the New run form: its members, and one row per member with the branch it
// starts from and how that stands against its remote.
import { freshSyncState, isSyncableBranchName, runOutcomeModel } from '../branch-sync.mjs';
import { safeJson } from '../http.mjs';
import { wsBasename } from '../page-util.mjs';
import { kindChip } from '../run-kind.mjs';
import { branchNotFound, PREVIOUS_BRANCH, seedBranchPlaceholder } from './branches.mjs';

export function createWorkspaceBranches({ host: el, deps, form }) {
  const { state } = deps;

  // ---- workspace members ----
  function wsMemberName(key) {
    // The registered project name, as the Projects list shows it; the folder name only as a fallback.
    const p = state.projects.find((x) => x && x.key === key);
    if (p && p.name) return p.name;
    const ws = state.workspaces.find((w) => w && w.id === state.selectedWorkspaceId);
    const i = ws && Array.isArray(ws.projectKeys) ? ws.projectKeys.indexOf(key) : -1;
    return i >= 0 ? wsBasename(ws.projectPaths[i]) : key;
  }
  function wsMemberSelect(key) {
    return el.wsSourceBranches ? [...el.wsSourceBranches.querySelectorAll('select.ws-src-select')].find((s) => s.dataset.projectKey === key) || null : null;
  }
  /** Will this member sync before the run? The touched choice for every member, else its own beforeRun. */
  function memberAutoSync(key) {
    if (state.sync.autoSync !== null) return state.sync.autoSync;
    const b = state.sync.members[key];
    return !(b && b.settings && b.settings.beforeRun === false);
  }
  /** Paint one member row's "What the run gets". Returns its model (blocked rows stop Start). */
  function paintMemberRow(key) {
    const row = el.wsSourceBranches ? [...el.wsSourceBranches.querySelectorAll('.ws-src-row')].find((r) => r.dataset.projectKey === key) : null;
    const cell = row ? row.querySelector('.bt-outcome') : null;
    if (!cell) return null;
    const sel = row.querySelector('select');
    let m;
    if (row.dataset.missing === '1') m = { icon: 'blocked', tone: 'muted', text: 'Folder missing · skipped', note: '' };
    else if (row.dataset.workMode === 'folder') m = { icon: 'folder', tone: 'muted', text: 'on a copy', note: '' };   // P5: no branch to start from
    else if (el.wsSourcePrevious && el.wsSourcePrevious.classList.contains('on')) m = { icon: 'none', tone: 'muted', text: 'Starts from the branch of the run before it', note: '' };
    else {
      const v = sel ? sel.value : '';
      m = runOutcomeModel(key in state.sync.members ? state.sync.members[key] : undefined,
        { origin: memberAutoSync(key), base: v && v !== PREVIOUS_BRANCH ? v : ((sel && sel.dataset.current) || ''), member: true, notFound: branchNotFound(sel) });
    }
    form.paintOutcomeCell(cell, m, { onRetry: () => { void syncMember(key); }, busy: row.dataset.busy === '1' });
    return m;
  }
  /** Untouched choice in workspace mode shows what the run will do: every member's own beforeRun. */
  function membersBeforeRun() {
    return Object.values(state.sync.members).filter(Boolean).every((b) => !b.settings || b.settings.beforeRun !== false);
  }
  /** The folder of a member of the workspace on screen, or ''. */
  function memberPath(key) {
    const ws = state.workspaces.find((w) => w && w.id === state.selectedWorkspaceId);
    const i = ws && Array.isArray(ws.projectKeys) ? ws.projectKeys.indexOf(key) : -1;
    return i < 0 ? '' : ws.projectPaths[i];
  }
  /** A member stands on another branch: re-read its status (no network) when it has a remote. */
  async function rereadMemberSync(sel) {
    const key = sel.dataset.projectKey;
    const v = sel.value;
    const prev = state.sync.members[key];
    if (!prev || !v || v === PREVIOUS_BRANCH) return;
    // As refreshSyncStatusQuiet: never keep ANOTHER branch's state after a refused or failed read.
    const unknown = () => {
      if (!sel.isConnected || sel.value !== v || (prev.base === v && prev.state !== 'unknown')) return;
      state.sync.members[key] = { base: v, remote: prev.remote || 'origin', state: 'unknown', settings: prev.settings };
      form.paintBranches();
    };
    if (!isSyncableBranchName(v)) { unknown(); return; }
    try {
      const res = await fetch(`/api/sync?projectDir=${encodeURIComponent(memberPath(key))}&base=${encodeURIComponent(v)}&details=1`);
      const data = await safeJson(res);
      if (!sel.isConnected || sel.value !== v) return;
      if (!res.ok || !(data && data.sync)) { unknown(); return; }
      // The status read carries the server's standing fetch failure (stale), so Offline survives a pick.
      state.sync.members[key] = data.sync.remote ? data.sync : null;
      form.paintBranches();
    } catch { unknown(); }
  }
  async function syncMember(key) {
    const sel = wsMemberSelect(key);
    const cur = state.sync.members[key];
    const projectDir = memberPath(key);
    if (!sel || !projectDir) return cur;
    const v = sel.value;
    const base = v && v !== PREVIOUS_BRANCH ? v : (sel.dataset.current || '');
    const row = sel.closest('.ws-src-row');
    if (row) { row.dataset.busy = '1'; paintMemberRow(key); }
    try {
      const res = await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectDir, base, mode: 'ff' }) });
      const data = await safeJson(res);
      // A 4xx is a refusal (e.g. a base the server will not sync), not a failed fetch.
      if (!res.ok || !data || !data.sync) return cur && !(res.status >= 400 && res.status < 500) ? { ...cur, stale: true, fetchError: { kind: 'failed' } } : cur;
      if (sel.isConnected) state.sync.members[key] = data.sync;
      return data.sync;
    } catch { return cur; }
    finally {
      if (row) delete row.dataset.busy;
      if (sel.isConnected) form.paintBranches();
    }
  }

  // Workspace mode with nothing to pick per member yet: keep the field occupied by
  // a disabled dropdown that says what the run will do. Its value is never read —
  // the submit handler deletes sourceBranch in workspace mode.
  function showWorkspaceBranchPlaceholder() {
    if (el.btProjectRow) el.btProjectRow.hidden = false;
    if (!el.sourceBranch) return;
    // #527: a project-mode fresh answer still in flight must not repaint the stand-in.
    el.sourceBranch._branchGen = (el.sourceBranch._branchGen || 0) + 1;
    state.sync = freshSyncState(state.sync.gen + 1);
    form.paintBranches();
    seedBranchPlaceholder(el.sourceBranch, 'current branch (auto)');
    el.sourceBranch.disabled = true;
    el.sourceBranch.title = "Set per project once a workspace is chosen; each defaults to its current branch.";
  }

  // Render the member chips for the currently-selected workspace.
  function renderWorkspaceMembers() {
    const host = el.wsMembers;
    if (!host) return;
    host.innerHTML = '';
    const ws = state.workspaces.find((w) => w && w.id === state.selectedWorkspaceId);
    if (!ws || !Array.isArray(ws.projectPaths)) return;
    ws.projectPaths.forEach((p, i) => {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const missing = Array.isArray(ws.exists) && ws.exists[i] === false;
      if (missing) chip.classList.add('missing');
      chip.textContent = wsBasename(p) + (missing ? ' (missing)' : '');
      host.appendChild(chip);
    });
  }

  // Render one source-branch dropdown per member of the selected workspace, each
  // keyed by projectKey and defaulted to that project's current branch (HEAD).
  function renderWorkspaceSourceBranches() {
    const host = el.wsSourceBranches;
    if (!host) return;
    form.paintFormWorkMode();   // P5: a workspace of Folder members only has no Branches block (as a Folder project)
    host.innerHTML = '';
    // #527: the old member selects are gone (their late branches-fresh checks isConnected).
    state.sync.members = {};
    const ws = state.workspaces.find((w) => w && w.id === state.selectedWorkspaceId);
    if (!ws || !Array.isArray(ws.projectPaths) || !ws.projectPaths.length) {
      host.classList.add('hidden');
      showWorkspaceBranchPlaceholder(); // nothing per-member to show: keep the field occupied
      form.syncPreviousBranchEverywhere();
      form.paintBranches();
      return;
    }
    host.classList.remove('hidden');
    // Real per-member pickers now exist, so the disabled stand-in would only be a
    // dead control sitting above live ones.
    if (el.btProjectRow) el.btProjectRow.hidden = true;
    ws.projectPaths.forEach((p, i) => {
      const key = (Array.isArray(ws.projectKeys) && ws.projectKeys[i]) || '';
      const missing = Array.isArray(ws.exists) && ws.exists[i] === false;

      // Same three cells as the project row (design v3): Project · Start from · What the run gets.
      const row = document.createElement('div');
      row.className = 'bt-row ws-src-row';
      row.setAttribute('role', 'row');
      row.dataset.projectKey = key;

      const name = document.createElement('span');
      name.className = 'bt-name ws-src-name';
      name.setAttribute('role', 'cell');
      name.id = `bt-name-${i}`;
      name.textContent = (key ? wsMemberName(key) : wsBasename(p)) + (missing ? ' (missing)' : '');

      if (Array.isArray(ws.vcs) && ws.vcs[i] === 'none') {
        // P5: a Folder member works on a copy — its kind chip, no branch picker (so no branches fetch and no
        // sourceBranchByKey entry), an empty "Start from" cell, and "on a copy" (paintMemberRow) as what the run gets.
        name.append(' ', kindChip(document, 'folder'));
        row.dataset.workMode = 'folder';
        if (missing) row.dataset.missing = '1';
        const none = document.createElement('span');
        none.setAttribute('role', 'cell');
        const cell = document.createElement('div');
        cell.className = 'bt-outcome';
        cell.setAttribute('role', 'cell');
        row.append(name, none, cell);
        host.appendChild(row);
        paintMemberRow(key);
        return;
      }

      const wrap = document.createElement('div');
      wrap.className = 'select-wrap';
      wrap.setAttribute('role', 'cell');
      const sel = document.createElement('select');
      sel.className = 'select ws-src-select';
      sel.dataset.projectKey = key;
      sel.setAttribute('aria-labelledby', name.id);
      wrap.appendChild(sel);

      const outcome = document.createElement('div');
      outcome.className = 'bt-outcome';
      outcome.setAttribute('role', 'cell');

      row.append(name, wrap, outcome);
      host.appendChild(row);

      if (missing) {
        sel.disabled = true;
        sel.dataset.missing = '1';
        row.dataset.missing = '1';
        seedBranchPlaceholder(sel, 'current branch (auto)');
        paintMemberRow(key);
      } else {
        paintMemberRow(key);   // Checking… until its fresh list answers
        sel.addEventListener('branches-fresh', (e) => {
          if (!sel.isConnected || state.runTarget !== 'workspace' || !key) return;
          const d = e.detail || {};
          state.sync.members[key] = d.remote && d.sync ? d.sync : null;
          form.paintBranches();
          // The request named the branch when it STARTED; a hand-off or a pick may have changed it.
          if (sel.value && state.sync.members[key] && d.sync.base !== sel.value) void rereadMemberSync(sel);
        });
        sel.addEventListener('change', () => { form.forgetWanted(sel); void rereadMemberSync(sel); });
        form.populateBranchSelect(sel, p); // async; defaults to HEAD per the clarification
      }
    });
    form.syncPreviousBranchEverywhere();
    form.paintBranches();
  }

  function setWsSourcePrevious(on) {
    if (!el.wsSourcePrevious) return;
    el.wsSourcePrevious.classList.toggle('on', on);
    el.wsSourcePrevious.setAttribute('aria-checked', on ? 'true' : 'false');
    el.wsSourceBranches?.querySelectorAll('select.ws-src-select').forEach((s) => { s.disabled = on || s.dataset.missing === '1'; });
    if (state.runTarget === 'workspace') form.paintBranches();
  }
  const flipWsSourcePrevious = () => {
    const on = !el.wsSourcePrevious.classList.contains('on');
    if (on) delete el.wsSourcePrevious.dataset.off; else el.wsSourcePrevious.dataset.off = '1';
    setWsSourcePrevious(on);
  };

  function wirePreviousBranchSwitch() {
    el.wsSourcePrevious?.addEventListener('click', flipWsSourcePrevious);
    el.wsSourcePrevious?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); flipWsSourcePrevious(); } });
  }

  return {
    wsMemberName, paintMemberRow, rereadMemberSync, membersBeforeRun, showWorkspaceBranchPlaceholder, renderWorkspaceMembers, renderWorkspaceSourceBranches,
    setWsSourcePrevious, wirePreviousBranchSwitch,
  };
}
