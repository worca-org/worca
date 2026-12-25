// ui/public/history/detail-pr.mjs — the pull requests of a saved run: whether each can merge, its watch switch, and one line per
// repository of a workspace.
import { jsonResult } from '../http.mjs';
import { isGitRun } from '../run-kind.mjs';
import { CREATE_PR_LABEL, VIEW_PR_LABEL } from '../../../src/shared/ship-words.mjs';
import { HD_PR_WATCH_ACTIVE } from '../run-head.mjs';
import { gitOn } from '../git-gate.mjs';
import { prRepoLink } from './ship-it-group.mjs';
import { hasWsMembers, histWsMembers, prLive, prStateOf, wsMemberNote, wsPrPending } from './pr-eligible.mjs';
import { cssEscape } from '../page-util.mjs';
import { setCtaContent } from '../run-page/pr-button.mjs';

// Paint the post-PR mergeability pill. MERGEABLE -> green, CONFLICTING -> red,
// UNKNOWN -> amber "checking…" (GitHub computes mergeability asynchronously).
// `owner` (mergePillOwner) names the run (and member) the value belongs to: a paint for anything else clears it.
export function setMergePill(el, mergeable, owner) {
  const m = String(mergeable || 'UNKNOWN').toUpperCase();
  el.dataset.mergeFor = owner;
  el.hidden = false;
  if (m === 'MERGEABLE') { el.className = 'hist-merge ok'; el.textContent = 'can merge'; }
  else if (m === 'CONFLICTING') { el.className = 'hist-merge bad'; el.textContent = 'conflicts'; }
  else { el.className = 'hist-merge unknown'; el.textContent = 'merge: checking…'; }
}

export const mergePillOwner = (record, memberKey = null) => `${record.projectKey}/${record.id}${memberKey ? `#${memberKey}` : ''}`;
function clearMergePill(el) {
  el.hidden = true;
  el.className = 'hist-merge';
  el.textContent = '';
  delete el.dataset.mergeFor;
}
/** The header pill only ever shows what the open run's OPEN PR was told (a ship, its re-check). Every PR paint
 *  clears it for another run's value and for a merged or closed PR, which is final: nothing is left to merge. */
function paintHdMergePill(screen, record) {
  const el = screen.querySelector('.hd-row1 .hist-merge');
  if (!el) return;
  if (el.dataset.mergeFor === mergePillOwner(record) && prStateOf(record.pr) === 'OPEN') return;
  clearMergePill(el);
}

// GitHub computes PR mergeability asynchronously, so a freshly-opened PR comes back
// UNKNOWN ("merge: checking…"). Re-check ONCE after a short pause and either update
// the pill (MERGEABLE/CONFLICTING) or hide it (still unknown) — never leave it stuck.
const PR_MERGE_RECHECK_MS = 4000;
// Test seam: jsdom specs set window.__prMergeRecheckMs = 0 to fire on the next tick
// (mirrors the window.__ws / window.__np hooks; this repo uses no fake timers).
function prMergeRecheckMs() {
  const o = Number(window.__prMergeRecheckMs);
  return Number.isFinite(o) && o >= 0 ? o : PR_MERGE_RECHECK_MS;
}

export function scheduleMergeRecheck(mergeEl, body, owner) {
  // A Refresh rebuilt the card, or the pill now belongs to another run / the PR was merged or closed (a paint
  // cleared its owner): the stale answer is dropped.
  const owned = () => !!mergeEl && mergeEl.isConnected && mergeEl.dataset.mergeFor === owner;
  const t = setTimeout(async () => {
    if (!owned()) return;
    const { ok, data } = await jsonResult('POST', '/api/pr/mergeable', body);
    if (!owned()) return;                             // the detail moved on during the await -> no-op
    const m = String((ok && data.mergeable) || 'UNKNOWN').toUpperCase();   // a failed check -> still unknown -> hide below
    if (m === 'MERGEABLE' || m === 'CONFLICTING') setMergePill(mergeEl, m, owner);
    else clearMergePill(mergeEl);                      // still checking -> drop the stuck pill
  }, prMergeRecheckMs());
  // Node test runner: the timer keeps the loop alive; unref it where supported.
  // Real browser setTimeout returns a number (no .unref) -> the guard makes this a no-op.
  if (t && typeof t.unref === 'function') t.unref();
}

// Watch PR: the run card reads the PR's status through its .rd-pr-feed (paintRdPrStatus); its
// View PR ▾ menu carries the Watch item. The words are run-head.mjs's
// (HD_PR_WATCH_ACTIVE, hdPrWatchLabel).
export const hdPrWatchTone = (state) => (state.status === 'needs-person' ? 'bad' : HD_PR_WATCH_ACTIVE.has(state.status) ? 'run' : '');
export const HD_PR_WATCH_TIP = 'Watch: start a fix run when checks fail or reviewers ask for changes';
/** The Watch switch's face: the word and the track, on or off. */
export function prWatchSwitchFace(watching) {
  const sw = document.createElement('span');
  sw.className = `switch${watching ? ' on' : ''}`;
  sw.setAttribute('aria-hidden', 'true');
  const word = document.createElement('span');
  word.textContent = 'Watch';
  return [word, sw];
}

