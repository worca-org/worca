// ui/public/new-run/new-run-page.mjs — the New run form: its parts, entering and leaving it, and the order it is wired in.
// Each part has its own file and its own state:
//   workflow-picker.mjs        the New run form's workflow
//   guardrail-picker.mjs       the New run form's guardrail set
//   agent-rows.mjs             the New run form's Agents block
//   step-config.mjs            the project's stored setup behind the New run form
//   run-engine.mjs             what a run of the New run form runs on
//   run-tags.mjs               the New run form's tags
//   mock-switch.mjs            the New run form's Mock switch
//   task-source.mjs            where the task of the New run form comes from
//   task-files.mjs             the files of the New run form
//   attached-requirements.mjs  the Requirements features attached to a New run
//   task.mjs                   the task typed in the New run form as one thing
//   run-target.mjs             what a New run runs over
//   project-picker.mjs         the New run form's project select
//   branches.mjs               the New run form's branches
//   branch-outcomes.mjs        what a New run would start from
//   workspace-branches.mjs     a workspace in the New run form
//   start-run.mjs              Start on the New run form
//   form-schedule.mjs          a New run that starts later
//   prefill.mjs                the New run form opened filled in
// The setup below them (`state` in app.js) is shared with the presets, the policy line and the chat, which read the same form.
// `form` is what the parts and app.js read of each other: every part puts its functions on it, and what it lets others read of its state.
// While it starts, app.js calls wireSetup, wireTask, wireProject, wireRunTarget, wireStart, mountAttachedRequirements and
// mountSmartNaming in this order: listeners fire in the order they are added, and app.js adds others in between.
import { describeNewRun } from '../../../src/shared/away-mode/describe.mjs';
import { fetchAwayMode } from '../settings/away-card.mjs';
import { createAgentRows } from './agent-rows.mjs';
import { createAttachedRequirements } from './attached-requirements.mjs';
import { createBranchOutcomes } from './branch-outcomes.mjs';
import { createBranches } from './branches.mjs';
import { createFormSchedule } from './form-schedule.mjs';
import { createGuardrailPicker } from './guardrail-picker.mjs';
import { createMockSwitch } from './mock-switch.mjs';
import { createPrefill } from './prefill.mjs';
import { createProjectPicker } from './project-picker.mjs';
import { createRunEngine } from './run-engine.mjs';
import { createRunTags } from './run-tags.mjs';
import { createRunTarget } from './run-target.mjs';
import { createStartRun } from './start-run.mjs';
import { createStepConfig } from './step-config.mjs';
import { createTask } from './task.mjs';
import { createTaskFiles } from './task-files.mjs';
import { createTaskSource } from './task-source.mjs';
import { createWorkflowPicker } from './workflow-picker.mjs';
import { createWorkspaceBranches } from './workspace-branches.mjs';

export function createNewRunPage({ host: el, deps }) {
  const { state, clearRerun, schedulePolicyLine, refreshMentionHighlights } = deps;
  const form = {};
  /** A getter stays one: a part's state is read when it is needed, never copied. */
  const add = (part) => Object.defineProperties(form, Object.getOwnPropertyDescriptors(part));
  add(createWorkflowPicker({ host: el, deps, form }));
  add(createGuardrailPicker({ host: el, deps, form }));
  add(createAgentRows({ host: el, deps, form }));
  add(createStepConfig({ host: el, deps, form }));
  add(createRunEngine({ host: el, deps, form }));
  add(createRunTags({ deps, form }));
  add(createMockSwitch({ host: el, form }));
  add(createTaskSource({ host: el, deps, form }));
  add(createTaskFiles({ host: el, deps, form }));
  add(createAttachedRequirements({ host: el, deps, form }));
  add(createTask({ host: el, deps, form }));
  add(createRunTarget({ host: el, deps, form }));
  add(createProjectPicker({ host: el, deps, form }));   // reads the attached requirements while it is made: after them
  add(createBranches({ host: el, deps, form }));
  add(createBranchOutcomes({ host: el, deps, form }));
  add(createWorkspaceBranches({ host: el, deps, form }));
  add(createStartRun({ host: el, deps, form }));
  add(createFormSchedule({ host: el, deps, form }));
  add(createPrefill({ host: el, deps, form }));

  /** The New-run "Mark this run" hint, from the user-level settings (the project is not fixed until submit). */
  function paintNewRunAwayHint() {
    const h = document.getElementById('nightModeHint');
    if (h) h.textContent = describeNewRun(state.awayMode || {});
  }

  function leave() { form.setFormMsg(''); clearRerun(); state.askLink = null; }
  function enter(param, prevView) {
    form.loadTaskSources(); form.applyBudgetToNewView(); refreshMentionHighlights();
    form.restoreNewRunAttach();
    paintNewRunAwayHint();
    if (!state.awayMode) void fetchAwayMode().then((d) => { if (d) { state.awayMode = d; paintNewRunAwayHint(); } });
    schedulePolicyLine();                    // team policy notes for the current target (board 8)
    // Drop the per-id workflow memo on every (re-)entry so a workflow re-saved
    // in the Workflows view repaints with its new topology rather than the cached one.
    state.workflowCache = {};
    // #new/schedule (Schedules › New schedule): the New schedule dialog over New run. The hash is then plain #new,
    // so Back and a reload never re-open it.
    if (param === 'schedule') {
      try { window.history.replaceState(null, '', '#new'); } catch { /* ignore */ }
      document.querySelector('.view[data-view="new"]')?.classList.add('sched-first');   // no empty form behind the dialog
      // A Schedules page example card: its task and its time seed the dialog; the New run form is left alone.
      const ex = form.takeScheduleExample();
      setTimeout(() => { void form.openNewScheduleDialog(ex); }, 0);
    }
    if (param.startsWith('after/')) {
      const ref = param.slice('after/'.length);
      try { window.history.replaceState(null, '', '#new'); } catch { /* ignore */ }
      setTimeout(() => { void form.openAfterForNew(ref); }, 0);
    }
    if (form.newPipelinePrefill) {
      // An Ask handoff reloads BOTH pickers itself (with the card's ids) at the
      // end of its own awaits — a second, un-awaited refresh here would race it
      // and could reset the selection it just made.
      form.applyAskPrefill();
    } else if (prevView && prevView !== 'new') {
      // Coming BACK to the form (not boot — loadConfig owns the first fill): a
      // workflow saved in Composer or a guardrail set created in Guardrails must
      // show up in the pickers without a page reload.
      form.refreshNewPipelinePickers();
    }
  }

  function wireSetup() {
    form.wireWorkflowPicker();
    form.wireLocksAndStatus();
    form.wireRunTags();
    form.wireRunEngine();
    form.wireGuardrailPicker();
    form.wireStepConfig();
  }
  function wireTask() {
    form.wireTaskSource();
    form.wireMockSwitch();
    form.wireTaskFiles();
    form.wireReuseTask();
  }
  function wireProject() {
    form.wireBranches();
    form.wireProjectPicker();
  }
  function wireStart() {
    form.wireSubmit();
    form.wireScheduleLine();
    form.wirePreviousBranchSwitch();
    form.wireStartMenu();
  }

  return add({ enter, leave, paintNewRunAwayHint, wireSetup, wireTask, wireProject, wireStart });
}
