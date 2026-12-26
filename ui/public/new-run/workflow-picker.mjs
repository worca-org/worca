// ui/public/new-run/workflow-picker.mjs — the New run form's workflow: the picker, what each workflow is made of (its graph, the
// agents and the scripts it names), painting its setup, and the memory a defragment run tidies.
import { indexByKey } from '../../../src/shared/graph/agent-meta.mjs';
import { portsFnFor } from '../../../src/shared/graph/ports.mjs';
import { AUTO_WORKFLOW_ID, AUTO_WORKFLOW_NAME, capabilitiesOf, DEFAULT_WORKFLOW_ID, DEFAULT_WORKFLOW_NAME } from '../../../src/shared/workflow-capabilities.mjs';
import { safeJson } from '../http.mjs';
import { option } from '../page-util.mjs';
import { workflowPickerLabel } from '../results-view.mjs';
import { configWithPreset } from '../run-presets-picker.mjs';
import { appendLog } from '../runs/log-pane.mjs';
import { levelAtLeast } from '../ui-level.mjs';

// The client-side Auto entry (D24): /api/workflows never lists wf_auto and the
// row stub has no graph, so the picker owns this one constant.
// `auto: true` is the server stub's own flag (AUTO_WORKFLOW_STUB): what a plan check reads (acceptsPlan), never the id.
export const AUTO_WORKFLOW = Object.freeze({ id: AUTO_WORKFLOW_ID, name: AUTO_WORKFLOW_NAME, auto: true });

// Per-target request generation (as populateBranchSelect in branches.mjs does): bump on every rebuild
// issued for `node`; the returned stale() tells the caller's awaits whether a NEWER rebuild has
// been issued since. The LAST one issued wins, whatever order the replies land in.
export function bumpGen(node, key = '_gen') {
  const gen = (node[key] = (node[key] || 0) + 1);
  return () => node[key] !== gen;
}

// The built-in Default workflow, client-side. Two jobs: (1) it is the topology
// the accordion paints when GET /api/workflows/wf_default cannot be reached, so a
// server hiccup never leaves the page without agent rows; (2) its labels/colors/
// descriptions are the fallback registry for those five keys when /api/agents
// fails — this is the markup the static #wf-default-stages block used to hold.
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

// Returns the workflow list, or null on failure — callers must distinguish
// "the server has no saved workflows" ([]) from "the list could not be
// fetched" (null), or a transient failure silently rebuilds the dropdown to
// Default-only and reroutes the next run to wf_default.
export async function listWorkflowsApi() {
  try {
    const res = await fetch('/api/workflows');
    const data = await safeJson(res);
    return res.ok && Array.isArray(data.workflows) ? data.workflows : null;
  } catch { return null; }
}

