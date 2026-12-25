// ui/public/new-run/step-config.mjs — the project's stored setup behind the New run form: reading it, and writing back a step's model,
// a loop's budget, the workflow and Human in the loop, or holding them in the preset that is on. Reset and Save as defaults are here too.
import { failureText } from '../action-errors.mjs';
import { notify } from '../feedback.mjs';
import { DEFAULT_WORKFLOW_ID } from '../../../src/shared/workflow-capabilities.mjs';
import { isReservedWorkflowId } from '../graph/composer.mjs';
import { jsonResult, refusalText, safeJson } from '../http.mjs';
import { pruneNodeSelection } from '../node-tunables.mjs';
import { presetNodePick } from '../run-presets-picker.mjs';
import { appendLog } from '../runs/log-pane.mjs';
import { effectiveDefaultsOf } from '../runs/step-model.mjs';
import { hasVersionInUse, keepPicksForVersionInUse } from '../workflows/versions-app.mjs';

const logConfigFailure = ({ status, data }) => appendLog({ source: 'ui', level: 'error',
  text: `${status ? 'config' : 'config error'}: ${refusalText(status, data)}`, ts: Date.now() });

export function createStepConfig({ host: el, deps, form }) {
  const { state, activeSetup, paintPresetChip, schedulePresetCheck, scheduleOnboardingRefresh, schedulePolicyLine } = deps;

  // Paint (or clear) the config-panel error hint (#config-error), the visible
  // counterpart of appendLog for config-load failures (mirrors the inline
  // "Could not load this workflow." hint in renderWorkflowConfig).
  function setConfigError(text) {
    if (!el.configError) return;
    el.configError.textContent = text || '';
    el.configError.hidden = !text;
  }

  // loadConfig's own generation: two chains in flight (a target flip + a project pick, a fast
  // project switch) must never paint state.config / the pickers out of order.
  let configGen = 0;

  // The project that state.config belongs to. After another project is picked it is still the one before, until its own is loaded.
  let configProject = '';
  let configWanted = '';   // the project whose config was asked for last
  /** The server's answer to a write is the page's config only while the page still shows that project's. */
  function takeConfig(projectDir, config) {
    if (config && projectDir === (configProject || form.selectedProjectPath())) state.config = config;
  }
  /** Where a change to the rows on screen is stored: with the project they were painted for. */
  const rowsProject = () => form.agentRowsProject || form.selectedProjectPath();

  async function loadConfig(projectDir) {
    const gen = ++configGen;
    configWanted = projectDir || '';
    const stale = () => gen !== configGen;   // a newer loadConfig owns state.config now
    try {
      // No project => omit projectDir; the server replies with the built-in models
      // so the picker always shows Opus/Sonnet/Haiku, even on a fresh clone.
      const qs = projectDir ? `?projectDir=${encodeURIComponent(projectDir)}` : '';
      const res = await fetch(`/api/config${qs}`);
      const data = await safeJson(res);
      if (stale()) return;
      configProject = projectDir || '';
      if (res.ok) {
        state.config = data.config || { steps: {}, customModels: [] };
        state.models = Array.isArray(data.models) ? data.models : [];
        state.efforts = Array.isArray(data.efforts) ? data.efforts : [];
        if (Array.isArray(data.subagentModels) && data.subagentModels.length) {
          state.subagentModels = data.subagentModels;
        }
        state.stepDefaults = {};
        if (Array.isArray(data.steps)) {
          for (const s of data.steps) if (s && s.key) state.stepDefaults[s.key] = {
            fanOut: !!s.fanOut,
            asksQuestions: !!s.asksQuestions,
            questionsLocked: !!s.questionsLocked,
            questionsDefault: !!s.questionsDefault,
          };
        }
        setConfigError('');
      } else {
        // Surface the failure but DO fall through to loadWorkflowsInto below: an
        // early return here left the whole form dead (static Default-only dropdown,
        // empty pickers) when /api/config 500ed. Reset the per-project layers so a
        // previous project's config is never painted — or echoed back by a later
        // save — and render defaults with a visible explanation.
        state.config = { steps: {}, customModels: [] };
        state.stepDefaults = {};
        appendLog({ source: 'ui', level: 'error', text: `config: ${data.error || res.status}`, ts: Date.now() });
        setConfigError(`Could not load saved config (${data.error || `HTTP ${res.status}`}). Showing defaults.`);
      }
    } catch {
      if (stale()) return;
      configProject = projectDir || '';
      // Network-level failure: same reset as the non-ok branch (a previous
      // project's config must not linger), but keep last-known models/efforts.
      state.config = { steps: {}, customModels: [] };
      state.stepDefaults = {};
      setConfigError('Could not load saved config (network error). Showing defaults.');
    }
    // Seed the active workflow from per-project run-config (activeWorkflowId),
    // then populate the dropdown + render the chosen workflow's accordion. The
    // Default workflow goes through the SAME renderer as a saved one; only its
    // storage differs (legacy per-role steps, resolved in buildNodeConfigRows).
    if (state.pinWorkflowId) state.workflowId = state.pinWorkflowId;   // U-T4: Run it once keeps its workflow when a project is picked
    else if (state.config.activeWorkflowId) state.workflowId = state.config.activeWorkflowId;
    await form.loadWorkflowsInto(state.workflowId);
    if (stale()) return;                     // the newer chain repaints guardrails itself
    await form.loadGuardrailsInto(state.guardrailsId);
  }

  /** One write to the saved run config of the project the rows show; the config the server answers with becomes the page's.
   *  Without a project there is nothing to write. `onRefuse` runs when the server says no, not when it could not be reached. */
  async function writeRunConfig(method, patch, { onRefuse = null } = {}) {
    const projectDir = rowsProject();
    if (!projectDir) return;
    const r = await jsonResult(method, '/api/config', { projectDir, ...patch });
    if (!r.ok) {
      logConfigFailure(r);
      if (r.status && onRefuse) await onRefuse();
    } else takeConfig(projectDir, r.data.config);
  }

  async function saveStep(role, model, effort, fanOut, askQuestions, subagentModel, engine) {
    await writeRunConfig('POST', { step: role, model, effort, fanOut, askQuestions, subagentModel, engine },
      { onRefuse: () => form.renderWorkflowConfig(state.workflowId) });   // the rows go back to what is stored
  }

  // What a row's controls CURRENTLY show. The visible state is the truth: reading
  // it back (rather than the last-rendered row data, or state.config, which lags an
  // in-flight save) is what keeps a toggle from reverting a model picked a moment
  // earlier. A disabled questions box is the agent's locked value, never the user's, and a locked model + effort pair
  // (data-locked) is left out, so a save of another tunable re-sends the row's own pick. The model trigger's harness
  // (data-engine) rides with its model, so a save of another tunable never drops or changes it.
  function liveRowValues(row, body) {
    const host = body || (el.agentRows
      && el.agentRows.querySelector(`.agent-row[data-node-id="${row.nodeId}"] .agent-row-body`));
    if (!host) return {};
    const out = {};
    const m = host.querySelector('.step-model');
    const e = host.querySelector('.step-effort');
    const f = host.querySelector('.step-fanout');
    const q = host.querySelector('.step-questions');
    const sa = host.querySelector('.step-subagent');
    if (m && !m.dataset.locked) {
      out.model = m.value;
      out.engine = m.dataset.engine || '';
    }
    if (e && !e.dataset.locked) out.effort = e.value;
    if (f) out.fanOut = f.checked;
    if (q && !q.disabled) out.askQuestions = q.checked;
    if (sa) out.subagentModel = sa.value;
    return out;
  }

  // Preset mode (#712): a change edits the applied preset's setup for THIS run; the project config is untouched.
  function holdInPreset(edit) {
    const held = activeSetup();
    if (!held) return false;
    edit(held.setup);
    if (!held.applying) {
      held.modified = true;
      paintPresetChip();
      schedulePresetCheck();
    }
    return true;
  }

  /** A held setup is for the picked workflow and target. Rows painted before that pick do not show it, so a change to one of
   *  them has no place there. */
  const leftBehind = (workflowId) => !!activeSetup()
    && (workflowId !== (state.workflowId || DEFAULT_WORKFLOW_ID) || form.agentRowsProject !== configWanted);

  // Persist one accordion row, pruning any value that matches its resolved default
  // back to "inherit" (§4.5) so the stored run-config stays sparse and the row
  // stops showing as modified. Routes to the per-ROLE writer for the built-in
  // Default workflow and the per-NODE writer for a saved one. `next` carries only
  // what the user just changed; everything else rides along at what the row's
  // controls currently show.
  async function saveAgentRow(row, next, body) {
    if (!row) return;
    const workflowId = form.agentRowsWorkflowId;
    if (leftBehind(workflowId)) { await form.renderWorkflowConfig(state.workflowId); return; }
    if (holdInPreset((s) => {
      const patch = pruneNodeSelection(row, { ...liveRowValues(row, body), ...next });
      s.overlay = s.overlay || {};
      s.overlay.nodes = { ...(s.overlay.nodes || {}), [row.nodeId]: presetNodePick(patch, row.def) };
    })) { await form.renderWorkflowConfig(state.workflowId); return; }
    // Defence in depth: the controls are disabled without a project, but if one
    // is ever reached anyway, say so rather than letting the save no-op and the
    // re-render quietly undo the edit. Same wording as the submit guard.
    if (!form.agentsEditable()) {
      form.setFormMsg('Select a project first (or add one).', 'err');
      await form.renderWorkflowConfig(state.workflowId);
      return;
    }
    const patch = pruneNodeSelection(row, { ...liveRowValues(row, body), ...next });
    if (row.role) {
      await saveStep(row.role, patch.model, patch.effort, patch.fanOut, patch.askQuestions, patch.subagentModel, patch.engine);
    } else {
      await saveNode(workflowId, row.nodeId, patch.model, patch.effort, patch.fanOut, patch.askQuestions,
        patch.subagentModel, patch.engine);
    }
    await form.renderWorkflowConfig(state.workflowId); // repaint captions, dots + header
  }

  // Persist one node's model/effort to the per-project run-config for the active
  // workflow (CONV-2): PATCH /api/config { projectDir, workflowId, nodes:{ [nodeId]:{model,effort} } }.
  async function saveNode(workflowId, nodeId, model, effort, fanOut, askQuestions, subagentModel, engine) {
    await writeRunConfig('PATCH', { workflowId, nodes: { [nodeId]: { model, effort, fanOut, askQuestions, subagentModel, engine } } });
  }

  // Persist one feedback loop's cycle count (CONV-2): PATCH /api/config
  // { projectDir, workflowId, feedbacks:{ [fbId]:{maxCycles} } }.
  async function saveFeedback(workflowId, fbId, maxCycles) {
    if (activeSetup()) return;   // a v1 workflow's loop budgets cannot be held in a preset (its inputs are disabled)
    await writeRunConfig('PATCH', { workflowId, feedbacks: { [fbId]: { maxCycles } } });
  }

  // Persist one loop wire's cycle budget: PATCH /api/config
  // { projectDir, workflowId, wires:{ [wireId]:{maxCycles} } }. The v1 twin above
  // posts `feedbacks:{…}` and stays until the v1 engine dies in P8.
  async function saveWire(workflowId, wireId, maxCycles) {
    if (leftBehind(workflowId)) return;
    if (holdInPreset((s) => { s.overlay = s.overlay || {}; s.overlay.wires = { ...(s.overlay.wires || {}), [wireId]: { maxCycles } }; })) return;
    await writeRunConfig('PATCH', { workflowId, wires: { [wireId]: { maxCycles } } });
  }

  // Persist the active workflow selection (CONV-2): PATCH /api/config { projectDir, activeWorkflowId }.
  async function saveActiveWorkflow(workflowId) {
    if (holdInPreset((s) => { s.workflowId = workflowId; delete s.overlay; })) return;   // node ids belong to the old workflow
    const projectDir = form.selectedProjectPath();
    if (!projectDir) return;
    const { ok, status, data } = await jsonResult('PATCH', '/api/config', { projectDir, activeWorkflowId: workflowId });
    if (status === 0) {
      notify({ tone: 'err', title: 'The workflow choice may not have been saved', detail: refusalText(0), key: 'select-workflow' });
      return;
    }
    if (ok) takeConfig(projectDir, data.config);
    scheduleOnboardingRefresh();   // a picked workflow ticks "Explore the built-in workflows"
  }

  // Persist the Auto "Human in the loop" switch: PATCH /api/config { projectDir, humanInLoop }.
  // A workspace target keeps it for this form only — checked FIRST, because selectedProjectPath()
  // reads the hidden project select and would PATCH an unrelated project.
  async function saveHumanInLoop(on) {
    if (holdInPreset((s) => { s.humanInLoop = !!on; })) return;
    if (state.runTarget === 'workspace') { state.wsHumanInLoop = !!on; return; }   // D-W1: no PATCH
    const projectDir = form.selectedProjectPath();
    if (!projectDir) return;
    const { ok, status, data } = await jsonResult('PATCH', '/api/config', { projectDir, humanInLoop: !!on });
    if (status === 0) {
      if (el.humanInLoop) el.humanInLoop.checked = !on;   // the switch shows what is stored
      notify({ tone: 'err', title: 'Human-in-the-loop may not have changed', detail: refusalText(0), key: 'human-in-loop' });
    } else if (!ok) appendLog({ source: 'ui', level: 'error', text: `human in the loop: ${refusalText(status, data)}`, ts: Date.now() });
    else takeConfig(projectDir, data.config);
  }

  /** Drop what a project has set for one workflow, so its rows fall back to the workflow's defaults and then the agent registry. */
  async function dropOverrides(projectDir, workflowId) {
    const r = await jsonResult('DELETE', `/api/config/workflow?projectDir=${encodeURIComponent(projectDir)}&workflowId=${encodeURIComponent(workflowId)}`);
    if (!r.ok) { logConfigFailure(r); return; }
    takeConfig(projectDir, r.data.config);
    await form.renderWorkflowConfig(state.workflowId);
  }

  function wireStepConfig() {
    if (el.humanInLoop) el.humanInLoop.addEventListener('change', () => saveHumanInLoop(el.humanInLoop.checked));
    // Delegated change handler for every config control inside #pipeline-config.
    // Each control carries the node id of its accordion row; agentRowsById supplies
    // that row's resolved defaults, so saveAgentRow can prune a redundant selection
    // back to "inherit" and route to the right writer (per-role for wf_default, per
    // node id for a saved workflow). Feedback cycle inputs carry data-fb-id instead.
    el.pipelineConfig.addEventListener('change', (e) => {
      const t = e.target;

      // Feedback cycle inputs (number inputs, not selects).
      if (t instanceof HTMLInputElement && t.dataset.fbId) {
        const n = Math.max(1, Math.round(Number(t.value) || 1));
        t.value = String(n); // normalize the field
        const write = el.wfFeedbackConfig && el.wfFeedbackConfig.dataset.graph === '1' ? saveWire : saveFeedback;
        write(form.agentRowsWorkflowId, t.dataset.fbId, n).then(() => form.renderWorkflowConfig(state.workflowId));
        return;
      }

      const row = form.agentRowsById[t.dataset ? t.dataset.nodeId : ''];
      if (!row) return;

      const body = t.closest ? t.closest('.agent-row-body') : null;

      if (t instanceof HTMLInputElement && t.type === 'checkbox') {
        if (!t.classList.contains('step-fanout') && !t.classList.contains('step-questions')) return;
        form.paintRowSummary(row, body);
        return void saveAgentRow(row, t.classList.contains('step-fanout')
          ? { fanOut: !!t.checked }
          : { askQuestions: !!t.checked }, body);
      }

      // The model trigger (a button, models/model-columns.mjs): a pick sets its value and the harness it names
      // (data-engine, '' = soft or inherit). A new model invalidates the old effort (the effort select is filtered by
      // it), so the effort resets and its options are repainted immediately — the save's own re-render lands a moment
      // later and replaces the trigger, so the focus goes to the row's new one unless it has moved elsewhere meanwhile.
      if (t.classList && t.classList.contains('step-model')) {
        const engine = t.dataset.engine || '';
        const saved = saveAgentRow(row, { model: t.value, effort: '', engine }, body);
        const effortSel = body && body.querySelector('.step-effort');
        if (effortSel) form.renderEffortSelect(effortSel, { model: t.value, effort: '', engine });
        form.paintRowSummary(row, body);
        schedulePolicyLine();                      // an off-list model is a team-policy note (board 8)
        void saved.then(() => {
          if (document.activeElement !== document.body) return;
          const next = form.agentTriggerOf(row.nodeId);
          if (next) next.focus();
        });
        return;
      }

      if (!(t instanceof HTMLSelectElement)) return;

      if (t.classList.contains('step-effort')) {
        saveAgentRow(row, { effort: t.value }, body);
        form.paintRowSummary(row, body);
      } else if (t.classList.contains('step-subagent')) {
        saveAgentRow(row, { subagentModel: t.value }, body);
        form.paintRowSummary(row, body);
      }
    });
    // Expand/collapse one accordion row. The whole head is a <button>, so keyboard
    // activation (Enter/Space) arrives here as a click for free.
    if (el.agentsConfig) {
      el.agentsConfig.addEventListener('click', (e) => {
        const head = e.target.closest ? e.target.closest('.agent-row-head') : null;
        if (!head || !el.agentsConfig.contains(head)) return;
        const card = head.closest('.agent-row');
        const body = card && card.querySelector('.agent-row-body');
        if (!body) return;
        const open = body.hidden; // about to open
        body.hidden = !open;
        card.classList.toggle('open', open);
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) form.openAgentRows.add(head.dataset.nodeId);
        else form.openAgentRows.delete(head.dataset.nodeId);
      });
    }
    // "Reset": drop every per-project override for this workflow, so each row falls
    // back to the workflow's defaults and then the agent registry (§4.5).
    if (el.agentsReset) {
      el.agentsReset.addEventListener('click', async () => {
        const projectDir = rowsProject();
        if (!projectDir) return;
        await dropOverrides(projectDir, form.agentRowsWorkflowId || DEFAULT_WORKFLOW_ID);
      });
    }
    // "Save as workflow defaults": promote this project's overrides into the
    // workflow itself (§4.4/§4.8), then clear them — the effective config is
    // unchanged, but it now travels with the workflow to every other project and
    // through export/share. Disabled for wf_default, which cannot store defaults.
    if (el.agentsPromote) {
      el.agentsPromote.addEventListener('click', async () => {
        const projectDir = rowsProject();
        const workflowId = form.agentRowsWorkflowId;
        if (!projectDir || !workflowId || isReservedWorkflowId(workflowId)) return;
        const rows = Object.values(form.agentRowsById);
        if (!rows.length) return;
        const defaults = Object.fromEntries(rows.map((r) => [r.nodeId, effectiveDefaultsOf(r)]));
        try {
          const res = await fetch(`/api/workflows/${encodeURIComponent(workflowId)}/defaults`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ defaults }),
          });
          const data = await safeJson(res);
          if (!res.ok) {
            appendLog({ source: 'ui', level: 'error', text: `workflow defaults: ${data.error || res.status}`, ts: Date.now() });
            return;
          }
          const versionInUse = hasVersionInUse(state.workflowCache[workflowId]);   // the defaults went into the draft (versions-app.mjs)
          // The cached template still carries the OLD defaults; drop it so the
          // reset below repaints against what was just persisted.
          delete state.workflowCache[workflowId];
          if (versionInUse) { await keepPicksForVersionInUse(() => form.renderWorkflowConfig(state.workflowId)); return; }
          await dropOverrides(projectDir, workflowId);   // clearing the now-redundant overrides is the second half
        } catch (err) {
          appendLog({ source: 'ui', level: 'error', text: `workflow defaults error: ${failureText(err)}`, ts: Date.now() });
        }
      });
    }
  }

  return {
    get configProject() { return configProject; },
    /** Another project's config is on its way: nothing is painted from the one that is here, and its load ends in a paint. */
    get configIsLeaving() { return configProject !== configWanted; },
    loadConfig, liveRowValues, saveActiveWorkflow, wireStepConfig,
  };
}
