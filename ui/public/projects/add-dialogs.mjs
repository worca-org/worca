// ui/public/projects/add-dialogs.mjs — adding a project: an existing folder, a new one or a clone, and the dialog that turns git on or
// sets a remote for a project already here.
import {
  CHAT_SOURCE_BRANCH_INFO, CHAT_SOURCE_BRANCH_LABELS, CHAT_SOURCE_BRANCH_MODES, CHAT_SOURCE_BRANCH_SETTING, DEFAULT_CHAT_SOURCE_BRANCH,
} from '../../../src/shared/chat-source-branch.mjs';
import { jsonFetch, jsonResult, refusalText } from '../http.mjs';
import { kindChip } from '../run-kind.mjs';
import { notify } from '../feedback.mjs';
import { paintProjectAddForBox, projectAddModeForBox } from '../worca-box.mjs';
import { guardModal } from '../modal-guard.mjs';
import { GIT_DIALOG, gitDoneMessage } from '../project-git.mjs';
import { gitOn, onGitChange as onGitFlip, refreshGit } from '../git-gate.mjs';
import { defaultAddMode, detectModel, PROBE_DEBOUNCE_MS } from '../project-add.mjs';
import { cssEscape } from '../page-util.mjs';
import { LAST_PROJECT_KEY } from './folder-browser.mjs';

// Thin wrapper over the native picker endpoint; never throws. `multiple` asks for a
// multi-select dialog where the OS has one (the reply then also carries `paths`).
export async function pickFolder(purpose = 'project', { multiple = false } = {}) {
  const { status, data } = await jsonResult('POST', '/api/fs/pick-folder', multiple ? { purpose, multiple: true } : { purpose });
  return status ? data : { status: 'unsupported' };   // {status:'picked',path,paths?} | {status:'canceled'} | {status:'unsupported'} | {status:'busy'}
}

// Every folder a 'picked' reply names: `paths` from a multi-select dialog, else the one `path`.
export function pickedPaths(data) {
  if (data && Array.isArray(data.paths) && data.paths.length) return data.paths.filter((p) => typeof p === 'string' && p);
  return data && typeof data.path === 'string' && data.path ? [data.path] : [];
}

// One picked folder goes to the caller's single-folder form; several go to the review list.
export function routePickedFolders(paths, { single, many }) {
  const list = [...new Set((paths || []).filter(Boolean))];
  if (list.length === 1) single(list[0]);
  else if (list.length > 1) many(list);
}

/** The folder name worca will use for a clone URL (planClone's rule), or '' when the URL does not name one repository.
 *  "https://github.com/acme/api(.git)" -> "api"; "https://dev.azure.com/acme/Shop/_git/My%20Repo(.git)" -> "My-Repo". */
