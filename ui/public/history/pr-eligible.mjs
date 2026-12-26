// ui/public/history/pr-eligible.mjs — whether a finished run can still make a pull request or push, for one project or each member of a
// workspace, and the Push button.
import { failedTitle } from '../action-errors.mjs';
import { jsonFetch } from '../http.mjs';
import { pushLabel, pushTip } from '../run-head.mjs';
import { notify } from '../feedback.mjs';
import { gitOn } from '../git-gate.mjs';
import { setCtaContent } from '../run-page/pr-button.mjs';

// ── Workspace PRs: one PR per AFFECTED member repo ───────────────────────────
// A workspace history row carries `members` ([{ memberKey, name, projectDir, branch,
// sourceBranch, survived, affected, added, removed, pr? }], runs/run-history.mjs
// workspaceMemberFacts). Its own survived/branch/sourceBranch describe the PRIMARY
// member only, so eligibility is decided across the members, never from those.
export const prStateOf = (pr) => (pr && typeof pr === 'object' && pr.url ? String(pr.state || '').toUpperCase() : '');
export const prLive = (pr) => { const s = prStateOf(pr); return s === 'OPEN' || s === 'MERGED'; };
export function histWsMembers(p) {
  return p && p.target === 'workspace' && Array.isArray(p.members) ? p.members.filter((m) => m && m.memberKey) : [];
}
// A workspace row the per-member UI applies to. A LEGACY workspace row (empty
// workspace_meta.projects -> members: []) and a deep link's minimal record fall back
// to the single-PR paths (link swap when a PR exists; histPrEligible keeps Create PR off).
export const hasWsMembers = (p) => histWsMembers(p).length > 0;
// Tri-state per member, like p.pr: a member whose `pr` is still undefined has not been
// resolved yet (enrichment in flight, or stripped by the history cache).
export const wsPrPending = (p) => p.pr === undefined || histWsMembers(p).some((m) => m.pr === undefined);
// Members a PR can be opened for right now: changed, branch info recorded, branch still
// local, no OPEN/MERGED PR.
export function histWsShippable(p) {
  return histWsMembers(p).filter((m) => m.affected && m.survived && m.branch && m.sourceBranch && !prLive(m.pr));
}
// Why a member without a live PR cannot be (or has not been) shipped — ONE wording for
// the header list and the dialog's context rows ("branch gone" is not the same as
// "no branch info").
export function wsMemberNote(m) {
  // A Folder member has no branch: its note is its Changes state.
  if (m.workMode === 'folder') {
    if (!m.affected) return 'No changes, skipped';
    const st = m.changes && m.changes.state;
    return st === 'applied' ? 'Applied' : st === 'discarded' ? 'Discarded' : 'On a copy';
  }
  // null: git gave no answer, so nothing is known of the branch, nor of its changes when the run's own count is not kept.
  const unknown = m.survived === null;
  if (!m.affected && !(unknown && !m.diffFrozen)) return 'No changes, skipped';
  if (!m.branch || !m.sourceBranch) return 'No branch recorded';
  if (unknown) return 'Branch status unknown: git did not answer';
  if (!m.survived) return 'Branch no longer exists';
  return 'No PR yet';
}
// The run-level PR a workspace row reports (mirrors workspace-prs.mjs rollupMemberPrs).
export function wsRollupPr(p) {
  const live = histWsMembers(p).filter((m) => prLive(m.pr))
    .sort((a, b) => (a.memberKey < b.memberKey ? -1 : a.memberKey > b.memberKey ? 1 : 0));
  if (!live.length) return null;
  const merged = live.find((m) => prStateOf(m.pr) === 'MERGED');
  const pick = (merged || live[0]).pr;
  return { state: merged ? 'MERGED' : 'OPEN', url: pick.url, number: pick.number ?? null };
}
/** POST /api/push for a run on its source branch -> { ok, remote, branch }; throws the server's message. The Details
 *  header's Push (pushSourceFlow) and the chat run card's Push (chatRunControls.pushSource) share it. */
export function postPushSource(record) {
  // The Ship it dialog's own payload shape. projectKey/projectDir come from listAllPipelines' project tag, not
  // rowToHistoryEntry.
  return jsonFetch('POST', '/api/push', { projectKey: record.projectKey, projectDir: record.projectDir || null, id: record.id });
}