// The script registry for the New-pipeline panel, fetched beside /api/agents (spec §8.4). Not cached:
// the workflow itself is re-fetched on every pick too, and a script added on disk must show up without
// a reload. A failed fetch degrades to agent-only loop rows ([]) — it never blocks the panel, because a
// script card carries no per-project tunables here.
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

  // The New-Pipeline panel's OWN ports source. classifyLoops needs each agent's
  // v2 ports, and /api/agents already carries them, so the row builders resolve
  // from the registry they were handed instead of borrowing gvPortsFn — the
  // Composer's index, which exists only once THAT view has been opened, so a cold
  // page load rendered no cycle inputs at all. gvPortsFn stays as the fallback: it
  // is built from ?all=1 and so also covers an agent the palette list omits.
  // SCRIPTS ride beside the agents (spec §8.4): a loop is read off its SOURCE output
  // (`when: 'blocking'`), so a loop that starts at a script card — a test gate — is a
  // loop for this panel only when it knows that script's ports.
  const scriptIndex = (scripts) => (Array.isArray(scripts) ? indexByKey(scripts)
    : (scripts && typeof scripts === 'object' ? scripts : indexByKey(deps.gvScripts)));
  function panelPortsFn(registry, scripts) {
    const own = portsFnFor(registry || {}, scriptIndex(scripts));
    return (node) => {
      const p = own(node);
      return p && p.ported !== false ? p : (deps.gvPortsFn(node) || p);
    };
  }

  // Registry for the Default workflow's rows, layered weakest-first: the static
  // label/color map, then the per-step sidecar flags /api/config already delivered
  // (fanOut / questions capability), then the live /api/agents entry. Any one layer
  // can be missing and the rows still paint with real names and real capabilities.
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
      // use=live (workflow tests D2): the version a run uses once it has versions, never the draft; flag off: the row, as before.
      const q = capabilitiesOf(id).takesMemoryScope ? `&engine=${state.engine}${state.projectDir ? `&projectDir=${encodeURIComponent(state.projectDir)}` : ''}` : '';
      // Why: Without use=live the form shows the draft, while the run uses the version in use.
      const res = await fetch(`/api/workflows/${encodeURIComponent(id)}?use=live${q}`);
      const data = await safeJson(res);
      // Shape gate, both engines: a v2 graph carries `nodes`, a v1 template
      // `steps`. Demanding `steps` (the pre-P8 guard) rejected every stored row
      // once they all became graphs, which painted "Could not load this workflow."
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

  // Enabled-plugin names for workflow-picker labels (§9.3/§6.5). null = plugin
  // list not known yet (fetch pending/failed) — workflowPickerLabel then skips
  // the conservative "— disabled" flag. Refreshed once per view-open.
  let enabledPluginNames = null;
  async function loadEnabledPluginNames() {
    try {
      const res = await fetch('/api/plugins');
      const data = await safeJson(res);
      if (res.ok && Array.isArray(data.plugins)) {
        enabledPluginNames = data.plugins.filter((p) => p.enabled).map((p) => p.name);
        return;
      }
    } catch { /* endpoint absent/down -> suffix-free labels */ }
    enabledPluginNames = null;
  }

  /**
   * The workflow picker's rows: Auto first (a client-side constant, D24: /api/workflows never lists wf_auto), then Default
   * or the saved list. Simple mode (docs/ui-levels.md) offers Auto, Default and the workflows Chat saved (origin 'auto',
   * #1126); the workflow already wanted stays listed whatever it is, so a non-default value is never hidden from the run
   * it applies to. Memory defragment holds exactly one scope, and a workspace run has no single project to resolve
   * `project` against (the server 400s), so it is disabled on a workspace target. Pure.
   * @returns {Array<{ id: string, label: string, disabled: boolean, needsRepo: boolean }>}
   */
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

  // Fill #workflowSelect with Default + saved names, preserving/falling back to
  // the active selection (state.workflowId), then render that workflow's config.
  async function loadWorkflowsInto(selectId) {
    const sel = el.workflowSelect;
    if (!sel) return;
    const stale = bumpGen(sel);
    await loadEnabledPluginNames();
    const workflows = await listWorkflowsApi();
    // Why: An older list that answers late would put back the workflow chosen before this one.
    if (stale()) return;                     // a newer rebuild of this picker was issued meanwhile
    if (workflows === null) {
      // List fetch failed: keep whatever the dropdown already shows (do NOT
      // rebuild to Default-only — that would silently reroute the next run) and
      // still render the current selection's config.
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
    // Fall back to Default if the wanted id is gone (a deleted workflow). Memory defragment holds one
    // project scope, so a workspace target SHOWS Default in its place but never persists it. The Simple
    // filter never drops the wanted id, so the rows know it exactly when the whole list does.
    const known = choices.some((c) => c.id === want);
    if (!known) state.pinWorkflowId = null;   // U-T9: a pinned workflow that is gone leaves no stale pin
    state.workflowId = !known || (isWorkspace && capabilitiesOf(want).takesMemoryScope) ? DEFAULT_WORKFLOW_ID : want;
    sel.value = state.workflowId;
    form.paintNeedsRepoNote();
    await renderWorkflowConfig(state.workflowId);
  }

  // Re-fill both New-Pipeline pickers from the server, dropping the per-id
  // workflow memo so a workflow edited in Composer repaints with its saved
  // topology. Keeps the active selections (loadWorkflowsInto/loadGuardrailsInto
  // preserve state.workflowId / state.guardrailsId when the id still exists).
  async function refreshNewPipelinePickers() {
    state.workflowCache = {};
    await loadWorkflowsInto(state.workflowId);
    await form.loadGuardrailsInto(state.guardrailsId);
  }

  // Render the config UI for one workflow: fetch its graph and the agents, then
  // paint a row per agent step and an input per loop budget. Auto has no rows,
  // it builds its workflow when the run starts.
  async function renderWorkflowConfig(workflowId) {
    const { decidesTopology: isAuto, takesMemoryScope } = capabilitiesOf(workflowId);
    void form.refreshPlanRefusal(workflowId);   // the Plan source: does this workflow take a plan
    const stale = bumpGen(state, 'workflowConfigGen');   // only the newest call paints
    // A newly picked workflow's notice waits for its own fetch: the last one's never stands in for it meanwhile.
    if (state.sessionNoteArgs && state.sessionNoteArgs.workflowId !== workflowId) form.paintSessionNotes(null);
    if (el.agentsConfig) el.agentsConfig.hidden = isAuto;
    if (el.hitlRow) el.hitlRow.hidden = !isAuto;
    // Memory defragment (agent memory §7.3 / B11): the ONE run option that workflow needs. Every
    // path that changes the picker ends here, so this single line covers them all.
    if (el.memoryScopeRow) el.memoryScopeRow.hidden = !takesMemoryScope;
    for (const id of ['no-memory-row', 'noMemoryHint']) { const n = document.getElementById(id); if (n) n.hidden = takesMemoryScope; }
    // MCP registry (§6.1): a memory-defrag run starts no registry servers, so the control hides at
    // once; the policy-line repaint at the end refetches the preview for every other workflow.
    if (el.mcpRunsField) renderMcpRuns();
    if (isAuto) {
      form.paintSessionNotes(null);   // Auto picks its workflow per run: no sessions to tell about yet
      // Auto picks the agents per run (spec §7.2 / D20): no accordion, one switch. On a project target
      // the switch is per PROJECT like the accordion's rows, read from the project config, and
      // saveHumanInLoop drops the write with no project selected — so disable it there instead of
      // accepting a flip the save discards (.sw-input:disabled + .switch is already styled). On a
      // workspace target it is per RUN (D-W1); agentsEditable() reads the hidden project select, so
      // the workspace arm must not consult it.
      if (el.humanInLoop) {
        if (state.runTarget === 'workspace') {
          // D-W1: a workspace has no stored switch — the value lives for this form only and rides the run body.
          // An applied preset's value wins: it is what the run body sends.
          el.humanInLoop.checked = presetHumanInLoop() ?? state.wsHumanInLoop !== false;
          el.humanInLoop.disabled = false;
        } else {
          el.humanInLoop.checked = presetHumanInLoop() ?? state.config.humanInLoop !== false;   // readRunConfig echoes only `false`
          el.humanInLoop.disabled = !form.agentsEditable();
        }
        const hitlWhy = document.getElementById('hitl-why');
        if (hitlWhy) hitlWhy.hidden = !el.humanInLoop.disabled;
      }
      // Reset what the failed-fetch arm resets, so nothing from the previous workflow lingers inside the
      // hidden accordion (#wf-feedback-config and the agents header live INSIDE #agents-config).
      if (el.agentRows) el.agentRows.innerHTML = '';
      if (el.wfFeedbackConfig) { el.wfFeedbackConfig.innerHTML = ''; el.wfFeedbackConfig.hidden = true; }
      form.setAgentsHeader(null, '');
      return;
    }
    const isDefault = !workflowId || workflowId === DEFAULT_WORKFLOW_ID;
    const [fetchedWf, fetchedReg, scripts] = await Promise.all([getWorkflowApi(workflowId), getAgentsApi(), getScriptsApi()]);
    if (stale()) return;   // a slower answer for a workflow picked earlier never paints over a newer pick (Auto included)
    if (form.configIsLeaving) return;   // a workflow picked meanwhile: its rows come with the settings of the picked project
    // The Default workflow has offline fallbacks for both halves (topology + the
    // five stage metas), so it always paints. A saved workflow has neither: an
    // empty registry is a failed /api/agents fetch, not a real state, and painting
    // rows against it would silently strip capability (labels degrade to raw keys,
    // every questions toggle vanishes), so it is treated like a failed fetch.
    const wf = isDefault ? (fetchedWf || DEFAULT_WF_TOPOLOGY) : fetchedWf;
    const registry = isDefault ? defaultWorkflowRegistry(fetchedReg) : fetchedReg;
    if (!wf || !Object.keys(registry).length) {
      form.paintSessionNotes(null);
      if (el.agentRows) el.agentRows.innerHTML = '<div class="hint">Could not load this workflow.</div>';
      if (el.wfFeedbackConfig) { el.wfFeedbackConfig.innerHTML = ''; el.wfFeedbackConfig.hidden = true; }
      form.setAgentsHeader(null, '');
      return;
    }
    // Preset mode (#712): the preset's picks merge over the project's config per node and per wire.
    const held = activeSetup();
    const cfg = held ? configWithPreset(state.config, workflowId, held.setup) : state.config;
    const runConfig = (cfg.workflows && cfg.workflows[workflowId]) || { nodes: {}, feedbacks: {} };
    // Default stores its overrides per ROLE (the legacy `steps` blob the CLI and
    // every older install write); saved workflows store them per node id.
    const rows = buildNodeConfigRows(wf, registry, runConfig,
      capabilitiesOf(workflowId || DEFAULT_WORKFLOW_ID).takesRoleSteps ? { legacySteps: state.config.steps || {} } : {});
    form.renderAgentRows(rows, workflowId || DEFAULT_WORKFLOW_ID);
    const wfNodes = Array.isArray(wf.nodes) ? wf.nodes : [];
    form.paintSessionNotes({ workflowId, wf, portsFn: panelPortsFn(registry, scripts), labelOf: (id) => {   // the Composer's card label
      const n = wfNodes.find((x) => x && x.id === id);
      const m = n && registry[n.key];
      return (m && m.displayName) || (n && (n.key || n.id)) || id;
    } });
    form.renderFeedbackRows(buildFeedbackRows(wf, registry, runConfig, scripts));
    // The cycle inputs write through a different endpoint shape per engine
    // (v1 `feedbacks:{…}` vs v2 `wires:{…}`); stamp which one this row set is.
    if (el.wfFeedbackConfig) el.wfFeedbackConfig.dataset.graph = wf.version === 2 ? '1' : '';
    form.setAgentsHeader(rows, wf.name || workflowId);
    form.setAgentRowsEnabled(form.agentsEditable());
    if (activeSetup() && el.wfFeedbackConfig && el.wfFeedbackConfig.dataset.graph !== '1') {
      for (const i of el.wfFeedbackConfig.querySelectorAll('input[data-fb-id]')) {
        i.disabled = true;
        i.title = 'Loop budgets of this workflow cannot be held in a preset';
      }
    }
    if (currentView() === 'new') schedulePolicyLine();   // the picked models changed with the workflow (board 8)
  }

  /** Write the picker's Memory scope into state AND the segmented control. Used by the seg itself and
   *  by the Ask card handoff, whose proposal carries the scope it wants restructured (B17). */
  function setMemoryScope(scope) {
    state.memoryScope = scope === 'project' ? 'project' : 'global';
    for (const b of el.memoryScopeSeg ? el.memoryScopeSeg.querySelectorAll('button[data-scope]') : []) {
      const on = b.dataset.scope === state.memoryScope;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function wireWorkflowPicker() {
    // Workflow change: remember the selection and re-render its config.
    if (el.workflowSelect) {
      el.workflowSelect.addEventListener('change', async () => {
        state.workflowId = el.workflowSelect.value || DEFAULT_WORKFLOW_ID;
        state.pinWorkflowId = null;
        form.paintNeedsRepoNote();
        form.saveActiveWorkflow(state.workflowId);
        await renderWorkflowConfig(state.workflowId);
      });
    }
    // Memory scope (Memory defragment only): a two-way segmented control, remembered per session.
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
