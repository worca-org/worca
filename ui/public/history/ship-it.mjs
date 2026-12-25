// ui/public/history/ship-it.mjs — the Ship it dialog of one run: the remote and base it goes to, its title and description, and creating
// the pull request.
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

/** Single run: Into hides when it holds nothing (no base name, no branch pick, no remotes). */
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

// The branch the PR targets: the base-branch pick once it is offered, else the
// run's recorded source (the POST then omits baseBranch and the server uses it).
function shipItChosenBase(modal, record) {
  return modal.querySelector('.shipit-base-wrap').hidden
    ? (record.sourceBranch || '') : modal.querySelector('.shipit-base-branch').value;
}

// Fill the base-branch pick: the group "This chain" (root first, ending with the
// direct source) when the run is part of a chain — a lone source is a bare option —
// then the base remote's other branches. Keeps the current pick when it is still
// offered, else `fallback` (the server's defaultBase), else the first option.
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

// The Into label names the base remote's PR host ("Into (Azure DevOps)"). The hint
// under the selects says why that host cannot open the PR (no credential, or an Azure
// cross-repo PR), else names the cross-repo head when the two remotes point at different
// repositories ("me:branch → up/repo main"); empty otherwise. Pure, so the single modal
// and each workspace row share it.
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

// s4: Ship it's Watch PR starts from the project's 'Watch new pull requests' (cascade id watchNewPrs, default off).
// Anything but a clear true is off: an unregistered project (404), a workspace key, a network error.
export async function shipItWatchDefault(projectKey) {
  if (!projectKey || String(projectKey).startsWith('workspaces/')) return false;
  const { ok, data } = await jsonResult('GET', `/api/projects/${encodeURIComponent(projectKey)}/settings`);
  return ok && data.effective?.watchNewPrs?.value === true;
}

// Generate in flight: the button is disabled and says so, Stop shows, the
// textarea is read-only so nothing typed meanwhile is overwritten by the draft, and
// the field wears the shimmer veil (.is-generating) that also swallows clicks.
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

