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

  function setConfigError(text) {
    if (!el.configError) return;
    el.configError.textContent = text || '';
    el.configError.hidden = !text;
  }

  // Why: A slow answer for a project left meanwhile would put its setup and workflow in this form.
  let configGen = 0;

  let configProject = '';
  let configWanted = '';
  // Why: A write answered after a project switch would put the old project's setup in this form.
  function takeConfig(projectDir, config) {
    if (config && projectDir === (configProject || form.selectedProjectPath())) state.config = config;
  }
  const rowsProject = () => form.agentRowsProject || form.selectedProjectPath();

  async function loadConfig(projectDir) {
    const gen = ++configGen;
    configWanted = projectDir || '';
    const stale = () => gen !== configGen;
    try {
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
        // Why: Without this reset the last project's picks stay in the rows, and a save writes them to this one.
        state.config = { steps: {}, customModels: [] };
        state.stepDefaults = {};
        appendLog({ source: 'ui', level: 'error', text: `config: ${data.error || res.status}`, ts: Date.now() });
        setConfigError(`Could not load saved config (${data.error || `HTTP ${res.status}`}). Showing defaults.`);
      }
    } catch {
      if (stale()) return;
      configProject = projectDir || '';
      // Why: Without the reset the setup of the project before stays, and the next run or save would use it here.
      state.config = { steps: {}, customModels: [] };
      state.stepDefaults = {};
      setConfigError('Could not load saved config (network error). Showing defaults.');
    }
    if (state.pinWorkflowId) state.workflowId = state.pinWorkflowId;
    else if (state.config.activeWorkflowId) state.workflowId = state.config.activeWorkflowId;
    await form.loadWorkflowsInto(state.workflowId);
    // Why: An older load going on here would repaint the guardrails and drop the set just picked for this run.
    if (stale()) return;
    await form.loadGuardrailsInto(state.guardrailsId);
  }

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
      { onRefuse: () => form.renderWorkflowConfig(state.workflowId) });
  }

  // Why: Read from state.config instead, a second quick change would undo the model picked a moment before.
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

  const leftBehind = (workflowId) => !!activeSetup()
    && (workflowId !== (state.workflowId || DEFAULT_WORKFLOW_ID) || form.agentRowsProject !== configWanted);

  async function saveAgentRow(row, next, body) {
    if (!row) return;
    const workflowId = form.agentRowsWorkflowId;
    if (leftBehind(workflowId)) { await form.renderWorkflowConfig(state.workflowId); return; }
    if (holdInPreset((s) => {
      const patch = pruneNodeSelection(row, { ...liveRowValues(row, body), ...next });
      s.overlay = s.overlay || {};
      s.overlay.nodes = { ...(s.overlay.nodes || {}), [row.nodeId]: presetNodePick(patch, row.def) };
    })) { await form.renderWorkflowConfig(state.workflowId); return; }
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
    await form.renderWorkflowConfig(state.workflowId);
  }

  async function saveNode(workflowId, nodeId, model, effort, fanOut, askQuestions, subagentModel, engine) {
    await writeRunConfig('PATCH', { workflowId, nodes: { [nodeId]: { model, effort, fanOut, askQuestions, subagentModel, engine } } });
  }

  async function saveFeedback(workflowId, fbId, maxCycles) {
    if (activeSetup()) return;
    await writeRunConfig('PATCH', { workflowId, feedbacks: { [fbId]: { maxCycles } } });
  }

  async function saveWire(workflowId, wireId, maxCycles) {
    if (leftBehind(workflowId)) return;
    if (holdInPreset((s) => { s.overlay = s.overlay || {}; s.overlay.wires = { ...(s.overlay.wires || {}), [wireId]: { maxCycles } }; })) return;
    await writeRunConfig('PATCH', { workflowId, wires: { [wireId]: { maxCycles } } });
  }

  async function saveActiveWorkflow(workflowId) {
    if (holdInPreset((s) => { s.workflowId = workflowId; delete s.overlay; })) return;
    const projectDir = form.selectedProjectPath();
    if (!projectDir) return;
    const { ok, status, data } = await jsonResult('PATCH', '/api/config', { projectDir, activeWorkflowId: workflowId });
    if (status === 0) {
      notify({ tone: 'err', title: 'The workflow choice may not have been saved', detail: refusalText(0), key: 'select-workflow' });
      return;
    }
    if (ok) takeConfig(projectDir, data.config);
    scheduleOnboardingRefresh();
  }

  async function saveHumanInLoop(on) {
    if (holdInPreset((s) => { s.humanInLoop = !!on; })) return;
    if (state.runTarget === 'workspace') { state.wsHumanInLoop = !!on; return; }
    const projectDir = form.selectedProjectPath();
    if (!projectDir) return;
    const { ok, status, data } = await jsonResult('PATCH', '/api/config', { projectDir, humanInLoop: !!on });
    if (status === 0) {
      if (el.humanInLoop) el.humanInLoop.checked = !on;
      notify({ tone: 'err', title: 'Human-in-the-loop may not have changed', detail: refusalText(0), key: 'human-in-loop' });
    } else if (!ok) appendLog({ source: 'ui', level: 'error', text: `human in the loop: ${refusalText(status, data)}`, ts: Date.now() });
    else takeConfig(projectDir, data.config);
  }

  async function dropOverrides(projectDir, workflowId) {
    const r = await jsonResult('DELETE', `/api/config/workflow?projectDir=${encodeURIComponent(projectDir)}&workflowId=${encodeURIComponent(workflowId)}`);
    if (!r.ok) { logConfigFailure(r); return; }
    takeConfig(projectDir, r.data.config);
    await form.renderWorkflowConfig(state.workflowId);
  }

  function wireStepConfig() {
    if (el.humanInLoop) el.humanInLoop.addEventListener('change', () => saveHumanInLoop(el.humanInLoop.checked));
    el.pipelineConfig.addEventListener('change', (e) => {
      const t = e.target;

      if (t instanceof HTMLInputElement && t.dataset.fbId) {
        const n = Math.max(1, Math.round(Number(t.value) || 1));
        t.value = String(n);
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

      if (t.classList && t.classList.contains('step-model')) {
        const engine = t.dataset.engine || '';
        const saved = saveAgentRow(row, { model: t.value, effort: '', engine }, body);
        const effortSel = body && body.querySelector('.step-effort');
        if (effortSel) form.renderEffortSelect(effortSel, { model: t.value, effort: '', engine });
        form.paintRowSummary(row, body);
        schedulePolicyLine();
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
    if (el.agentsConfig) {
      el.agentsConfig.addEventListener('click', (e) => {
        const head = e.target.closest ? e.target.closest('.agent-row-head') : null;
        if (!head || !el.agentsConfig.contains(head)) return;
        const card = head.closest('.agent-row');
        const body = card && card.querySelector('.agent-row-body');
        if (!body) return;
        const open = body.hidden;
        body.hidden = !open;
        card.classList.toggle('open', open);
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) form.openAgentRows.add(head.dataset.nodeId);
        else form.openAgentRows.delete(head.dataset.nodeId);
      });
    }
    if (el.agentsReset) {
      el.agentsReset.addEventListener('click', async () => {
        const projectDir = rowsProject();
        if (!projectDir) return;
        await dropOverrides(projectDir, form.agentRowsWorkflowId || DEFAULT_WORKFLOW_ID);
      });
    }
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
          const versionInUse = hasVersionInUse(state.workflowCache[workflowId]);
          delete state.workflowCache[workflowId];
          if (versionInUse) { await keepPicksForVersionInUse(() => form.renderWorkflowConfig(state.workflowId)); return; }
          await dropOverrides(projectDir, workflowId);
        } catch (err) {
          appendLog({ source: 'ui', level: 'error', text: `workflow defaults error: ${failureText(err)}`, ts: Date.now() });
        }
      });
    }
  }

  return {
    get configProject() { return configProject; },
    get configIsLeaving() { return configProject !== configWanted; },
    loadConfig, liveRowValues, saveActiveWorkflow, wireStepConfig,
  };
}