function hdWsRepoItem(m) {
  const li = document.createElement('li');
  li.className = 'hd-pr-repo';
  li.dataset.memberKey = m.memberKey;
  const name = document.createElement('b');
  name.textContent = m.name || m.memberKey;
  // A real text node between name and status: the flex `gap` spaces them visually, but
  // textContent (screen readers' fallback, copy/paste, the tests) would read "apiMerged".
  li.append(name, ' ');
  if (prLive(m.pr)) {
    li.appendChild(prRepoLink(m.pr));
    // Post-ship mergeability, like the single header pill; a merged or closed PR is final and gets none.
    if (prStateOf(m.pr) === 'OPEN') {
      const pill = document.createElement('span');
      pill.className = 'hist-merge';
      pill.dataset.minLevel = 'expert';
      pill.hidden = true;
      li.appendChild(pill);
    }
  } else {
    const note = document.createElement('span');
    note.className = 'hd-pr-repo-note';
    note.textContent = wsMemberNote(m);
    li.appendChild(note);
  }
  return li;
}

export function createDetailPr({ deps }) {
  const { openShipItModal, histPrEligible, paintHdPush, hdRunOf } = deps;

  // Is the open detail screen THIS run's? (The same key hdSyncPr uses.)
  const hdShowsRun = (record) => !!(deps.histDetailState && deps.histDetailState.screen
    && deps.histDetailState.id === record.id && deps.histDetailState.key === record.projectKey);

  // After a ship, each opened repo's header line gets its mergeability pill (+ one recheck).
  // Only on THIS run's screen: another run of the same workspace carries the same
  // data-member-key values, so an unguarded selector would paint its pills.
  function paintWsMergePills(record, rows) {
    if (!hdShowsRun(record)) return;
    const screen = deps.histDetailState.screen;
    for (const r of rows) {
      if (!r.mergeable) continue;
      const pill = screen.querySelector(`.hd-pr-repo[data-member-key="${cssEscape(r.member.memberKey)}"] .hist-merge`);
      if (!pill) continue;
      const owner = mergePillOwner(record, r.member.memberKey);
      setMergePill(pill, r.mergeable, owner);
      if (String(r.mergeable).toUpperCase() === 'UNKNOWN') {
        scheduleMergeRecheck(pill, { projectDir: record.projectDir || null, projectKey: record.projectKey, id: record.id, memberKey: r.member.memberKey }, owner);
      }
    }
  }

  function paintHdPr(screen, record, data) {
    const btn = screen.querySelector('.hd-pr');
    const link = screen.querySelector('.hd-pr-link');
    if (!btn || !link) return;
    btn.hidden = true;
    link.hidden = true;
    if (!btn.querySelector('.ic')) setCtaContent(btn, 'pr-create', CREATE_PR_LABEL);
    const repos = screen.querySelector('.hd-pr-repos');
    if (repos) { repos.hidden = true; repos.replaceChildren(); }
    paintHdMergePill(screen, record);
    if (!(gitOn() && isGitRun(hdRunOf(record, data)))) { paintHdPush(screen, null); return; }
    if (paintHdPush(screen, record)) return;   // a run on its source branch ships by Push, never a PR
    // Legacy workspace rows / minimal deep-link records (no members) keep the single path.
    if (record.target === 'workspace' && hasWsMembers(record)) { paintHdWsPr(record, data, btn, repos); return; }
    const pr = record.pr && typeof record.pr === 'object' ? record.pr : null;
    const prState = pr ? String(pr.state || '').toUpperCase() : '';
    if (pr && (prState === 'OPEN' || prState === 'MERGED') && pr.url) {
      link.hidden = false;
      link.href = pr.url;
      setCtaContent(link, prState === 'MERGED' ? 'merge' : 'pull-request', VIEW_PR_LABEL);
      link.classList.toggle('merged', prState === 'MERGED');
      return;
    }
    if (!histPrEligible(record) || record.pr === undefined) return;
    btn.hidden = false;
    // Property assignment, NOT addEventListener: paintHdPr re-runs (the patchHistoryPr
    // / finalizeHistoryPr hooks, refreshHdFromRow, post-ship) and refreshHdFromRow
    // REPLACES histDetailState.record — a one-time bound listener would keep the stale
    // first record in its closure; reassigning onclick always captures the current one.
    btn.onclick = () => openShipItModal(record, data);
  }
  // Workspace header: every member repo on its own line (clarification: per-repo links
  // live here, the card shows the aggregate), plus Create PR while any can still ship.
  function paintHdWsPr(record, data, btn, repos) {
    const members = histWsMembers(record);
    if (wsPrPending(record)) return;                   // enrichment pending (row or any member)
    if (repos && members.length) {
      for (const m of members) repos.appendChild(hdWsRepoItem(m));
      repos.hidden = false;
    }
    if (!histPrEligible(record)) return;
    btn.hidden = false;
    btn.onclick = () => openShipItModal(record, data);  // property, not listener (see single path)
  }

  return {
    hdShowsRun, paintWsMergePills, paintHdPr,
  };
}
