import { describeRule } from '../../../src/shared/schedule/recurrence.mjs';
import { AUTO_WORKFLOW_ID, capabilitiesOf, DEFAULT_WORKFLOW_ID, DEFAULT_WORKFLOW_NAME } from '../../../src/shared/workflow-capabilities.mjs';
import { notify } from '../feedback.mjs';
import { gitOn } from '../git-gate.mjs';
import { safeJson } from '../http.mjs';
import { LAST_PROJECT_KEY } from '../projects/folder-browser.mjs';
import { projectKind } from '../run-kind.mjs';
import { whenLabel } from '../runs-list.mjs';
import { NO_ANSWER, postJson, postWithAsks } from '../runs/refusal-retry.mjs';
import { browserTimeZone } from '../schedule-sheet.mjs';
import { openScheduleDialog } from '../scheduled-runs/schedule-dialog.mjs';
import { scheduleHref } from '../scheduled-runs/schedule-links.mjs';
import { defragRunText } from '../scheduled-runs/schedule-words.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { listWorkflowsApi } from './workflow-picker.mjs';

const scheduleInitialOf = (p) => (p
  ? {
    ...(p.after
      ? { after: p.after, afterPolicy: p.afterPolicy }
      : p.repeat
        ? { rule: p.repeat.rule, overlap: p.repeat.overlap, maxFailures: p.repeat.maxFailures, ifMissed: p.ifMissed, graceMin: p.graceMin }
        : { scheduledFor: p.scheduledFor, ifMissed: p.ifMissed, graceMin: p.graceMin }),
    ...(p.sync ? { sync: p.sync } : {}),
  }
  : {});

export function scheduleWhenText(pick) {
  if (pick.after) return `Starts when ‘${pick.after.title || 'the run before it'}’ finishes`;
  if (pick.repeat) return describeRule(pick.repeat.rule);
  const ms = Date.parse(pick.scheduledFor);
  return Number.isFinite(ms) ? `Starts ${whenLabel(ms, Date.now(), browserTimeZone())}` : 'Starts later';
}

