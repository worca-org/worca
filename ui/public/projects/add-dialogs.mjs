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

export async function pickFolder(purpose = 'project', { multiple = false } = {}) {
  const { status, data } = await jsonResult('POST', '/api/fs/pick-folder', multiple ? { purpose, multiple: true } : { purpose });
  return status ? data : { status: 'unsupported' };
}

export function pickedPaths(data) {
  if (data && Array.isArray(data.paths) && data.paths.length) return data.paths.filter((p) => typeof p === 'string' && p);
  return data && typeof data.path === 'string' && data.path ? [data.path] : [];
}

export function routePickedFolders(paths, { single, many }) {
  const list = [...new Set((paths || []).filter(Boolean))];
  if (list.length === 1) single(list[0]);
  else if (list.length > 1) many(list);
}

function repoNameFromUrl(url) {
  const s = String(url || '').trim();
  const az = /^https:\/\/(?:[^@/\s]+@)?(?:dev\.azure\.com\/[^/\s]+|[^/\s]+\.visualstudio\.com(?:\/defaultcollection)?)(?:\/[^/\s]+)?\/_git\/([^/\s?#]+?)(?:\.git)?\/?$/i.exec(s);
  if (az) {
    let n; try { n = decodeURIComponent(az[1]); } catch { n = az[1]; }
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

  function setProjAddMsg(text, kind) {
    if (!el.projAddMsg) return;
    el.projAddMsg.textContent = text || '';
    el.projAddMsg.className = 'hint' + (kind ? ' ' + kind : '');
  }

  let projAddBusy = false;
  let cloneHideToast = null;

  let projGitTarget = null;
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
    el.projGitSave.disabled = true;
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

  function afterProjectGit(t, data) {
    if (Array.isArray(data.projects)) state.projects = data.projects;
    delete state.syncChips[t.key];
    deps.syncChipsAwait.add(t.key);
    renderProjectsList();
    refreshSyncChips();
    renderProjectOptions(localStorage.getItem(LAST_PROJECT_KEY) || '');
    const p = projectByKey(t.key);
    setProjectsMsg(gitDoneMessage(t.action, p ? p.name : '', data.remote), 'ok');
    const page = deps.projDetail && deps.projDetail.key === t.key ? deps.projDetail.screen : null;
    if (page && p) { paintProjHeader(page, p); refreshProjOverview(); }
    const next = page ? page.querySelector('.pd-new')
      : document.querySelector(`#projects-list .pl-item[data-key="${cssEscape(t.key)}"] .pl-row`);
    next?.focus({ preventScroll: true });
  }

  const projAddGuard = el.projectAddModal ? guardModal(el.projectAddModal, {
    kind: 'form',
    close: () => dismissProjectAdd(),
    busy: () => projAddBusy,
    isDirty: () => projAddGuard.changed() && !(cloneFollow && !waitsBesideClone()),
  }) : null;
  const waitsBesideClone = () => !!(el.projAddName.value.trim() || el.projAddPath.value.trim())
    || ![cloneFollow.source, DEFAULT_CHAT_SOURCE_BRANCH].includes(projAddSourceBranchPick());

  function clearProjAddNote() {
    if (!el.projAddNote) return;
    el.projAddNote.textContent = '';
    el.projAddNote.hidden = true;
  }

  function openProjectAddModal(path, { mode = 'folder', onAdded = null } = {}) {
    void refreshGit().then((on) => { if (!on && projAddMode === 'clone' && !cloneFollow) setProjAddMode('folder'); });
    el.projAddPath.value = path || '';
    el.projAddName.value = path ? basenameOf(path) : '';
    el.projAddGit.checked = mode === 'new' && gitOn();
    projAddAutoName = el.projAddName.value;
    el.projAddDetect.replaceChildren();
    el.projAddDetect.hidden = true;
    clearProjAddNote();
    projAddAction = null; if (el.projAddRoot) el.projAddRoot.hidden = true;
    el.projAddLocation.value = '';
    el.projAddLocation.title = '';
    projAddProbed = null;
    projAddProbedVcs = null;
    resetProjAddSourceBranch();
    projAddOnAdded = typeof onAdded === 'function' && !cloneFollow ? onAdded : null;
    if (cloneFollow) cloneFollow.source = DEFAULT_CHAT_SOURCE_BRANCH;
    clearCloneFields();
    el.projectAddModal.classList.remove('hidden');
    projAddGuard?.opened();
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
    if (mode === 'folder') {
      el.projAddName.focus();
      el.projAddName.select();
    }
  }

  let projAddMode = 'new';
  let projAddOnAdded = null;
  let projAddRefused = false;
  let projAddSeq = 0;
  let projAddTimer = null;
  let projAddProbed = null;
  let projAddProbedVcs = null;
  let projAddAutoName = '';
  let projAddAction = null;

  function setProjAddMode(mode) {
    mode = projectAddModeForBox(mode);
    clearProjAddNote();
    paintProjectAddForBox(el.projectAddModal);
    const prev = projAddMode;
    projAddMode = mode === 'clone' && el.projAddClonePane && (gitOn() || cloneFollow) ? 'clone' : mode === 'folder' ? 'folder' : 'new';
    if (projAddMode !== prev) el.projAddGit.checked = prev === 'new' && gitOn();
    projAddGuard?.fill(() => {
      if (projAddMode !== prev) el.projAddGit.checked = projAddMode === 'new' && gitOn();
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
    el.projAddGitRow.hidden = !isNew;
    syncProjAddSourceBranch();
    el.projAddSave.textContent = isNew ? 'Create project' : isClone ? 'Clone and add' : 'Add project';
    setProjAddMsg(isClone && cloneFollow ? `Cloning ${cloneFollow.url} …` : '');
    setProjAddRefused(false);
    projAddProbed = null;
    if (isClone) { if (!cloneFollow) el.projCloneUrl.focus(); } else if (isFolder && !el.projAddPath.value.trim()) el.projAddPath.focus(); else el.projAddName.focus();
    if (isNew || (isFolder && el.projAddPath.value.trim())) scheduleProjAddCheck(0);
  }

  function setProjAddRefused(on) {
    projAddRefused = !!on;
    syncProjAddControls();
    const byDetect = projAddMode === 'folder' && !el.projAddDetect.hidden;
    if (projAddRefused) el.projAddSave.setAttribute('aria-describedby', byDetect ? 'proj-add-detect' : 'proj-add-msg');
    else el.projAddSave.removeAttribute('aria-describedby');
    if (projAddRefused && projAddMode === 'folder') el.projAddPath.setAttribute('aria-invalid', 'true');
    else el.projAddPath.removeAttribute('aria-invalid');
  }

  function projAddGitOn() {
    return !el.projAddGitRow.hidden && gitOn() && el.projAddGit.checked;
  }

  function syncProjAddSourceBranch() {
    if (!el.projAddSourceBranchField) return;
    el.projAddSourceBranchField.hidden = !(projAddMode === 'clone' || projAddGitOn() || (projAddMode === 'folder' && projAddProbedVcs === 'git'));
  }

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
    el.projAddSourceBranch.addEventListener('change', () => { el.projAddFixedBranch.hidden = el.projAddSourceBranch.value !== 'fixed'; });
  }

  function scheduleProjAddCheck(ms = PROBE_DEBOUNCE_MS) {
    clearTimeout(projAddTimer);
    const seq = ++projAddSeq;
    projAddTimer = setTimeout(() => { projAddTimer = null; void runProjAddCheck(seq); }, ms);
  }

  function cancelProjAddCheck() {
    clearTimeout(projAddTimer);
    projAddTimer = null;
    projAddSeq += 1;
  }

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
    if (!path) { projAddProbed = null; paintProjAddDetect(null); setProjAddMsg(''); return; }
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

  function paintProjAddDetect(p) {
    const m = detectModel(p, { git: gitOn() });
    const nodes = m.chips.map((c) => {
      if (c.kind) return kindChip(document, c.kind);
      const n = document.createElement('span');
      n.className = c.tone === 'files' ? 'pad-files' : c.tone === 'warn' ? 'pad-chip warn' : 'pad-chip';
      n.textContent = c.text;
      if (c.tone === 'warn') n.prepend(wsIcon('warn', 13));
      return n;
    }).filter(Boolean);
    el.projAddDetect.replaceChildren(...nodes);
    el.projAddDetect.hidden = !nodes.length;
    setProjAddRefused(m.refused);
    el.projAddGitRow.hidden = !m.useGit;
    if (!m.useGit) el.projAddGit.checked = false;
    projAddProbedVcs = p?.vcs ?? null;
    syncProjAddSourceBranch();
    projAddAction = m.action || null;
    if (el.projAddRoot) {
      el.projAddRoot.hidden = !projAddAction;
      el.projAddRoot.textContent = projAddAction ? projAddAction.label : '';
      el.projAddRoot.title = projAddAction?.kind === 'add-root' ? projAddAction.path : '';
    }
    if (el.projAddNote) {
      el.projAddNote.textContent = m.note || '';
      el.projAddNote.hidden = !m.note;
    }
  }

  let cloneFollow = null;
  let clonePoll = null;

  function syncProjAddControls() {
    const cloning = !!cloneFollow;
    for (const n of [el.projCloneUrl, el.projCloneBranch, el.projCloneName]) if (n) n.disabled = projAddBusy || cloning;
    if (el.projAddSourceBranch) el.projAddSourceBranch.disabled = projAddMode === 'clone' && (projAddBusy || cloning);
    if (el.projAddFixedBranch) el.projAddFixedBranch.disabled = el.projAddSourceBranch.disabled;
    if (el.projAddTabs) for (const t of el.projAddTabs.querySelectorAll('.md-tab')) t.disabled = projAddBusy;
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

  function onCloneJob(job) {
    if (!job || !cloneFollow || job.id !== cloneFollow.id || job.state === 'running') return;
    clearInterval(clonePoll);
    clonePoll = null;
    const waits = waitsBesideClone();
    cloneFollow = null;
    if (cloneHideToast) { cloneHideToast.close(); cloneHideToast = null; }
    const showing = el.projectAddModal && !el.projectAddModal.classList.contains('hidden') && projAddMode === 'clone';
    syncProjAddControls();
    if (job.state === 'error') {
      if (showing) { cancelProjAddCheck(); setProjAddMsg(job.error || 'The clone failed.', 'err'); }
      else setProjectsMsg(`Clone failed: ${job.error || 'unknown error'}`, 'err');
      return;
    }
    const name = (job.project && job.project.name) || job.name || '';
    const onAdded = showing ? projAddOnAdded : null;
    if (showing) closeProjectAddModal();
    clearCloneFields();
    if (!waits) resetProjAddSourceBranch();
    if (onAdded && job.project && job.project.key) try { onAdded(job.project); } catch {}
    void (async () => {
      const { ok, data } = await jsonResult('GET', '/api/projects');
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

  function dismissProjectAdd() {
    if (cloneFollow && !cloneHideToast) {
      cloneHideToast = notify({ tone: 'info', title: 'Cloning in the background',
        detail: `${cloneFollow.url}. A notification says when it is done.`, timeout: 0 });
    }
    closeProjectAddModal();
  }

  async function addProjectFlow({ mode = null, onAdded = null } = {}) {
    setProjectsMsg('');
    await refreshGit().catch(() => gitOn());
    openProjectAddModal('', { mode: defaultAddMode({ asked: mode, git: gitOn() }), onAdded });
  }

  function afterProjectAdded(projects, project) {
    const cb = projAddOnAdded; projAddOnAdded = null;
    state.projects = Array.isArray(projects) ? projects : state.projects;
    closeProjectAddModal();
    renderProjectsList();
    renderProjectOptions(localStorage.getItem(LAST_PROJECT_KEY) || '');
    if (cb && project) try { cb(project); } catch {}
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
    cancelProjAddCheck();
    if (projAddMode === 'new') return saveProjectNew();
    if (el.projAddPath.value.trim() && projAddProbed !== el.projAddPath.value.trim()) {
      const seq = projAddSeq;
      projAddBusy = true;
      syncProjAddControls();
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

  function projectsViewPicks(paths, { fill } = {}) {
    routePickedFolders(paths, {
      single: fill || ((p) => openProjectAddModal(p)),
      many: (list) => { closeProjectAddModal(); openProjectBulkModal(list, { onDone: onProjectsBulkDone }); },
    });
  }

  function wire() {
    if (el.projectAddBtn) el.projectAddBtn.addEventListener('click', () => { void addProjectFlow(); });
    el.projGitSave?.addEventListener('click', () => { void saveProjectGit(); });
    el.projGitCancel?.addEventListener('click', () => projGitGuard?.cancel());
    el.projGitUrl?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void saveProjectGit(); } });
    if (el.projAddSave) {
      el.projAddSave.addEventListener('click', saveProjectAdd);
      el.projAddCancel.addEventListener('click', () => projAddGuard.cancel());
      const fillProjAdd = (p) => {
        if (projAddMode !== 'folder') setProjAddMode('folder');
        el.projAddPath.value = p;
        clearProjAddNote();
        if (!el.projAddName.value.trim()) el.projAddName.value = basenameOf(p);
        setProjAddMsg('');
        scheduleProjAddCheck(0);
      };
      el.projAddRoot?.addEventListener('click', () => {
        const a = projAddAction;
        if (!a || projAddBusy) return;
        if (a.kind === 'add-root') {
          el.projAddPath.value = a.path;
          clearProjAddNote();
          el.projAddName.value = basenameOf(a.path);
          setProjAddMsg('');
          setProjAddRefused(false);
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
        clearProjAddNote();
        if (el.projAddName.value === projAddAutoName) { projAddAutoName = basenameOf(el.projAddPath.value.trim()) || ''; el.projAddName.value = projAddAutoName; }
        scheduleProjAddCheck();
      });
      fillProjAddSourceBranch();
      el.projAddGit.addEventListener('change', () => { syncProjAddSourceBranch(); if (projAddMode === 'new') scheduleProjAddCheck(0); });
      onGitFlip(() => { syncProjAddSourceBranch(); if (!el.projectAddModal.classList.contains('hidden') && (projAddMode === 'new' || (projAddMode === 'folder' && el.projAddPath.value.trim()))) scheduleProjAddCheck(0); });
      const browseProjAddInWorca = () => openFolderBrowser(el.projAddPath.value.trim(), fillProjAdd, {
        multiple: true, onSelectMany: (paths) => projectsViewPicks(paths, { fill: fillProjAdd }),
      });
      el.projAddBrowse.addEventListener('click', async () => {
        el.projAddBrowse.disabled = true;
        try {
          const data = await pickFolder('project', { multiple: true });
          if (data && data.status === 'picked' && pickedPaths(data).length) projectsViewPicks(pickedPaths(data), { fill: fillProjAdd });
          else if (data && data.status === 'canceled') {}
          else if (data && data.status === 'busy') setProjAddMsg('A folder dialog is already open. Finish or cancel it first.', 'err');
          else await browseProjAddInWorca();
        } finally {
          el.projAddBrowse.disabled = false;
        }
      });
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
