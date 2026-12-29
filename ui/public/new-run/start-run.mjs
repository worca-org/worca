import { fmtUsd } from '../../../src/shared/format.mjs';
import { HINDSIGHT_NAME } from '../../../src/shared/hindsight.mjs';
import { normaliseTags } from '../../../src/shared/run-tags.mjs';
import { capabilitiesOf, DEFAULT_WORKFLOW_ID } from '../../../src/shared/workflow-capabilities.mjs';
import { cardAlert, clearFieldErrors, fieldError, notify, withButton } from '../feedback.mjs';
import { flagOn } from '../flags.mjs';
import { gitOn } from '../git-gate.mjs';
import { newRunFreeWarning, typicalFreeRun } from '../openrouter-free-view.mjs';
import { projectName } from '../page-util.mjs';
import { suggestTitle } from '../requirements-attach/title.mjs';
import { appendLog } from '../runs/log-pane.mjs';
import { NO_ANSWER, postJson, postWithAsks } from '../runs/refusal-retry.mjs';
import { scheduleHref } from '../scheduled-runs/schedule-links.mjs';
import { collectSourcePane } from '../source-pane.mjs';
import { fmtResetAt } from '../stats-view.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { PREVIOUS_BRANCH } from './branches.mjs';
import { scheduleWhenText } from './form-schedule.mjs';

const BRANCH_KEYS = ['sourceBranch', 'sourceBranchByKey', 'featureBranch', 'featureBranchSuggested', 'featureBranchFallback',
  'sameAsSource', 'sourceFromPrevious', 'syncBeforeStart', 'syncOnDiverged'];

const dropBranches = (body) => { for (const k of BRANCH_KEYS) delete body[k]; };

