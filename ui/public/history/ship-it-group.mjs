import { icon } from '../icons.mjs';
import { actionError, failedTitle } from '../action-errors.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { CREATE_PR_FAILED, createPrLabel, CREATING_PR, VIEW_PR_LABEL } from '../../../src/shared/ship-words.mjs';
import { showCard } from '../group-page.mjs';
import { paintGroupShip, resetGroupShip, shipNotice } from '../ship-group-dialog.mjs';
import { cardAlert, notify } from '../feedback.mjs';
import { guardModal } from '../modal-guard.mjs';
import { baseCheckModel, newerBaseCheck } from '../base-check.mjs';
import { crossRepoHint, fillRemoteSelect, fillShipItBaseSelect, shipItWatchDefault } from './ship-it.mjs';
import { histWsMembers, histWsShippable, prLive, prStateOf, wsMemberNote, wsRollupPr } from './pr-eligible.mjs';
import { paintPrCta, setCtaContent } from '../run-page/pr-button.mjs';

function paintShipItRepoBase(row, rec) {
  row.baseNote.hidden = !(rec && rec.status === 'conflicts');
  if (row.baseNote.hidden) return;
  const md = baseCheckModel(rec);
  row.baseNote.className = `hint shipit-basecheck tone-${md.tone}`;
  row.baseNote.textContent = `${md.label} with ${rec.base}${md.when ? ` (${md.when})` : ''}. Resolve them first, or create the PR anyway.`;
}

function buildShipItRepoRow(member, summary, canShip) {
  const el = document.createElement('div');
  el.className = 'shipit-repo';
  el.dataset.memberKey = member.memberKey;
  const row = { el, member, pick: null, done: false, failed: false, busy: false, statusEl: null, remotesBox: null,
    pushSel: null, baseSel: null, branchWrap: null, branchSel: null, baseLabel: null, baseNote: null, hint: null, remotes: [],
    mergeable: null };
  const head = document.createElement('label');
  head.className = 'shipit-repo-head';
  if (canShip) {
    row.pick = document.createElement('input');
    row.pick.type = 'checkbox';
    row.pick.className = 'shipit-repo-pick';
    row.pick.checked = true;
    row.pick.setAttribute('aria-label', `Create a PR in ${member.name || member.memberKey}`);
    head.appendChild(row.pick);
  }
  const name = document.createElement('b');
  name.className = 'shipit-repo-name';
  name.textContent = member.name || member.memberKey;
  const stat = document.createElement('span');
  stat.className = 'shipit-repo-stat mono';
  const nFiles = summary ? (summary.filesNew || 0) + (summary.filesChanged || 0) : null;
  const added = summary ? summary.linesAdded : member.added;
  const removed = summary ? summary.linesRemoved : member.removed;
  stat.textContent = [nFiles != null ? `${nFiles} file${nFiles === 1 ? '' : 's'}` : '',
    `+${added || 0} −${removed || 0}`].filter(Boolean).join(' · ');
  head.append(name, stat);
  el.appendChild(head);
  row.statusEl = document.createElement('div');
  row.statusEl.className = 'shipit-repo-status hint';
  row.statusEl.hidden = true;
  if (!canShip) {
    row.done = true;
    if (prLive(member.pr)) setShipItRowOpened(row, member.pr);
    else setShipItRowStatus(row, `${wsMemberNote(member)}. No PR can be created.`, '');
    el.appendChild(row.statusEl);
    return row;
  }
  const line = document.createElement('div');
  line.className = 'shipit-repo-branch mono';
  const b = document.createElement('b');
  b.textContent = member.branch || '';
  const arrow = document.createElement('span');
  arrow.textContent = '→';
  row.baseLabel = document.createElement('span');
  row.baseLabel.textContent = member.sourceBranch || '';
  row.branchWrap = document.createElement('span');
  row.branchWrap.className = 'select-wrap shipit-repo-base-wrap';
  row.branchWrap.hidden = true;
  row.branchSel = document.createElement('select');
  row.branchSel.className = 'select shipit-repo-base-branch';
  row.branchSel.setAttribute('aria-label', `Base branch for ${member.name || member.memberKey}`);
  row.branchWrap.appendChild(row.branchSel);
  line.append(b, arrow, row.baseLabel, row.branchWrap);
  el.appendChild(line);
  row.baseNote = document.createElement('small');
  row.baseNote.className = 'hint shipit-basecheck';
  row.baseNote.hidden = true;
  el.appendChild(row.baseNote);
  row.remotesBox = document.createElement('div');
  row.remotesBox.className = 'shipit-repo-remotes';
  row.remotesBox.hidden = true;
  const field = (label, cls) => {
    const f = document.createElement('div');
    f.className = 'shipit-remote-field';
    const l = document.createElement('label');
    l.textContent = label;
    const w = document.createElement('div');
    w.className = 'select-wrap';
    const sel = document.createElement('select');
    sel.className = `select ${cls}`;
    sel.setAttribute('aria-label', `${label} (${member.name || member.memberKey})`);
    w.appendChild(sel);
    f.append(l, w);
    row.remotesBox.appendChild(f);
    return sel;
  };
  row.pushSel = field('Push remote', 'shipit-repo-push-remote');
  row.baseSel = field('Into', 'shipit-repo-base-remote');
  row.hint = document.createElement('small');
  row.hint.className = 'shipit-remotes-hint hint';
  row.remotesBox.appendChild(row.hint);
  el.append(row.remotesBox, row.statusEl);
  return row;
}

