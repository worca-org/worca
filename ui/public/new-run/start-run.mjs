// ui/public/new-run/start-run.mjs — Start on the New run form: what holds the button back, the body it sends, and every answer the
// server gives to it.
import { fmtUsd } from '../../../src/shared/format.mjs';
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
import { defragRunText } from '../scheduled-runs/schedule-words.mjs';
import { collectSourcePane } from '../source-pane.mjs';
import { fmtResetAt } from '../stats-view.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { PREVIOUS_BRANCH } from './branches.mjs';
import { scheduleWhenText } from './form-schedule.mjs';

/** The run body's keys that only mean something in a git repository. */
const BRANCH_KEYS = ['sourceBranch', 'sourceBranchByKey', 'featureBranch', 'featureBranchSuggested', 'featureBranchFallback',
  'sameAsSource', 'sourceFromPrevious', 'syncBeforeStart', 'syncOnDiverged'];

export function createStartRun({ host: el, deps, form }) {
  const {
    runs, state, presetBlockReason, showView, upsertRun, gs, hideViewer, renderRunningView, rdHash, updateNavCounts, parseHash, startAsks,
    paintPresetBroken, clearRerun, applyPresetSwitches, openEngineSetup, runDetailParts,
  } = deps;

  // True between "Start clicked" and the POST /api/run settling. Any budget repaint
  // landing inside that window — a `budget-changed` broadcast, an archive's
  // `pipelines-changed`, another run's `done`, the slow tick — runs
  // applyBudgetToNewView, which writes start.disabled unconditionally; without this
  // flag such a repaint re-enables Start mid-submit and a fast second click starts
  // the same run twice.
  let startSubmitInFlight = false;

  /** The new-run form: warn when a node's model is :free and fewer requests are left than a run takes. */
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

  /** The runs this page holds, newest first, for the typical-run figure. */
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
    const presetReason = presetBlockReason();   // a preset with a broken reference (#712)
    const planReason = state.planRefusal || '';   // the Plan source with a workflow that writes its own plan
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

  // The New run body the form's choices make, before the task (prompt, source, schedule, extras): the submit
  // handler starts it, and Save current setup… keeps its choices as a run preset (#712). The target is not
  // checked here — the submit handler refuses a missing project or workspace first.
  function buildRunBody() {
    const target = state.runTarget === 'workspace' || state.runTarget === 'none' ? state.runTarget : 'project';
    const workspaceId = target === 'workspace' ? ((el.workspaceSelect && el.workspaceSelect.value) || '') : '';
    const projectDir = target === 'project' ? form.selectedProjectPath() : '';
    const title = el.title.value.trim();
    const isDefragRun = capabilitiesOf(state.workflowId).takesMemoryScope;
    form.autoSameAsSource();   // Enter-to-submit, or a click before the feature input's `change`, must not skip the switch
    const body = {
      title: title || undefined,
      workflowId: state.workflowId || DEFAULT_WORKFLOW_ID,
      // Always the picked set: the server's default for an omitted key is the
      // install default, which is not Permissive on a fresh install (G13), so an
      // explicit Permissive pick must be sent. Absent only when the list never loaded.
      guardrailsId: isDefragRun && state.guardrailsId === 'permissive' ? 'normal' : (state.guardrailsId || undefined),
      // MCP registry (§6.2): absent unless something is opted out, so default bodies stay byte-identical;
      // a memory-defrag run starts no registry servers (§6.1), so it sends none.
      mcpOptOut: state.mcpOptOut.length && !isDefragRun ? [...state.mcpOptOut] : undefined,
      mock: el.mock.checked,
      sourceBranch: (el.sourceBranch && el.sourceBranch.value) || undefined,
      featureBranch: (el.featureBranch && el.featureBranch.value.trim()) || undefined,
      // Auto only (spec §7.2): this run's switch; the server falls back to the project setting
      // when absent. JSON.stringify drops an own key whose value is `undefined`.
      humanInLoop: capabilitiesOf(state.workflowId).decidesTopology ? !!(el.humanInLoop && el.humanInLoop.checked) : undefined,
      // Only this workflow carries it: every other run body stays byte-identical to the legacy one.
      memoryScope: isDefragRun ? state.memoryScope : undefined,
      // Night mode per-run opt-in: only when ticked, so every other run body stays byte-identical.
      nightMode: el.nightMode && el.nightMode.checked ? true : undefined,
      // #943: only when ticked (and never on a defragment run, which IS memory), so every other body stays byte-identical.
      noMemory: !isDefragRun && el.noMemory && el.noMemory.checked ? true : undefined,
      // Engine: only a non-default one is sent, and the consent only with it and only when
      // ticked, so a Claude run's body stays byte-identical.
      // The engine shown is the engine that runs: Claude goes unsent only when the default is KNOWN
      // to be Claude (a failed or stale defaults read must not let the server pick a Codex default).
      engine: state.engine !== 'claude' ? state.engine : (state.runDefaults?.engine?.value === 'claude' ? undefined : 'claude'),
      pr: form.runPrFields().body(),   // only a value the person changed from the setting
      // Whatever the run's own engine: a step may be pinned to a harness that needs the consent (the box shows only beside
      // an overridable refusal and is cleared per attempt).
      allowUnguardedEngine: el.engineAllowUnguarded && el.engineAllowUnguarded.checked ? true : undefined,
      // Run tags (#718): omitted when empty, so a legacy body stays byte-identical. A slot wins its key.
      tags: (() => {
        const all = normaliseTags([...form.runTagInput.get(), ...form.runTagDims.get()]).tags;
        return all.length ? all : undefined;
      })(),
      // Execution environment: sent only when it differs from the default this run gets (none known = local),
      // so a default run's body stays byte-identical. A saved E2B default the run cannot take goes unsent:
      // the server runs it locally and says why in the run log.
      ...(state.execEnv !== form.runExecEnvDefault() ? { execEnv: state.execEnv } : {}),
    };
    // Run on the source branch: a flag on the wire, never a feature name (the run auto-names its hidden branch).
    if (el.sameAsSource && el.sameAsSource.checked) { body.sameAsSource = true; delete body.featureBranch; }
    else if (form.smartNaming) Object.assign(body, form.smartNaming.bodyExtras());   // Smart run naming: a still-suggested branch is marked
    if (target === 'workspace') {
      body.workspaceId = workspaceId;
      // Per-project source branches: { [projectKey]: branch }. Omit empties (the
      // "auto" placeholder) so the server falls back to each project's default.
      const byKey = {};
      if (el.wsSourceBranches) {
        el.wsSourceBranches.querySelectorAll('select.ws-src-select').forEach((s) => {
          const key = s.dataset.projectKey;
          const val = (s.value || '').trim();
          if (key && val) byKey[key] = val;
        });
      }
      if (Object.keys(byKey).length) body.sourceBranchByKey = byKey;
      // The single #sourceBranch is hidden in workspace mode — don't send it. (The
      // body literal sets `sourceBranch: ... || undefined`, so the key still EXISTS
      // with value undefined; delete it so `'sourceBranch' in body` is false.)
      delete body.sourceBranch;
    } else if (target === 'none') {
      body.noProject = true;
    } else {
      body.projectDir = projectDir;
    }
    // Run chains: the previous run's branch is a flag on the wire, never a branch name.
    if (body.sourceBranch === PREVIOUS_BRANCH) { delete body.sourceBranch; body.sourceFromPrevious = true; }
    if (target === 'workspace' && el.wsSourcePrevious && el.wsSourcePrevious.classList.contains('on') && form.pendingSchedule && form.pendingSchedule.after) {
      delete body.sourceBranchByKey; body.sourceFromPrevious = true;
    }

    // #527: Auto-sync only when the person touched the switch for this run (untouched, each
    // member follows its own sync.beforeRun). Before the schedule merge, so the sheet's choice wins.
    if (state.sync.autoSync !== null && form.syncApplies() && levelAtLeast('advanced')) body.syncBeforeStart = state.sync.autoSync;
    return body;
  }

  // #555: card alerts for New pipeline go into #run-form, directly above its own action row
  // (div.actions[data-card-actions], the parent of #start-split and a direct child of the form).
  // cardAlert picks the form's OWN row (:scope >); the first descendant row in document order is
  // the hidden inline add-project panel's .add-project-actions.
  function newFormCard() { return el.form; }

  // Create the local run model for a run THIS tab just started and switch to the
  // Running view. We do NOT send a subscribe here: live events arrive via the
  // server's broadcast, and a subscribe would double-replay this run's buffer on
  // the next hello.
  // [v2/C2] beginRun is POSITIONAL. opts is an optional 4th arg carrying workspace
  // attribution ({workspaceId, workspaceName}); in workspace mode the card label
  // prefers the workspace name. Project mode passes {} and is byte-identical.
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
      workMode: opts.workMode || undefined,        // P3: 'none' for a run without a project (undefined: the frames say)
      pipelineId: opts.pipelineId || undefined,
    });
    hideViewer();
    updateNavCounts();
    gs.startedRunId = runId;   // the Getting-started tours end on THIS run's page
    // Straight onto the new run's own page (its glance), not the Runs list: the list
    // is where you pick among runs, and you just picked this one. Name the run: a bare
    // route would first reopen (and acknowledge) the remembered run.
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
      // Enter in any field submits the form directly, bypassing the disabled Start
      // button — so the in-flight window has to be closed here too, not only via
      // start.disabled, or a second Enter starts the same run twice.
      if (startSubmitInFlight) return;
      setFormMsg('', '');
      clearFieldErrors(el.form); cardAlert(newFormCard(), null);

      // Target branch (§5.4 mutual exclusivity): workspace mode sends {workspaceId}
      // and NO projectDir; project mode sends {projectDir} and NO workspaceId.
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

      const source = (el.sourceRadios.find((r) => r.checked) || {}).value || 'prompt';
      const promptText = el.prompt.value.trim();
      const mdText = el.promptMarkdown.value.trim();
      const title = el.title.value.trim();

      // Memory defragment (agent memory §7.3): one scope, a synthesised brief, and the `normal`
      // guardrails the API wrappers use unless the user deliberately picked another set.
      const isDefragRun = capabilitiesOf(state.workflowId).takesMemoryScope;

      const body = buildRunBody();

      const psrc = state.activePluginSource;
      // Attached Requirements features stand in for the typed task; only their seqs go to the server.
      const attachedItems = flagOn('requirements') && !psrc ? form.newRunAttachStore.get().items : [];
      if (isDefragRun) {
        // A defragment run needs no task text: synthesise the same brief and title the API wrapper
        // sends, whatever the shared source switch says (the markdown / plugin panes are skipped).
        const { prompt: dp, title: dt } = defragRunText(state.memoryScope, form.selectedProjectName());
        body.prompt = promptText || dp;
        if (!title) body.title = dt;
      } else if (psrc) {
        const picked = collectSourcePane(el.pluginSourcePane);
        if (picked.error) return cardAlert(newFormCard(), { title: 'Run not started', detail: picked.error });
        // The profile travels with the run and is pinned onto the row, so a result
        // is reported back to the instance the task actually came from even if the
        // project is re-bound in the meantime.
        body.source = {
          type: 'plugin', plugin: psrc.plugin, sourceId: psrc.sourceId,
          taskId: picked.taskId, inputs: picked.inputs,
          profile: state.activePluginProfile || undefined,
        };
      } else if (source === 'markdown') {
        if (!mdText && !attachedItems.length) return fieldError(el.promptMarkdown, 'Provide markdown text or load a .md file.');
        if (mdText) body.promptMarkdown = mdText;
      } else if (source === 'plan') {
        // A sibling of the prompt and markdown branches: the plan, and the request beside it as the prompt (C11).
        const planError = form.planPane.error() || state.planRefusal;
        if (planError) return cardAlert(newFormCard(), { title: 'Run not started', detail: planError });
        body.plan = form.planPane.value();
        const request = form.planPane.request();
        if (request) body.prompt = request;
      } else {
        if (!promptText && !attachedItems.length) return fieldError(el.prompt, 'Provide a prompt describing the task.');
        if (promptText) body.prompt = promptText;
      }
      if (attachedItems.length) {
        body.requirements = attachedItems.map((i) => ({ seq: i.seq }));
        // Beside a plan the plan's title stands (D9): no title is suggested from the requirements.
        if (!body.plan) {
          if (!title) body.title = suggestTitle(attachedItems);
        }
      }

      // A time picked earlier (Schedule… in the split menu, Schedules › Schedule a run, Change…)
      // rides the same POST /api/run body — `scheduledFor` (once) or `repeat` (recurring).
      const scheduling = !!form.pendingSchedule;
      // #527: a base that cannot start from origin blocks the start (the switch itself is in buildRunBody).
      if (state.sync.blocked && levelAtLeast('advanced')) return cardAlert(newFormCard(), { title: 'Run not started', detail: `${state.sync.blocked} can’t start from origin yet. Push its commits, or use Local copy.` });
      if (scheduling) {
        const { sync: schedSync, ...schedRest } = form.pendingSchedule;
        Object.assign(body, schedRest);
        // branchGone is a form hint (openAfterForNew), never part of the wire's { kind, id, title }.
        if (body.after && 'branchGone' in body.after) { const { branchGone: _bg, ...a } = body.after; body.after = a; }
        if (schedSync && typeof schedSync.beforeRun === 'boolean') body.syncBeforeStart = schedSync.beforeRun;
        if (schedSync && (schedSync.onDiverged === 'origin' || schedSync.onDiverged === 'fail')) body.syncOnDiverged = schedSync.onDiverged;
      }
      // No branch to start from or to make. Schedule fields stay: the server's 400 shows in the card.
      if (!gitOn() || target === 'none' || el.form.dataset.workMode === 'folder') for (const k of BRANCH_KEYS) delete body[k];
      // Run presets (#712): the run-only lane. Agent picks and loop budgets ride the per-run overlay and
      // human-in-the-loop its body key, so the project config never changes; every other key came from the form.
      if (state.preset) {
        const s = state.preset.setup;
        body.presetId = state.preset.id;
        if (s.overlay && !capabilitiesOf(state.workflowId).decidesTopology) body.overlay = structuredClone(s.overlay);
        if (typeof s.humanInLoop === 'boolean') body.humanInLoop = s.humanInLoop;
      } else if (state.rerun) {
        // Rerun: the same run-only lane, with no presetId. The overlay names the earlier run's nodes, so it rides only
        // while the form still runs that workflow (a changed workflow drops it, as a preset's does).
        const s = state.rerun.setup;
        if (s.overlay && !capabilitiesOf(state.workflowId).decidesTopology && (!s.workflowId || s.workflowId === state.workflowId)) body.overlay = structuredClone(s.overlay);
        if (typeof s.humanInLoop === 'boolean') body.humanInLoop = s.humanInLoop;
      }
      const rerunHeld = state.rerun;   // the form this Start came from: a reply may land after another Rerun opened
      if (rerunHeld && rerunHeld.runId) body.rerunOf = rerunHeld.runId;
      // 05-6: a form a chat card's Advanced filled starts that card; the server flips it as for the card's own Start. The
      // Runs in pick is named even at the default: with no execEnv key the server would take the card's.
      const askHeld = state.askLink;
      if (askHeld) {
        body.askThreadId = askHeld.threadId;
        body.askCardId = askHeld.cardId;
        if (!('execEnv' in body)) body.execEnv = state.execEnv || form.runExecEnvDefault();
      }
      const dropAskLink = () => { if (askHeld && state.askLink === askHeld) state.askLink = null; };

      // #555: withButton owns #start-btn from here, and reads undefined as success, so every exit
      // returns an explicit { ok }. A failed or cancelled start never shows "Started".
      const notStarted = (detail) => {
        cardAlert(newFormCard(), { title: scheduling ? 'Not scheduled' : 'Run not started', detail });
        return { ok: false };
      };
      let submittedTask = form.snapshotTask();   // #687: cleared once the server accepts it
      // The server took the run, to start now or at its time: the form gives up what went with it and keeps the choices.
      const askedBranches = form.wantedBranches;
      const afterAccepted = () => {
        form.spendWanted(askedBranches);
        form.resetSyncChoice();
        form.showEngineRefusal(null);
        form.clearTask(submittedTask);
        clearRerun();
        dropAskLink();
        if (attachedItems.length) form.newRunAttachStore.clear();   // the server accepted the run: the features it took are spent
        applyPresetSwitches();   // clearTask unchecks Run on the source branch (#688); a preset keeps its own
      };

      await withButton(el.startBtn, async () => {
        // Guard the whole in-flight window: applyBudgetToNewView also drives
        // start.disabled, and this run's own creation event repaints it. Set INSIDE the callback:
        // idleDisabled reads it, so set before withButton it would make a second Start during the
        // previous one's "Started" look gated, skip it and leave the flag stuck.
        // Whatever happens in here ends in the finally below, so no exit can leave the form locked.
        startSubmitInFlight = true;
        if (el.startMore) el.startMore.disabled = true;
        try {
          // Upload the selected extra files' bytes; the server writes them to a temp
          // dir and the orchestrator copies them into the pipeline's extras/ folder.
          await form.extrasAdding;   // a pick still being checked lands first; the task sent is the list as it then is
          if (form.extrasFailure) {   // told once: the person picks the file again, or presses Start again without it
            const failed = form.extrasFailure;
            form.extrasFailure = null;
            throw failed;
          }
          submittedTask = { ...submittedTask, extras: [...form.extrasFiles] };   // typed fields stay as sent; only the list is refreshed
          const collected = await form.collectExtras();
          if (collected.unreadable) return notStarted(`Could not read the attached file "${collected.unreadable}". Attach it again or remove it.`);
          const extras = collected.extras;
          if (extras.length) body.extras = extras;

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
          // An attached feature was archived, removed or moved out of scope: the server says which.
          if (out.status === 409 && data.code === 'REQUIREMENTS_UNAVAILABLE') {
            return notStarted(data.error || 'An attached feature is no longer available.');
          }
          // The engine gate refused before anything started: say why under the form, offer the
          // consent when it lifts the refusal, and let the user start again.
          if (!out.ok && data.code === 'engine-refused') {
            form.showEngineRefusal(data);
            return notStarted(data.overridable ? (state.engine !== 'claude' ? 'Tick Allow unguarded to run anyway, or pick Claude.' : 'Tick Allow unguarded to run anyway.') : (data.error || 'The engine cannot run this.'));
          }
          // Signed out with nothing else to run on: the sign-in steps, not a paused run.
          if (out.status === 409 && data.code === 'claude-signed-out') {
            openEngineSetup('claude');
            return notStarted(data.error);
          }
          // A preset whose references are gone (#712): the broken card names each one, Start waits for them.
          if (out.status === 409 && data.code === 'preset-broken' && state.preset) {
            state.preset.broken = Array.isArray(data.broken) ? data.broken : [];
            paintPresetBroken();
            applyBudgetToNewView();
            return notStarted(data.error);
          }
          // Enforced tags (D13): the server's reason goes under the tag field, not into a card alert.
          if (out.status === 422 && data.fields?.tags) {
            form.paintRunTagDimsWarn(data.fields.tags);
            return { ok: false };
          }
          if (!out.ok && (data.code === 'FOLDER_TOO_BIG' || data.code === 'FOLDER_IS_WORCA_HOME')) { fieldError(target === 'workspace' ? el.workspaceSelect : el.projectSelect, data.error || 'This folder is too big to copy.'); return { ok: false }; }   // P5: a workspace's Folder member — the project select is hidden then
          if (!out.ok || !data.runId) {
            // The card was answered elsewhere (started, scheduled, declined): keep the form, drop only the link.
            if (out.status === 409 && askHeld && /^card is /.test(String(data.error || ''))) {
              dropAskLink();
              return notStarted('This run is no longer linked to the proposal in Chat: it was answered there meanwhile. Press Start again to start it on its own.');
            }
            // The alert title already says "Run not started" / "Not scheduled".
            if (data.error === 'rerun-source-not-found' && rerunHeld && state.rerun === rerunHeld) {
              // The earlier run is gone: keep everything the form holds, drop only the link, so the next Start is a plain new run.
              rerunHeld.runId = null;
              return notStarted('The run this was copied from is gone. Press Start again to start it as a new run.');
            }
            return notStarted(((data.error === 'rerun-source-not-found' || data.error === 'run-not-ended') && data.message) || data.error || `The server answered ${out.status}.`);
          }
          // 202: nothing is running — the request is a ticket now. Show it where it lives.
          if (data.status === 'scheduled') {
            const picked = form.pendingSchedule;   // read before the form resets
            const line = `${title || 'Untitled run'} · ${picked ? scheduleWhenText(picked) : 'Starts later'}`;
            form.setPendingSchedule(null);   // the form is a plain Start run form again
            afterAccepted();
            // Keep the warn tone when the server attached a budget warning. The Schedules page already
            // shows the ticket, so the toast needs no Open action.
            notify({ tone: data.budgetWarning ? 'warn' : 'ok', title: 'Scheduled', detail: data.budgetWarning ? `${line} · ${data.budgetWarning}` : line });
            location.hash = scheduleHref(data.scheduleId ? { scheduleId: data.scheduleId } : { ticketId: data.runId });   // lands on its row, opened
            return { ok: true };
          }

          // begin tracking the new run (creates a local model + switches to Running)
          beginRun(data.runId, projectDir, title,
            target === 'workspace' ? { workspaceId, workspaceName, projectNames: workspaceProjectNames }
              : target === 'none' ? { workMode: 'none', pipelineId: data.pipelineId } : {});   // P3: painted as No project before its first frame
          afterAccepted();
          // D6: the user is on the run's page now, so the result is a toast, not a #form-msg line.
          // The run's page is the confirmation (audit F-24): no toast when it is already open.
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
          // More runs can be started at once — unless the budget just went over, in which case idleDisabled keeps Start disabled.
          startSubmitInFlight = false;
          if (el.startMore) el.startMore.disabled = false;
        }
      }, { busy: scheduling ? 'Scheduling…' : 'Starting…', done: scheduling ? 'Scheduled' : 'Started',
        idleDisabled: () => !!deps.budgetState.budget?.blocked || startSubmitInFlight || !!form.runTagGate() || !!presetBlockReason() || !!state.planRefusal });
    });
  }

  return { applyFreeDailyToNewView, applyBudgetToNewView, buildRunBody, beginRun, setFormMsg, wireSubmit };
}
