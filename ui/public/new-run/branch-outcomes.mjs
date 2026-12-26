// ui/public/new-run/branch-outcomes.mjs — what a New run would start from: the project's source branch against its remote
// (branch-sync.mjs has the rules), the choice of origin or the local copy, Sync now, and the line under the run's own branch.
import { ffRefusalCopy, isSyncableBranchName, runOutcomeModel } from '../branch-sync.mjs';
import { gitOn } from '../git-gate.mjs';
import { safeJson } from '../http.mjs';
import { wsBasename } from '../page-util.mjs';
import { branchNotFound, PREVIOUS_BRANCH } from './branches.mjs';

export function createBranchOutcomes({ host: el, deps, form }) {
  const { state } = deps;

  // ---- Sync before run (#527): the pill, Sync and Auto-sync under Source branch --------------
  // Project mode paints from the fresh list's SyncBlock (or a no-network GET /api/sync); workspace
  // mode paints one pill per member and the shared row from the worst member.

  /** The base the run would start from: '' / "the run before it" mean HEAD's branch. */
  function effectiveBase() {
    const v = el.sourceBranch ? el.sourceBranch.value : '';
    if (!v || v === PREVIOUS_BRANCH) return (el.sourceBranch && el.sourceBranch.dataset.current) || '';
    return v;
  }

  // false once the fresh list said this project has no such remote: a branch change then needs no status read.
  let syncHasRemote = null;

  // ---- Branches table (design v3): one layout for a project (one row) or a workspace (a row each).

  /** "Use branches from": this run's choice once touched, else the project's (every member's) own beforeRun. */
  function shownAutoSync() {
    if (state.sync.autoSync !== null) return state.sync.autoSync;
    if (state.runTarget === 'workspace') return form.membersBeforeRun();
    return state.sync.block?.settings?.beforeRun ?? true;
  }
  /** Is there a remote to start from anywhere in the table? Without one there is nothing to choose. */
  function syncApplies() {
    if (!gitOn()) return false;
    if (state.runTarget === 'workspace') return Object.values(state.sync.members).some((b) => b && b.remote);
    // "Branch off the run before it": that start is the previous run's branch, not HEAD's.
    if (el.sourceBranch && el.sourceBranch.value === PREVIOUS_BRANCH) return false;
    return !!(state.sync.block && state.sync.block.remote);
  }

  const OUTCOME_ICONS = {
    ok: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.6L16 9.6"/>',
    behind: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v8.5M8.2 12.6L12 16.4l3.8-3.8"/>',
    dirty: '<path d="M4.5 19.5h4l10-10-4-4-10 10v4z"/><path d="M12.8 7.2l4 4"/>',
    diverged: '<circle cx="6.5" cy="5.5" r="2"/><circle cx="17.5" cy="5.5" r="2"/><circle cx="12" cy="18.5" r="2"/><path d="M6.5 7.5v1.5a3 3 0 0 0 3 3h5a3 3 0 0 0 3-3V7.5M12 12v4.5"/>',
    offline: '<path d="M3.5 3.5l17 17"/><path d="M9 7.3A5.5 5.5 0 0 1 16.6 11h.4a3.5 3.5 0 0 1 2.6 5.8M15.5 18H7a4 4 0 0 1-1.2-7.8"/>',
    blocked: '<circle cx="12" cy="12" r="9"/><path d="M5.7 5.7l12.6 12.6"/>',
    local: '<rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2.5 19.5h19"/>',
    branch: '<circle cx="6" cy="5.5" r="2"/><circle cx="6" cy="18.5" r="2"/><circle cx="18" cy="7.5" r="2"/><path d="M6 7.5v9M18 9.5c0 4-3 5.6-7.5 6.3"/>',
    chevDown: '<path d="M6 9l6 6 6-6"/>',
    chevUp: '<path d="M6 15l6-6 6 6"/>',
    warn: '<path d="M12 3l10 18H2z"/><path d="M12 10v4M12 17.5h.01"/>',
    // The Projects sync bar only (projectBarModel): listRowModel never names these.
    noRemote: '<circle cx="12" cy="12" r="9"/><path d="M8 12h8"/>',
    spin: '<path d="M12 3.5a8.5 8.5 0 1 0 8.5 8.5"/>',
    folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  };
  /** Paint one "What the run gets" cell from a runOutcomeModel. Text only ever via textContent. */
  function paintOutcomeCell(host, m, { onRetry = null, busy = false } = {}) {
    if (!host) return;
    host.className = `bt-outcome tone-${m.tone}`;
    host.dataset.icon = m.icon;
    const icon = document.createElement('span');
    icon.className = 'bt-icon';
    if (OUTCOME_ICONS[m.icon]) {
      icon.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${OUTCOME_ICONS[m.icon]}</svg>`;
    }
    const words = document.createElement('span');
    words.className = 'bt-words';
    const text = document.createElement('span');
    // Why: A branch name can hold markup: set as HTML it would run a script in this page.
    text.className = 'bt-text'; text.textContent = m.text;
    words.appendChild(text);
    if (m.note) {
      const note = document.createElement('span');
      note.className = 'bt-note'; note.textContent = m.note;
      words.appendChild(note);
    }
    host.replaceChildren(icon, words);
    if (m.retry && onRetry) {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'btn btn-sm bt-retry'; btn.textContent = busy ? 'Retrying…' : 'Retry';
      btn.disabled = busy;
      btn.addEventListener('click', onRetry);
      host.appendChild(btn);
    }
  }

  /** The project row's outcome: Checking… until the fresh list answers, then the SyncBlock in words. */
  function projectOutcome() {
    if (el.sourceBranch && el.sourceBranch.value === PREVIOUS_BRANCH) {
      return { icon: 'none', tone: 'muted', text: 'Starts from the branch of the run before it', note: '', retry: false, blocked: false };
    }
    const block = syncHasRemote === false ? null : (state.sync.block || undefined);
    return runOutcomeModel(block, { origin: shownAutoSync(), base: effectiveBase(), notFound: branchNotFound(el.sourceBranch) });
  }

  /** New branch hint: the real names the run creates — one per project in a workspace, suffixed. */
  function paintFeatureHint() {
    if (!el.featureBranchHint) return;
    if (form.smartNaming?.ownsBranchHint()) return;   // Smart run naming shows its own reason / warning there
    if (el.sameAsSource && el.sameAsSource.checked) { el.featureBranchHint.textContent = ''; return; }   // #sameAsSourceHint says what happens
    const f = el.featureBranch ? el.featureBranch.value.trim() : '';
    const ws = state.runTarget === 'workspace' ? state.workspaces.find((w) => w && w.id === state.selectedWorkspaceId) : null;
    // P5: a Folder member gets no branch (the harness copies it before _resolveMemberBranches), so it is never named.
    const paths = ws && Array.isArray(ws.projectPaths) ? ws.projectPaths.filter((p, i) => !(Array.isArray(ws.vcs) && ws.vcs[i] === 'none')) : [];
    if (!f) {
      el.featureBranchHint.textContent = paths.length > 1
        ? 'Leave empty and Worca will propose one for each project.'
        : 'Leave empty and Worca will propose one.';
      return;
    }
    if (state.runTarget !== 'workspace' || !paths.length) { el.featureBranchHint.textContent = `Creates ${f}.`; return; }
    // Mirrors run-harness _resolveMemberBranches: `${feature}-${slugify(projectName)}`, sanitized.
    const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '') || 'untitled';
    const names = paths.map((p) => `${f}-${slug(wsBasename(p))}`);
    el.featureBranchHint.textContent = `Creates ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`}.`;
  }

  /** Repaint the whole Branches block: the choice, the context, every row's outcome, the blocked line. */
  function paintBranches() {
    if (!el.btProjectRow) return;
    const ws = state.runTarget === 'workspace';
    const origin = shownAutoSync();
    if (el.branchesModeWrap) el.branchesModeWrap.hidden = !syncApplies();
    el.branchesMode?.querySelectorAll('button[data-mode]').forEach((b) => {
      const on = (b.dataset.mode === 'origin') === origin;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
    let blocked = '';
    if (ws) {
      const w = state.workspaces.find((x) => x && x.id === state.selectedWorkspaceId);
      const n = w && Array.isArray(w.projectPaths) ? w.projectPaths.length : 0;
      if (el.branchesCtx) el.branchesCtx.textContent = w ? `${w.name || w.id} · ${n} project${n === 1 ? '' : 's'}` : '';
      if (el.btProjectName) el.btProjectName.textContent = 'Every project';
      if (el.btProjectOutcome) paintOutcomeCell(el.btProjectOutcome, { icon: 'none', tone: 'muted', text: 'Each project starts from its current branch', note: '' });
      el.wsSourceBranches?.querySelectorAll('.ws-src-row[data-project-key]').forEach((row) => {
        const key = row.dataset.projectKey;
        if (form.paintMemberRow(key)?.blocked && !blocked) blocked = form.wsMemberName(key);
      });
    } else {
      const name = form.selectedProjectName();
      if (el.branchesCtx) el.branchesCtx.textContent = name || '';
      if (el.btProjectName) el.btProjectName.textContent = name || '—';
      const m = form.selectedProjectPath() ? projectOutcome() : { icon: 'none', tone: 'muted', text: 'Pick a project first', note: '' };
      paintOutcomeCell(el.btProjectOutcome, m, { onRetry: () => { void syncNow(); }, busy: state.sync.busy });
      if (m.blocked) blocked = name || 'This project';
    }
    if (el.branchesBlocked) {
      el.branchesBlocked.hidden = !blocked;
      el.branchesBlocked.textContent = blocked ? `${blocked} can’t start from origin yet.` : '';
    }
    state.sync.blocked = blocked;
    paintFeatureHint();
  }
  const paintSyncRowNow = paintBranches;

  /** GET /api/sync for the current base (no network: the list fetch already fetched). */
  async function refreshSyncStatusQuiet() {
    if (!gitOn()) return;
    const base = effectiveBase();
    const projectDir = form.selectedProjectPath();
    if (!base || !projectDir || state.runTarget === 'workspace' || syncHasRemote === false) return;
    const gen = ++state.sync.gen;
    // Never keep ANOTHER branch's state: a base the server will not sync (e.g. "plus+branch"), a 400,
    // a 500 or a lost connection paints Unknown. The same base keeps its last answer on a failed read.
    const unknown = () => {
      const prev = state.sync.block;
      if (prev && prev.base === base && prev.state !== 'unknown') return;
      state.sync.block = { base, remote: (prev && prev.remote) || 'origin', state: 'unknown', settings: prev && prev.settings };
      paintSyncRowNow();
    };
    if (!isSyncableBranchName(base)) { unknown(); return; }   // no request: it would only log a 400
    try {
      const res = await fetch(`/api/sync?projectDir=${encodeURIComponent(projectDir)}&base=${encodeURIComponent(base)}&details=1`);
      const data = await safeJson(res);
      if (gen !== state.sync.gen) return;
      if (!res.ok || !(data && data.sync)) { unknown(); return; }
      // A status read reports the server's standing fetch failure itself (stale), so Offline survives it.
      state.sync.block = data.sync;
      paintSyncRowNow();
    } catch { if (gen === state.sync.gen) unknown(); }
  }

  /** Sync button and the dialog's Sync (project mode). Returns the block the dialog repaints with. */
  async function syncNow() {
    const base = effectiveBase();
    const projectDir = form.selectedProjectPath();
    if (!base || !projectDir || state.sync.busy) return state.sync.block;
    state.sync.busy = true;
    paintSyncRowNow();
    const same = () => effectiveBase() === base && form.selectedProjectPath() === projectDir;
    const offline = () => {
      if (same() && state.sync.block) state.sync.block = { ...state.sync.block, stale: true, fetchError: { kind: 'failed' } };
    };
    let out = state.sync.block;
    try {
      const res = await fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectDir, base, mode: 'ff' }) });
      const data = await safeJson(res);
      // A 4xx is a refusal (e.g. a base the server will not sync), not a failed fetch.
      if (!res.ok || !data || !data.sync) { if (!(res.status >= 400 && res.status < 500)) offline(); out = state.sync.block; }
      else {
        out = data.sync;
        // Whatever gen is: the server's own project-sync-changed frame usually lands first, and this
        // answer is the only record of why nothing moved (sync.ff).
        if (same()) {
          ++state.sync.gen;
          state.sync.block = data.sync;
          const copy = ffRefusalCopy(data.sync.ff, base, data.sync.remote || 'origin');
          if (copy) form.setFormMsg(copy, 'warn');
        }
      }
    } catch { offline(); out = state.sync.block; }
    finally {
      state.sync.busy = false;
      paintSyncRowNow();
    }
    // No refreshBranches: it re-selects HEAD's branch, and a fast-forward renames nothing.
    return out;
  }

  /** After an accepted start: "Use branches from" was a choice for that run only. */
  function resetSyncChoice() {
    state.sync.autoSync = null;
    paintBranches();
  }

  return {
    effectiveBase, get syncHasRemote() { return syncHasRemote; }, set syncHasRemote(v) { syncHasRemote = v; }, shownAutoSync, syncApplies,
    OUTCOME_ICONS, paintOutcomeCell, paintFeatureHint, paintBranches, paintSyncRowNow, refreshSyncStatusQuiet, resetSyncChoice,
  };
}