function repoNameFromUrl(url) {
  const s = String(url || '').trim();
  // [org@]dev.azure.com/org[/project]/_git/repo, org.visualstudio.com[/DefaultCollection][/project]/_git/repo
  const az = /^https:\/\/(?:[^@/\s]+@)?(?:dev\.azure\.com\/[^/\s]+|[^/\s]+\.visualstudio\.com(?:\/defaultcollection)?)(?:\/[^/\s]+)?\/_git\/([^/\s?#]+?)(?:\.git)?\/?$/i.exec(s);
  if (az) {
    let n; try { n = decodeURIComponent(az[1]); } catch { n = az[1]; }
    // the same fold as planClone's folderFrom (src/core/clone-project.mjs)
    return n.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 100);
  }
  const m = /^https:\/\/[^/\s]+\/[^/\s]+\/([^/\s?#]+?)(?:\.git)?\/?$/i.exec(s);
  return m ? m[1] : '';
}

export function createAddDialogs({ host: el, deps }) {
  const {
    state, localStorage, projectByKey, renderProjectOptions, setProjectsMsg, refreshSyncChips, renderProjectsList,
    paintProjHeader, refreshProjOverview, basenameOf, wsIcon, openProjectBulkModal, onProjectsBulkDone,
    openFolderBrowser,
  } = deps;

  // ---- Add project (the dialog first: a folder, picked or typed, or a clone) --------
  // NOTE: kind may be 'err' (maps to the existing .hint.err rule) or omitted.
  // Informational hints pass NO kind (default neutral .hint styling): 'warn' is
  // amber, and amber says that something needs the person.
  function setProjAddMsg(text, kind) {
    if (!el.projAddMsg) return;
    el.projAddMsg.textContent = text || '';
    el.projAddMsg.className = 'hint' + (kind ? ' ' + kind : '');
  }

  // A request this dialog sent is out (Add, or the clone's start): until it answers, its Cancel is
  // disabled and Escape does nothing (modal-guard `busy` — the Stop dialog's rule).
  let projAddBusy = false;
  // The "Cloning in the background" note a Hide raised; the clone's own result closes it.
  let cloneHideToast = null;

  // ---- Use git / Link remote (POST /api/projects/:key/git-init) ----
  let projGitTarget = null;   // { key, action, opener } while the dialog is open; opener re-queries the button
  let projGitBusy = false;
  const projGitGuard = el.projectGitModal ? guardModal(el.projectGitModal, {
    kind: 'form',
    close: () => closeProjectGitModal(),
    busy: () => projGitBusy,
  }) : null;

  function setProjGitMsg(text, kind) {
    el.projGitMsg.textContent = text || '';
    el.projGitMsg.className = 'hint' + (kind ? ' ' + kind : '');
  }

  function openProjectGitModal(key, action, opener) {
    const copy = GIT_DIALOG[action];
    if (!copy || !el.projectGitModal || !projectByKey(key)) return;
    projGitTarget = { key, action, opener };
    el.projGitTitle.textContent = copy.title;
    el.projGitLead.textContent = copy.lead;
    el.projGitUrlOpt.hidden = !copy.optional;
    el.projGitUrl.value = '';
    el.projGitSave.textContent = copy.save;
    setProjGitMsg('');
    el.projectGitModal.classList.remove('hidden');
    projGitGuard?.opened();
    el.projGitUrl.focus();
  }

  function closeProjectGitModal({ refocus = true } = {}) {
    el.projectGitModal.classList.add('hidden');
    const t = projGitTarget;
    projGitTarget = null;
    const back = refocus && t && typeof t.opener === 'function' ? t.opener() : null;
    if (back) back.focus({ preventScroll: true });
  }

  async function saveProjectGit() {
    const t = projGitTarget;
    if (!t || projGitBusy) return;
    const copy = GIT_DIALOG[t.action];
    const url = el.projGitUrl.value.trim();
    if (!url && !copy.optional) { setProjGitMsg('Remote URL is required.', 'err'); el.projGitUrl.focus(); return; }
    projGitBusy = true;
    el.projGitSave.disabled = true;   // focus is in the URL field or on Save; either way it goes back to the field below
    setProjGitMsg(copy.busy);
    let data = null;
    try {
      data = await jsonFetch('POST', `/api/projects/${encodeURIComponent(t.key)}/git-init`, url ? { remoteUrl: url } : {});
    } catch (e) {
      setProjGitMsg(e.message, 'err');
    } finally {
      projGitBusy = false;
      el.projGitSave.disabled = false;
    }
    if (!data) { el.projGitUrl.focus(); return; }
    closeProjectGitModal({ refocus: false });
    afterProjectGit(t, data);
  }

  /** Repaint after Use git / Link remote: the list, the New-run select and an open page, then focus a control that stays. */
  function afterProjectGit(t, data) {
    if (Array.isArray(data.projects)) state.projects = data.projects;
    delete state.syncChips[t.key];   // the old block (no remote, folder) must not drive Link remote; the refresh brings the new one
    deps.syncChipsAwait.add(t.key);        // the Branch card reads "checking…" until that refresh lands (not the folder's "No remote")
    renderProjectsList();             // rebuilds the row
    refreshSyncChips();               // coalesced by its own timer when renderProjectsList already asked
    renderProjectOptions(localStorage.getItem(LAST_PROJECT_KEY) || '');
    const p = projectByKey(t.key);
    setProjectsMsg(gitDoneMessage(t.action, p ? p.name : '', data.remote), 'ok');
    const page = deps.projDetail && deps.projDetail.key === t.key ? deps.projDetail.screen : null;
    if (page && p) { paintProjHeader(page, p); refreshProjOverview(); }
    const next = page ? page.querySelector('.pd-new')
      : document.querySelector(`#projects-list .pl-item[data-key="${cssEscape(t.key)}"] .pl-row`);
    next?.focus({ preventScroll: true });
  }

  // A form: a backdrop click never closes it. Escape asks first once something was typed or picked here — except while a
  // clone runs and no name or path waits on the other tabs: its own fields are locked and its work goes on, so nothing is lost.
  const projAddGuard = el.projectAddModal ? guardModal(el.projectAddModal, {
    kind: 'form',
    close: () => dismissProjectAdd(),
    busy: () => projAddBusy,
    isDirty: () => projAddGuard.changed() && !(cloneFollow && !waitsBesideClone()),
  }) : null;
  // Something for a project of another tab, while a clone runs.
  const waitsBesideClone = () => !!(el.projAddName.value.trim() || el.projAddPath.value.trim())
    || ![cloneFollow.source, DEFAULT_CHAT_SOURCE_BRANCH].includes(projAddSourceBranchPick());

  function openProjectAddModal(path, { mode = 'folder', onAdded = null } = {}) {
    void refreshGit().then((on) => { if (!on && projAddMode === 'clone' && !cloneFollow) setProjAddMode('folder'); });
    el.projAddPath.value = path || '';
    el.projAddName.value = path ? basenameOf(path) : '';
    el.projAddGit.checked = mode === 'new' && gitOn();
    projAddAutoName = el.projAddName.value;
    el.projAddDetect.replaceChildren();
    el.projAddDetect.hidden = true;
    projAddAction = null; if (el.projAddRoot) el.projAddRoot.hidden = true;
    el.projAddLocation.value = '';
    el.projAddLocation.title = '';
    projAddProbed = null;
    projAddProbedVcs = null;
    resetProjAddSourceBranch();
    // A clone still running from an earlier open is not this open's: its project is never reported to onAdded.
    projAddOnAdded = typeof onAdded === 'function' && !cloneFollow ? onAdded : null;
    if (cloneFollow) cloneFollow.source = DEFAULT_CHAT_SOURCE_BRANCH;   // what is picked from here on is not that clone's
    clearCloneFields();
    el.projectAddModal.classList.remove('hidden');
    projAddGuard?.opened();                    // what the open filled in (a picked folder) is the starting point
    // A clone started here earlier still runs in the background. With a folder to add, open on Folder (the
    // Folder tab works during a clone); with none, the Clone tab shows the progress.
    if (cloneFollow) {
      setProjAddMode(path ? 'folder' : 'clone');
      if (path) {
        setProjAddMsg(`Still cloning ${cloneFollow.url}. A notification says when it is done.`);
        el.projAddName.focus();
        el.projAddName.select();
      }
      return;
    }
    setProjAddMode(mode);
    // Informational hint only when there is no path (manual-entry fallback);
    // neutral default .hint styling, not the amber .hint.warn.
    if (mode === 'folder') {
      el.projAddName.focus();
      el.projAddName.select();
    }
  }

  // ---- Add project: the New / Folder / Clone from URL tabs --------------------------
  let projAddMode = 'new';
  let projAddOnAdded = null;   // onAdded(project) of this open of the dialog; closing drops it
  let projAddRefused = false;  // the live check refused: Create project / Add project stay disabled
  let projAddSeq = 0;          // the live check's sequence: a stale answer is dropped
  let projAddTimer = null;
  let projAddProbed = null;    // the folder path the probe last answered for: Folder's Add waits for it
  let projAddProbedVcs = null; // the probed folder's vcs ('git' | 'none' | null), as the detect row shows it
  let projAddAutoName = '';   // the Name the Folder path proposed: a name typed over it is the user's and stays
  let projAddAction = null;   // the Folder pane's Add <root> / Open <name> action, or null

  function setProjAddMode(mode) {
    mode = projectAddModeForBox(mode);         // the hardened box adds by clone only (worca-box.mjs)
    paintProjectAddForBox(el.projectAddModal);
    const prev = projAddMode;
    // A clone already running keeps its tab (its progress line) even when git went missing meanwhile.
    projAddMode = mode === 'clone' && el.projAddClonePane && (gitOn() || cloneFollow) ? 'clone' : mode === 'folder' ? 'folder' : 'new';
    if (projAddMode !== prev) el.projAddGit.checked = prev === 'new' && gitOn();   // a pick of Use git ends with its tab
    // The tab's own default, and where it puts the Name field, are no edit.
    projAddGuard?.fill(() => {
      // Use git starts on for a new project (runs get branches and PRs); a folder that exists is never turned into a repo unasked.
      if (projAddMode !== prev) el.projAddGit.checked = projAddMode === 'new' && gitOn();
      // Folder asks where first, then proposes the name from it; New names first, which fills Location.
      if (projAddMode === 'folder') el.projAddFolderPane.after(el.projAddNameField); else el.projAddNewPane.before(el.projAddNameField);
    });
    if (!el.projAddTabs) return;
    for (const t of el.projAddTabs.querySelectorAll('.md-tab')) t.setAttribute('aria-selected', String(t.dataset.mode === projAddMode));
    const isNew = projAddMode === 'new';
    const isFolder = projAddMode === 'folder';
    const isClone = projAddMode === 'clone';
    el.projAddNameField.hidden = isClone;
    el.projAddNewPane.hidden = !isNew;
    el.projAddFolderPane.hidden = !isFolder;
    el.projAddClonePane.hidden = !isClone;
    el.projAddGitRow.hidden = !isNew;          // Folder shows it from the detect row
    syncProjAddSourceBranch();
    el.projAddSave.textContent = isNew ? 'Create project' : isClone ? 'Clone and add' : 'Add project';
    setProjAddMsg(isClone && cloneFollow ? `Cloning ${cloneFollow.url} …` : '');
    setProjAddRefused(false);                  // also syncs the controls (a running clone locks the Clone tab)
    projAddProbed = null;                      // the refusal is cleared: Folder's Add waits for the re-check again
    if (isClone) { if (!cloneFollow) el.projCloneUrl.focus(); } else if (isFolder && !el.projAddPath.value.trim()) el.projAddPath.focus(); else el.projAddName.focus();
    if (isNew || (isFolder && el.projAddPath.value.trim())) scheduleProjAddCheck(0);
  }

  function setProjAddRefused(on) {
    projAddRefused = !!on;
    syncProjAddControls();
    // The detect row names the refusal only on Folder: it keeps its chips while another segment shows.
    const byDetect = projAddMode === 'folder' && !el.projAddDetect.hidden;
    if (projAddRefused) el.projAddSave.setAttribute('aria-describedby', byDetect ? 'proj-add-detect' : 'proj-add-msg');
    else el.projAddSave.removeAttribute('aria-describedby');
    if (projAddRefused && projAddMode === 'folder') el.projAddPath.setAttribute('aria-invalid', 'true');
    else el.projAddPath.removeAttribute('aria-invalid');
  }

  /** Use git rides the request only while its row shows and git is here. */
  function projAddGitOn() {
    return !el.projAddGitRow.hidden && gitOn() && el.projAddGit.checked;
  }

  /** Chat runs: source branch shows only for a project that will use git: a clone, Use git on, or a folder that is a
   *  repository. Like the Use git row, git missing hides it (data-needs-git). */
  function syncProjAddSourceBranch() {
    if (!el.projAddSourceBranchField) return;
    el.projAddSourceBranchField.hidden = !(projAddMode === 'clone' || projAddGitOn() || (projAddMode === 'folder' && projAddProbedVcs === 'git'));
  }

  /** The pick as a request field: only while the field shows, and only when it differs from the default, so a project
   *  added without a pick keeps no value of its own. */
  function projAddSourceBranchBody() {
    if (!el.projAddSourceBranchField || el.projAddSourceBranchField.hidden || !gitOn()) return {};
    const value = el.projAddSourceBranch.value;
    if (value === DEFAULT_CHAT_SOURCE_BRANCH) return {};
    return value === 'fixed' ? { chatSourceBranch: value, chatSourceBranchFixed: el.projAddFixedBranch.value.trim() } : { chatSourceBranch: value };
  }

  function resetProjAddSourceBranch() {
    if (el.projAddSourceBranch) el.projAddSourceBranch.value = DEFAULT_CHAT_SOURCE_BRANCH;
    if (el.projAddFixedBranch) { el.projAddFixedBranch.value = ''; el.projAddFixedBranch.hidden = true; }
  }
  const projAddSourceBranchPick = () => (el.projAddSourceBranch.value === 'fixed' ? `fixed ${el.projAddFixedBranch.value.trim()}` : el.projAddSourceBranch.value);

  /** The field's words, from the shared module (the HTML shell is empty). */
  function fillProjAddSourceBranch() {
    const field = el.projAddSourceBranchField;
    if (!field) return;
    field.querySelector('label').textContent = CHAT_SOURCE_BRANCH_SETTING;
    field.querySelector('.hint').textContent = CHAT_SOURCE_BRANCH_INFO;
    el.projAddSourceBranch.replaceChildren(...CHAT_SOURCE_BRANCH_MODES.map((m) => {
      const opt = document.createElement('option');
      opt.value = m; opt.textContent = CHAT_SOURCE_BRANCH_LABELS[m];
      return opt;
    }));
    el.projAddSourceBranch.value = DEFAULT_CHAT_SOURCE_BRANCH;
    // Fixed branch: a name field beside the select (a new or cloned project has no branches to list yet).
    el.projAddSourceBranch.addEventListener('change', () => { el.projAddFixedBranch.hidden = el.projAddSourceBranch.value !== 'fixed'; });
  }

  function scheduleProjAddCheck(ms = PROBE_DEBOUNCE_MS) {
    clearTimeout(projAddTimer);
    const seq = ++projAddSeq;
    projAddTimer = setTimeout(() => { projAddTimer = null; void runProjAddCheck(seq); }, ms);
  }

  /** Drop the pending live check and any answer still in flight: a save, a close or a clone's own line wins. */
  function cancelProjAddCheck() {
    clearTimeout(projAddTimer);
    projAddTimer = null;
    projAddSeq += 1;
  }

  // The live check inside the dialog: New asks for a dry run (Location, the name rule); Folder probes the path.
  async function runProjAddCheck(seq) {
    const mode = projAddMode;
    const stale = () => seq !== projAddSeq || mode !== projAddMode;
    if (mode === 'new') {
      const name = el.projAddName.value.trim();
      const { ok, status, data } = await jsonResult('POST', '/api/projects/create', { name, ...(projAddGitOn() ? { useGit: true } : {}), dryRun: true });
      if (!status || stale()) return;
      projAddGuard.fill(() => { el.projAddLocation.value = data.displayPath || data.path || data.rootDisplay || data.root || ''; });
      el.projAddLocation.title = data.path || data.root || '';
      if (name && !ok) { setProjAddMsg(refusalText(status, data), 'err'); setProjAddRefused(true); }
      else { setProjAddMsg(''); setProjAddRefused(false); }
      return;
    }
    if (mode !== 'folder') return;
    const path = el.projAddPath.value.trim();
    if (!path) { projAddProbed = null; paintProjAddDetect(null); setProjAddMsg(''); return; }   // the refusal is cleared: Add waits again
    const { ok, status, data } = await jsonResult('GET', `/api/projects/probe?path=${encodeURIComponent(path)}`);
    if (!status || stale()) return;
    projAddProbed = path;
    if (!ok) {
      paintProjAddDetect(null);
      setProjAddMsg(refusalText(status, data), 'err');
      setProjAddRefused(true);
      return;
    }
    setProjAddMsg('');
    paintProjAddDetect(data);
  }

  // The Folder pane's detect row (canvas AddFolder): kind chip · No git · file count, or the refusal chip.
  function paintProjAddDetect(p) {
    const m = detectModel(p, { git: gitOn() });
    const nodes = m.chips.map((c) => {
      if (c.kind) return kindChip(document, c.kind);
      const n = document.createElement('span');
      n.className = c.tone === 'files' ? 'pad-files' : c.tone === 'warn' ? 'pad-chip warn' : 'pad-chip';
      n.textContent = c.text;
      if (c.tone === 'warn') n.prepend(wsIcon('warn', 13));   // the AddFolder board's triangle (static markup)
      return n;
    }).filter(Boolean);
    el.projAddDetect.replaceChildren(...nodes);
    el.projAddDetect.hidden = !nodes.length;
    setProjAddRefused(m.refused);
    el.projAddGitRow.hidden = !m.useGit;
    if (!m.useGit) el.projAddGit.checked = false;
    projAddProbedVcs = p?.vcs ?? null;
    syncProjAddSourceBranch();
    // A nested folder offers its repository root (or the registered root's page); a worca-made nested repo says how to fix it.
    projAddAction = m.action || null;
    if (el.projAddRoot) {
      el.projAddRoot.hidden = !projAddAction;
      el.projAddRoot.textContent = projAddAction ? projAddAction.label : '';
      el.projAddRoot.title = projAddAction?.kind === 'add-root' ? projAddAction.path : '';
    }
    if (m.note) setProjAddMsg(m.note);
  }

  // The clone being followed: { id, url, source } while a job runs (`source`: the source branch it left picked in the form).
  // WS 'clone-changed' is the fast path, a GET every 2 s the fallback (a dropped socket must not strand the dialog).
  let cloneFollow = null;
  let clonePoll = null;

  // What is usable, from three facts: a request out (everything waits for its answer), a clone running
  // (the Clone tab's fields and its button stay locked — the Folder tab works) and the tab shown. The way
  // out reads Hide over a running clone: the clone goes on and its result arrives as a notification.
  function syncProjAddControls() {
    const cloning = !!cloneFollow;
    for (const n of [el.projCloneUrl, el.projCloneBranch, el.projCloneName]) if (n) n.disabled = projAddBusy || cloning;
    if (el.projAddSourceBranch) el.projAddSourceBranch.disabled = projAddMode === 'clone' && (projAddBusy || cloning);
    if (el.projAddFixedBranch) el.projAddFixedBranch.disabled = el.projAddSourceBranch.disabled;
    if (el.projAddTabs) for (const t of el.projAddTabs.querySelectorAll('.md-tab')) t.disabled = projAddBusy;
    // A refused live check (New's name, Folder's path) keeps Create project / Add project off too.
    if (el.projAddSave) el.projAddSave.disabled = projAddBusy || (projAddMode === 'clone' && cloning) || projAddRefused;
    if (el.projAddCancel) {
      el.projAddCancel.textContent = projAddMode === 'clone' && cloning ? 'Hide' : 'Cancel';
      el.projAddCancel.disabled = projAddBusy;
    }
  }

  async function saveProjectClone() {
    const url = el.projCloneUrl.value.trim();
    if (!url) return setProjAddMsg('Repository URL is required.', 'err');
    const body = { url };
    const branch = el.projCloneBranch.value.trim();
    const name = el.projCloneName.value.trim();
    if (branch) body.branch = branch;
    if (name) body.name = name;
    Object.assign(body, projAddSourceBranchBody());
    projAddBusy = true;
    syncProjAddControls();
    setProjAddMsg(`Cloning ${url} …`);
    try {
      const { ok, status, data } = await jsonResult('POST', '/api/projects/clone', body);
      if (!ok || !data.jobId) { setProjAddMsg(refusalText(status, data), 'err'); return; }
      cloneFollow = { id: data.jobId, url, source: projAddSourceBranchPick() };
      if (data.job && data.job.state !== 'running') { onCloneJob(data.job); return; }
      clonePoll = setInterval(pollCloneJob, 2000);
    } finally {
      projAddBusy = false;
      syncProjAddControls();
    }
  }

  async function pollCloneJob() {
    if (!cloneFollow) return;
    const { ok, status, data } = await jsonResult('GET', `/api/projects/clone/${encodeURIComponent(cloneFollow.id)}`);
    if (ok && data.job) onCloneJob(data.job);
    else if (status === 404) onCloneJob({ id: cloneFollow?.id, state: 'error', error: 'the clone job is gone (the server restarted?)' });
  }

  function clearCloneFields() {
    if (!el.projCloneUrl) return;
    el.projCloneUrl.value = '';
    el.projCloneBranch.value = '';
    el.projCloneName.value = '';
    el.projCloneName.placeholder = 'the repository name';
  }

  /** A job update from the WS or the poll: only the one this dialog started counts. */
  function onCloneJob(job) {
    if (!job || !cloneFollow || job.id !== cloneFollow.id || job.state === 'running') return;
    clearInterval(clonePoll);
    clonePoll = null;
    const waits = waitsBesideClone();
    cloneFollow = null;
    if (cloneHideToast) { cloneHideToast.close(); cloneHideToast = null; }
    // Showing that clone = open on the Clone tab. Open on Folder means another project is being added
    // there: leave it alone and report by toast, as when the dialog is hidden.
    const showing = el.projectAddModal && !el.projectAddModal.classList.contains('hidden') && projAddMode === 'clone';
    syncProjAddControls();
    if (job.state === 'error') {
      if (showing) { cancelProjAddCheck(); setProjAddMsg(job.error || 'The clone failed.', 'err'); }
      else setProjectsMsg(`Clone failed: ${job.error || 'unknown error'}`, 'err');
      return;
    }
    const name = (job.project && job.project.name) || job.name || '';
    const onAdded = showing ? projAddOnAdded : null;   // closeProjectAddModal() drops it
    if (showing) closeProjectAddModal();
    // Still open on another tab: nothing of that clone waits there any more. Its source branch stays for a project that does.
    clearCloneFields();
    if (!waits) resetProjAddSourceBranch();
    if (onAdded && job.project && job.project.key) try { onAdded(job.project); } catch { /* the caller's */ }
    void (async () => {
      const { ok, data } = await jsonResult('GET', '/api/projects');   // the projects-changed frame refreshes it too
      if (ok && Array.isArray(data.projects)) state.projects = data.projects;
      renderProjectsList();
      renderProjectOptions(localStorage.getItem(LAST_PROJECT_KEY) || '');
      setProjectsMsg(name ? `Cloned and added “${name}”.` : 'Cloned and added the project.', 'ok');
    })();
  }

  function closeProjectAddModal() {
    el.projectAddModal.classList.add('hidden');
    projAddOnAdded = null;
    cancelProjAddCheck();
  }

  // Cancel, Hide or Escape. A clone started here goes on in the background — say so once, so closing the
  // dialog never reads as the clone stopping. Its result closes this note (onCloneJob).
  function dismissProjectAdd() {
    if (cloneFollow && !cloneHideToast) {
      cloneHideToast = notify({ tone: 'info', title: 'Cloning in the background',
        detail: `${cloneFollow.url}. A notification says when it is done.`, timeout: 0 });
    }
    closeProjectAddModal();
  }

  // The dialog first, on New (canvas AddNew): a project by name needs no folder picker and no git. Its Folder
  // tab's Choose folder… opens the native picker; Clone from URL (git only) opens only when asked for.
  async function addProjectFlow({ mode = null, onAdded = null } = {}) {
    setProjectsMsg('');
    await refreshGit().catch(() => gitOn());
    openProjectAddModal('', { mode: defaultAddMode({ asked: mode, git: gitOn() }), onAdded });
  }

  // After a New or a Folder add: take the callback first (closeProjectAddModal() drops it), repaint, then report.
  function afterProjectAdded(projects, project) {
    const cb = projAddOnAdded; projAddOnAdded = null;
    state.projects = Array.isArray(projects) ? projects : state.projects;
    closeProjectAddModal();
    renderProjectsList();
    renderProjectOptions(localStorage.getItem(LAST_PROJECT_KEY) || ''); // keep New-pipeline dropdown in sync
    if (cb && project) try { cb(project); } catch { /* the caller's */ }
  }

  async function saveProjectNew() {
    const name = el.projAddName.value.trim();
    if (!name) return setProjAddMsg('Name is required.', 'err');
    const useGit = projAddGitOn();
    projAddBusy = true;
    syncProjAddControls();
    try {
      const { ok, status, data } = await jsonResult('POST', '/api/projects/create', { name, ...(useGit ? { useGit: true } : {}), ...projAddSourceBranchBody() });
      if (!ok) {
        setProjAddMsg(refusalText(status, data), 'err');
        // A refusal of this name (taken meanwhile, a folder on disk, …) keeps Create off until the name or Use git changes
        // and the live check passes; a failure (500 FAILED) leaves it on for another try. Typed over while in flight: the
        // live check judges the new name, so a late refusal of the old one never locks it.
        if (data.code && data.code !== 'FAILED' && el.projAddName.value.trim() === name && projAddGitOn() === useGit) setProjAddRefused(true);
        return;
      }
      afterProjectAdded(data.projects, data.project || null);
    } finally {
      projAddBusy = false;
      syncProjAddControls();
    }
  }

  async function saveProjectAdd() {
    if (projAddMode === 'clone') return saveProjectClone();
    if (projAddRefused) return;
    cancelProjAddCheck();                        // a dry run or probe answering after the click would repaint the dialog
    if (projAddMode === 'new') return saveProjectNew();
    // Folder: Add waits for this path's probe (Not found / Part of … block it, an Enter or a quick click too).
    if (el.projAddPath.value.trim() && projAddProbed !== el.projAddPath.value.trim()) {
      const seq = projAddSeq;
      projAddBusy = true;                        // one wait: a second Enter or click never restarts the probe, and it is
      syncProjAddControls();                     // Add's own request (Cancel and Escape wait for it, as for the POST)
      try { await runProjAddCheck(seq); } finally { projAddBusy = false; syncProjAddControls(); }
      if (seq !== projAddSeq || projAddRefused) return;
    }
    const name = el.projAddName.value.trim();
    const path = el.projAddPath.value.trim();
    if (!name) return setProjAddMsg('Name is required.', 'err');
    if (!path) return setProjAddMsg('Folder is required.', 'err');
    const useGit = projAddGitOn();
    projAddBusy = true;
    syncProjAddControls();
    try {
      const data = await jsonFetch('POST', '/api/projects', { name, path, ...(useGit ? { useGit: true } : {}), ...projAddSourceBranchBody() });
      afterProjectAdded(data.projects, data.project || (data.projects || []).find((p) => p.name === name) || null);
    } catch (e) {
      setProjAddMsg(e.message, 'err');
    } finally {
      projAddBusy = false;
      syncProjAddControls();
    }
  }

  // The Projects view's routing for picked folders: one -> the single Add dialog, several -> review.
  function projectsViewPicks(paths, { fill } = {}) {
    routePickedFolders(paths, {
      single: fill || ((p) => openProjectAddModal(p)),
      many: (list) => { closeProjectAddModal(); openProjectBulkModal(list, { onDone: onProjectsBulkDone }); },
    });
  }

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    if (el.projectAddBtn) el.projectAddBtn.addEventListener('click', () => { void addProjectFlow(); });
    el.projGitSave?.addEventListener('click', () => { void saveProjectGit(); });
    el.projGitCancel?.addEventListener('click', () => projGitGuard?.cancel());
    el.projGitUrl?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void saveProjectGit(); } });
    if (el.projAddSave) {
      el.projAddSave.addEventListener('click', saveProjectAdd);
      el.projAddCancel.addEventListener('click', () => projAddGuard.cancel());   // Cancel / Hide: at once, never asks
      const fillProjAdd = (p) => {
        if (projAddMode !== 'folder') setProjAddMode('folder');   // a picked or browsed folder is the Folder segment
        el.projAddPath.value = p;
        if (!el.projAddName.value.trim()) el.projAddName.value = basenameOf(p);
        setProjAddMsg('');
        scheduleProjAddCheck(0);
      };
      // "Add <root>" adds the repository root in place of the nested folder (name = the root's folder name; an
      // error such as a taken name shows in the message line). "Open <name>": the root is a project already.
      el.projAddRoot?.addEventListener('click', () => {
        const a = projAddAction;
        if (!a || projAddBusy) return;
        if (a.kind === 'add-root') {
          el.projAddPath.value = a.path;
          el.projAddName.value = basenameOf(a.path);
          setProjAddMsg('');
          setProjAddRefused(false);              // saveProjectAdd probes the root first and stops if that is refused
          void saveProjectAdd();
          return;
        }
        const p = (state.projects || []).find((x) => x && x.name === a.name);
        if (!p) return;
        closeProjectAddModal();
        window.location.hash = `#projects/${encodeURIComponent(p.key)}`;
      });
      el.projAddName.addEventListener('input', () => { if (projAddMode === 'new') scheduleProjAddCheck(); });
      el.projAddName.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (!projAddRefused && !el.projAddSave.disabled) void saveProjectAdd(); }
      });
      el.projAddPath.addEventListener('input', () => {
        if (projAddMode !== 'folder') return;
        if (el.projAddName.value === projAddAutoName) { projAddAutoName = basenameOf(el.projAddPath.value.trim()) || ''; el.projAddName.value = projAddAutoName; }
        scheduleProjAddCheck();
      });
      fillProjAddSourceBranch();
      el.projAddGit.addEventListener('change', () => { syncProjAddSourceBranch(); if (projAddMode === 'new') scheduleProjAddCheck(0); });
      // git found or lost while New or the Folder pane (with a path) shows: re-check, so the No git chip and Use git follow.
      onGitFlip(() => { syncProjAddSourceBranch(); if (!el.projectAddModal.classList.contains('hidden') && (projAddMode === 'new' || (projAddMode === 'folder' && el.projAddPath.value.trim()))) scheduleProjAddCheck(0); });
      const browseProjAddInWorca = () => openFolderBrowser(el.projAddPath.value.trim(), fillProjAdd, {
        multiple: true, onSelectMany: (paths) => projectsViewPicks(paths, { fill: fillProjAdd }),
      });
      el.projAddBrowse.addEventListener('click', async () => {
        el.projAddBrowse.disabled = true;
        try {
          const data = await pickFolder('project', { multiple: true });
          if (data && data.status === 'picked' && pickedPaths(data).length) projectsViewPicks(pickedPaths(data), { fill: fillProjAdd });
          else if (data && data.status === 'canceled') { /* user dismissed the dialog */ }
          else if (data && data.status === 'busy') setProjAddMsg('A folder dialog is already open. Finish or cancel it first.', 'err');
          else await browseProjAddInWorca();                          // unsupported / error -> in-app browser
        } finally {
          el.projAddBrowse.disabled = false;
        }
      });
      // Worca's own browser, straight away: multi-select where the native dialog has none (Windows).
      if (el.projAddBrowseMany) el.projAddBrowseMany.addEventListener('click', () => { void browseProjAddInWorca(); });
      if (el.projAddTabs) {
        el.projAddTabs.addEventListener('click', (e) => {
          const tab = e.target.closest && e.target.closest('.md-tab');
          if (tab && !tab.disabled) setProjAddMode(tab.dataset.mode);
        });
        el.projCloneUrl.addEventListener('input', () => {
          el.projCloneName.placeholder = repoNameFromUrl(el.projCloneUrl.value) || 'the repository name';
        });
        el.projCloneUrl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void saveProjectAdd(); } });
      }
    }
  }

  function destroy() {
    clearTimeout(projAddTimer);
    clearInterval(clonePoll);
  }

  return {
    openProjectGitModal, saveProjectGit, openProjectAddModal, setProjAddMode, onCloneJob, addProjectFlow,
    saveProjectAdd, wire, destroy,
    get projAddMode() { return projAddMode; }, get cloneFollow() { return cloneFollow; },
  };
}
