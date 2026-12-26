import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { CREATE_PR_LABEL, CREATING_PR } from '../../../src/shared/ship-words.mjs';
import { resetGroupShip } from '../ship-group-dialog.mjs';
import { cardAlert } from '../feedback.mjs';
import { guardModal } from '../modal-guard.mjs';
import { baseCheckModel, newerBaseCheck } from '../base-check.mjs';
import { renderReleaseRow } from './release-row.mjs';
import { hasWsMembers, prLive, wsPrPending } from './pr-eligible.mjs';
import { HISTORY_PR_TIMEOUT_MS } from './history-cache.mjs';
import { option } from '../page-util.mjs';
import { failedTitle } from '../action-errors.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';
import { setCtaContent } from '../run-page/pr-button.mjs';

function paintShipItInto(modal) {
  const q = (s) => modal.querySelector(s);
  q('.shipit-into').hidden = !q('.shipit-base').textContent && q('.shipit-base-wrap').hidden && q('.shipit-remotes').hidden;
}

function remoteOptionLabel(r) { return r.slug ? `${r.name} (${r.slug})` : r.name; }

export function fillRemoteSelect(select, remotes, chosen) {
  select.innerHTML = '';
  for (const r of remotes) select.appendChild(option(r.name, remoteOptionLabel(r)));
  if (chosen && remotes.some((r) => r.name === chosen)) select.value = chosen;
}

function shipItChosenBase(modal, record) {
  return modal.querySelector('.shipit-base-wrap').hidden
    ? (record.sourceBranch || '') : modal.querySelector('.shipit-base-branch').value;
}

export function fillShipItBaseSelect(select, chain, remoteName, remoteBranches, fallback) {
  const keep = select.value;
  select.innerHTML = '';
  const group = (label, names) => {
    const og = document.createElement('optgroup');
    og.label = label;
    for (const n of names) og.appendChild(option(n, n));
    select.appendChild(og);
  };
  if (chain.length > 1) group('This chain', chain);
  else for (const n of chain) select.appendChild(option(n, n));
  const others = remoteBranches.filter((b) => !chain.includes(b));
  if (remoteName && others.length) group(`Branches on ${remoteName}`, others);
  const offered = (v) => !!v && [...select.options].some((o) => o.value === v);
  select.value = offered(keep) ? keep : (offered(fallback) ? fallback : (select.options[0]?.value || ''));
}

export function crossRepoHint(remotes, pushName, baseName, branch, baseBranch) {
  const push = remotes.find((r) => r.name === pushName);
  const base = remotes.find((r) => r.name === baseName);
  const cross = !!(push && base && push.slug && base.slug && push.slug.toLowerCase() !== base.slug.toLowerCase());
  if (base && base.prSupported === false) return base.prReason || `${base.prHost || 'This host'} pull requests are not available`;
  if (cross && base.forge === 'azure') return `Azure DevOps pull requests between repositories (forks) are not supported yet. Push to ${base.name}.`;
  if (cross && base.forge === 'bitbucket') return `Bitbucket pull requests between repositories (forks) are not supported yet. Push to ${base.name}.`;
  if (cross && base.forge === 'bitbucket-server') return `Bitbucket Server pull requests between repositories (forks) are not supported yet. Push to ${base.name}.`;
  return cross ? `Cross-repo: ${push.owner}:${branch || ''} → ${base.slug} ${baseBranch}` : '';
}

function paintShipItRemotesHint(modal, remotes, record) {
  const base = remotes.find((r) => r.name === modal.querySelector('.shipit-base-remote').value);
  const label = modal.querySelector('#shipit-into-label');
  if (label) label.textContent = base && base.prHost ? `Into (${base.prHost})` : 'Into';
  modal.querySelector('.shipit-remotes-hint').textContent = crossRepoHint(remotes,
    modal.querySelector('.shipit-push-remote').value, modal.querySelector('.shipit-base-remote').value,
    record.branch, shipItChosenBase(modal, record));
}

function setShipItRemotesDisabled(modal, on) {
  for (const s of modal.querySelectorAll('.shipit-into select')) s.disabled = on;
}

