// ui/public/new-run/branches.mjs — the New run form's branches: the list of a repository (as it is, then as its remote has it), Run on
// the source branch, and the branch of the run before this one. branch-outcomes.mjs says what the run starts from.
import { gitOn } from '../git-gate.mjs';
import { option } from '../page-util.mjs';
import { remoteOnlyNames } from '../source-branch-picker.mjs';

// Seed any branch <select> with a single placeholder option. Empty value === "let
// the server default to current HEAD". Returns the option for in-place updates.
// We always seed one so the select is never blank (m3) and always communicates
// state — loading, the auto default, or an error (m2).
export function seedBranchPlaceholder(select, text) {
  if (!select) return null;
  select.innerHTML = '';
  delete select.dataset.branchSig;   // no list stands behind it now
  const opt = document.createElement('option');
  opt.value = '';
  opt.textContent = text;
  select.appendChild(opt);
  return opt;
}

export const PREVIOUS_BRANCH = '__previous__';

/** Does a branch <select> stand on a branch that its list does not hold? */
export const branchNotFound = (select) => select?.selectedOptions[0]?.dataset.notFound === '1';

const branchListSig = (data) => JSON.stringify([data.branches || [], data.runs || [], remoteOnlyNames(data)]);

export function createBranches({ host: el, deps, form }) {
  const { state } = deps;

  const RUN_BRANCH_WORD = { done: 'finished', error: 'ended with an error', stopped: 'stopped', interrupted: 'interrupted', paused: 'paused', running: 'running', starting: 'starting', created: 'starting', pausing: 'pausing' };

  // The branches the form was filled in with (a chat card, a preset, a finished run): the project's own, or each workspace
  // member's by project key. A branch list can come long after the form is filled, and it is read again when its <select> is
  // made anew, so the wanted name is kept here and put back on every list. Another target, or a person's pick, ends it.
  const NOTHING_WANTED = { fill: null, target: '', branch: '', byKey: {} };   // `fill`: one object per time the form is filled in
  let wanted = NOTHING_WANTED;

  /** The form's target is `target` now (a project's folder, a workspace's id, '' for none): what another one was filled in with ends. */
  function keepWantedFor(target) {
    if (wanted.target !== target) wanted = NOTHING_WANTED;
  }

  /** The branch `select` was filled in with, or ''. `projectDir`: the project whose list it shows. A list can come for a
   *  <select> that has left the form, so asking changes nothing. */
  function wantedFor(select, projectDir) {
    const key = select.dataset.projectKey;
    const target = key ? state.selectedWorkspaceId : projectDir;
    if (!target || target !== wanted.target) return '';
    return (key ? wanted.byKey[key] : undefined) ?? wanted.branch;
  }

  /** Put back what a freshly made list leaves out: the branch of the run before, and the branch the form was filled in with. */
  function keepChosen(select, projectDir) {
    syncPreviousBranchOption(select);
    const name = wantedFor(select, projectDir);
    if (name) showBranch(select, name);
    if (select === el.sourceBranch && el.sameAsSource?.checked) paintSameAsSource();   // it names the source branch
  }

  /** Select `branch`. One the list does not hold is added; once there is a list to go by, it says that it was not found. */
  function showBranch(select, branch) {
    if (![...select.options].some((o) => o.value === branch)) {
      const listed = 'branchSig' in select.dataset;
      const opt = option(branch, listed ? `${branch} (not found)` : branch);
      if (listed) opt.dataset.notFound = '1';
      select.appendChild(opt);
    }
    select.value = branch;
    form.paintHiddenSettings();   // a branch that was not found stays on screen where the mode hides the branches
  }

  /**
   * Fill in the source branch of the target the form shows now: `branch` for a project, or for every member of a workspace that
   * `byKey` (project key -> branch) does not name. It replaces what an earlier fill asked for, holds however long a branch list
   * takes, and is what Start sends meanwhile. Call it after the target is set.
   */
  function wantBranches({ branch, byKey } = {}) {
    const inWorkspace = state.runTarget === 'workspace';
    const target = inWorkspace ? (el.workspaceSelect && el.workspaceSelect.value) || '' : form.selectedProjectPath();
    wanted = { fill: {}, target, branch: branch || '', byKey: byKey || {} };
    // The members on screen can still be another workspace's: a change of target may wait for a person's answer.
    const members = state.selectedWorkspaceId === target ? el.wsSourceBranches?.querySelectorAll('select.ws-src-select:not([data-missing])') : null;
    for (const select of inWorkspace ? members ?? [] : [el.sourceBranch]) {
      const name = select && wantedFor(select, target);
      if (name) showBranch(select, name);
    }
    paintAndReread();
  }

  /** Paint the rows after the form moved a <select> itself: the remote may have answered for the branch that stood there before. */
  function paintAndReread() {
    form.paintBranches();
    if (state.runTarget === 'workspace') {
      for (const select of el.wsSourceBranches?.querySelectorAll('select.ws-src-select:not([data-missing])') ?? []) if (state.sync.members[select.dataset.projectKey]?.base !== select.value) void form.rereadMemberSync(select);
    } else if (state.sync.block && state.sync.block.base !== form.effectiveBase()) void form.refreshSyncStatusQuiet();
  }

  /**
   * The run that was filled in as `asked` (wantedBranches when Start was pressed) is accepted: a <select> that still stands on what
   * was asked for goes back to the current branch, or to the one of a preset that stays on, and Run on the source branch goes off
   * with it: the next run must not commit onto the current branch. A person's pick stays.
   */
  function spendWanted(asked) {
    // Why: Filled in again since Start, the branches are for the next run: spent here, it starts from HEAD.
    if (wanted.fill !== asked.fill) return;   // filled in again since, or another target: that is for the next run
    const inWorkspace = state.runTarget === 'workspace';
    const spent = [...(inWorkspace ? el.wsSourceBranches?.querySelectorAll('select.ws-src-select') ?? [] : [el.sourceBranch])]
      .map((select) => ({ select, name: wantedFor(select, asked.target) })).filter((s) => s.name);
    const at = form.presetTargetNow();
    const kept = state.preset && at && state.preset.scope.kind === at.kind && state.preset.scope.ref === at.ref ? state.preset.setup : {};
    wanted = { ...wanted, spent: { branch: wanted.branch, byKey: wanted.byKey }, branch: (!inWorkspace && spent.length && kept.sourceBranch) || '',
      byKey: inWorkspace ? Object.fromEntries(spent.map(({ select: { dataset: { projectKey } } }) => [projectKey, kept.sourceBranchByKey?.[projectKey] || ''])) : {} };
    let moved = false;
    for (const { select, name } of spent) {
      if (select.value !== name) continue;
      if (branchNotFound(select)) select.selectedOptions[0].remove();
      standOnCurrent(select);
      const next = wantedFor(select, asked.target);
      if (next) showBranch(select, next);
      moved ||= select.value !== name;
    }
    if (moved && el.sameAsSource?.checked) { el.sameAsSource.checked = false; paintSameAsSource(); }
    form.paintHiddenSettings();
    paintAndReread();
  }

  /** The last task is put back on the form: so are the branches it was filled in with, but for those a person has picked since. */
  function wantSpent() {
    const { spent } = wanted;
    if (spent && (spent.branch || Object.values(spent.byKey).some(Boolean))) wantBranches(spent);
  }

  /** A person picked a branch in `select`: what the form was filled in with no longer counts there. */
  function forgetWanted(select) {
    const key = select.dataset.projectKey;
    const without = (w) => (key ? { ...w, byKey: { ...w.byKey, [key]: '' } } : { ...w, branch: '' });
    wanted = { ...without(wanted), spent: wanted.spent && without(wanted.spent) };
  }

  // Populate any branch <select> from /api/branches for `projectDir`, pre-selecting
  // the repo's current branch (HEAD). Empty value still falls back to HEAD on submit.
  async function populateBranchSelect(select, projectDir) {
    if (!select) return;
    // Per-select request generation (review of PR #376): three un-guarded callers
    // (project change, target change, prefill) raced, and whichever fetch resolved
    // LAST rebuilt the options — wiping a source branch the prefill had just set.
    // A response for a superseded request is dropped.
    const gen = (select._branchGen = (select._branchGen || 0) + 1);
    const stale = () => select._branchGen !== gen;
    if (!projectDir || !gitOn()) { seedBranchPlaceholder(select, 'current branch (auto)'); keepChosen(select, projectDir); return; }
    const placeholder = seedBranchPlaceholder(select, 'Loading branches…');
    keepChosen(select, projectDir);   // Start can be pressed before the list is here
    try {
      const r = await fetch(`/api/branches?projectDir=${encodeURIComponent(projectDir)}`);
      if (stale()) return;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      if (stale()) return;
      // `opt.selected = true` is selectedNESS, not the `selected` ATTRIBUTE, so nothing below is
      // `defaultSelected`; remember HEAD on the select so removing a temporary leading option
      // (PREVIOUS_BRANCH) can put the selection back on it.
      select.dataset.current = data.current || '';
      const branches = Array.isArray(data.branches) ? data.branches : [];
      if (!branches.length) { placeholder.textContent = 'current branch (auto)'; keepChosen(select, projectDir); return; }
      paintBranchOptions(select, data);
      keepChosen(select, projectDir);
      // Phase 2 (#527): fire-and-forget; the cached list above is already usable.
      void freshBranchPhase(select, projectDir, gen, stale);
    } catch {
      if (stale()) return;
      // m2: surface the failure instead of leaving a silently-empty select. The
      // empty value still makes the server fall back to HEAD on submit.
      placeholder.textContent = 'current branch (auto, branch list unavailable)';
      keepChosen(select, projectDir);
    }
  }

  /** The option body of a branch <select>: clears it (auto placeholder first), then the
   *  "Branches", "Run branches" and (#527) "Remote only" groups. Stamps the list signature so a
   *  fresh answer that adds nothing leaves an open <select> alone. */
  function paintBranchOptions(select, data) {
    const branches = Array.isArray(data.branches) ? data.branches : [];
    seedBranchPlaceholder(select, 'current branch (auto)');
    const runBranches = Array.isArray(data.runs) ? data.runs : [];
    const isRun = new Set(runBranches.map((r) => r.branch));
    const plain = document.createElement('optgroup'); plain.label = 'Branches';
    for (const b of branches) {
      if (isRun.has(b)) continue;
      const opt = document.createElement('option');
      opt.value = b; opt.textContent = b;
      if (b === data.current) opt.selected = true;
      plain.appendChild(opt);
    }
    if (plain.children.length) select.appendChild(plain);
    if (runBranches.length) {
      const grp = document.createElement('optgroup'); grp.label = 'Run branches';
      for (const r of runBranches) {
        const opt = document.createElement('option');
        opt.value = r.branch; opt.textContent = `${r.branch}: ${r.title || r.pipelineId} · ${RUN_BRANCH_WORD[r.status] || r.status}`;
        if (r.branch === data.current) opt.selected = true;
        grp.appendChild(opt);
      }
      select.appendChild(grp);
    }
    const only = remoteOnlyNames(data);
    if (only.length) {
      const grp = document.createElement('optgroup'); grp.label = 'Remote only';
      for (const b of only) {
        const opt = document.createElement('option');
        opt.value = b; opt.textContent = `${b} (on ${data.remote.name})`; opt.dataset.remoteOnly = '1';
        grp.appendChild(opt);
      }
      select.appendChild(grp);
    }
    select.dataset.branchSig = branchListSig(data);
  }

  /** Phase 2 of populateBranchSelect (#527): fetch the remote (45 s shared TTL, negative-cached
   *  offline) and swap in the fresh list. Never awaited by callers; the gen guard drops it when a
   *  newer populate (project change) has started. */
  async function freshBranchPhase(select, projectDir, gen, stale) {
    const v = select.value;
    const base = v && v !== PREVIOUS_BRANCH ? v : (select.dataset.current || '');
    let fresh = null;
    try {
      const fr = await fetch(`/api/branches?projectDir=${encodeURIComponent(projectDir)}&fresh=1${base ? `&base=${encodeURIComponent(base)}` : ''}`);
      if (stale() || !fr.ok) return;
      fresh = await fr.json();
    } catch { return; }
    if (stale() || !fresh || !Array.isArray(fresh.branches)) return;
    // Rebuilding the options of an OPEN native <select> closes it under the person's cursor, and
    // this answer can land up to 8 s after load. Repaint only when the list really changed.
    if (select.dataset.branchSig !== branchListSig(fresh)) {
      const keep = select.value;                     // may be a prefilled value that is not in the list
      paintBranchOptions(select, fresh);
      // Why: The new list lacks the run before's branch: not put back, the run starts from the current branch.
      syncPreviousBranchOption(select);              // re-adds __previous__ when it applies
      // Restore ANY previous choice, '' ("current branch (auto)") included: paintBranchOptions
      // re-selects data.current, which would turn an explicit "auto" into a named branch.
      if (keep && keep !== PREVIOUS_BRANCH) showBranch(select, keep);
      else if ([...select.options].some((o) => o.value === keep)) select.value = keep;
    }
    // jsdom rejects Node's CustomEvent; the house idiom is window.CustomEvent.
    select.dispatchEvent(new window.CustomEvent('branches-fresh', { detail: fresh }));
  }

  // Back-compat shim for the single #sourceBranch (existing call sites in
  // onProjectChanged are unchanged). setBranchPlaceholder is no longer needed
  // (its callers move to seedBranchPlaceholder / are removed in setRunTarget).
  function refreshBranches(projectDir) {
    // In workspace mode the single select is the disabled "current branch (auto)"
    // stand-in; filling it with ONE project's branches would claim a source the
    // run will not use (each member branches off its own HEAD). Once the members have
    // their own rows there is nothing to stand in for.
    if (state.runTarget === 'workspace') return el.wsSourceBranches?.childElementCount ? undefined : form.showWorkspaceBranchPlaceholder();
    return populateBranchSelect(el.sourceBranch, form.formWorkMode() ? '' : projectDir);
  }

  // "Run on the source branch" (branch.sameAsSource): the feature input is disabled and names what the run
  // commits onto; a committed feature name equal to the source switches the toggle on (the ONLY place the
  // mode is inferred — the server never does).
  function sameSourceLabel() {
    if (state.runTarget === 'workspace') return 'each project’s source branch';
    if (el.sourceBranch && el.sourceBranch.value === PREVIOUS_BRANCH) return 'the branch of the run before it';
    return form.effectiveBase() || 'the source branch';   // HEAD's name is unknown until /api/branches answers
  }
  function paintSameAsSource() {
    if (!el.sameAsSource || !el.featureBranch) return;
    const on = el.sameAsSource.checked;
    if (on && !el.featureBranch.disabled) {
      // Kept for switching off again — but never the name that collides with the source.
      const v = el.featureBranch.value;
      el.featureBranch.dataset.typed = v.trim() === form.effectiveBase() ? '' : v;
    }
    if (!on && el.featureBranch.disabled) {
      el.featureBranch.value = el.featureBranch.dataset.typed || '';
      delete el.featureBranch.dataset.typed;
    }
    el.featureBranch.disabled = on;
    if (on) el.featureBranch.value = sameSourceLabel();
    if (el.sameAsSourceHint) el.sameAsSourceHint.hidden = !on;
    // Why: Without this a card's Run on the source branch stays on but out of sight at the Simple level.
    form.paintHiddenSettings();
    form.paintFeatureHint();   // the "Creates <name>." hint must never name the source
  }
  // On a COMMITTED name (change / a source change / submit), never per keystroke: `input` would switch on at
  // the prefix of any name that starts with the source (dev → develop), and that name could never be typed.
  function autoSameAsSource() {
    if (!el.sameAsSource || !el.featureBranch || el.sameAsSource.checked || el.featureBranch.disabled) return;
    if (state.runTarget === 'workspace') return;
    // Why: effectiveBase() is HEAD's branch here, not that run's: a match would commit onto the wrong branch.
    if (el.sourceBranch && el.sourceBranch.value === PREVIOUS_BRANCH) return;
    const typed = el.featureBranch.value.trim();
    if (typed && typed === form.effectiveBase()) { el.sameAsSource.checked = true; paintSameAsSource(); }
  }

  /** Select the repository's current branch, or what stands for it while there is no list. */
  function standOnCurrent(select) {
    const cur = ('branchSig' in select.dataset && [...select.options].find((o) => o.value === select.dataset.current)) || select.options[0];
    if (cur) select.value = cur.value;
  }

  // Run chains: with a predecessor picked, the project-mode Source branch select leads with
  // "Branch of the run before it" (PREVIOUS_BRANCH), selected by default; dropping the pick removes
  // it again. A workspace member select never gets it, and neither does the disabled stand-in the
  // single select becomes in workspace mode — the switch below carries the flag there.
  function syncPreviousBranchOption(select) {
    if (!select || select.classList.contains('ws-src-select')) return;
    const want = !!(form.pendingSchedule && form.pendingSchedule.after && !form.pendingSchedule.after.branchGone) && state.runTarget !== 'workspace';
    const has = [...select.options].find((o) => o.value === PREVIOUS_BRANCH);
    if (want && !has) {
      const opt = document.createElement('option');
      opt.value = PREVIOUS_BRANCH; opt.textContent = 'Branch of the run before it';
      select.insertBefore(opt, select.firstChild);
      select.value = PREVIOUS_BRANCH;
    } else if (!want && has) {
      const wasPrev = select.value === PREVIOUS_BRANCH;
      has.remove();
      if (wasPrev) standOnCurrent(select);
    }
  }
  function syncPreviousBranchEverywhere() {
    const before = el.sourceBranch ? el.sourceBranch.value : '';
    syncPreviousBranchOption(el.sourceBranch);
    // Why: The branch a card asked for would come back with the next list and replace the run before's.
    if (el.sourceBranch && el.sourceBranch.value === PREVIOUS_BRANCH) forgetWanted(el.sourceBranch);   // a new pick starts from that run
    // The value moved without a change event: repaint the Branches rows (hidden for "the run before it",
    // which also keeps a touched Auto-sync switch out of the POST), or re-read HEAD's branch.
    if (el.sourceBranch && el.sourceBranch.value !== before && state.runTarget !== 'workspace') {
      if (el.sourceBranch.value === PREVIOUS_BRANCH || (state.sync.block && state.sync.block.base === form.effectiveBase())) form.paintSyncRowNow();
      else void form.refreshSyncStatusQuiet();
    }
    // P5: only with git on and a Git member to branch off (an all-Folder workspace is formWorkMode 'folder').
    const wsPick = !!(form.pendingSchedule && form.pendingSchedule.after && !form.pendingSchedule.after.branchGone) && state.runTarget === 'workspace' && gitOn() && form.formWorkMode() !== 'folder';
    if (el.wsSourcePreviousRow) el.wsSourcePreviousRow.classList.toggle('hidden', !wsPick);
    // ON by default with a pick in workspace mode; a deliberate OFF (the click handler marks it) survives
    // member re-renders and target switches, and the FRESH member selects follow whichever it is — every
    // renderWorkspaceSourceBranches() rebuilds them enabled, so this is the one place that re-applies it.
    if (el.wsSourcePrevious) form.setWsSourcePrevious(wsPick && el.wsSourcePrevious.dataset.off !== '1');
    paintSameAsSource();
  }

  function wireBranches() {
    // "Use branches from Origin · latest | Local copy": this run's choice, for every row at once.
    el.branchesMode?.querySelectorAll('button[data-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        // autoSync !== null means "the person made the choice for this run".
        state.sync.autoSync = b.dataset.mode === 'origin';
        form.paintBranches();
      });
    });
    el.featureBranch?.addEventListener('input', form.paintFeatureHint);
    if (el.sourceBranch) {
      el.sourceBranch.addEventListener('branches-fresh', (e) => {
        if (state.runTarget === 'workspace') return;
        const detail = e.detail || {};
        if (!detail.remote) {
          form.syncHasRemote = false;
          ++state.sync.gen;
          state.sync.block = null;
          form.paintSyncRowNow();
          return;
        }
        form.syncHasRemote = true;
        // The fresh request named the base when it STARTED; a prefill or a pick may have changed it.
        if (detail.sync && detail.sync.base === form.effectiveBase()) {
          ++state.sync.gen;
          state.sync.block = detail.sync;
          form.paintSyncRowNow();
        } else void form.refreshSyncStatusQuiet();
      });
      el.sourceBranch.addEventListener('change', () => {
        if (state.runTarget === 'workspace') return;
        forgetWanted(el.sourceBranch);
        if (el.sourceBranch.value === PREVIOUS_BRANCH) { form.paintBranches(); return; }
        form.paintBranches();
        void form.refreshSyncStatusQuiet();
      });
    }
    el.sameAsSource?.addEventListener('change', paintSameAsSource);
    el.featureBranch?.addEventListener('change', autoSameAsSource);
    el.sourceBranch?.addEventListener('change', () => { autoSameAsSource(); paintSameAsSource(); });
    // The auto source's label is HEAD's name: the first branch fetch sets it with no event; this event
    // follows the second, fresh fetch, so the label catches up then.
    el.sourceBranch?.addEventListener('branches-fresh', paintSameAsSource);
  }

  return { populateBranchSelect, refreshBranches, wantBranches, get wantedBranches() { return wanted; }, spendWanted, wantSpent, keepWantedFor, forgetWanted, paintSameAsSource, autoSameAsSource, syncPreviousBranchEverywhere, wireBranches };
}