export function createStartRun({ host: el, deps, form }) {
  const {
    runs, state, presetBlockReason, showView, upsertRun, gs, hideViewer, renderRunningView, rdHash, updateNavCounts, parseHash, startAsks,
    paintPresetBroken, clearRerun, applyPresetSwitches, openEngineSetup, runDetailParts,
  } = deps;

  let startSubmitInFlight = false;
  const scansRuns = () => capabilitiesOf(state.workflowId).scansRuns;

  function applyFreeDailyToNewView() {
    const note = document.getElementById('newFreeNote');
    if (!note) return;
    const s = deps.freeDailyState.status;
    const free = new Set((s && Array.isArray(s.models) ? s.models : []).map((m) => String(m).toLowerCase()));
    const usesFree = Object.values(form.agentRowsById || {}).some((r) => r && r.model && free.has(String(r.model).toLowerCase()));
    const msg = newRunFreeWarning(s, { typical: typicalFreeRun(recentRunsForFree()), usesFree });
    note.hidden = !msg;
    note.textContent = msg || '';
  }

  function recentRunsForFree() {
    return [...runs.values()].sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  }

  function applyBudgetToNewView() {
    const b = deps.budgetState.budget;
    const note = document.getElementById('newBlockedNote');
    const start = document.getElementById('start-btn');
    if (!note || !start) return;
    const blocked = !!(b && b.blocked);
    const tagReason = form.runTagGate();
    const presetReason = presetBlockReason();
    const planReason = state.planRefusal || '';
    start.disabled = blocked || startSubmitInFlight || !!tagReason || !!presetReason || !!planReason;
    note.hidden = !blocked;
    if (blocked) {
      const w = b.resetPeriod === 'weekly' ? 'week' : 'month';
      const msg = `Total budget reached: ${fmtUsd(b.windowSpendUsd)} of ${fmtUsd(b.totalLimitUsd)} ` +
        `spent this ${w}. New pipelines are blocked until ${fmtResetAt(b.windowEndMs)}, ` +
        `or a higher total limit in Settings.`;
      note.textContent = msg;
      start.title = msg;
    } else {
      start.title = presetReason || tagReason || planReason || '';
    }
  }

  function buildRunBody() {
    const target = state.runTarget === 'workspace' || state.runTarget === 'none' ? state.runTarget : 'project';
    const workspaceId = target === 'workspace' ? ((el.workspaceSelect && el.workspaceSelect.value) || '') : '';
    const projectDir = target === 'project' ? form.selectedProjectPath() : '';
    const scans = scansRuns();
    const title = scans ? '' : el.title.value.trim();
    if (!scans) form.autoSameAsSource();
    const body = {
      title: title || undefined,
      workflowId: state.workflowId || DEFAULT_WORKFLOW_ID,
      guardrailsId: state.guardrailsId || undefined,
      mcpOptOut: state.mcpOptOut.length && !scans ? [...state.mcpOptOut] : undefined,
      mock: el.mock.checked,
      sourceBranch: (el.sourceBranch && el.sourceBranch.value) || undefined,
      featureBranch: (el.featureBranch && el.featureBranch.value.trim()) || undefined,
      humanInLoop: capabilitiesOf(state.workflowId).decidesTopology ? !!(el.humanInLoop && el.humanInLoop.checked) : undefined,
      scanRuns: scans ? state.scanRuns : undefined,
      nightMode: el.nightMode && el.nightMode.checked ? true : undefined,
      noMemory: !scans && el.noMemory && el.noMemory.checked ? true : undefined,
      engine: state.engine !== 'claude' ? state.engine : (state.runDefaults?.engine?.value === 'claude' ? undefined : 'claude'),
      pr: scans ? undefined : form.runPrFields().body(),
      allowUnguardedEngine: el.engineAllowUnguarded && el.engineAllowUnguarded.checked ? true : undefined,
      tags: (() => {
        const all = normaliseTags([...form.runTagInput.get(), ...form.runTagDims.get()]).tags;
        return all.length ? all : undefined;
      })(),
      ...(state.execEnv !== form.runExecEnvDefault() ? { execEnv: state.execEnv } : {}),
    };
    if (el.sameAsSource && el.sameAsSource.checked) { body.sameAsSource = true; delete body.featureBranch; }
    else if (form.smartNaming) Object.assign(body, form.smartNaming.bodyExtras());
    if (target === 'workspace') {
      body.workspaceId = workspaceId;
      const byKey = {};
      if (el.wsSourceBranches) {
        el.wsSourceBranches.querySelectorAll('select.ws-src-select').forEach((s) => {
          const key = s.dataset.projectKey;
          const val = (s.value || '').trim();
          if (key && val) byKey[key] = val;
        });
      }
      if (Object.keys(byKey).length) body.sourceBranchByKey = byKey;
      delete body.sourceBranch;
    } else if (target === 'none') {
      body.noProject = true;
    } else {
      body.projectDir = projectDir;
    }
    if (body.sourceBranch === PREVIOUS_BRANCH) { delete body.sourceBranch; body.sourceFromPrevious = true; }
    if (target === 'workspace' && el.wsSourcePrevious && el.wsSourcePrevious.classList.contains('on') && form.pendingSchedule && form.pendingSchedule.after) {
      delete body.sourceBranchByKey; body.sourceFromPrevious = true;
    }

    if (state.sync.autoSync !== null && form.syncApplies() && levelAtLeast('advanced')) body.syncBeforeStart = state.sync.autoSync;
    if (scans) dropBranches(body);
    return body;
  }

  function newFormCard() { return el.form; }

  function beginRun(runId, projectDir, title, opts = {}) {
    const label = title || opts.workspaceName || '(untitled)';
    upsertRun({
      runId,
      title: label,
      projectDir: projectDir || '',
      status: 'starting',
      local: true,
      kind: opts.workspaceId ? 'workspace-run' : 'run',
      workspaceId: opts.workspaceId || undefined,
      workspaceName: opts.workspaceName || undefined,
      projectNames: Array.isArray(opts.projectNames) && opts.projectNames.length ? opts.projectNames : undefined,
      workMode: opts.workMode || undefined,
      pipelineId: opts.pipelineId || undefined,
    });
    hideViewer();
    updateNavCounts();
    gs.startedRunId = runId;
    showView('running', runId);
    renderRunningView();
    location.hash = rdHash(runId);
  }

  function setFormMsg(text, kind) {
    el.formMsg.textContent = text;
    el.formMsg.className = 'form-msg' + (kind ? ' ' + kind : '');
  }

  function wireSubmit() {
    el.form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (startSubmitInFlight) return;
      setFormMsg('', '');
      clearFieldErrors(el.form); cardAlert(newFormCard(), null);

      const target = state.runTarget === 'workspace' || state.runTarget === 'none' ? state.runTarget : 'project';
      let projectDir = '';
      let workspaceId = '';
      let workspaceName = '';
      let workspaceProjectNames = null;
      if (target === 'workspace') {
        workspaceId = (el.workspaceSelect && el.workspaceSelect.value) || '';
        if (!workspaceId) return fieldError(el.workspaceSelect, 'Select a workspace first (or create one).');
        const ws = state.workspaces.find((w) => w && w.id === workspaceId);
        workspaceName = (ws && ws.name) || '';
        workspaceProjectNames = ws && Array.isArray(ws.projectPaths)
          ? ws.projectPaths.map(projectName) : null;
      } else if (target === 'project') {
        projectDir = form.selectedProjectPath();
        if (!projectDir) return fieldError(el.projectSelect, 'Select a project first (or add one).');
      }

      const scans = scansRuns();
      const source = scans ? '' : (el.sourceRadios.find((r) => r.checked) || {}).value || 'prompt';
      const promptText = el.prompt.value.trim();
      const mdText = el.promptMarkdown.value.trim();
      const title = scans ? HINDSIGHT_NAME : el.title.value.trim();

      const body = buildRunBody();

      const psrc = scans ? null : state.activePluginSource;
      const attachedItems = flagOn('requirements') && !psrc && !scans ? form.newRunAttachStore.get().items : [];
      if (psrc) {
        const picked = collectSourcePane(el.pluginSourcePane);
        if (picked.error) return cardAlert(newFormCard(), { title: 'Run not started', detail: picked.error });
        body.source = {
          type: 'plugin', plugin: psrc.plugin, sourceId: psrc.sourceId,
          taskId: picked.taskId, inputs: picked.inputs,
          profile: state.activePluginProfile || undefined,
        };
      } else if (source === 'markdown') {
        if (!mdText && !attachedItems.length) return fieldError(el.promptMarkdown, 'Provide markdown text or load a .md file.');
        if (mdText) body.promptMarkdown = mdText;
      } else if (source === 'plan') {
        const planError = form.planPane.error() || state.planRefusal;
        if (planError) return cardAlert(newFormCard(), { title: 'Run not started', detail: planError });
        body.plan = form.planPane.value();
        const request = form.planPane.request();
        if (request) body.prompt = request;
      } else if (!scans) {
        if (!promptText && !attachedItems.length) return fieldError(el.prompt, 'Provide a prompt describing the task.');
        if (promptText) body.prompt = promptText;
      }
      if (attachedItems.length) {
        body.requirements = attachedItems.map((i) => ({ seq: i.seq }));
        if (!body.plan) {
          if (!title) body.title = suggestTitle(attachedItems);
        }
      }

      const scheduling = !!form.pendingSchedule;
      if (!scans && state.sync.blocked && levelAtLeast('advanced')) return cardAlert(newFormCard(), { title: 'Run not started', detail: `${state.sync.blocked} can’t start from origin yet. Push its commits, or use Local copy.` });
      if (scheduling) {
        const { sync: schedSync, ...schedRest } = form.pendingSchedule;
        Object.assign(body, schedRest);
        if (body.after && 'branchGone' in body.after) { const { branchGone: _bg, ...a } = body.after; body.after = a; }
        if (schedSync && typeof schedSync.beforeRun === 'boolean') body.syncBeforeStart = schedSync.beforeRun;
        if (schedSync && (schedSync.onDiverged === 'origin' || schedSync.onDiverged === 'fail')) body.syncOnDiverged = schedSync.onDiverged;
      }
      if (scans || !gitOn() || target === 'none' || el.form.dataset.workMode === 'folder') dropBranches(body);
      if (state.preset) {
        const s = state.preset.setup;
        body.presetId = state.preset.id;
        if (s.overlay && !capabilitiesOf(state.workflowId).decidesTopology) body.overlay = structuredClone(s.overlay);
        if (typeof s.humanInLoop === 'boolean') body.humanInLoop = s.humanInLoop;
      } else if (state.rerun) {
        const s = state.rerun.setup;
        if (s.overlay && !capabilitiesOf(state.workflowId).decidesTopology && (!s.workflowId || s.workflowId === state.workflowId)) body.overlay = structuredClone(s.overlay);
        if (typeof s.humanInLoop === 'boolean') body.humanInLoop = s.humanInLoop;
      }
      const rerunHeld = state.rerun;
      if (rerunHeld && rerunHeld.runId) body.rerunOf = rerunHeld.runId;
      const askHeld = state.askLink;
      if (askHeld) {
        body.askThreadId = askHeld.threadId;
        body.askCardId = askHeld.cardId;
        if (!('execEnv' in body)) body.execEnv = state.execEnv || form.runExecEnvDefault();
      }
      const dropAskLink = () => { if (askHeld && state.askLink === askHeld) state.askLink = null; };

      const notStarted = (detail) => {
        cardAlert(newFormCard(), { title: scheduling ? 'Not scheduled' : 'Run not started', detail });
        return { ok: false };
      };
      let submittedTask = form.snapshotTask();
      const askedBranches = form.wantedBranches;
      const afterAccepted = () => {
        if (!scans) {
          form.spendWanted(askedBranches);
          form.resetSyncChoice();
          form.clearTask(submittedTask);
        }
        form.showEngineRefusal(null);
        clearRerun();
        dropAskLink();
        if (attachedItems.length) form.newRunAttachStore.clear();
        applyPresetSwitches();
      };

      await withButton(el.startBtn, async () => {
        startSubmitInFlight = true;
        if (el.startMore) el.startMore.disabled = true;
        try {
          let extras = [];
          if (scans) {
            await form.scanSizeRead;
            body.scanRuns = state.scanRuns;
          } else {
            await form.extrasAdding;
            if (form.extrasFailure) {
              const failed = form.extrasFailure;
              form.extrasFailure = null;
              throw failed;
            }
            submittedTask = { ...submittedTask, extras: [...form.extrasFiles] };
            const collected = await form.collectExtras();
            if (collected.unreadable) return notStarted(`Could not read the attached file "${collected.unreadable}". Attach it again or remove it.`);
            extras = collected.extras;
            if (extras.length) body.extras = extras;
          }

          const out = await postWithAsks({ post: (b) => postJson('/api/run', b), body, handlers: startAsks });
          if (out.stopped) {
            notify({ tone: 'warn', title: 'Start cancelled' });
            return { ok: false, cancelled: true };
          }
          if (out.lost) {
            cardAlert(newFormCard(), NO_ANSWER);
            return { ok: false };
          }
          const { data } = out;
          if (out.status === 409 && data.code === 'REQUIREMENTS_UNAVAILABLE') {
            return notStarted(data.error || 'An attached feature is no longer available.');
          }
          if (!out.ok && data.code === 'engine-refused') {
            form.showEngineRefusal(data);
            return notStarted(data.overridable ? (state.engine !== 'claude' ? 'Tick Allow unguarded to run anyway, or pick Claude.' : 'Tick Allow unguarded to run anyway.') : (data.error || 'The engine cannot run this.'));
          }
          if (out.status === 409 && data.code === 'claude-signed-out') {
            openEngineSetup('claude');
            return notStarted(data.error);
          }
          if (out.status === 409 && data.code === 'preset-broken' && state.preset) {
            state.preset.broken = Array.isArray(data.broken) ? data.broken : [];
            paintPresetBroken();
            applyBudgetToNewView();
            return notStarted(data.error);
          }
          if (!scans && out.status === 422 && data.fields?.tags) {
            form.paintRunTagDimsWarn(data.fields.tags);
            return { ok: false };
          }
          if (!out.ok && (data.code === 'FOLDER_TOO_BIG' || data.code === 'FOLDER_IS_WORCA_HOME')) { fieldError(target === 'workspace' ? el.workspaceSelect : el.projectSelect, data.error || 'This folder is too big to copy.'); return { ok: false }; }
          if (!out.ok || !data.runId) {
            if (out.status === 409 && askHeld && /^card is /.test(String(data.error || ''))) {
              dropAskLink();
              return notStarted('This run is no longer linked to the proposal in Chat: it was answered there meanwhile. Press Start again to start it on its own.');
            }
            if (data.error === 'rerun-source-not-found' && rerunHeld && state.rerun === rerunHeld) {
              rerunHeld.runId = null;
              return notStarted('The run this was copied from is gone. Press Start again to start it as a new run.');
            }
            return notStarted(((data.error === 'rerun-source-not-found' || data.error === 'run-not-ended') && data.message) || data.error || `The server answered ${out.status}.`);
          }
          if (data.status === 'scheduled') {
            const picked = form.pendingSchedule;
            const line = `${title || 'Untitled run'} · ${picked ? scheduleWhenText(picked) : 'Starts later'}`;
            form.setPendingSchedule(null);
            afterAccepted();
            notify({ tone: data.budgetWarning ? 'warn' : 'ok', title: 'Scheduled', detail: data.budgetWarning ? `${line} · ${data.budgetWarning}` : line });
            location.hash = scheduleHref(data.scheduleId ? { scheduleId: data.scheduleId } : { ticketId: data.runId });
            return { ok: true };
          }

          beginRun(data.runId, projectDir, title,
            target === 'workspace' ? { workspaceId, workspaceName, projectNames: workspaceProjectNames }
              : target === 'none' ? { workMode: 'none', pipelineId: data.pipelineId } : {});
          afterAccepted();
          const [openView, openParam] = parseHash();
          const onThatRun = (openView === 'running' && runDetailParts(openParam).runId === data.runId) || state.selectedRunId === data.runId;
          if (!onThatRun) {
            notify({ tone: 'ok', title: 'Run started', detail: title || '', key: `run-${data.runId}`,
              action: { label: 'Open run', run: () => { location.hash = rdHash(data.runId); } } });
          }
          if (extras.length) {
            appendLog({
              source: 'ui',
              level: 'system',
              text: `uploaded ${extras.length} extra file(s): ${extras.map((e) => e.name).join(', ')}`,
              ts: Date.now(),
            });
          }
          return { ok: true };
        } catch (err) {
          return notStarted(`Error: ${err.message}`);
        } finally {
          startSubmitInFlight = false;
          if (el.startMore) el.startMore.disabled = false;
        }
      }, { busy: scheduling ? 'Scheduling…' : 'Starting…', done: scheduling ? 'Scheduled' : 'Started',
        idleDisabled: () => !!deps.budgetState.budget?.blocked || startSubmitInFlight || !!form.runTagGate() || !!presetBlockReason() || !!state.planRefusal });
    });
  }

  return { applyFreeDailyToNewView, applyBudgetToNewView, buildRunBody, beginRun, setFormMsg, wireSubmit };
}