export async function shipItWatchDefault(projectKey) {
  if (!projectKey || String(projectKey).startsWith('workspaces/')) return false;
  const { ok, data } = await jsonResult('GET', `/api/projects/${encodeURIComponent(projectKey)}/settings`);
  return ok && data.effective?.watchNewPrs?.value === true;
}

function setShipItGenerating(modal, on) {
  const btn = modal.querySelector('.shipit-generate');
  btn.disabled = on;
  btn.textContent = on ? 'Generating…' : 'Generate';
  modal.querySelector('.shipit-generate-stop').hidden = !on;
  modal.querySelector('.shipit-desc-input').readOnly = on;
  const field = modal.querySelector('.shipit-desc-field');
  field.classList.toggle('is-generating', on);
  field.setAttribute('aria-busy', String(on));
}

async function shipItAutoDraftOn() {
  const { ok, data } = await jsonResult('GET', '/api/settings');
  return ok && data.autoGeneratePrDescription === true;
}

export function createShipIt({ deps }) {
  const {
    setMdEditMode, histCanShip, loadHistoryView, historyDetailUrl, patchHistoryPr, confirmModal,
    paintShipItTry, setMergePill, mergePillOwner, scheduleMergeRecheck, shipItBaseRecheck, hdShowsRun,
    openShipItWsModal, paintHdSavePreset, paintHdAfter, paintHdPr, paintHdHeaderMeta,
  } = deps;

  let pendingShipIt = null;

  let shipItClose = null;
  function closeShipItModal() { if (shipItClose) shipItClose(); }

  function setShipItLabel(modal, label) {
    modal.setAttribute('aria-label', label);
    modal.querySelector('.shipit-title').textContent = label;
    setCtaContent(modal.querySelector('.shipit-ok'), 'pr-create', label);
  }

  let shipItRemotesGen = 0;

  async function loadShipItRemotes(modal, record, gen, isClosed, guard) {
    const box = modal.querySelector('.shipit-remotes');
    const pushSel = modal.querySelector('.shipit-push-remote');
    const baseSel = modal.querySelector('.shipit-base-remote');
    const branchWrap = modal.querySelector('.shipit-base-wrap');
    const branchSel = modal.querySelector('.shipit-base-branch');
    box.hidden = true;
    modal._remotes = [];
    guard.fill(() => { for (const sel of [pushSel, baseSel, branchSel]) sel.innerHTML = ''; });
    branchWrap.hidden = true;
    setShipItRemotesDisabled(modal, true);
    modal.querySelector('#shipit-into-label').textContent = 'Into';
    paintShipItInto(modal);
    modal.querySelector('.shipit-remotes-hint').textContent = '';
    const closes = modal.querySelector('.shipit-closes');
    closes.hidden = true; closes.textContent = '';
    const baseWarn = modal.querySelector('#shipit-base-warn');
    if (baseWarn) { baseWarn.hidden = true; baseWarn.textContent = ''; }
    const qs = new URLSearchParams({ id: record.id });
    if (record.projectKey) qs.set('projectKey', record.projectKey);
    if (record.projectDir) qs.set('projectDir', record.projectDir);
    try {
      const { ok, data } = await jsonResult('GET', `/api/pr/remotes?${qs}`);
      if (gen !== shipItRemotesGen || isClosed()) return;
      guard.fill(() => paintShipItRemotes(modal, record, { ok, data }, { box, pushSel, baseSel, branchWrap, branchSel, closes, baseWarn }));
    } catch {}
  }

  function paintShipItRemotes(modal, record, { ok, data }, { box, pushSel, baseSel, branchWrap, branchSel, closes, baseWarn }) {
    if (modal._releaseRow && data && data.release) modal._releaseRow.setHint(data.release);
    const issue = data && data.issue;
    if (issue && typeof issue.slug === 'string' && Number.isInteger(issue.number)) {
      closes.textContent = `Will close ${issue.slug}#${issue.number}`;
      closes.hidden = false;
    }
    const remotes = ok && Array.isArray(data.remotes) ? data.remotes.filter((r) => r && r.name) : [];
    modal._remotes = remotes;
    const names =(list) => (Array.isArray(list) ? list.filter((b) => typeof b === 'string' && b) : []);
    const chain = names(data.chain);
    if (!remotes.length && !chain.length) return;
    if (remotes.length) {
      const d = data.defaults || {};
      fillRemoteSelect(pushSel, remotes, d.pushRemote);
      fillRemoteSelect(baseSel, remotes, d.baseRemote);
    }
    box.hidden = !remotes.length;
    const many = remotes.length > 1;
    modal.querySelector('.shipit-base-remote-field').hidden = !many;
    modal.querySelector('.shipit-push-field').hidden = !many;
    modal.querySelector('.shipit-into-row').dataset.cols = many ? '2' : '1';
    const byRemote = data.branches && typeof data.branches === 'object' ? data.branches : {};
    const paintBranches = () => fillShipItBaseSelect(branchSel, chain, box.hidden ? null : baseSel.value,
      box.hidden ? [] : names(byRemote[baseSel.value]), data.defaultBase);
    if (chain.length) {
      paintBranches();
      branchWrap.hidden = false;
      modal.querySelector('.shipit-base').textContent = '';
    }
    paintShipItInto(modal);
    const paintBaseCheck = () => modal._paintShipBase?.();
    paintBaseCheck();
    setShipItRemotesDisabled(modal, modal.querySelector('.shipit-ok').disabled);
    const bs = data.baseStatus && typeof data.baseStatus === 'object' ? data.baseStatus : null;
    const paintBaseWarn = () => {
      if (!baseWarn) return;
      const pick = shipItChosenBase(modal, record);
      if (!box.hidden && pick && Array.isArray(byRemote[baseSel.value]) && !byRemote[baseSel.value].includes(pick)) {
        baseWarn.hidden = false;
        baseWarn.textContent = `${pick} is not on ${baseSel.value}. Push it there first, or pick a base branch that is.`;
        return;
      }
      const n = bs && Number(bs.movedSinceRun);
      const sameRemote = box.hidden || !baseSel.value || baseSel.value === (bs && bs.remote ? bs.remote : 'origin');
      const on = !!(bs && n > 0 && bs.base && sameRemote && shipItChosenBase(modal, record) === bs.base);
      baseWarn.hidden = !on;
      baseWarn.textContent = on ? `${bs.remote || 'origin'}/${bs.base} has ${n} new commit${n === 1 ? '' : 's'} since this run started. The PR may need an update.` : '';
    };
    const paintHint = () => paintShipItRemotesHint(modal, remotes, record);
    paintHint();
    paintBaseWarn();
    pushSel.onchange = paintHint;
    const targetChanged = () => modal._shipTargetChanged?.();
    baseSel.onchange = () => { if (chain.length) paintBranches(); paintHint(); paintBaseWarn(); paintBaseCheck(); targetChanged(); };
    branchSel.onchange = () => { paintHint(); paintBaseWarn(); paintBaseCheck(); targetChanged(); };
  }

  function resetShipItDesc(modal) {
    const box = modal.querySelector('.shipit-desc');
    const ta = box.querySelector('.shipit-desc-input');
    ta.value = '';
    setShipItGenerating(modal, false);
    setMdEditMode(box, false);
    const pv = box.querySelector('.shipit-desc-preview');
    pv.replaceChildren();
    pv.classList.remove('artifact-markdown');
    const err = box.querySelector('.shipit-desc-err');
    err.hidden = true; err.textContent = '';
  }

  async function openShipItFor(ref = {}, link = null) {
    const id = ref && (ref.pipelineId || ref.id);
    const projectKey = ref && ref.workspaceId ? `workspaces/${ref.workspaceId}` : ref && ref.projectKey;
    if (!id || !projectKey) return { opened: false, error: 'This run has no project to create a PR in.' };
    const rowOf = () => (deps.historyCache.historyAll || []).find((r) => r && r.id === id && r.projectKey === projectKey) || null;
    const r0 = rowOf();
    if (!r0 || !RD_TERMINAL.includes(String(r0.status || '').toLowerCase()) || !histCanShip(r0)) await loadHistoryView({ force: true });
    const pending = (r) => r.pr === undefined || (hasWsMembers(r) && wsPrPending(r));
    let record = rowOf();
    for (const t0 = Date.now(); record && pending(record) && Date.now() - t0 < HISTORY_PR_TIMEOUT_MS + 1000;) {
      await new Promise((r) => setTimeout(r, 100));
      record = rowOf();
    }
    if (!record) {
      const failed = deps.historyCache.historyError && !(deps.historyCache.historyAll || []).length;
      return { opened: false, error: failed ? `Could not load finished runs: ${deps.historyCache.historyError}` : 'This run is not in History yet.' };
    }
    if (pending(record)) return { opened: false, error: "Still checking this run's pull requests. Try again in a moment." };
    let data;
    try {
      data = await jsonFetch('GET', historyDetailUrl(record.projectDir || null, id, record));
      if (!data.state) throw new Error(data.error || 'no saved details for this pipeline yet');
    } catch (e) { return { opened: false, error: `Could not load this run: ${e.message}` }; }
    if (!histCanShip(record)) return { opened: false, error: prLive(record.pr) ? 'This run already has a pull request.' : 'No PR can be created for this run.' };
    const askLink = link && link.askThreadId && link.askCardId ? { askThreadId: link.askThreadId, askCardId: link.askCardId } : null;
    return new Promise((resolve) => {
      const shown = openShipItModal(record, data, { link: askLink, onClose: (out) => resolve(out) });
      if (!shown) resolve({ opened: false, error: 'The Create PR dialog is already open.' });
    });
  }

  function openShipItModal(record, data, { link = null, onClose = null } = {}) {
    const modal = document.getElementById('shipit-modal');
    if (!modal) return false;
    if (!modal.classList.contains('hidden')) return false;
    resetGroupShip(modal);
    modal.dataset.pipelineId = String((record && record.id) || '');
    if (record.target === 'workspace') return openShipItWsModal(record, data, { link, onClose });
    modal.querySelector('#shipit-repos').hidden = true;
    const q = (sel) => modal.querySelector(sel);
    q('.shipit-into').hidden = false;
    q('.shipit-title-input').hidden = false;
    q('#shipit-pr-label').textContent = 'Title and description';
    q('.shipit-base').textContent = record.sourceBranch || '';
    paintShipItInto(modal);
    const shipBranch = () => (data && data.state && data.state.branch) || {};
    const shipBaseRec = () => newerBaseCheck(shipBranch().baseCheck, record.baseCheck);
    const paintShipBase = () => {
      const el = q('.shipit-basecheck'); if (!el) return;
      const rec = shipBaseRec();
      const show = !!rec && rec.base === shipItChosenBase(modal, record) && (rec.status === 'conflicts' || rec.status === 'clean');
      el.hidden = !show;
      if (!show) return;
      const md = baseCheckModel(rec);
      el.className = `hint shipit-basecheck tone-${md.tone}`;
      el.textContent = rec.status === 'conflicts'
        ? `${md.label} with ${rec.base} (${md.when}). Resolve them first, or create the PR anyway.`
        : `${md.label} (${md.when}). Update branch first to test against it.`;
    };
    modal._paintShipBase = paintShipBase;
    paintShipBase();
    shipItBaseRecheck(modal, record, data, [{ rec: shipBaseRec(), published: shipBranch().published }], paintShipBase);
    const card = q('.shipit-actions').parentElement;
    cardAlert(card, null);
    resetShipItDesc(modal);
    const titleIn = q('.shipit-title-input');
    titleIn.value = record.title || '';
    q('.shipit-draft-input').checked = false;
    const watchIn = q('.shipit-watch-input');
    watchIn.checked = false;
    let watchTouched = false;
    watchIn.onchange = () => { watchTouched = true; };
    const relSlot = q('.shipit-release');
    const relRow = relSlot ? renderReleaseRow(document, null) : null;
    if (relSlot) { relSlot.hidden = false; relSlot.replaceChildren(relRow.el); }
    modal._releaseRow = relRow;
    const okBtn = q('.shipit-ok');
    const cancelBtn = q('.shipit-cancel');
    okBtn.disabled = false; setShipItLabel(modal, CREATE_PR_LABEL);
    cancelBtn.disabled = false;
    modal.classList.remove('hidden');
    okBtn.focus();
    const gen = ++shipItRemotesGen;

    // Why: The modal node is shared: a late answer that skips this check would act on the next run's dialog.
    let closed = false;
    let posting = false;
    let genCtl = null;
    let genAsked = false;
    let genTarget = null;
    let draft = null;
    let shipped = null;
    const done = () => {
      if (closed) return;
      closed = true;
      if (genCtl) { genCtl.abort(); genCtl = null; }
      modal.classList.add('hidden');
      if (shipItClose === done) shipItClose = null;
      if (modal._shipTargetChanged === onTargetChange) modal._shipTargetChanged = null;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      descBox.removeEventListener('click', onDescClick);
      if (typeof onClose === 'function') { try { onClose(shipped || { opened: false }); } catch {} }
    };
    shipItClose = done;
    const descBox = q('.shipit-desc');
    const descInput = q('.shipit-desc-input');
    const descErr = q('.shipit-desc-err');
    const guard = guardModal(modal, { kind: 'form', close: done, busy: () => posting, isDirty: () => guard.changed() || !!relRow?.added() });
    guard.opened();
    const onCancel = () => guard.cancel();
    const stopGenerate = () => {
      if (!genCtl) return;
      const ctl = genCtl;
      genCtl = null;
      setShipItGenerating(modal, false);
      ctl.abort();
    };
    const shipTarget = () => `${q('.shipit-remotes').hidden ? '' : q('.shipit-base-remote').value}\n${q('.shipit-base-wrap').hidden ? '' : q('.shipit-base-branch').value}`;
    const onTargetChange = () => {
      if (closed) return;
      const target = shipTarget();
      if (genCtl) {
        if (target === genTarget) return;
        stopGenerate();
        void generate({ auto: true, asked: genAsked });
      } else if (draft && target !== draft.target && descInput.value === draft.text) {
        void generate({ auto: true });
      }
    };
    modal._shipTargetChanged = onTargetChange;
    const generate = async ({ auto = false, asked = !auto } = {}) => {
      if (genCtl) return;
      if (!auto && descInput.value.trim()) {
        const replace = await confirmModal({
          title: 'Replace the description?',
          message: 'Generate replaces what you have written in the description.',
          confirmLabel: 'Replace',
        });
        if (!replace || closed || genCtl) return;
      }
      const ctl = new AbortController();
      genCtl = ctl;
      genAsked = asked;
      setShipItGenerating(modal, true);
      descErr.hidden = true; descErr.textContent = '';
      const payload = { projectDir: record.projectDir || null, projectKey: record.projectKey, id: record.id };
      if (!q('.shipit-base-wrap').hidden) payload.baseBranch = q('.shipit-base-branch').value;
      if (!q('.shipit-remotes').hidden) {
        const baseRemote = (modal._remotes || []).find((r) => r.name === q('.shipit-base-remote').value);
        if (baseRemote) payload.baseRemote = baseRemote.name;
        if (baseRemote && (baseRemote.forge === 'azure' || baseRemote.forge === 'bitbucket' || baseRemote.forge === 'bitbucket-server')) payload.forge = baseRemote.forge;
      }
      const target = shipTarget();
      genTarget = target;
      try {
        const { ok, status, data: dd } = await jsonResult('POST', '/api/pr/describe', payload, { signal: ctl.signal });
        if (closed || genCtl !== ctl) return;
        if (!ok) throw new Error(refusalText(status, dd, 'GET'));
        if (typeof dd.body !== 'string' || !dd.body.trim()) throw new Error('the model returned no description');
        const put = () => { descInput.value = dd.body; };
        if (asked) put(); else guard.fill(put);
        draft = { text: descInput.value, target };
        if (!q('.shipit-desc-preview').hidden) setMdEditMode(descBox, true);
      } catch (e2) {
        if (closed || genCtl !== ctl) return;
        descErr.hidden = false;
        descErr.textContent = `Could not generate a description: ${e2.message}`;
      } finally {
        if (!closed && genCtl === ctl) { genCtl = null; setShipItGenerating(modal, false); }
      }
    };
    const onDescClick = (e) => {
      const tab = e.target.closest('.shipit-desc-tab');
      if (tab) { setMdEditMode(descBox, tab.dataset.mode === 'preview'); return; }
      if (e.target.closest('.shipit-generate-stop')) { stopGenerate(); return; }
      if (e.target.closest('.shipit-generate')) void generate();
    };
    const onOk = async () => {
      const rel = modal._releaseRow ? modal._releaseRow.check() : { ok: true, value: null };
      if (!rel.ok) return;
      okBtn.disabled = true;
      posting = true;
      cancelBtn.disabled = true;
      setCtaContent(okBtn, 'pr-create', CREATING_PR);
      setShipItRemotesDisabled(modal, true);
      cardAlert(card, null);
      const payload = { projectDir: record.projectDir || null, projectKey: record.projectKey, id: record.id };
      if (link) { payload.askThreadId = link.askThreadId; payload.askCardId = link.askCardId; }
      if (!q('.shipit-remotes').hidden) {
        payload.pushRemote = q('.shipit-push-remote').value;
        payload.baseRemote = q('.shipit-base-remote').value;
      }
      if (!q('.shipit-base-wrap').hidden) payload.baseBranch = q('.shipit-base-branch').value;
      const description = descInput.value;
      if (description.trim()) payload.body = description;
      if (q('.shipit-draft-input').checked) payload.draft = true;
      if (q('.shipit-watch-input').checked) payload.watch = true;
      if (rel.value) payload.release = rel.value;
      const title = q('.shipit-title-input').value.trim();
      if (title && title !== String(record.title || '').trim()) payload.title = title;
      try {
        const dd = await jsonFetch('POST', '/api/pr', payload);
        const pr = { state: 'OPEN', url: dd.url || '#', number: null };
        record.pr = pr;
        shipped = { opened: true, ...(dd.url ? { url: dd.url } : {}) };
        posting = false;
        done();
        patchHistoryPr({ projectKey: record.projectKey, id: record.id, pr });
        const screen = hdShowsRun(record) ? deps.histDetailState.screen : null;
        if (screen) {
          paintHdPr(screen, record, deps.histDetailState.data);
          paintHdHeaderMeta(screen, record, deps.histDetailState.data);
          paintHdAfter(screen, record, deps.histDetailState.data);
          void paintHdSavePreset(screen, deps.histDetailState.data);
          const mergeEl = screen.querySelector('.hist-merge');
          if (mergeEl) {
            setMergePill(mergeEl, dd.mergeable, mergePillOwner(record));
            if (String(dd.mergeable || 'UNKNOWN').toUpperCase() === 'UNKNOWN') {
              scheduleMergeRecheck(mergeEl, { projectDir: record.projectDir || null, projectKey: record.projectKey, id: record.id }, mergePillOwner(record));
            }
          }
        }
      } catch (e2) {
        posting = false;
        // Why: A late failure must not unlock Create PR in the dialog another run has open by now.
        if (closed) return;
        okBtn.disabled = false;
        cancelBtn.disabled = false;
        setShipItLabel(modal, CREATE_PR_LABEL);
        if (!q('.shipit-remotes').hidden || !q('.shipit-base-wrap').hidden) setShipItRemotesDisabled(modal, false);
        cardAlert(card, { title: failedTitle(e2.status, 'Not shipped', 'It may not have been shipped'), detail: e2.message });
      }
    };
    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    descBox.addEventListener('click', onDescClick);
    const autoDraft = shipItAutoDraftOn();
    loadShipItRemotes(modal, record, gen, () => closed, guard).then(async () => {
      if (closed) return;
      if (!(await autoDraft) || closed || gen !== shipItRemotesGen || genCtl || descInput.value.trim()) return;
      void generate({ auto: true });
    });
    shipItWatchDefault(record.projectKey).then((on) => {
      if (!on || closed || watchTouched || gen !== shipItRemotesGen) return;
      guard.fill(() => { watchIn.checked = true; });
    });
    paintShipItTry(modal, record, gen, () => closed);
    return true;
  }

  return {
    closeShipItModal, setShipItLabel, resetShipItDesc, openShipItFor, openShipItModal,
    get pendingShipIt() { return pendingShipIt; }, set pendingShipIt(v) { pendingShipIt = v; },
    get shipItClose() { return shipItClose; }, set shipItClose(v) { shipItClose = v; },
    get shipItRemotesGen() { return shipItRemotesGen; }, set shipItRemotesGen(v) { shipItRemotesGen = v; },
  };
}
