import { indexByKey } from '../../../src/shared/graph/agent-meta.mjs';
import { portsFnFor } from '../../../src/shared/graph/ports.mjs';
import { AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME, capabilitiesOf, DEFAULT_WORKFLOW_ID, DEFAULT_WORKFLOW_NAME } from '../../../src/shared/workflow-capabilities.mjs';
import { safeJson } from '../http.mjs';
import { option } from '../page-util.mjs';
import { workflowPickerLabel } from '../results-view.mjs';
import { configWithPreset } from '../run-presets-picker.mjs';
import { appendLog } from '../runs/log-pane.mjs';
import { levelAtLeast } from '../ui-level.mjs';

export const AUTO_WORKFLOW = Object.freeze({ id: AUTO_WORKFLOW_ID, name: AUTO_WORKFLOW_NAME, auto: true });

export function bumpGen(node, key = '_gen') {
  const gen = (node[key] = (node[key] || 0) + 1);
  return () => node[key] !== gen;
}

export const DEFAULT_WF_TOPOLOGY = Object.freeze({
  id: DEFAULT_WORKFLOW_ID,
  name: DEFAULT_WORKFLOW_NAME,
  steps: [
    [{ id: 's_clarify', key: 'clarify' }],
    [{ id: 's0_0', key: 'planner' }],
    [{ id: 's1_0', key: 'refiner' }],
    [{ id: 's2_0', key: 'implementer' }],
    [{ id: 's3_0', key: 'reviewer' }],
  ],
  feedbacks: [
    { id: 'fb_refine', from: 's1_0', to: 's1_0' },
    { id: 'fb_review', from: 's3_0', to: 's2_0' },
  ],
});

const DEFAULT_STAGE_META = Object.freeze({
  clarify: { displayName: 'Clarify', color: 'red', description: 'Turns hidden decisions into questions before planning' },
  planner: { displayName: 'Plan', color: 'violet', description: 'Explores the codebase and writes the implementation plan' },
  refiner: { displayName: 'Refine', color: 'green', description: 'Rewrites the latest plan into a tighter version' },
  implementer: { displayName: 'Implement', color: 'peach', description: 'Writes the code from the approved plan, strict TDD' },
  reviewer: { displayName: 'Review', color: 'blue', description: 'Reviews the implementation diff against the plan' },
});

export async function listWorkflowsApi() {
  try {
    const res = await fetch('/api/workflows');
    const data = await safeJson(res);
    return res.ok && Array.isArray(data.workflows) ? data.workflows : null;
  } catch { return null; }
}

async function getScriptsApi() {
  try {
    const res = await fetch('/api/scripts');
    const data = await safeJson(res);
    return res.ok && data && Array.isArray(data.scripts) ? data.scripts : [];
  } catch { return []; }
}