function setShipItRowStatus(row, text, kind) {
  row.statusEl.replaceChildren();
  row.statusEl.textContent = text;
  row.statusEl.classList.toggle('err', kind === 'err');
  row.statusEl.hidden = !text;
}

function setShipItRowOpened(row, pr) {
  row.statusEl.replaceChildren();
  row.statusEl.classList.remove('err');
  const merged = prStateOf(pr) === 'MERGED';
  row.statusEl.append(merged ? 'PR merged: ' : 'PR open: ', prRepoLink(pr));
  row.statusEl.hidden = false;
}

export function prRepoLink(pr) {
  const merged = prStateOf(pr) === 'MERGED';
  const a = document.createElement('a');
  a.className = merged ? 'hd-pr-repo-link merged' : 'hd-pr-repo-link';
  a.href = pr.url; a.target = '_blank'; a.rel = 'noopener';
  a.append(icon(document, merged ? 'merge' : 'pull-request', 14), VIEW_PR_LABEL);
  return a;
}

function setShipItRowDisabled(row, on) {
  for (const n of [row.pick, row.pushSel, row.baseSel, row.branchSel]) if (n) n.disabled = on;
}

const shipItRowBase = (row) => (row.branchWrap.hidden ? (row.member.sourceBranch || '') : row.branchSel.value);

function shipItRowPayload(record, row, link = null) {
  const payload = { projectDir: record.projectDir || null, projectKey: record.projectKey, id: record.id, memberKey: row.member.memberKey };
  if (link) { payload.askThreadId = link.askThreadId; payload.askCardId = link.askCardId; }
  if (!row.remotesBox.hidden) { payload.pushRemote = row.pushSel.value; payload.baseRemote = row.baseSel.value; }
  if (!row.branchWrap.hidden) payload.baseBranch = row.branchSel.value;
  return payload;
}