// The autoGeneratePrDescription setting, read fresh on each open (false when it cannot be read).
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

  // One-shot "open the Ship it? modal on arrival" intent, consumed by
  // openHistDetail unconditionally so it can never strand across visits.
  let pendingShipIt = null;   // { id, projectKey, memberPrs? } | null — memberPrs: workspace click-time { [memberKey]: pr|null }

  // --- "Ship it?" confirm modal + the detail header's PR control ---------------
  // `pendingShipIt` is declared with histDetailState above — the list card's
  // Create-PR path is its only writer, openHistDetail its only consumer.

  // Teardown handle for the OPEN ship-it modal (null when closed). closeHistDetail
  // calls through it: the modal is a top-level overlay, not a child of the detail
  // screen, so emptying #hist-detail would otherwise leave a full-screen overlay
  // (still the pop-up on top, owning Escape) over the LIST — after which the
  // double-open guard below makes Create PR permanently dead.
  let shipItClose = null;
  function closeShipItModal() { if (shipItClose) shipItClose(); }

  /** The Create PR dialog's title, its aria-label and its confirm say the same words (docs/design-system.md, PR controls). */
  function setShipItLabel(modal, label) {
    modal.setAttribute('aria-label', label);
    modal.querySelector('.shipit-title').textContent = label;
    setCtaContent(modal.querySelector('.shipit-ok'), 'pr-create', label);
  }

  // Per-open generation for the remotes fetch. Cancel stays live while the remotes
  // load, so a response can land after the modal was closed and re-opened for a NEWER
  // generation; it must not repopulate selects it does not own. Same guard as
  // populateBranchSelect's `_branchGen`.
  let shipItRemotesGen = 0;

  // Load the project's remotes into the two selects, and the base-branch choices into
  // the Into zone's pick. `isClosed` reports whether this generation's modal was already
  // torn down. On any failure (network, non-2xx, or a body without a `remotes` array —
  // safeJson answers `{}` for an unparseable body and the UI test harness answers
  // un-armed URLs with a generic config payload) the block stays hidden and the POST
  // simply omits the fields (the server applies its defaults). The base-branch pick
  // needs only the chain, which a failed remote list still carries; without it the
  // plain source text stays and the POST omits baseBranch.
  async function loadShipItRemotes(modal, record, gen, isClosed, guard) {
    const box = modal.querySelector('.shipit-remotes');
    const pushSel = modal.querySelector('.shipit-push-remote');
    const baseSel = modal.querySelector('.shipit-base-remote');
    const branchWrap = modal.querySelector('.shipit-base-wrap');
    const branchSel = modal.querySelector('.shipit-base-branch');
    box.hidden = true;
    modal._remotes = [];
    guard.fill(() => { for (const sel of [pushSel, baseSel, branchSel]) sel.innerHTML = ''; });   // what the last run's dialog left
    branchWrap.hidden = true;
    setShipItRemotesDisabled(modal, true);
    modal.querySelector('#shipit-into-label').textContent = 'Into';   // a previous run's host suffix never carries over
    paintShipItInto(modal);                                            // nothing loaded yet: an empty Into hides
    modal.querySelector('.shipit-remotes-hint').textContent = '';
    const closes = modal.querySelector('.shipit-closes');
    closes.hidden = true; closes.textContent = '';
    // The modal is reused, so the base-moved note from a previous open goes first.
    const baseWarn = modal.querySelector('#shipit-base-warn');
    if (baseWarn) { baseWarn.hidden = true; baseWarn.textContent = ''; }
    const qs = new URLSearchParams({ id: record.id });
    if (record.projectKey) qs.set('projectKey', record.projectKey);   // server prefers the key
    if (record.projectDir) qs.set('projectDir', record.projectDir);   // deep-link stubs may lack it
    try {
      const { ok, data } = await jsonResult('GET', `/api/pr/remotes?${qs}`);
      if (gen !== shipItRemotesGen || isClosed()) return;              // stale: cancelled or re-opened since
      guard.fill(() => paintShipItRemotes(modal, record, { ok, data }, { box, pushSel, baseSel, branchWrap, branchSel, closes, baseWarn }));
    } catch {
      /* remotes unavailable: block stays hidden, POST omits the fields */
    }
  }

  /** The remotes' answer, drawn: the picks and what hangs on them. */
  function paintShipItRemotes(modal, record, { ok, data }, { box, pushSel, baseSel, branchWrap, branchSel, closes, baseWarn }) {
    if (modal._releaseRow && data && data.release) modal._releaseRow.setHint(data.release);   // Shaper s4
    // The run's GitHub issue source: merging the PR closes it (the server adds the Closes line).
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
    // Hidden still means "no remotes loaded" (the POST sends the remotes whenever it shows); one remote shows only
    // the branch, so the remote fields inside it show from two up.
    box.hidden = !remotes.length;
    const many = remotes.length > 1;
    modal.querySelector('.shipit-base-remote-field').hidden = !many;
    modal.querySelector('.shipit-push-field').hidden = !many;
    modal.querySelector('.shipit-into-row').dataset.cols = many ? '2' : '1';
    // The base remote's branches come with the list (one per remote), so a switch
    // of the base remote re-lists them without a fetch of its own.
    const byRemote = data.branches && typeof data.branches === 'object' ? data.branches : {};
    const paintBranches = () => fillShipItBaseSelect(branchSel, chain, box.hidden ? null : baseSel.value,
      box.hidden ? [] : names(byRemote[baseSel.value]), data.defaultBase);
    if (chain.length) {
      paintBranches();
      branchWrap.hidden = false;
      modal.querySelector('.shipit-base').textContent = '';
    }
    paintShipItInto(modal);
    const paintBaseCheck = () => modal._paintShipBase?.();   // the pick may name another base now
    paintBaseCheck();
    // Confirm may already have been pressed (okBtn disabled = POST in flight, sent
    // without the fields): paint the list, but keep it locked until that POST settles.
    setShipItRemotesDisabled(modal, modal.querySelector('.shipit-ok').disabled);
    // Warn (never block) when the base gained commits on the remote since the run started.
    const bs = data.baseStatus && typeof data.baseStatus === 'object' ? data.baseStatus : null;
    const paintBaseWarn = () => {
      if (!baseWarn) return;
      // A base the base remote does not have (a run started from a local-only branch) cannot take a PR.
      const pick = shipItChosenBase(modal, record);
      if (!box.hidden && pick && Array.isArray(byRemote[baseSel.value]) && !byRemote[baseSel.value].includes(pick)) {
        baseWarn.hidden = false;
        baseWarn.textContent = `${pick} is not on ${baseSel.value}. Push it there first, or pick a base branch that is.`;
        return;
      }
      const n = bs && Number(bs.movedSinceRun);
      // Measured on bs.remote: a PR into another remote's copy of the same branch name says nothing.
      const sameRemote = box.hidden || !baseSel.value || baseSel.value === (bs && bs.remote ? bs.remote : 'origin');
      const on = !!(bs && n > 0 && bs.base && sameRemote && shipItChosenBase(modal, record) === bs.base);
      baseWarn.hidden = !on;
      baseWarn.textContent = on ? `${bs.remote || 'origin'}/${bs.base} has ${n} new commit${n === 1 ? '' : 's'} since this run started. The PR may need an update.` : '';
    };
    const paintHint = () => paintShipItRemotesHint(modal, remotes, record);
    paintHint();
    paintBaseWarn();
    // Property assignment, not addEventListener: re-runs per open without stacking.
    pushSel.onchange = paintHint;
    const targetChanged = () => modal._shipTargetChanged?.();   // a draft written for the old target (openShipItModal)
    baseSel.onchange = () => { if (chain.length) paintBranches(); paintHint(); paintBaseWarn(); paintBaseCheck(); targetChanged(); };
    branchSel.onchange = () => { paintHint(); paintBaseWarn(); paintBaseCheck(); targetChanged(); };
  }

  // The PR description block is one reused DOM node like the rest of the modal:
  // every open starts it empty, on the Write tab, idle, with no error.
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

  /**
   * The Ship it dialog for a run the chat names by ids alone — the
   * pull-request card (with its ask link, so POST /api/pr flips the card to applied) or a run card (no link). Finds the
   * History row (loading the list once when this tab has not), reads the saved detail and opens the
   * SAME dialog the History page opens, over the current page — once History knows the run's pull requests (it looks them
   * up after the list loads; until then "no PR" is a guess, and a merged run would get a second one). Settles when the
   * dialog closes.
   * @param {{pipelineId?:string, id?:string, projectKey?:string, workspaceId?:string}} ref
   * @param {{askThreadId:string, askCardId:string}|null} [link]
   * @returns {Promise<{opened:boolean, url?:string, error?:string}>} opened = a PR was created or linked
   */
  async function openShipItFor(ref = {}, link = null) {
    const id = ref && (ref.pipelineId || ref.id);
    const projectKey = ref && ref.workspaceId ? `workspaces/${ref.workspaceId}` : ref && ref.projectKey;
    if (!id || !projectKey) return { opened: false, error: 'This run has no project to create a PR in.' };
    const rowOf = () => (deps.historyCache.historyAll || []).find((r) => r && r.id === id && r.projectKey === projectKey) || null;
    // Off the Runs views no History refresh runs (pipelines-changed and finishRun reload only there), so a row loaded while
    // the run ran stays stale on the Chat page — a workspace row's members read affected:false until the run ends. Reload
    // unless the row is already finished and shippable.
    const r0 = rowOf();
    if (!r0 || !RD_TERMINAL.includes(String(r0.status || '').toLowerCase()) || !histCanShip(r0)) await loadHistoryView({ force: true });
    // `pr` (a workspace row's members' too) is undefined until History's PR lookup lands (history-pr frames, or "none"
    // once HISTORY_PR_TIMEOUT_MS passes): wait for it, as History's own Create PR control does (paintHdPr).
    const pending = (r) => r.pr === undefined || (hasWsMembers(r) && wsPrPending(r));
    let record = rowOf();
    for (const t0 = Date.now(); record && pending(record) && Date.now() - t0 < HISTORY_PR_TIMEOUT_MS + 1000;) {
      await new Promise((r) => setTimeout(r, 100));
      record = rowOf();                                      // loadHistoryView replaces historyAll
    }
    if (!record) {
      // A History list that failed to load says so (the Runs list's own words), not that the run is missing.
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
    if (!modal.classList.contains('hidden')) return false;  // double-open guard: a second open
                                                            // would stack a second onOk -> two POSTs
    resetGroupShip(modal);                                  // one ship flow: a feature's or a chain's zone from the last open
    modal.dataset.pipelineId = String((record && record.id) || '');   // whose dialog this is (its repaint checks it)
    if (record.target === 'workspace') return openShipItWsModal(record, data, { link, onClose });
    modal.querySelector('#shipit-repos').hidden = true;   // a previous workspace open may have shown it
    const q = (sel) => modal.querySelector(sel);
    // A previous workspace open hid Into and the title field and relabelled the PR zone.
    q('.shipit-into').hidden = false;
    q('.shipit-title-input').hidden = false;
    q('#shipit-pr-label').textContent = 'Title and description';
    q('.shipit-base').textContent = record.sourceBranch || '';
    paintShipItInto(modal);
    // The local conflict check before a PR exists (the forge pill takes over once one does). Re-run by
    // loadShipItRemotes when the base pick appears or changes. The newer of the detail's and the row's check, as the
    // History detail reads it; one that may be out of date is redone quietly (shipItBaseRecheck).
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
    q('.shipit-draft-input').checked = false;          // draft is opt-in per ship, never remembered
    // s4: Watch PR starts unchecked and turns on when the project's setting answers true (below, after the guard).
    // A pick the user makes first wins.
    const watchIn = q('.shipit-watch-input');
    watchIn.checked = false;
    let watchTouched = false;
    watchIn.onchange = () => { watchTouched = true; };   // a property, not a listener: each open replaces the last
    // Shaper s4: the release row, opt-in per ship and never remembered (like draft); its hint comes with the remotes.
    const relSlot = q('.shipit-release');
    const relRow = relSlot ? renderReleaseRow(document, null) : null;
    if (relSlot) { relSlot.hidden = false; relSlot.replaceChildren(relRow.el); }
    modal._releaseRow = relRow;
    const okBtn = q('.shipit-ok');
    const cancelBtn = q('.shipit-cancel');
    okBtn.disabled = false; setShipItLabel(modal, CREATE_PR_LABEL);
    cancelBtn.disabled = false;                       // a previous open may have parked it mid-POST
    modal.classList.remove('hidden');
    okBtn.focus();
    // The double-open guard above already returned for a second open, so the
    // generation only advances for a real one.
    const gen = ++shipItRemotesGen;

    // `closed` is load-bearing, not defensive noise. Cancel and Escape wait for the PR POST's answer (the
    // Stop dialog's rule), but closeShipItModal — leaving the detail screen, a detail->detail hop — can still
    // tear the modal down while it is in flight, and a new open then attaches a SECOND generation of
    // listeners. When the first fetch settles, a non-idempotent `done()` would hide the fresh modal, null out
    // the NEW generation's `shipItClose` handle and leave its listeners attached — after which every further
    // open stacks another `onOk`, i.e. one click = N POSTs.
    let closed = false;
    let posting = false;                              // the PR POST is out
    // The in-flight Generate request (null when idle). Stop and done() abort
    // it; its handler acts only while it is still THIS open's current request.
    let genCtl = null;
    let genAsked = false;                             // the person pressed Generate for the draft in flight
    // The draft describes the diff against one target (base remote + base branch): the target of the request in
    // flight, and the last draft that landed with the target it was written for (null until one does).
    let genTarget = null;
    let draft = null;
    let shipped = null;                                // {opened:true, url?} once a PR opened
    const done = () => {
      if (closed) return;                              // idempotent: only the first call acts
      closed = true;
      if (genCtl) { genCtl.abort(); genCtl = null; }
      modal.classList.add('hidden');
      if (shipItClose === done) shipItClose = null;    // never clobber a newer generation's handle
      if (modal._shipTargetChanged === onTargetChange) modal._shipTargetChanged = null;
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      descBox.removeEventListener('click', onDescClick);
      // the opener waits for this close (openShipItFor).
      if (typeof onClose === 'function') { try { onClose(shipped || { opened: false }); } catch { /* a caller's bug never keeps the dialog open */ } }
    };
    shipItClose = done;
    const descBox = q('.shipit-desc');
    const descInput = q('.shipit-desc-input');
    const descErr = q('.shipit-desc-err');
    // A form: a backdrop click never closes it; Escape asks once the description or a pick changed (what the
    // remotes fetch fills in afterwards is not a change). Cancel closes at once.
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
    // Another base remote or base branch (loadShipItRemotes calls this after its repaint): the draft was written for
    // the old target's diff. One in flight starts again; one that landed and nobody edited is drafted again, without
    // asking. The user's own words, an edited draft or no draft at all stay as they are.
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
    // auto: the autoGeneratePrDescription setting's draft on open, and the re-draft for another target (onTargetChange).
    // It never asks to replace (the callers only start it over an empty description or the dialog's own unedited draft)
    // and its text becomes the guard's baseline: a draft nobody touched is not a change for Escape to ask about.
    // asked: the person pressed Generate for this draft, so it is theirs, also when another target starts it again.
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
        if (baseRemote) payload.baseRemote = baseRemote.name;   // with the branch: the target whose diff is described
        if (baseRemote && (baseRemote.forge === 'azure' || baseRemote.forge === 'bitbucket' || baseRemote.forge === 'bitbucket-server')) payload.forge = baseRemote.forge;
      }
      const target = shipTarget();
      genTarget = target;
      try {
        const { ok, status, data: dd } = await jsonResult('POST', '/api/pr/describe', payload, { signal: ctl.signal });
        if (closed || genCtl !== ctl) return;          // stopped, closed or re-opened since
        if (!ok) throw new Error(refusalText(status, dd, 'GET'));   // a draft stores nothing
        if (typeof dd.body !== 'string' || !dd.body.trim()) throw new Error('the model returned no description');
        const put = () => { descInput.value = dd.body; };
        if (asked) put(); else guard.fill(put);
        draft = { text: descInput.value, target };       // read back: the textarea's own line endings
        if (!q('.shipit-desc-preview').hidden) setMdEditMode(descBox, true);   // repaint an open Preview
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
      // Shaper s4: first, so an invalid version returns with nothing to undo (the row shows why).
      const rel = modal._releaseRow ? modal._releaseRow.check() : { ok: true, value: null };
      if (!rel.ok) return;
      okBtn.disabled = true;
      posting = true;
      cancelBtn.disabled = true;
      setCtaContent(okBtn, 'pr-create', CREATING_PR);
      setShipItRemotesDisabled(modal, true);
      cardAlert(card, null);
      const payload = { projectDir: record.projectDir || null, projectKey: record.projectKey, id: record.id };
      // the chat's pull-request card this dialog was opened from (POST /api/pr applies it). Absent → no keys.
      if (link) { payload.askThreadId = link.askThreadId; payload.askCardId = link.askCardId; }
      if (!q('.shipit-remotes').hidden) {
        payload.pushRemote = q('.shipit-push-remote').value;
        payload.baseRemote = q('.shipit-base-remote').value;
      }
      if (!q('.shipit-base-wrap').hidden) payload.baseBranch = q('.shipit-base-branch').value;
      // The description as it reads NOW; blank sends nothing (the PR body is the title).
      const description = descInput.value;
      if (description.trim()) payload.body = description;
      // Draft only when ticked; unticked sends nothing (the server's default is not a draft).
      if (q('.shipit-draft-input').checked) payload.draft = true;
      if (q('.shipit-watch-input').checked) payload.watch = true;
      if (rel.value) payload.release = rel.value;      // a collapsed row sends nothing
      // The title only when it was edited: an untouched field keeps the payload (and the PR) as before.
      const title = q('.shipit-title-input').value.trim();
      if (title && title !== String(record.title || '').trim()) payload.title = title;
      try {
        const dd = await jsonFetch('POST', '/api/pr', payload);
        const pr = { state: 'OPEN', url: dd.url || '#', number: null };
        record.pr = pr;
        shipped = { opened: true, ...(dd.url ? { url: dd.url } : {}) };
        posting = false;
        done();
        // Keep the model row in step — list<->detail hops deliberately do NOT reload, so
        // without this a later reopen would offer "Create PR" again for a run that already
        // has an OPEN PR, firing a second POST /api/pr. patchHistoryPr updates the row (the
        // Runs row then reads "In review") and — through hdSyncPr — repaints the detail
        // control too; the explicit detail paint below stays.
        patchHistoryPr({ projectKey: record.projectKey, id: record.id, pr });
        // Only THIS run's open detail (the dialog also opens from the chat, over any page).
        const screen = hdShowsRun(record) ? deps.histDetailState.screen : null;
        if (screen) {
          paintHdPr(screen, record, deps.histDetailState.data);
          paintHdHeaderMeta(screen, record, deps.histDetailState.data);
          paintHdAfter(screen, record, deps.histDetailState.data);
          void paintHdSavePreset(screen, deps.histDetailState.data);
          const mergeEl = screen.querySelector('.hist-merge');
          if (mergeEl) {
            setMergePill(mergeEl, dd.mergeable, mergePillOwner(record));
            // GitHub computes mergeability asynchronously; re-check once so the
            // "checking…" pill never sticks.
            if (String(dd.mergeable || 'UNKNOWN').toUpperCase() === 'UNKNOWN') {
              scheduleMergeRecheck(mergeEl, { projectDir: record.projectDir || null, projectKey: record.projectKey, id: record.id }, mergePillOwner(record));
            }
          }
        }
      } catch (e2) {
        posting = false;
        // The user navigated away while this POST was in flight and a new
        // generation may already own the modal — do not re-enable its button or
        // stamp a stale error onto it.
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
    // Settings › Runs › Pull requests: draft the description once the base and forge picks are known. Not over words
    // the user typed meanwhile, and not for a dialog closed or re-opened since.
    const autoDraft = shipItAutoDraftOn();
    loadShipItRemotes(modal, record, gen, () => closed, guard).then(async () => {
      if (closed) return;
      if (!(await autoDraft) || closed || gen !== shipItRemotesGen || genCtl || descInput.value.trim()) return;
      void generate({ auto: true });
    });
    shipItWatchDefault(record.projectKey).then((on) => {
      if (!on || closed || watchTouched || gen !== shipItRemotesGen) return;
      guard.fill(() => { watchIn.checked = true; });     // the setting is the starting point, not a change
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