export function createWorkflowPicker({ host: el, deps, form }) {
  const {
    state, currentView, schedulePolicyLine, renderMcpRuns, activeSetup, presetHumanInLoop, buildNodeConfigRows, buildFeedbackRows,
  } = deps;

  const scriptIndex = (scripts) => (Array.isArray(scripts) ? indexByKey(scripts)
    : (scripts && typeof scripts === 'object' ? scripts : indexByKey(deps.gvScripts)));
  function panelPortsFn(registry, scripts) {
    const own = portsFnFor(registry || {}, scriptIndex(scripts));
    return (node) => {
      const p = own(node);
      return p && p.ported !== false ? p : (deps.gvPortsFn(node) || p);
    };
  }

  function defaultWorkflowRegistry(fetched) {
    const out = {};
    for (const [key, base] of Object.entries(DEFAULT_STAGE_META)) {
      out[key] = { key, ...base, ...(state.stepDefaults[key] || {}), ...((fetched || {})[key] || {}) };
    }
    return { ...(fetched || {}), ...out };
  }

  async function getWorkflowApi(id) {
    if (state.workflowCache[id]) return state.workflowCache[id];
    try {
      const q = capabilitiesOf(id).takesMemoryScope ? `&engine=${state.engine}${state.projectDir ? `&projectDir=${encodeURIComponent(state.projectDir)}` : ''}` : '';
      // Why: Without use=live the form shows the draft, while the run uses the version in use.
      const res = await fetch(`/api/workflows/${encodeURIComponent(id)}?use=live${q}`);
      const data = await safeJson(res);
      if (!res.ok || !data || !(Array.isArray(data.nodes) || Array.isArray(data.steps))) return null;
      state.workflowCache[id] = data;
      return data;
    } catch { return null; }
  }

  async function getAgentsApi() {
    if (Object.keys(state.agents).length) return state.agents;
    try {
      const res = await fetch('/api/agents');
      const data = await safeJson(res);
      const list = res.ok && Array.isArray(data.agents) ? data.agents : [];
      state.agents = Object.fromEntries(list.map((a) => [a.key, a]));
      return state.agents;
    } catch { return state.agents; }
  }

  let enabledPluginNames = null;
  async function loadEnabledPluginNames() {
    try {
      const res = await fetch('/api/plugins');
      const data = await safeJson(res);
      if (res.ok && Array.isArray(data.plugins)) {
        enabledPluginNames = data.plugins.filter((p) => p.enabled).map((p) => p.name);
        return;
      }
    } catch {}
    enabledPluginNames = null;
  }

  function workflowChoices(workflows, { simple = false, want = '', workspace = false } = {}) {
    const list = [AUTO_WORKFLOW, ...(workflows.length ? workflows : [{ id: DEFAULT_WORKFLOW_ID, name: DEFAULT_WORKFLOW_NAME }])];
    const out = [];
    for (const wf of list) {
      const caps = capabilitiesOf(wf.id);
      if (simple && !caps.decidesTopology && wf.id !== DEFAULT_WORKFLOW_ID && wf.origin !== 'auto' && wf.id !== want) continue;
      out.push({
        id: wf.id,
        label: caps.decidesTopology ? wf.name : (workflowPickerLabel(wf, enabledPluginNames) || wf.id),
        disabled: caps.takesMemoryScope && workspace,
        needsRepo: !!wf.needsRepo,
      });
    }
    return out;
  }

  async function loadWorkflowsInto(selectId) {
    const sel = el.workflowSelect;
    if (!sel) return;
    const stale = bumpGen(sel);
    await loadEnabledPluginNames();
    const workflows = await listWorkflowsApi();
    // Why: An older list that answers late would put back the workflow chosen before this one.
    if (stale()) return;
    if (workflows === null) {
      appendLog({ source: 'ui', level: 'error', text: 'workflows: list failed', ts: Date.now() });
      await renderWorkflowConfig(state.workflowId);
      return;
    }
    const isWorkspace = state.runTarget === 'workspace';
    const want = selectId || state.workflowId || AUTO_WORKFLOW_ID;
    sel.innerHTML = '';
    const choices = workflowChoices(workflows, { simple: !levelAtLeast('advanced'), want, workspace: isWorkspace });
    for (const c of choices) {
      const o = option(c.id, c.label);
      if (c.disabled) { o.disabled = true; o.title = 'Memory defragment runs on one project'; }
      o.dataset.needsRepo = c.needsRepo ? '1' : '';
      sel.appendChild(o);
    }
    const known = choices.some((c) => c.id === want);
    if (!known) state.pinWorkflowId = null;
    state.workflowId = !known || (isWorkspace && capabilitiesOf(want).takesMemoryScope) ? DEFAULT_WORKFLOW_ID : want;
    sel.value = state.workflowId;
    form.paintNeedsRepoNote();
    await renderWorkflowConfig(state.workflowId);
  }

  async function refreshNewPipelinePickers() {
    state.workflowCache = {};
    await loadWorkflowsInto(state.workflowId);
    await form.loadGuardrailsInto(state.guardrailsId);
  }

  async function renderWorkflowConfig(workflowId) {
    const { decidesTopology: isAuto, takesMemoryScope } = capabilitiesOf(workflowId);
    void form.refreshPlanRefusal(workflowId);
    const stale = bumpGen(state, 'workflowConfigGen');
    if (state.sessionNoteArgs && state.sessionNoteArgs.workflowId !== workflowId) form.paintSessionNotes(null);
    if (el.agentsConfig) el.agentsConfig.hidden = isAuto;
    if (el.hitlRow) el.hitlRow.hidden = !isAuto;
    if (el.memoryScopeRow) el.memoryScopeRow.hidden = !takesMemoryScope;
    for (const id of ['no-memory-row', 'noMemoryHint']) { const n = document.getElementById(id); if (n) n.hidden = takesMemoryScope; }
    if (el.mcpRunsField) renderMcpRuns();
    if (isAuto) {
      form.paintSessionNotes(null);
      if (el.humanInLoop) {
        if (state.runTarget === 'workspace') {
          el.humanInLoop.checked = presetHumanInLoop() ?? state.wsHumanInLoop !== false;
          el.humanInLoop.disabled = false;
        } else {
          el.humanInLoop.checked = presetHumanInLoop() ?? state.config.humanInLoop !== false;
          el.humanInLoop.disabled = !form.agentsEditable();
        }
        const hitlWhy = document.getElementById('hitl-why');
        if (hitlWhy) hitlWhy.hidden = !el.humanInLoop.disabled;
      }
      if (el.agentRows) el.agentRows.innerHTML = '';
      if (el.wfFeedbackConfig) { el.wfFeedbackConfig.innerHTML = ''; el.wfFeedbackConfig.hidden = true; }
      form.setAgentsHeader(null, '');
      return;
    }
    const isDefault = !workflowId || workflowId === DEFAULT_WORKFLOW_ID;
    const [fetchedWf, fetchedReg, scripts] = await Promise.all([getWorkflowApi(workflowId), getAgentsApi(), getScriptsApi()]);
    if (stale()) return;
    if (form.configIsLeaving) return;
    const wf = isDefault ? (fetchedWf || DEFAULT_WF_TOPOLOGY) : fetchedWf;
    const registry = isDefault ? defaultWorkflowRegistry(fetchedReg) : fetchedReg;
    if (!wf || !Object.keys(registry).length) {
      form.paintSessionNotes(null);
      if (el.agentRows) el.agentRows.innerHTML = '<div class="hint">Could not load this workflow.</div>';
      if (el.wfFeedbackConfig) { el.wfFeedbackConfig.innerHTML = ''; el.wfFeedbackConfig.hidden = true; }
      form.setAgentsHeader(null, '');
      return;
    }
    const held = activeSetup();
    const cfg = held ? configWithPreset(state.config, workflowId, held.setup) : state.config;
    const runConfig = (cfg.workflows && cfg.workflows[workflowId]) || { nodes: {}, feedbacks: {} };
    const rows = buildNodeConfigRows(wf, registry, runConfig,
      capabilitiesOf(workflowId || DEFAULT_WORKFLOW_ID).takesRoleSteps ? { legacySteps: state.config.steps || {} } : {});
    form.renderAgentRows(rows, workflowId || DEFAULT_WORKFLOW_ID);
    const wfNodes = Array.isArray(wf.nodes) ? wf.nodes : [];
    form.paintSessionNotes({ workflowId, wf, portsFn: panelPortsFn(registry, scripts), labelOf: (id) => {
      const n = wfNodes.find((x) => x && x.id === id);
      const m = n && registry[n.key];
      return (m && m.displayName) || (n && (n.key || n.id)) || id;
    } });
    form.renderFeedbackRows(buildFeedbackRows(wf, registry, runConfig, scripts));
    if (el.wfFeedbackConfig) el.wfFeedbackConfig.dataset.graph = wf.version === 2 ? '1' : '';
    form.setAgentsHeader(rows, wf.name || workflowId);
    form.setAgentRowsEnabled(form.agentsEditable());
    if (activeSetup() && el.wfFeedbackConfig && el.wfFeedbackConfig.dataset.graph !== '1') {
      for (const i of el.wfFeedbackConfig.querySelectorAll('input[data-fb-id]')) {
        i.disabled = true;
        i.title = 'Loop budgets of this workflow cannot be held in a preset';
      }
    }
    if (currentView() === 'new') schedulePolicyLine();
  }

  function setMemoryScope(scope) {
    state.memoryScope = scope === 'project' ? 'project' : 'global';
    for (const b of el.memoryScopeSeg ? el.memoryScopeSeg.querySelectorAll('button[data-scope]') : []) {
      const on = b.dataset.scope === state.memoryScope;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function wireWorkflowPicker() {
    if (el.workflowSelect) {
      el.workflowSelect.addEventListener('change', async () => {
        state.workflowId = el.workflowSelect.value || DEFAULT_WORKFLOW_ID;
        state.pinWorkflowId = null;
        form.paintNeedsRepoNote();
        form.saveActiveWorkflow(state.workflowId);
        await renderWorkflowConfig(state.workflowId);
      });
    }
    if (el.memoryScopeSeg) {
      el.memoryScopeSeg.addEventListener('click', (e) => {
        const btn = e.target.closest && e.target.closest('button[data-scope]');
        if (!btn) return;
        setMemoryScope(btn.dataset.scope);
      });
    }
  }

  return {
    scriptIndex, panelPortsFn, getWorkflowApi, workflowChoices, loadWorkflowsInto, refreshNewPipelinePickers, renderWorkflowConfig,
    setMemoryScope, wireWorkflowPicker,
  };
}