async function crossLinkWsPrs(record) {
  try {
    const dd = await jsonFetch('POST', '/api/pr/crosslink', { projectKey: record.projectKey, id: record.id });
    const failed = Array.isArray(dd.failed) ? dd.failed : [];
    return failed.length ? `Could not cross-link ${failed.length} pull request${failed.length === 1 ? '' : 's'} (${failed.map((f) => f.memberKey).join(', ')}).` : '';
  } catch (e) {
    return `The pull requests were created but ${failedTitle(e, 'could not be', 'may not have been')} cross-linked: ${e.message}`;
  }
}
async function groupShipBase(pipelineId, projectKey) {
  const { status, data: rem } = await jsonResult('GET', `/api/pr/remotes?${new URLSearchParams({ id: pipelineId, ...(projectKey ? { projectKey } : {}) })}`);
  const base = rem && ((Array.isArray(rem.chain) && rem.chain[0]) || rem.defaultBase);
  if (!base) throw new Error(refusalText(status, rem, 'GET'));
  return base;
}
export function focusGroupHead() {
  const gp = document.querySelector('#group-detail .gpage');
  const card = gp ? showCard(gp) : null;
  if (!card) return;
  const slot = card.querySelector('.rd-pr-slot');
  const ctl = slot && !slot.hidden ? slot.querySelector('button, a') : null;
  const target = ctl || card.querySelector('.gcard-title');
  if (!target) return;
  if (!ctl) target.setAttribute('tabindex', '-1');
  target.focus({ preventScroll: true });
}
const shipMemberOf = (mb) => { const pr = mb.model && mb.model.pr;
  return { position: mb.position, stacks: mb.stacks, pr: pr && pr.url ? { url: pr.url, state: pr.id === 'closed' ? 'CLOSED' : 'OPEN' } : null }; };

