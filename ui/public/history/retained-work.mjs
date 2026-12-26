import { failedTitle } from '../action-errors.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { folderMembersOf } from '../run-kind.mjs';
import { applyBarModel, changesCounts, discardChanges, filesWord, openApplyDialog, paintApplyBar } from '../folder-changes.mjs';
import { applyConfirmMessage, applyOutcome, recoveryPatchKind, retainedCommands, worktreeNoticeModel } from '../worktree-notice.mjs';
import { releaseCheckout } from '../actions-view.mjs';
import { notify } from '../feedback.mjs';
import { runScopeQuery, viewApi } from '../page-util.mjs';
import { gitReasonLine } from '../../../src/shared/error-text.mjs';

function shellSingleQuote(value) {
  return `'${String(value == null ? '' : value).replaceAll("'", "'\"'\"'")}'`;
}

export function memberNamesOf(rec) {
  const members = rec && Array.isArray(rec.members) ? rec.members : [];
  return Object.fromEntries(members.filter((m) => m && m.memberKey && m.name).map((m) => [m.memberKey, m.name]));
}

export function hdCheckoutFor(record) {
  const c = record && record.checkout;
  return c && Array.isArray(c.members) && c.members.length ? c : null;
}

export function recoveryLinkOf(p, model) {
  if (!model || model.kind !== 'retained' || !model.recoveryPatch || !p || !p.id) return null;
  const retained = model.recoveryPatch === 'retained';
  return { kind: model.recoveryPatch,
    href: `/api/runs/${encodeURIComponent(p.id)}/recovery-patch?${runScopeQuery(p)}`,
    download: retained ? `retained-work-${p.id}.patch` : `diff-patch-${p.id}.patch` };
}

function dropCheckoutMembers(p, keys) {
  const left = (p.checkout && Array.isArray(p.checkout.members) ? p.checkout.members : []).filter((x) => !keys.includes(x.projectKey));
  p.checkout = left.length ? { members: left } : null;
}

export function hdRetainedFor(record, st) {
  if (record && Object.prototype.hasOwnProperty.call(record, 'retainedWork')) {
    return { retained: record.retainedWork || null, provisional: false };
  }
  if (record && record.target === 'workspace') return { retained: null, provisional: true };
  const br = st && st.branch && typeof st.branch === 'object' ? st.branch : {};
  const derived = (!br.commitFailed || !br.worktreeDir || br.worktreeRemoved === true) ? null : {
    reason: br.commitFailed.code || 'unknown',
    members: [{
      projectKey: record.projectKey || null, worktreeDir: br.worktreeDir,
      branch: br.feature || null, code: br.commitFailed.code || null,
      step: br.commitFailed.step || null, message: br.commitFailed.message || '',
      at: br.commitFailed.at || null,
    }],
  };
  return { retained: derived, provisional: true };
}