async function fetchAfterOptions(target) {
  const q = target?.kind === 'workspace'
    ? (target.workspaceId ? `workspaceId=${encodeURIComponent(target.workspaceId)}` : '')
    : (target?.projectDir ? `projectDir=${encodeURIComponent(target.projectDir)}` : '');
  if (!q) return [];
  const res = await fetch(`/api/schedules/after-candidates?${q}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await safeJson(res);
  return Array.isArray(data?.options) ? data.options : [];
}

const ENDED_BADLY = ['error', 'stopped', 'interrupted'];
const endedBadly = (r) => ENDED_BADLY.includes(r.status) && !(r.status === 'interrupted' && r.resumable === true);

export function createFormSchedule({ host: el, deps, form }) {
  const { state, router, localStorage, startTeamCapAsk, withWorkspaces } = deps;

  let pendingSchedule = null;
  const formScheduleTarget = () => (state.runTarget === 'workspace'
    ? { kind: 'workspace', workspaceId: state.selectedWorkspaceId || '' }
    : { kind: 'project', projectDir: form.selectedProjectPath() });
  const newScheduleDialogOpts = () => ({
    mode: 'when',
    loadOptions: () => fetchAfterOptions(formScheduleTarget()),
    warning: 'A scheduled run is unattended. If this workflow asks questions, the run waits for your answer. Chat notifications can reach you.',
    sync: scheduleSyncOpt(),
  });
  function scheduleSyncOpt() {
    const od = state.sync.block?.settings?.onDiverged;
    const projectOnDiverged = state.sync.block ? (od === 'fail' ? 'fail' : 'origin') : null;
    return {
      show: form.syncApplies() && levelAtLeast('advanced'),
      beforeRun: state.sync.autoSync,
      shownBeforeRun: form.shownAutoSync(),
      onDiverged: state.runTarget === 'workspace' ? null : projectOnDiverged,
    };
  }

  const pendingScheduleInitial = () => scheduleInitialOf(pendingSchedule);

  function setPendingSchedule(pick) {
    pendingSchedule = pick || null;
    if (!el.newSched) return;
    el.newSched.hidden = !pendingSchedule;
    if (el.startBtnLabel) el.startBtnLabel.textContent = pendingSchedule ? 'Schedule' : 'Start run';
    const play = document.getElementById('start-btn-play');
    const clock = document.getElementById('start-btn-clock');
    if (play) play.toggleAttribute('hidden', !!pendingSchedule);
    if (clock) clock.toggleAttribute('hidden', !pendingSchedule);
    if (!pendingSchedule) { form.syncPreviousBranchEverywhere(); return; }
    if (pendingSchedule.after) {
      el.newSchedBadge.textContent = 'After run';
      el.newSchedText.textContent = scheduleWhenText(pendingSchedule)
        + (pendingSchedule.after.branchGone ? ' · its branch is gone, so pick a source branch' : '');
    } else if (pendingSchedule.repeat) {
      el.newSchedBadge.textContent = 'Repeats';
      el.newSchedText.textContent = scheduleWhenText(pendingSchedule);
    } else {
      el.newSchedBadge.textContent = 'Scheduled';
      el.newSchedText.textContent = scheduleWhenText(pendingSchedule);
    }
    // Why: A switch turned off for an earlier pick would start the next run from the wrong branch.
    if (el.wsSourcePrevious) delete el.wsSourcePrevious.dataset.off;
    form.syncPreviousBranchEverywhere();
  }
  let scheduleForNewSeq = 0;
  async function openScheduleForNew() {
    const my = ++scheduleForNewSeq;
    const el0 = el.prompt;
    const view = document.querySelector('.view[data-view="new"]');
    try {
      const opts = { ...newScheduleDialogOpts(), defaults: await newScheduleDefaults() };
      if (my !== scheduleForNewSeq) return;
      if (router.currentShownView !== 'new') return;
      let listed = [];
      const loadOptions = async () => { listed = await opts.loadOptions(); return listed; };
      const picked = await openScheduleDialog({ ...opts, loadOptions, initial: pendingScheduleInitial() });
      if (picked) {
        if (picked.after) {
          const same = (o) => o && o.kind === picked.after.kind && o.id === picked.after.id;
          const was = pendingSchedule && same(pendingSchedule.after) ? pendingSchedule.after : null;
          const opt = listed.find(same);
          picked.after = { ...picked.after, branchGone: !!(opt ? opt.branchGone : was?.branchGone) };
        }
        setPendingSchedule(picked);
      }
    } finally {
      view?.classList.remove('sched-first');
    }
    try { el0?.focus(); } catch {}
  }

  let pendingScheduleExample = null;
  function openScheduleExample(ex) { pendingScheduleExample = ex; location.hash = 'new/schedule'; }
  function takeScheduleExample() { const ex = pendingScheduleExample; pendingScheduleExample = null; return ex; }

  function scheduleTargets() {
    const targets = (state.projects || []).filter((p) => p && p.path)
      .map((p) => ({ value: `p:${p.path}`, label: p.name || p.path, kind: 'project', projectDir: p.path, ...(projectKind(p) === 'folder' ? { folder: true } : {}) }));
    if (levelAtLeast('advanced')) {
      for (const w of state.workspaces || []) if (w && w.id) targets.push({ value: `w:${w.id}`, label: w.name || w.id, kind: 'workspace', workspaceId: w.id, ...(Array.isArray(w.vcs) && w.vcs.length && w.vcs.every((v) => v === 'none') ? { folder: true } : {}) });
    }
    const has = (v) => targets.some((t) => t.value === v);
    let target = '';
    if (state.runTarget === 'workspace') target = state.selectedWorkspaceId ? `w:${state.selectedWorkspaceId}` : '';
    else if (state.runTarget === 'project') target = form.selectedProjectPath() ? `p:${form.selectedProjectPath()}` : '';
    if (!has(target)) {
      const last = localStorage.getItem(LAST_PROJECT_KEY) || '';
      const byName = last ? (state.projects || []).find((p) => p && p.path && p.name === last) : null;
      target = byName ? `p:${byName.path}` : (targets.find((t) => t.kind === 'project')?.value || '');
    }
    return { targets, target };
  }

  async function newScheduleWorkflows(target, { want = state.workflowId } = {}) {
    const workflows = await listWorkflowsApi();
    const auto = 'Auto, Worca picks';
    if (workflows === null) return [{ id: AUTO_WORKFLOW_ID, label: auto, disabled: false }, { id: DEFAULT_WORKFLOW_ID, label: DEFAULT_WORKFLOW_NAME, disabled: false }];
    // Why: The dialog can switch its target later: a workflow disabled here would stay so for a project.
    return form.workflowChoices(workflows, { simple: !levelAtLeast('advanced'), want, workspace: false })
      .map((w) => ({ id: w.id, label: capabilitiesOf(w.id).decidesTopology ? auto : w.label, disabled: w.disabled,
        ...(capabilitiesOf(w.id).takesMemoryScope ? { memoryScope: true } : {}) }));
  }

  async function submitNewSchedule(result) {
    const { task, target, workflowId, memoryScope, sync: _sync, ...when } = result;
    let body;
    if (memoryScope) {
      const name = (state.projects || []).find((p) => p && p.path === target.projectDir)?.name || target.projectDir;
      const { prompt, title } = defragRunText(memoryScope, name);
      body = { prompt, title, workflowId, projectDir: target.projectDir, memoryScope, guardrailsId: 'normal', ...when };
    } else {
      body = {
        prompt: task, workflowId,
        ...(target.kind === 'workspace' ? { workspaceId: target.workspaceId } : { projectDir: target.projectDir }),
        ...when,
      };
    }
    if (body.after && 'branchGone' in body.after) { const { branchGone: _bg, ...a } = body.after; body.after = a; }
    const out = await postWithAsks({ post: (b) => postJson('/api/run', b), body, handlers: [startTeamCapAsk] });
    if (out.lost) return { error: `${NO_ANSWER.title}. ${NO_ANSWER.detail}` };
    if (out.status === 202 && out.data.runId) {
      notify({ tone: 'ok', title: 'Scheduled', detail: scheduleWhenText(result) });
      return { ok: true, answer: out.data };
    }
    return { error: out.data.error || 'The schedule could not be saved.' };
  }

  let newScheduleSeq = 0;
  async function newScheduleDefaults() {
    try {
      const res = await fetch('/api/settings');
      const d = res.ok ? (await safeJson(res))?.schedule : null;
      if (d && typeof d === 'object') return { ...deps.schedulesView.defaults, ...d };
    } catch {}
    return deps.schedulesView.defaults;
  }
  async function openNewScheduleDialog(ex = null, { stay = false } = {}) {
    const my = ++newScheduleSeq;
    const view = document.querySelector('.view[data-view="new"]');
    const where = stay ? router.currentShownView : 'new';
    const here = () => my === newScheduleSeq && router.currentShownView === where;
    try {
      try { await deps.bootProjects; } catch {}
      if (levelAtLeast('advanced')) { try { await withWorkspaces(); } catch {} }
      const { targets, target } = scheduleTargets();
      if (ex?.target && !targets.some((t) => t.value === ex.target)) return;
      const start = ex?.target || target;
      const workflows = await newScheduleWorkflows(targets.find((t) => t.value === start) || null, { want: ex?.workflowId || state.workflowId });
      const defaults = await newScheduleDefaults();
      if (!here()) return;
      let answer = null;
      const result = await openScheduleDialog({
        mode: 'new', task: ex?.task || '', targets, target: start, workflows, workflowId: ex?.workflowId || state.workflowId,
        ...(ex?.memoryScope ? { memoryScope: ex.memoryScope } : {}),
        initial: ex ? ex.pick(Date.now(), browserTimeZone(), defaults) : null,
        defaults,
        loadOptions: fetchAfterOptions, gitOn: gitOn(),
        submit: async (r) => {
          const out = await submitNewSchedule(r);
          if (out.ok) answer = out.answer;
          return out;
        },
      });
      if (result && answer) location.hash = scheduleHref(answer.scheduleId ? { scheduleId: answer.scheduleId } : { ticketId: answer.runId });
      else if (!result && here() && !stay) location.hash = 'schedules';
    } finally {
      if (my === newScheduleSeq) view?.classList.remove('sched-first');
    }
  }

  const ENDED_TICKET = { missed: 'was missed', canceled: 'was canceled', failed: 'could not start', skipped: 'was skipped' };
  async function openAfterForNew(ref) {
    const id = ref.startsWith('t:') ? ref.slice(2) : ref;
    let r;
    try {
      const res = await fetch(`/api/schedules/after/${encodeURIComponent(id)}`);
      if (!res.ok) { form.setFormMsg((await safeJson(res)).error || 'That run was not found.', 'err'); return; }
      r = await res.json();
    } catch { form.setFormMsg('That run was not found.', 'err'); return; }
    if (r.kind === 'ticket' && ENDED_TICKET[r.status]) { form.setFormMsg(`‘${r.title || 'That run'}’ ${ENDED_TICKET[r.status]}. Nothing to wait for.`, 'err'); return; }
    // Why: If that run's branch is gone, the branch of an earlier chat card would stay the source branch.
    form.wantBranches();
    if (r.workspaceId) {
      await form.ensureWorkspaceOptions();
      if (!state.workspaces.some((w) => w && w.id === r.workspaceId)) { form.setFormMsg('That run’s workspace is not registered.', 'err'); return; }
      form.setRunTarget('workspace');
      if (el.workspaceSelect) { el.workspaceSelect.value = r.workspaceId; el.workspaceSelect.dispatchEvent(new window.Event('change', { bubbles: true })); }
    } else if (r.projectDir) {
      const find = () => state.projects.findIndex((x) => x && x.path === r.projectDir);
      let idx = find();
      if (idx < 0) { await form.loadProjects(); idx = find(); }
      if (idx < 0) { form.setFormMsg('That run’s project is not registered.', 'err'); return; }
      form.setRunTarget('project');
      el.projectSelect.selectedIndex = idx + 1;
      // Why: Awaited, a Start pressed while the setup still loads would run at once, not after that run.
      void form.onProjectChanged();
    } else { form.setFormMsg('That run’s project is not registered.', 'err'); return; }
    setPendingSchedule({ after: { kind: r.kind, id: r.id, title: r.title || null, branchGone: !!r.branchGone }, afterPolicy: endedBadly(r) ? 'any' : 'done' });
    try { el.prompt?.focus(); } catch {}
  }
  function closeStartMenu() {
    if (!el.startMenu || el.startMenu.hidden) return;
    el.startMenu.hidden = true;
    el.startMore?.setAttribute('aria-expanded', 'false');
  }

  function wireScheduleLine() {
    el.newSchedChange?.addEventListener('click', () => { void openScheduleForNew(); });
    el.newSchedClear?.addEventListener('click', () => setPendingSchedule(null));
  }

  function wireStartMenu() {
    if (el.startMore && el.startMenu) {
      el.startMore.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = el.startMenu.hidden;
        el.startMenu.hidden = !open;
        el.startMore.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) el.startMenuSchedule?.focus();
      });
      el.startMenuNow?.addEventListener('click', () => { closeStartMenu(); setPendingSchedule(null); el.form.requestSubmit(el.startBtn); });
      el.startMenuSchedule?.addEventListener('click', () => { closeStartMenu(); void openScheduleForNew(); });
      document.addEventListener('click', (e) => { if (!e.target.closest('#start-split')) closeStartMenu(); });
      el.startMenu.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); closeStartMenu(); el.startMore.focus(); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const items = [...el.startMenu.querySelectorAll('button')];
          const i = items.indexOf(document.activeElement);
          items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
        }
      });
    }
  }

  return {
    get pendingSchedule() { return pendingSchedule; }, setPendingSchedule, openScheduleExample, takeScheduleExample,
    openNewScheduleDialog, openAfterForNew, closeStartMenu, wireScheduleLine, wireStartMenu,
  };
}