export function createShipItGroup({ deps }) {
  const {
    state, hdShowsRun, baseCheckReady, paintHdBase, baseCheckStale, baseAutoCheck, patchHistoryPr, setShipItLabel,
    resetShipItDesc, loadRunGroups, paintGroupPageNow, paintWsMergePills, historyRowsEdited,
  } = deps;

  function shipItBaseRecheck(modal, record, data, entries, repaint) {
    if (!record || !record.id || !entries.some((e) => baseCheckStale(e.rec, e.published)) || !baseCheckReady(record)) return;
    const pid = modal.dataset.pipelineId;
    baseAutoCheck(record, data).then((stored) => {
      if (stored !== true) return;
      if (modal.dataset.pipelineId === pid && !modal.classList.contains('hidden')) repaint();
      if (hdShowsRun(record) && deps.histDetailState.data === data) paintHdBase(deps.histDetailState.screen, deps.histDetailState.record, data);
    });
  }

  async function loadShipItRowRemotes(record, row, gen, isClosed, guard) {
    const qs = new URLSearchParams({ id: record.id, memberKey: row.member.memberKey });
    if (record.projectKey) qs.set('projectKey', record.projectKey);
    const { ok, data } = await jsonResult('GET', `/api/pr/remotes?${qs}`);
    if (gen !== deps.shipIt.shipItRemotesGen || isClosed()) return;
    const remotes = ok && Array.isArray(data.remotes) ? data.remotes.filter((r) => r && r.name) : [];
    const names = (list) => (Array.isArray(list) ? list.filter((x) => typeof x === 'string' && x) : []);
    const chain = names(data.chain);
    row.remotes = remotes;
    if (remotes.length) {
      const d = data.defaults || {};
      guard.fill(() => { fillRemoteSelect(row.pushSel, remotes, d.pushRemote); fillRemoteSelect(row.baseSel, remotes, d.baseRemote); });
      row.remotesBox.hidden = false;
    }
    const byRemote = data.branches && typeof data.branches === 'object' ? data.branches : {};
    const paintBranches = () => fillShipItBaseSelect(row.branchSel, chain, row.remotesBox.hidden ? null : row.baseSel.value,
      row.remotesBox.hidden ? [] : names(byRemote[row.baseSel.value]), data.defaultBase);
    if (chain.length) { guard.fill(paintBranches); row.branchWrap.hidden = false; row.baseLabel.textContent = ''; }
    const paintHint = () => { row.hint.textContent = crossRepoHint(row.remotes, row.pushSel.value, row.baseSel.value, row.member.branch, shipItRowBase(row)); };
    paintHint();
    row.pushSel.onchange = paintHint;
    row.baseSel.onchange = () => { if (chain.length) paintBranches(); paintHint(); };
    row.branchSel.onchange = paintHint;
    setShipItRowDisabled(row, row.done || row.busy);
  }

  function syncWsPrs(record) {
    const pr = wsRollupPr(record);
    record.pr = pr;
    patchHistoryPr({ projectKey: record.projectKey, id: record.id, pr,
      members: histWsMembers(record).map((m) => ({ memberKey: m.memberKey, pr: m.pr || null })) });
  }

  function openShipItGroupModal(view, { opener = null, refocus = null } = {}) {
    const modal = document.getElementById('shipit-modal');
    if (!modal || !modal.classList.contains('hidden')) return false;
    const q = (sel) => modal.querySelector(sel);
    // Why: The dialog is shared: the last run's id, Try it button and dead Cancel stay unless cleared here.
    delete modal.dataset.pipelineId;
    q('.shipit-into').hidden = false;
    q('#shipit-into-label').textContent = 'Into';
    q('.shipit-remotes').hidden = true;
    q('.shipit-remotes-hint').textContent = '';
    q('.shipit-base-wrap').hidden = true;
    q('.shipit-basecheck').hidden = true;
    modal._paintShipBase = null;
    q('#shipit-repos').hidden = true;
    q('.shipit-title-input').hidden = false;
    q('#shipit-pr-label').textContent = 'Title and description';
    const closes = q('.shipit-closes'); closes.hidden = true; closes.textContent = '';
    const baseWarn = q('#shipit-base-warn'); if (baseWarn) { baseWarn.hidden = true; baseWarn.textContent = ''; }
    const tryBox = q('.shipit-try'); tryBox.hidden = true; tryBox.replaceChildren();
    // Why: The dialog is reused: a Try it first left here checks out the single run opened before.
    const tryBtn = q('.shipit-try-btn'); tryBtn.hidden = true; tryBtn.onclick = null;
    resetShipItDesc(modal);
    q('.shipit-title-input').value = '';
    if (view.kind === 'user') { const t = q('.shipit-title-input'); t.dataset.ph = t.placeholder; t.placeholder = view.title; }
    q('.shipit-draft-input').checked = false;
    const paintBase = (mode) => { q('.shipit-base').textContent = mode === 'one' ? view.base
      : view.kind === 'user' ? 'Each run\'s own base branch' : `${view.base}, then each run's branch`; };
    const ctl = paintGroupShip(modal, { ...view, onMode: paintBase }, { setLabel: (l) => setShipItLabel(modal, l) });
    const relSlot = q('.shipit-release');
    relSlot.replaceChildren();
    modal._releaseRow = null;
    relSlot.hidden = true;
    const watchIn = q('.shipit-watch-input');
    watchIn.checked = false;
    let watchTouched = false;
    watchIn.onchange = () => { watchTouched = true; };
    const card = q('.shipit-actions').parentElement;
    cardAlert(card, null);
    const okBtn = q('.shipit-ok');
    const cancelBtn = q('.shipit-cancel');
    okBtn.disabled = false;
    // Why: This dialog is reused: a single run's created PR leaves Cancel disabled for the next open.
    cancelBtn.disabled = false;
    modal.classList.remove('hidden');
    ctl.first().focus();
    let closed = false;
    let posting = false;
    const done = (shipped = false) => {
      if (closed) return;
      closed = true;
      modal.classList.add('hidden');
      resetGroupShip(modal);
      if (deps.shipIt.shipItClose === done) deps.shipIt.shipItClose = null;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      if (shipped !== true) {
        const back = opener && opener.isConnected ? opener : null;
        if (back) back.focus(); else if (refocus) refocus();
      }
    };
    deps.shipIt.shipItClose = done;
    if (view.loadCheck && ctl.checking()) {
      view.loadCheck().then((c) => { if (closed) return; if (c.base) view.base = c.base; ctl.setCheck(c); },
        (e) => { if (!closed) ctl.setCheck({ oneOff: `Could not check whether the runs combine: ${e.message}`, line: '' }); });
    }
    const guard = guardModal(modal, { kind: 'form', close: () => done(false), busy: () => posting });
    guard.opened();
    shipItWatchDefault(view.projectKey).then((on) => { if (on && !closed && !watchTouched) guard.fill(() => { watchIn.checked = true; }); });
    const onCancel = () => guard.cancel();
    const onOk = async () => {
      const mode = ctl.mode();
      const title = q('.shipit-title-input').value.trim();
      const desc = q('.shipit-desc-input').value.trim();
      const payload = { mode, ...(watchIn.checked ? { watch: true } : {}) };
      if ((view.kind === 'chain' || view.kind === 'user') && mode === 'one') Object.assign(payload, title ? { title } : {}, desc ? { body: desc } : {},
        q('.shipit-draft-input').checked ? { draft: true } : {});
      const url = view.kind === 'user' ? `/api/run-groups/${encodeURIComponent(view.id)}/ship`
        : `/api/chains/${encodeURIComponent(view.id)}/ship`;
      posting = true;
      okBtn.disabled = true;
      setCtaContent(okBtn, 'pr-create', CREATING_PR);
      cardAlert(card, null);
      try {
        const { ok, status, data: out } = await jsonResult('POST', url, payload);
        if (!ok) throw Object.assign(new Error(refusalText(status, out)), { prs: out && out.prs });
        posting = false;
        done(true);
        notify(shipNotice(out));
        await Promise.all([loadRunGroups(), deps.schedulesView.load()]).catch(() => {});
        paintGroupPageNow();
        if (refocus) refocus();
      } catch (e) {
        posting = false;
        if (closed) return;
        okBtn.disabled = false;
        if (Array.isArray(e.prs) && e.prs.length) ctl.markCreated(e.prs.length);
        else setShipItLabel(modal, createPrLabel(ctl.count()));
        cardAlert(card, { tone: 'err', title: failedTitle(e, CREATE_PR_FAILED, 'It may not have been shipped'), detail: e.message });
        okBtn.focus();
      }
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    return true;
  }
  async function openChainShip(row, { opener = null } = {}) {
    const shipped = row.groupKind === 'sequence' ? row.members.filter((mb) => mb.canPr) : row.members;
    if (!shipped.length) throw new Error('No run kept a branch to ship.');
    const last = shipped[shipped.length - 1];
    const projectKey = last.projectKey || row.members[0].projectKey || '';
    const base = (row.groupKind === 'sequence' && row.source) || await groupShipBase(last.pipelineId, projectKey);
    const seqMode = row.groupKind === 'sequence' ? ((state.runGroups || []).find((g) => g && g.id === row.groupId) || {}).pr?.mode : null;
    openShipItGroupModal({ kind: 'chain', id: row.groupId, title: row.title, projectKey, base,
      ...(seqMode === 'one' || seqMode === 'stacked' ? { suggested: seqMode } : {}),
      members: shipped.map(shipMemberOf) },
      { opener, refocus: focusGroupHead });
  }
  function openUserGroupShip(row, { opener = null } = {}) {
    const projectKey = (row.members.find((mb) => mb.projectKey) || {}).projectKey || '';
    const loadCheck = async () => {
      const { ok, status, data: j } = await jsonResult('GET', `/api/run-groups/${encodeURIComponent(row.groupId)}/combine`);
      if (!ok || !j || typeof j.oneOff !== 'string') throw new Error(refusalText(status, j, 'GET'));
      return j;
    };
    openShipItGroupModal({ kind: 'user', id: row.groupId, title: row.title, projectKey, base: null,
      members: row.members.map(shipMemberOf), loadCheck }, { opener, refocus: focusGroupHead });
  }
  let groupShipLoading = false;
  async function groupShip(row, slot, btn = null) {
    if (groupShipLoading) return;
    groupShipLoading = true;
    const viaSlot = !btn && !!slot && slot.dataset.state === 'create';
    if (viaSlot) paintPrCta(slot, { state: 'pending' });
    if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
    const opener = btn || { isConnected: true, focus: () => {
      const gp = slot && slot.closest('.gpage');
      if (gp) showCard(gp);
      const c = slot && slot.querySelector('button'); if (c) c.focus();
    } };
    try {
      if (row.groupKind === 'user') openUserGroupShip(row, { opener });
      else await openChainShip(row, { opener });
    } catch (e) {
      notify({ tone: 'err', title: CREATE_PR_FAILED, detail: e.message });
    } finally {
      groupShipLoading = false;
      if (btn) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
      if (viaSlot) paintGroupPageNow();
    }
  }

  function openShipItWsModal(record, data, { link = null, onClose = null } = {}) {
    const modal = document.getElementById('shipit-modal');
    if (!modal || !modal.classList.contains('hidden')) return false;
    resetGroupShip(modal);
    const q = (sel) => modal.querySelector(sel);
    const watchIn = q('.shipit-watch-input');
    watchIn.checked = false;
    let watchTouched = false;
    watchIn.onchange = () => { watchTouched = true; };
    const ws = q('.shipit-release');
    if (ws) { ws.replaceChildren(); ws.hidden = true; }
    modal._releaseRow = null;
    const tryBox = q('.shipit-try');
    if (tryBox) { tryBox.hidden = true; tryBox.replaceChildren(); }
    const tryBtn = q('.shipit-try-btn');
    if (tryBtn) { tryBtn.hidden = true; tryBtn.onclick = null; }
    const list = q('#shipit-repos');
    const members = histWsMembers(record);
    const shippable = new Set(histWsShippable(record).map((m) => m.memberKey));
    const skipped = members.filter((m) => !m.affected && !prLive(m.pr));
    const folderSkipped = members.filter((m) => m.workMode === 'folder' && m.affected);
    const perProject = (data && data.results && data.results.perProject) || {};
    q('.shipit-into').hidden = true;
    q('.shipit-title-input').hidden = true;
    q('#shipit-pr-label').textContent = 'Description';
    q('.shipit-basecheck').hidden = true;
    modal._paintShipBase = null;
    list.replaceChildren();
    const rows = [];
    for (const m of members) {
      if (!m.affected && !prLive(m.pr)) continue;
      if (m.workMode === 'folder') continue;
      const part = perProject[m.memberKey];
      const row = buildShipItRepoRow(m, (!part?.carriedOver && part?.summary) || null, shippable.has(m.memberKey));
      list.appendChild(row.el);
      rows.push(row);
    }
    const branches = (data && data.state && data.state.branches) || {};
    const repoBase = (r) => newerBaseCheck(branches[r.member.memberKey]?.baseCheck, r.member.baseCheck);
    const paintRepoBases = () => { for (const r of rows) if (r.baseNote) paintShipItRepoBase(r, repoBase(r)); };
    paintRepoBases();
    shipItBaseRecheck(modal, record, data, rows.filter((r) => r.baseNote)
      .map((r) => ({ rec: repoBase(r), published: branches[r.member.memberKey]?.published })), paintRepoBases);
    if (skipped.length) {
      const p = document.createElement('p');
      p.className = 'shipit-skipped hint';
      p.textContent = `No changes in ${skipped.map((m) => m.name || m.memberKey).join(', ')}. Skipped.`;
      list.appendChild(p);
    }
    if (folderSkipped.length) {
      const p = document.createElement('p');
      p.className = 'shipit-folder-skipped shipit-skipped hint';
      p.textContent = `${folderSkipped.map((m) => m.name || m.memberKey).join(', ')} (Folder). Skipped.`;
      list.appendChild(p);
    }
    list.hidden = false;
    const card = q('.shipit-actions').parentElement;
    cardAlert(card, null);
    const okBtn = q('.shipit-ok');
    let openedHere = false;
    let shipped = null;
    const picked = () => rows.filter((r) => r.pick && r.pick.checked && !r.done);
    const paintOk = () => {
      const sel = picked();
      const n = sel.length;
      if (n === 0 && openedHere) { okBtn.disabled = false; okBtn.textContent = 'Close'; return; }
      okBtn.disabled = n === 0;
      if (n > 0 && sel.every((r) => r.failed)) { setCtaContent(okBtn, 'pr-create', `Retry ${n} failed`); return; }
      setShipItLabel(modal, createPrLabel(Math.max(n, 1)));
    };
    for (const r of rows) if (r.pick) r.pick.onchange = paintOk;
    paintOk();
    modal.classList.remove('hidden');
    okBtn.focus();
    const gen = ++deps.shipIt.shipItRemotesGen;

    let closed = false;
    const done = () => {
      if (closed) return;
      closed = true;
      modal.classList.add('hidden');
      list.hidden = true;
      if (deps.shipIt.shipItClose === done) deps.shipIt.shipItClose = null;
      okBtn.removeEventListener('click', onOk);
      q('.shipit-cancel').removeEventListener('click', onCancel);
      if (typeof onClose === 'function') { try { onClose(shipped || { opened: false }); } catch {} }
    };
    deps.shipIt.shipItClose = done;
    let shipping = false;
    const guard = guardModal(modal, { kind: 'form', close: done, stops: () => shipping });
    guard.opened();
    Promise.all(rows.map((r) => shipItWatchDefault(r.member.memberKey))).then((ons) => {
      if (!ons.length || !ons.every(Boolean) || closed || watchTouched || gen !== deps.shipIt.shipItRemotesGen) return;
      guard.fill(() => { watchIn.checked = true; });
    });
    const onCancel = () => guard.cancel();

    const onOk = async () => {
      const batch = picked();
      const watch = q('.shipit-watch-input').checked;
      if (!batch.length) { done(); return; }
      okBtn.disabled = true;
      setCtaContent(okBtn, 'pr-create', CREATING_PR);
      cardAlert(card, null);
      for (const r of rows) { r.busy = true; setShipItRowDisabled(r, true); }
      shipping = true;
      const opened = [];
      const failedRows = [];
      let lost = false;
      for (const r of batch) {
        if (closed) break;
        setShipItRowStatus(r, 'Creating…', '');
        try {
          const dd = await jsonFetch('POST', '/api/pr', { ...shipItRowPayload(record, r, link), ...(watch ? { watch: true } : {}) });
          const pr = { state: 'OPEN', url: dd.url || '#', number: null };
          r.member.pr = pr;
          historyRowsEdited();
          r.done = true;
          r.failed = false;
          r.mergeable = dd.mergeable || null;
          guard.fill(() => { r.pick.checked = false; r.el.dataset.dirtyIgnore = ''; });
          opened.push(r);
          if (!shipped) shipped = { opened: true, ...(dd.url ? { url: dd.url } : {}) };
          if (!closed) setShipItRowOpened(r, pr);
        } catch (e2) {
          r.failed = true;
          failedRows.push(r);
          if (e2.status === 0) lost = true;
          if (!closed) setShipItRowStatus(r, `${failedTitle(e2, CREATE_PR_FAILED, 'The PR may not have been created')}: ${e2.message}`, 'err');
          else {
            const what = r.member.name || r.member.memberKey;
            notify(actionError(`create PR for ${what}`, e2, { next: 'Fix the cause and create the PR again.', lost: `The PR for ${what} may not have been created` }));
          }
        }
      }
      // Why: After a Cancel the pull requests that did open still need their links and their row updated.
      const note = opened.length ? await crossLinkWsPrs(record) : '';
      if (opened.length) { syncWsPrs(record); paintWsMergePills(record, opened); }
      shipping = false;
      // Why: The dialog may show another run by now: going on would enable its button and paint this alert.
      if (closed) return;
      for (const r of rows) { r.busy = false; setShipItRowDisabled(r, r.done); }
      openedHere = openedHere || opened.length > 0;
      if (!failedRows.length && !note) { done(); return; }
      const msgs = [];
      if (failedRows.length) {
        const count = `${failedRows.length} of ${batch.length} PR${batch.length === 1 ? '' : 's'}`;
        msgs.push(lost ? `${count} may not have been created. Opened ones stay open. Check which PRs exist before you retry the rest.`
          : `${count} could not be created. Opened ones stay open. Fix the cause and retry the rest.`);
      }
      if (note) msgs.push(note);
      cardAlert(card, { title: lost ? 'It may not have been shipped' : 'Not shipped', detail: msgs.join(' ') });
      paintOk();
      if (!failedRows.length) guard.markClean();
    };
    okBtn.addEventListener('click', onOk);
    q('.shipit-cancel').addEventListener('click', onCancel);
    for (const r of rows) if (r.pick) loadShipItRowRemotes(record, r, gen, () => closed, guard);
    return true;
  }

  return {
    shipItBaseRecheck, groupShip, openShipItWsModal,
  };
}