export function createRetainedWork({ deps }) {
  const {
    state, historyRowsEdited, writeHistoryCache, confirmModal, refreshActionsModel, paintHistory, showViewer, rdRepaintOpenGlance,
    paintHdGlance, pokeAskRuns, actionsRunUrl, hdCurrentRecord, hdCanTry, paintActionsRowValue,
    paintHdHead,
  } = deps;

  function keepEditedRows() {
    historyRowsEdited();
    writeHistoryCache(deps.historyCache.historyAll, state.ghAvailable, state.adoAvailable);
  }

  function mergeBackHolderName(m) {
    const at = Array.isArray(m && m.paths) ? m.paths[0] : '';
    const holds = (p) => !!(p && p.checkout && (p.checkout.members || []).some((x) => x && !x.external && (!at || x.worktreeDir === at)));
    const runs = deps.historyCache.historyAll || [];
    const h = (m && m.holder ? runs.find((p) => p && p.id === m.holder) : null) || (at ? runs.find((p) => p && p.id !== m.holder && holds(p)) : null);
    return h && holds(h) ? String(h.title || h.id) : '';
  }

  function mergeBackText(p) {
    const failed = (Array.isArray(p?.mergeBack?.members) ? p.mergeBack.members : []).filter((m) => m && m.merged === false);
    const out = ['Not merged back into the source branch', 'The run’s work stayed on its own branch. To land it, create a PR or merge it by hand:'];
    for (const m of failed) {
      const name = m.name || (p.target !== 'workspace' && p.projectName)
        || String(m.projectKey || '').replace(/-[0-9a-f]{8}$/, '') || m.source || 'Project';
      const { lead, cmd } = mergeBackRecipe(m, p);
      out.push('', `${name}: ${m.reason || 'the fast-forward was not possible'}. The work is on ${m.branch}.`, lead, ...(cmd ? [cmd] : []));
    }
    return out.join('\n');
  }

  function mergeBackRecipe(m, p) {
    const q = shellSingleQuote;
    const src = q(m.source), br = q(m.branch);
    const dir = m.projectDir || (p && p.target !== 'workspace' ? p.projectDir : null);
    const cd = dir ? `cd ${q(dir)} && ` : '';
    const ff = `git merge --ff-only --no-overwrite-ignore ${br}`;
    const del = `git branch -d ${br}`;
    const inSource = `${cd}git switch ${src} && ${ff} && ${del}`;
    switch (m.kind) {
      case 'commit-failed':
        return { lead: 'The run’s last changes were never committed, so nothing could be merged. Recover them first with Apply to branch.', cmd: '' };
      case 'in-use': {
        const wt = Array.isArray(m.paths) && m.paths[0];
        const holder = wt ? mergeBackHolderName(m) : '';
        return wt
          ? { lead: `${m.source} is checked out in ${holder ? `the local copy of “${holder}”` : 'another worktree'}. Merge it there:`, cmd: `cd ${q(wt)} && ${ff} && ${del}` }
          : { lead: `Finish or abort what is using ${m.source} (a rebase, a bisect or another worktree), then:`, cmd: inSource };
      }
      case 'missing':
        return { lead: `${m.source} no longer exists. Create it from the run’s work:`, cmd: `${cd}git branch ${src} ${br} && ${del}` };
      case 'dirty': {
        const wt = Array.isArray(m.paths) && m.paths[0];
        return wt
          ? { lead: `Commit or stash the changes in ${wt} first (or move the file in the way), then:`, cmd: `cd ${q(wt)} && ${ff} && ${del}` }
          : { lead: `Commit or stash your changes in ${m.source} first (or move the file in the way), then:`, cmd: inSource };
      }
      case 'diverged':
        return { lead: `${m.source} has new commits, so it needs a real merge (or create a PR instead):`, cmd: `${cd}git switch ${src} && git merge ${br} && ${del}` };
      case 'not-done':
        return { lead: 'The run did not finish. Check its work in Diff before you merge it:', cmd: inSource };
      default:
        return { lead: 'Merge it by hand:', cmd: inSource };
    }
  }

  function hdForgetRetained(p) {
    const ds = deps.histDetailState && p && deps.histDetailState.id === p.id && deps.histDetailState.data && deps.histDetailState.data.state;
    if (!ds || !ds.branch || typeof ds.branch !== 'object') return;
    deps.histDetailState.data = { ...deps.histDetailState.data, state: { ...ds, branch: { ...ds.branch, worktreeRemoved: true } } };
  }

  async function discardRetainedWorktree(btn, p, onDiscarded) {
    const msg = 'Any work NOT yet committed exists only in the retained worktree; a recovery patch of uncommitted changes will be saved in the pipeline directory before anything is removed.\n\nIf you already committed the work manually, discarding just removes the now-redundant checkout and clears the warning. The pipeline history and feature branch are kept.';
    const ok = await confirmModal({
      title: 'Discard the retained worktree?', danger: true, confirmLabel: 'Discard',
      message: msg,
    });
    if (!ok) return;
    btn.disabled = true;
    const previous = btn.textContent;
    btn.textContent = 'Saving patch…';
    try {
      const qs = runScopeQuery(p);
      const data = await jsonFetch('POST', `/api/runs/${encodeURIComponent(p.id)}/discard-worktree?${qs}`);
      if (data.remaining > 0) {
        btn.disabled = false;
        btn.textContent = previous;
        const text = 'The retained worktree could not be fully removed:\n\n' +
          `${Array.isArray(data.warnings) && data.warnings.length ? data.warnings.join('\n') : 'unknown error'}\n\n` +
          'The retained-work warning stays until the checkout is gone.';
        notify({ tone: 'warn', title: 'Discard incomplete', detail: 'The retained checkout is still on disk.', key: 'discard-wt',
          action: { label: 'Details', run: () => showViewer('Discard incomplete', text) } });
        return;
      }
      p.retainedWork = null;
      hdForgetRetained(p);
      keepEditedRows();
      paintHistory();
      void refreshActionsModel(p.id, qs);
      btn.disabled = false;
      btn.textContent = previous;
      if (typeof onDiscarded === 'function') onDiscarded(data);
      const paths = Array.isArray(data.patches) ? data.patches : [];
      const text = paths.length
        ? `Recovery patch${paths.length === 1 ? '' : 'es'} saved before removal:\n\n${paths.join('\n')}`
        : 'No recovery patch was needed (nothing uncommitted remained to save); the retained checkout is gone.';
      notify({ tone: 'ok', title: 'Retained worktree discarded',
        detail: paths.length ? `${paths.length} recovery patch${paths.length === 1 ? '' : 'es'} saved.` : 'Nothing uncommitted needed saving.',
        key: 'discard-wt', action: paths.length ? { label: 'Details', run: () => showViewer('Retained worktree discarded', text) } : null });
    } catch (err) {
      btn.disabled = false;
      btn.textContent = previous;
      btn.title = `${failedTitle(err, 'Could not discard retained worktree', 'The retained worktree may not have been discarded')}: ${err.message}`;
      notify({ tone: 'err', title: failedTitle(err, 'Could not discard the retained worktree', 'The retained worktree may not have been discarded'), detail: err.message, key: 'discard-wt',
        action: { label: 'Retry', run: () => btn.isConnected && btn.click() } });
    }
  }

  async function applyRetainedFlow(btn, p, model, onApplied = null) {
    const ok = await confirmModal({ title: 'Apply the work to the branch?', confirmLabel: 'Apply', message: applyConfirmMessage(model) });
    if (!ok) return;
    const previous = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Applying…';
    const { ok: applied, status, data } = await jsonResult('POST', `/api/runs/${encodeURIComponent(p.id)}/apply-retained?${runScopeQuery(p)}`);
    btn.disabled = false;
    btn.textContent = previous;
    const failed = Array.isArray(data.failed) ? data.failed : [];
    if (!applied) {
      const error = refusalText(status, data);
      const title = failedTitle(status, 'Could not apply the work', 'The work may not have been applied');
      btn.title = `${title}: ${error}`;
      if (failed.length) {
        const text = failed.map((f) => `${f.projectKey ? `${f.projectKey}\n` : ''}git ${f.step} failed:\n${f.message}`).join('\n\n');
        notify({ tone: 'err', title: 'The commit failed again', detail: gitReasonLine(failed[0].message), key: 'wt-apply',
          action: { label: 'Details', run: () => showViewer('The commit failed again', text) } });
      } else {
        notify({ tone: 'err', title, detail: error, key: 'wt-apply',
          action: { label: 'Retry', run: () => btn.isConnected && btn.click() } });
      }
      return;
    }
    btn.title = '';
    if (!failed.length) {
      p.retainedWork = null;
      hdForgetRetained(p);
      keepEditedRows();
      if (typeof onApplied === 'function') onApplied(data);
    }
    paintHistory();
    rdRepaintOpenGlance(p.id);
    if (Array.isArray(data.applied) && data.applied.length) void refreshActionsModel(p.id, runScopeQuery(p));
    notify({ ...applyOutcome(data), key: 'wt-apply' });
  }

  function paintFolderBars(root, { pipelineId, memberKey = '', memberName = '', status, changes } = {}) {
    if (!root) return;
    const model = applyBarModel({ status, changes });
    const total = (changesCounts(changes) || {}).total || 0;
    for (const host of root.querySelectorAll('.rd-apply-slot, .fc-bar-host')) {
      const owner = host.closest('.fc-member[data-member-key]');
      if ((owner ? owner.dataset.memberKey : '') !== memberKey) continue;
      paintApplyBar(host, model, {
        onApply: () => { void folderApplyFlow({ pipelineId, memberKey, memberName }); },
        onDiscard: () => { void folderDiscardFlow({ pipelineId, memberKey, total }); },
      });
    }
  }

  async function folderApplyFlow({ pipelineId, memberKey = '', memberName = '', opener = document.activeElement } = {}) {
    const out = await openApplyDialog({ doc: document, fetch: (u, o) => fetch(u, o), pipelineId, memberKey, memberName, opener });
    if (!out) return null;
    const skipped = Array.isArray(out.skipped) ? out.skipped : [];
    const k = skipped.filter((x) => x && x.reason === 'changed-in-folder').length;
    const f = skipped.filter((x) => x && x.reason === 'failed').length;
    markFolderChanges(pipelineId, 'applied', { memberKey });
    notify({ tone: f > 0 ? 'warn' : 'ok', title: 'Applied to folder', key: 'folder-apply',
      detail: [filesWord(Number(out.applied) || 0), k ? `${k} skipped` : '', f ? `${f} failed` : ''].filter(Boolean).join(' · ') });
    return out;
  }

  async function folderDiscardFlow({ pipelineId, memberKey = '', total } = {}) {
    const ok = await confirmModal({ title: `Discard ${filesWord(total)}?`, danger: true, confirmLabel: 'Discard' });
    if (!ok) return null;
    const out = await discardChanges({ fetch: (u, o) => fetch(u, o), pipelineId, memberKey });
    if (!out || out.error) {
      notify({ tone: 'err', title: failedTitle(out?.error, 'Could not discard the changes', 'The changes may not have been discarded'), detail: (out && out.error) || '', key: 'folder-discard',
        action: { label: 'Retry', run: () => { void folderDiscardFlow({ pipelineId, memberKey, total }); } } });
      return null;
    }
    markFolderChanges(pipelineId, 'discarded', { memberKey });
    notify({ tone: 'ok', title: 'Changes discarded', key: 'folder-discard' });
    return out;
  }

  function markFolderChanges(pipelineId, settled, { memberKey = '' } = {}) {
    let matched = false;
    const hs = deps.histDetailState;
    if (memberKey) {
      const settle = (c) => ({ ...(c || {}), state: settled });
      const inBranches = (st) => {
        if (!(st && st.branches && st.branches[memberKey])) return st;
        const next = { ...st, branches: { ...st.branches, [memberKey]: { ...st.branches[memberKey], changes: settle(st.branches[memberKey].changes) } } };
        const cs = folderMembersOf(next).map((m) => next.branches[m.memberKey] && next.branches[m.memberKey].changes).filter((c) => c && typeof c === 'object');
        if (!cs.length) return next;
        const counts = { added: 0, modified: 0, deleted: 0 };
        for (const c of cs) for (const k of Object.keys(counts)) counts[k] += Number(c.counts && c.counts[k]) || 0;
        return { ...next, changes: { ...(st.changes || {}), state: cs.some((c) => c.state === 'pending') ? 'pending' : cs.some((c) => c.state === 'applied') ? 'applied' : 'discarded', counts } };
      };
      for (const row of deps.historyCache.historyAll || []) {
        if (!row || row.id !== pipelineId) continue;
        matched = true;
        const ms = Array.isArray(row.members) ? row.members : [];
        for (const m of ms) if (m && m.memberKey === memberKey) m.changes = settle(m.changes);
        const states = ms.filter((m) => m && m.workMode === 'folder' && m.changes).map((m) => m.changes.state);
        if (ms.every((m) => !m || m.workMode !== 'folder' || ['applied', 'discarded'].includes(m.changes?.state))) row.unappliedCopy = false;
        if (row.changes && states.length) row.changes = { ...row.changes, state: states.includes('pending') ? 'pending' : states.includes('applied') ? 'applied' : 'discarded' };
      }
      if (hs && hs.id === pipelineId && hs.data && hs.data.state) hs.data.state = inBranches(hs.data.state);
      for (const r of deps.runs.values()) {
        if (!r || r.pipelineId !== pipelineId) continue;
        const d = r._rdData && r._rdData.data;
        if (d && d.state) d.state = inBranches(d.state);
      }
      keepEditedRows(); paintHistory();
      if (!matched && hs && hs.id === pipelineId && hs.screen && hs.data && hs.record) paintHdGlance(hs.screen, hs.record, hs.data);
      rdRepaintOpenGlance(pipelineId); pokeAskRuns(null, 'folder-changes');
      return;
    }
    for (const row of deps.historyCache.historyAll || []) {
      if (row && row.id === pipelineId) { row.changes = { ...(row.changes || {}), state: settled }; row.unappliedCopy = false; matched = true; }
    }
    if (hs && hs.id === pipelineId && hs.data && hs.data.state) hs.data.state = { ...hs.data.state, changes: { ...(hs.data.state.changes || {}), state: settled } };
    for (const r of deps.runs.values()) {
      if (!r || r.pipelineId !== pipelineId) continue;
      const d = r._rdData && r._rdData.data;
      if (d && d.state) d.state = { ...d.state, changes: { ...(d.state.changes || {}), state: settled } };
      if (r.branch && typeof r.branch === 'object' && r.branch.changes) r.branch = { ...r.branch, changes: { ...r.branch.changes, state: settled } };
    }
    keepEditedRows(); paintHistory();
    if (!matched && hs && hs.id === pipelineId && hs.screen && hs.data && hs.record) paintHdGlance(hs.screen, hs.record, hs.data);
    rdRepaintOpenGlance(pipelineId); pokeAskRuns(null, 'folder-changes');
  }

  async function releaseCheckoutFlow(btn, p, m) {
    const scope = runScopeQuery(p);
    btn.disabled = true;
    let r;
    try {
      r = await releaseCheckout({ api: viewApi, url: actionsRunUrl(p.id, '/checkout', scope), members: [m.projectKey],
        external: !!m.external, dir: m.dir, confirm: confirmModal });
    } finally {
      if (btn.isConnected) btn.disabled = false;
    }
    if (!r) return;
    if (!r.ok) {
      notify({ tone: 'err', title: m.external ? failedTitle(r.status, 'Could not unlink the folder', 'The folder may not have been unlinked')
        : failedTitle(r.status, 'Could not discard the checkout', 'The checkout may not have been discarded'),
        detail: (r.data && r.data.error) || `HTTP ${r.status}`, key: 'wt-release' });
      return;
    }
    dropCheckoutMembers(p, [m.projectKey]);
    keepEditedRows();
    paintHistory();
    rdRepaintOpenGlance(p.id);
    // Why: A discard sends no actions-changed frame: without this the run still offers the gone checkout.
    void refreshActionsModel(p.id, scope);
    const patches = Array.isArray(r.data && r.data.patches) ? r.data.patches : [];
    notify({ tone: 'ok', title: m.external ? 'Folder unlinked' : 'Checkout discarded', key: 'wt-release',
      detail: m.external ? 'The folder stays as it was.'
        : (patches.length ? `Uncommitted changes were saved as a patch: ${patches.join(', ')}` : 'Nothing uncommitted needed saving.') });
  }

  function paintHdBanners(screen, record, data) {
    const st = data.state;

    const pauseReason = typeof record.pauseReason === 'string' ? record.pauseReason
      : (typeof st.pauseReason === 'string' ? st.pauseReason : '');
    if (pauseReason) screen.dataset.pauseReason = pauseReason; else delete screen.dataset.pauseReason;
    const pauseDetail = typeof record.pauseDetail === 'string' ? record.pauseDetail
      : (typeof st.pauseDetail === 'string' ? st.pauseDetail : '');
    if (pauseDetail) screen.dataset.pauseDetail = pauseDetail; else delete screen.dataset.pauseDetail;
    const { retained, provisional } = hdRetainedFor(record, st);
    const checkout = hdCheckoutFor(record);
    const model = worktreeNoticeModel({
      retained, checkout: null, provisional,
      workspace: record.target === 'workspace', names: memberNamesOf(record),
      recoveryPatch: recoveryPatchKind(data.artifacts),
    });
    const cur = () => hdCurrentRecord(record);
    screen._headKept = model && model.kind === 'retained' ? { provisional: !!provisional, notWritten: model.members.every((m) => m.code === 'not_written'),
      recovery: recoveryLinkOf(record, model),
      commands: retainedCommands(model), onApply: (btn) => applyRetainedFlow(btn, cur(), model),
      onDiscard: (btn) => discardRetainedWorktree(btn, cur()) } : null;
    paintHdHead(screen, cur(), data);
    paintActionsRowValue(screen, checkout, hdCanTry(record, st, retained, provisional), cur);
    return { retained, checkout };
  }

  return {
    mergeBackHolderName, mergeBackText, discardRetainedWorktree, applyRetainedFlow, paintFolderBars, folderApplyFlow,
    folderDiscardFlow, releaseCheckoutFlow, paintHdBanners,
  };
}
