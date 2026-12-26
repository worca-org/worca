import { gitOn } from '../git-gate.mjs';
import { option } from '../page-util.mjs';
import { remoteOnlyNames } from '../source-branch-picker.mjs';

export function seedBranchPlaceholder(select, text) {
  if (!select) return null;
  select.innerHTML = '';
  delete select.dataset.branchSig;
  const opt = document.createElement('option');
  opt.value = '';
  opt.textContent = text;
  select.appendChild(opt);
  return opt;
}

export const PREVIOUS_BRANCH = '__previous__';

export const branchNotFound = (select) => select?.selectedOptions[0]?.dataset.notFound === '1';

const branchListSig = (data) => JSON.stringify([data.branches || [], data.runs || [], remoteOnlyNames(data)]);

export function createBranches({ host: el, deps, form }) {
  const { state } = deps;

  const RUN_BRANCH_WORD = { done: 'finished', error: 'ended with an error', stopped: 'stopped', interrupted: 'interrupted', paused: 'paused', running: 'running', starting: 'starting', created: 'starting', pausing: 'pausing' };

  const NOTHING_WANTED = { fill: null, target: '', branch: '', byKey: {} };
  let wanted = NOTHING_WANTED;

  function keepWantedFor(target) {
    if (wanted.target !== target) wanted = NOTHING_WANTED;
  }

  function wantedFor(select, projectDir) {
    const key = select.dataset.projectKey;
    const target = key ? state.selectedWorkspaceId : projectDir;
    if (!target || target !== wanted.target) return '';
    return (key ? wanted.byKey[key] : undefined) ?? wanted.branch;
  }

  function keepChosen(select, projectDir) {
    syncPreviousBranchOption(select);
    const name = wantedFor(select, projectDir);
    if (name) showBranch(select, name);
    if (select === el.sourceBranch && el.sameAsSource?.checked) paintSameAsSource();
  }

  function showBranch(select, branch) {
    if (![...select.options].some((o) => o.value === branch)) {
      const listed = 'branchSig' in select.dataset;
      const opt = option(branch, listed ? `${branch} (not found)` : branch);
      if (listed) opt.dataset.notFound = '1';
      select.appendChild(opt);
    }
    select.value = branch;
    form.paintHiddenSettings();
  }

  function wantBranches({ branch, byKey } = {}) {
    const inWorkspace = state.runTarget === 'workspace';
    const target = inWorkspace ? (el.workspaceSelect && el.workspaceSelect.value) || '' : form.selectedProjectPath();
    wanted = { fill: {}, target, branch: branch || '', byKey: byKey || {} };
    const members = state.selectedWorkspaceId === target ? el.wsSourceBranches?.querySelectorAll('select.ws-src-select:not([data-missing])') : null;
    for (const select of inWorkspace ? members ?? [] : [el.sourceBranch]) {
      const name = select && wantedFor(select, target);
      if (name) showBranch(select, name);
    }
    paintAndReread();
  }

  function paintAndReread() {
    form.paintBranches();
    if (state.runTarget === 'workspace') {
      for (const select of el.wsSourceBranches?.querySelectorAll('select.ws-src-select:not([data-missing])') ?? []) if (state.sync.members[select.dataset.projectKey]?.base !== select.value) void form.rereadMemberSync(select);
    } else if (state.sync.block && state.sync.block.base !== form.effectiveBase()) void form.refreshSyncStatusQuiet();
  }

  function spendWanted(asked) {
    // Why: Filled in again since Start, the branches are for the next run: spent here, it starts from HEAD.
    if (wanted.fill !== asked.fill) return;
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

  function wantSpent() {
    const { spent } = wanted;
    if (spent && (spent.branch || Object.values(spent.byKey).some(Boolean))) wantBranches(spent);
  }

  function forgetWanted(select) {
    const key = select.dataset.projectKey;
    const without = (w) => (key ? { ...w, byKey: { ...w.byKey, [key]: '' } } : { ...w, branch: '' });
    wanted = { ...without(wanted), spent: wanted.spent && without(wanted.spent) };
  }

  async function populateBranchSelect(select, projectDir) {
    if (!select) return;
    const gen = (select._branchGen = (select._branchGen || 0) + 1);
    const stale = () => select._branchGen !== gen;
    if (!projectDir || !gitOn()) { seedBranchPlaceholder(select, 'current branch (auto)'); keepChosen(select, projectDir); return; }
    const placeholder = seedBranchPlaceholder(select, 'Loading branches…');
    keepChosen(select, projectDir);
    try {
      const r = await fetch(`/api/branches?projectDir=${encodeURIComponent(projectDir)}`);
      if (stale()) return;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      if (stale()) return;
      select.dataset.current = data.current || '';
      const branches = Array.isArray(data.branches) ? data.branches : [];
      if (!branches.length) { placeholder.textContent = 'current branch (auto)'; keepChosen(select, projectDir); return; }
      paintBranchOptions(select, data);
      keepChosen(select, projectDir);
      void freshBranchPhase(select, projectDir, gen, stale);
    } catch {
      if (stale()) return;
      placeholder.textContent = 'current branch (auto, branch list unavailable)';
      keepChosen(select, projectDir);
    }
  }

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
    if (select.dataset.branchSig !== branchListSig(fresh)) {
      const keep = select.value;
      paintBranchOptions(select, fresh);
      // Why: The new list lacks the run before's branch: not put back, the run starts from the current branch.
      syncPreviousBranchOption(select);
      if (keep && keep !== PREVIOUS_BRANCH) showBranch(select, keep);
      else if ([...select.options].some((o) => o.value === keep)) select.value = keep;
    }
    select.dispatchEvent(new window.CustomEvent('branches-fresh', { detail: fresh }));
  }

  function refreshBranches(projectDir) {
    if (state.runTarget === 'workspace') return el.wsSourceBranches?.childElementCount ? undefined : form.showWorkspaceBranchPlaceholder();
    return populateBranchSelect(el.sourceBranch, form.formWorkMode() ? '' : projectDir);
  }

  function sameSourceLabel() {
    if (state.runTarget === 'workspace') return 'each project’s source branch';
    if (el.sourceBranch && el.sourceBranch.value === PREVIOUS_BRANCH) return 'the branch of the run before it';
    return form.effectiveBase() || 'the source branch';
  }
  function paintSameAsSource() {
    if (!el.sameAsSource || !el.featureBranch) return;
    const on = el.sameAsSource.checked;
    if (on && !el.featureBranch.disabled) {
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
    form.paintFeatureHint();
  }
  function autoSameAsSource() {
    if (!el.sameAsSource || !el.featureBranch || el.sameAsSource.checked || el.featureBranch.disabled) return;
    if (state.runTarget === 'workspace') return;
    // Why: effectiveBase() is HEAD's branch here, not that run's: a match would commit onto the wrong branch.
    if (el.sourceBranch && el.sourceBranch.value === PREVIOUS_BRANCH) return;
    const typed = el.featureBranch.value.trim();
    if (typed && typed === form.effectiveBase()) { el.sameAsSource.checked = true; paintSameAsSource(); }
  }

  function standOnCurrent(select) {
    const cur = ('branchSig' in select.dataset && [...select.options].find((o) => o.value === select.dataset.current)) || select.options[0];
    if (cur) select.value = cur.value;
  }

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
    if (el.sourceBranch && el.sourceBranch.value === PREVIOUS_BRANCH) forgetWanted(el.sourceBranch);
    if (el.sourceBranch && el.sourceBranch.value !== before && state.runTarget !== 'workspace') {
      if (el.sourceBranch.value === PREVIOUS_BRANCH || (state.sync.block && state.sync.block.base === form.effectiveBase())) form.paintSyncRowNow();
      else void form.refreshSyncStatusQuiet();
    }
    const wsPick = !!(form.pendingSchedule && form.pendingSchedule.after && !form.pendingSchedule.after.branchGone) && state.runTarget === 'workspace' && gitOn() && form.formWorkMode() !== 'folder';
    if (el.wsSourcePreviousRow) el.wsSourcePreviousRow.classList.toggle('hidden', !wsPick);
    if (el.wsSourcePrevious) form.setWsSourcePrevious(wsPick && el.wsSourcePrevious.dataset.off !== '1');
    paintSameAsSource();
  }

  function wireBranches() {
    el.branchesMode?.querySelectorAll('button[data-mode]').forEach((b) => {
      b.addEventListener('click', () => {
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
    el.sourceBranch?.addEventListener('branches-fresh', paintSameAsSource);
  }

  return { populateBranchSelect, refreshBranches, wantBranches, get wantedBranches() { return wanted; }, spendWanted, wantSpent, keepWantedFor, forgetWanted, paintSameAsSource, autoSameAsSource, syncPreviousBranchEverywhere, wireBranches };
}
