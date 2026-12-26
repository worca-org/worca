import { failedTitle } from '../action-errors.mjs';
import { jsonFetch } from '../http.mjs';
import { pushLabel, pushTip } from '../run-head.mjs';
import { notify } from '../feedback.mjs';
import { gitOn } from '../git-gate.mjs';
import { setCtaContent } from '../run-page/pr-button.mjs';

export const prStateOf = (pr) => (pr && typeof pr === 'object' && pr.url ? String(pr.state || '').toUpperCase() : '');
export const prLive = (pr) => { const s = prStateOf(pr); return s === 'OPEN' || s === 'MERGED'; };
export function histWsMembers(p) {
  return p && p.target === 'workspace' && Array.isArray(p.members) ? p.members.filter((m) => m && m.memberKey) : [];
}
export const hasWsMembers = (p) => histWsMembers(p).length > 0;
export const wsPrPending = (p) => p.pr === undefined || histWsMembers(p).some((m) => m.pr === undefined);
export function histWsShippable(p) {
  return histWsMembers(p).filter((m) => m.affected && m.survived && m.branch && m.sourceBranch && !prLive(m.pr));
}
export function wsMemberNote(m) {
  if (m.workMode === 'folder') {
    if (!m.affected) return 'No changes, skipped';
    const st = m.changes && m.changes.state;
    return st === 'applied' ? 'Applied' : st === 'discarded' ? 'Discarded' : 'On a copy';
  }
  const unknown = m.survived === null;
  if (!m.affected && !(unknown && !m.diffFrozen)) return 'No changes, skipped';
  if (!m.branch || !m.sourceBranch) return 'No branch recorded';
  if (unknown) return 'Branch status unknown: git did not answer';
  if (!m.survived) return 'Branch no longer exists';
  return 'No PR yet';
}
export function wsRollupPr(p) {
  const live = histWsMembers(p).filter((m) => prLive(m.pr))
    .sort((a, b) => (a.memberKey < b.memberKey ? -1 : a.memberKey > b.memberKey ? 1 : 0));
  if (!live.length) return null;
  const merged = live.find((m) => prStateOf(m.pr) === 'MERGED');
  const pick = (merged || live[0]).pr;
  return { state: merged ? 'MERGED' : 'OPEN', url: pick.url, number: pick.number ?? null };
}
export function postPushSource(record) {
  return jsonFetch('POST', '/api/push', { projectKey: record.projectKey, projectDir: record.projectDir || null, id: record.id });
}

export function createPrEligible({ deps }) {
  const {
    state, rdRepaintOpenGlance, paintHdGlance, paintHdSavePreset, paintHdAfter, paintHdPr,
    paintHdPublish, paintHdHeaderMeta, paintHdBase,
  } = deps;

  function prHostAvailable() { return gitOn() && !!(state.ghAvailable || state.adoAvailable); }

  function recHasNoRemote(p) {
    const chip = deps.syncBar.syncChipsLoaded && p.target !== 'workspace' ? state.syncChips[p.projectKey] : null;
    return !!chip && !chip.remote;
  }
  function histPrEligible(p) {
    if (!(prHostAvailable() && p)) return false;
    if (p.sameAsSource && p.mergeBack?.merged !== false) return false;
    if (p.target === 'workspace') return histWsShippable(p).length > 0;
    return !!(p.survived && p.branch && p.sourceBranch);
  }
  function histCanShip(p) {
    if (!p) return false;
    // Why: An unknown member PR counts as none: the dialog would tick that repo and could open a second PR.
    if (p.target === 'workspace' && hasWsMembers(p)) return !wsPrPending(p) && histPrEligible(p);
    const live = p.pr && typeof p.pr === 'object' ? String(p.pr.state || '').toUpperCase() : '';
    return live !== 'OPEN' && live !== 'MERGED' && histPrEligible(p);
  }

  function paintHdPush(screen, record) {
    const btn = screen.querySelector('.hd-push');
    if (btn) btn.hidden = true;
    if (!record || !record.sameAsSource) return false;
    if (record.mergeBack?.merged === false) return false;
    if (record.nothingChanged === true) return true;
    if (!btn || record.target === 'workspace' || !record.sourceBranch || !record.mergeBack || record.mergeBack.merged !== true) return true;
    btn.hidden = false;
    paintPushBtn(btn, record, record.push || null);
    // Why: Each repaint binds again: with addEventListener one click would push once per repaint.
    btn.onclick = () => pushSourceFlow(btn, record);
    return true;
  }
  function paintPushBtn(btn, record, push) {
    btn.disabled = push?.state === 'pushed' || push?.state === 'diverged';
    setCtaContent(btn, 'arrow-up', pushLabel(push));
    btn.title = pushTip(record.sourceBranch, push);
  }
  async function pushSourceFlow(btn, record) {
    const host = btn.closest('#hist-detail');
    const peers = [btn, ...(host ? host.querySelectorAll('.hd-push, .hd-g-push') : [])].filter((b, i, all) => all.indexOf(b) === i);
    const tip = pushTip(record.sourceBranch);
    for (const b of peers) { b.disabled = true; setCtaContent(b, 'arrow-up', 'Pushing…'); b.title = tip; }
    try {
      const dd = await postPushSource(record);
      for (const b of peers) paintPushBtn(b, record, { state: 'pushed', remote: dd.remote || 'the remote' });
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      const word = failedTitle(err, 'Push failed', 'May not be pushed');
      for (const b of peers) { b.disabled = false; setCtaContent(b, 'arrow-up', word); b.title = `${word}: ${msg}`; }
      notify({ tone: 'err', title: failedTitle(err, 'Push failed', 'The branch may not have been pushed'), detail: msg });
    }
  }

  function hdSyncPr(projectKey, id, row) {
    rdRepaintOpenGlance(id);
    if (!deps.histDetailState || !deps.histDetailState.screen || !deps.histDetailState.data) return;
    if (deps.histDetailState.id !== id || deps.histDetailState.key !== projectKey) return;
    if (row) { deps.histDetailState.record = row; deps.askPanel?.pageChanged?.(); }
    paintHdPr(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
    paintHdHeaderMeta(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
    paintHdBase(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
    paintHdAfter(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
    void paintHdSavePreset(deps.histDetailState.screen, deps.histDetailState.data);
    paintHdGlance(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
    paintHdPublish(deps.histDetailState.screen, deps.histDetailState.record, deps.histDetailState.data);
  }

  return {
    prHostAvailable, recHasNoRemote, histPrEligible, histCanShip, paintHdPush, pushSourceFlow, hdSyncPr,
  };
}
