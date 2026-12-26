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
  add(createProjectPicker({ host: el, deps, form }));
  add(createBranches({ host: el, deps, form }));
  add(createBranchOutcomes({ host: el, deps, form }));
  add(createWorkspaceBranches({ host: el, deps, form }));
  add(createStartRun({ host: el, deps, form }));
  add(createFormSchedule({ host: el, deps, form }));
  add(createPrefill({ host: el, deps, form }));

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
    schedulePolicyLine();
    state.workflowCache = {};
    if (param === 'schedule') {
      try { window.history.replaceState(null, '', '#new'); } catch {}
      document.querySelector('.view[data-view="new"]')?.classList.add('sched-first');
      const ex = form.takeScheduleExample();
      setTimeout(() => { void form.openNewScheduleDialog(ex); }, 0);
    }
    if (param.startsWith('after/')) {
      const ref = param.slice('after/'.length);
      try { window.history.replaceState(null, '', '#new'); } catch {}
      setTimeout(() => { void form.openAfterForNew(ref); }, 0);
    }
    if (form.newPipelinePrefill) {
      // Why: Both at once race: the refresh can land last and put back the guardrail set the card replaced.
      form.applyAskPrefill();
    } else if (prevView && prevView !== 'new') {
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
