import { jsonResult } from '../http.mjs';
import { isGitRun } from '../run-kind.mjs';
import { CREATE_PR_LABEL, VIEW_PR_LABEL } from '../../../src/shared/ship-words.mjs';
import { HD_PR_WATCH_ACTIVE } from '../run-head.mjs';
import { gitOn } from '../git-gate.mjs';
import { prRepoLink } from './ship-it-group.mjs';
import { hasWsMembers, histWsMembers, prLive, prStateOf, wsMemberNote, wsPrPending } from './pr-eligible.mjs';
import { cssEscape } from '../page-util.mjs';
import { setCtaContent } from '../run-page/pr-button.mjs';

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
function paintHdMergePill(screen, record) {
  const el = screen.querySelector('.hd-row1 .hist-merge');
  if (!el) return;
  if (el.dataset.mergeFor === mergePillOwner(record) && prStateOf(record.pr) === 'OPEN') return;
  clearMergePill(el);
}

const PR_MERGE_RECHECK_MS = 4000;
function prMergeRecheckMs() {
  const o = Number(window.__prMergeRecheckMs);
  return Number.isFinite(o) && o >= 0 ? o : PR_MERGE_RECHECK_MS;
}

export function scheduleMergeRecheck(mergeEl, body, owner) {
  const owned = () => !!mergeEl && mergeEl.isConnected && mergeEl.dataset.mergeFor === owner;
  const t = setTimeout(async () => {
    if (!owned()) return;
    const { ok, data } = await jsonResult('POST', '/api/pr/mergeable', body);
    if (!owned()) return;
    const m = String((ok && data.mergeable) || 'UNKNOWN').toUpperCase();
    if (m === 'MERGEABLE' || m === 'CONFLICTING') setMergePill(mergeEl, m, owner);
    else clearMergePill(mergeEl);
  }, prMergeRecheckMs());
  if (t && typeof t.unref === 'function') t.unref();
}

export const hdPrWatchTone = (state) => (state.status === 'needs-person' ? 'bad' : HD_PR_WATCH_ACTIVE.has(state.status) ? 'run' : '');
export const HD_PR_WATCH_TIP = 'Watch: start a fix run when checks fail or reviewers ask for changes';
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
  li.append(name, ' ');
  if (prLive(m.pr)) {
    li.appendChild(prRepoLink(m.pr));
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

  const hdShowsRun = (record) => !!(deps.histDetailState && deps.histDetailState.screen
    && deps.histDetailState.id === record.id && deps.histDetailState.key === record.projectKey);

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
    if (paintHdPush(screen, record)) return;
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
    btn.onclick = () => openShipItModal(record, data);
  }
  function paintHdWsPr(record, data, btn, repos) {
    const members = histWsMembers(record);
    if (wsPrPending(record)) return;
    if (repos && members.length) {
      for (const m of members) repos.appendChild(hdWsRepoItem(m));
      repos.hidden = false;
    }
    if (!histPrEligible(record)) return;
    btn.hidden = false;
    btn.onclick = () => openShipItModal(record, data);
  }

  return {
    hdShowsRun, paintWsMergePills, paintHdPr,
  };
}