export function createPrEligible({ deps }) {
  const {
    state, rdRepaintOpenGlance, paintHdGlance, paintHdSavePreset, paintHdAfter, paintHdPr,
    paintHdPublish, paintHdHeaderMeta, paintHdBase,
  } = deps;

  /** Some PR host is reachable (gh, or an Azure DevOps or Bitbucket token); the Ship-it modal and the server name the
   *  missing one for the chosen remote. */
  function prHostAvailable() { return gitOn() && !!(state.ghAvailable || state.adoAvailable); }

  // THE single PR-eligibility predicate. Every caller uses it: paintHdPr (the saved
  // run's Create-PR control) and the pendingShipIt consumer. A workspace run is eligible when at
  // least one MEMBER can still get a PR (histWsShippable) — POST /api/pr's workspace arm
  // takes that member's `memberKey`. A single-project run keeps its three clauses.
  /** A single-project run whose repository has no remote. Unknown until the status read lands, then a PR is simply offered. */
  function recHasNoRemote(p) {
    const chip = deps.syncBar.syncChipsLoaded && p.target !== 'workspace' ? state.syncChips[p.projectKey] : null;
    return !!chip && !chip.remote;
  }
  function histPrEligible(p) {
    if (!(prHostAvailable() && p)) return false;
    // Merged back (or still settling): the work is ON the source (head == base) and ships by Push (paintHdPush).
    // Not merged back: the work stays on its own branch, so a PR is the way to land it.
    if (p.sameAsSource && p.mergeBack?.merged !== false) return false;
    if (p.target === 'workspace') return histWsShippable(p).length > 0;
    return !!(p.survived && p.branch && p.sourceBranch);
  }
  // "Should the detail screen open Ship-it now?" A workspace run may already have some
  // PRs (rec.pr = the rollup) and still have repos to ship; a single run may not. A
  // workspace run with ANY unresolved member PR never auto-opens: histWsShippable reads
  // `undefined` as "no PR", so guessing here would tick (and re-POST) a repo that
  // already has an OPEN or MERGED PR.
  function histCanShip(p) {
    if (!p) return false;
    // Why: An unknown member PR counts as none: the dialog would tick that repo and could open a second PR.
    if (p.target === 'workspace' && hasWsMembers(p)) return !wsPrPending(p) && histPrEligible(p);
    const live = p.pr && typeof p.pr === 'object' ? String(p.pr.state || '').toUpperCase() : '';
    return live !== 'OPEN' && live !== 'MERGED' && histPrEligible(p);
  }

  // Run on the source branch (branch.sameAsSource): no PR. Once the work was merged back, the one shipping
  // action pushes the source to its remote (POST /api/push). Returns true for such a run, so paintHdPr
  // skips the PR controls; workspace runs have no ship action (the banner names the commands).
  function paintHdPush(screen, record) {
    const btn = screen.querySelector('.hd-push');
    if (btn) btn.hidden = true;
    if (!record || !record.sameAsSource) return false;
    if (record.mergeBack?.merged === false) return false;   // not merged back: the work is on its own branch, a PR lands it
    if (record.nothingChanged === true) return true;   // nothing to push (run-head.mjs: the head offers no Push either)
    if (!btn || record.target === 'workspace' || !record.sourceBranch || !record.mergeBack || record.mergeBack.merged !== true) return true;
    btn.hidden = false;
    // The label stays short (a long branch would widen the button past the card); the tooltip names the branch.
    // record.push (refs only, rowToHistoryEntry): a source already on its remote reads "Pushed to <remote>" after a
    // reload too; a diverged one cannot be pushed (never forced); a new local commit offers Push again.
    paintPushBtn(btn, record, record.push || null);
    // Why: Each repaint binds again: with addEventListener one click would push once per repaint.
    btn.onclick = () => pushSourceFlow(btn, record);   // property, not addEventListener: paintHdPr re-runs
    return true;
  }
  /** A Push button's label, tooltip and disabled state from the push state ({ state, remote }; run-head.mjs words). */
  function paintPushBtn(btn, record, push) {
    btn.disabled = push?.state === 'pushed' || push?.state === 'diverged';
    setCtaContent(btn, 'arrow-up', pushLabel(push));
    btn.title = pushTip(record.sourceBranch, push);
  }
  /** Push (POST /api/push) the run's source branch to its remote; `btn` shows the busy state and the outcome. The Details
   *  header's .hd-push and the card head's Push (.hd-g-push) share it, and both show the outcome. */
  async function pushSourceFlow(btn, record) {
    const host = btn.closest('#hist-detail');
    const peers = [btn, ...(host ? host.querySelectorAll('.hd-push, .hd-g-push') : [])].filter((b, i, all) => all.indexOf(b) === i);
    const tip = pushTip(record.sourceBranch);
    for (const b of peers) { b.disabled = true; setCtaContent(b, 'arrow-up', 'Pushing…'); b.title = tip; }
    try {
      const dd = await postPushSource(record);
      for (const b of peers) paintPushBtn(b, record, { state: 'pushed', remote: dd.remote || 'the remote' });
    } catch (err) {
      // A short label; the error (often long) is in the tooltip and a toast, and a click retries.
      const msg = err && err.message ? err.message : String(err);
      const word = failedTitle(err, 'Push failed', 'May not be pushed');
      for (const b of peers) { b.disabled = false; setCtaContent(b, 'arrow-up', word); b.title = `${word}: ${msg}`; }
      notify({ tone: 'err', title: failedTitle(err, 'Push failed', 'The branch may not have been pushed'), detail: msg });   // visible on touch too, not only in the title
    }
  }

  // Keep the OPEN detail's PR control in step with the two PR-resolution paths
  // (patchHistoryPr per-entry, finalizeHistoryPr terminal). Called from inside both,
  // BEFORE their `if (!card)` early-outs — otherwise a deep-linked run whose list
  // card is filtered off-screen never gets its control resolved.
  function hdSyncPr(projectKey, id, row) {
    rdRepaintOpenGlance(id);
    if (!deps.histDetailState || !deps.histDetailState.screen || !deps.histDetailState.data) return;
    if (deps.histDetailState.id !== id || deps.histDetailState.key !== projectKey) return;
    if (row) { deps.histDetailState.record = row; deps.askPanel?.pageChanged?.(); }   // a deep link's minimal record upgrades to the real row
    paintHdPr(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
    paintHdHeaderMeta(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
    paintHdBase(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);   // an open PR owns the pipeline Resolve
    paintHdAfter(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
    void paintHdSavePreset(deps.histDetailState.screen, deps.histDetailState.data);
    paintHdGlance(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
    paintHdPublish(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);   // a new PR pushed the branch
  }

  return {
    prHostAvailable, recHasNoRemote, histPrEligible, histCanShip, paintHdPush, pushSourceFlow, hdSyncPr,
  };
}
