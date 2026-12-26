import { effortsOn, harnessesLabel, pickEffortsOn } from '../../../src/shared/connections.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { subagentAliasLabel, subagentAliasTitle } from '../../../src/shared/model-roles.mjs';
import { isReservedWorkflowId } from '../graph/composer.mjs';
import { columnsValue, modelTrigger } from '../models/model-columns.mjs';
import { buildGraphNodeRows as ntBuildGraphNodeRows } from '../node-tunables.mjs';
import { option } from '../page-util.mjs';
import { presetHiddenItems } from '../run-presets-picker.mjs';
import { agentsHeaderText } from '../runs/step-model.mjs';
import { makeSwitch } from '../switch.mjs';
import { keepVisible, levelAtLeast, tagLevel } from '../ui-level.mjs';
import { branchNotFound } from './branches.mjs';

const FEEDBACK_ROW_ID = '__feedbacks__';

const PINNED_PAIR_TEXT = 'Set in Settings › Memory. Every Memory defragment run uses this model, whatever this project picked.';
function lockPinnedPair(trigger, effortSel) {
  for (const s of [trigger, effortSel]) {
    s.disabled = true;
    s.dataset.locked = '1';
    s.title = 'Set in Settings › Memory';
  }
}

export function createAgentRows({ host: el, deps, form }) {
  const { state, modelById, activeSetup, readyEngineRows, addModelOn, agentSummaryText, emptyStepText } = deps;

  const openAgentRows = new Set();

  let agentRowsById = {};
  let agentRowsWorkflowId = '';
  let agentRowsProject = '';

  function buildGraphNodeRows(tpl, registry, runConfig, opts = {}) {
    return ntBuildGraphNodeRows(tpl, registry, runConfig, { models: state.models, engine: state.engine, slotDefaults: form.runSlotDefaults(), ...opts, portsFn: form.panelPortsFn(registry || {}) });
  }

  function renderEffortSelect(effortSel, { model = '', effort = '', engine = '' } = {}) {
    const m = modelById(model);
    const lostEffort = !m && model && effort ? effort : '';
    effortSel.innerHTML = '';
    effortSel.appendChild(lostEffort ? option(lostEffort, lostEffort) : option('', m ? '(default effort)' : '(pick a model first)'));
    // Why: A pinned pick may store an effort effortsOn leaves out: not offered here, the next save drops it.
    const offered = m ? (engine ? pickEffortsOn(m, engine) : effortsOn(m, state.engine || 'claude')) : [];
    offered.forEach((e) => effortSel.appendChild(option(e, e)));
    effortSel.value = lostEffort || (effort && offered.includes(effort) ? effort : '');
    effortSel.disabled = !m;
    effortSel.title = m ? '' : 'Pick a model first. The effort levels on offer are that model’s own.';
  }

  function agentsEditable() {
    return state.runTarget !== 'none' && !!form.selectedProjectPath();
  }

  function setAgentRowsEnabled(enabled) {
    const host = el.agentRows;
    if (!host) return;
    for (const c of host.querySelectorAll('.step-model,.step-fanout,.step-questions,.step-subagent')) {
      c.disabled = !enabled || c.dataset.locked === '1';
    }
    for (const e of host.querySelectorAll('.step-effort')) {
      if (!enabled) e.disabled = true;
    }
    if (el.wfFeedbackConfig) {
      for (const i of el.wfFeedbackConfig.querySelectorAll('input[data-fb-id]')) i.disabled = !enabled;
    }
  }

  function setAgentsHeader(rows, workflowName) {
    const editable = agentsEditable();
    if (el.agentsWorkflow) el.agentsWorkflow.textContent = workflowName || '';
    if (el.agentsSummary) {
      el.agentsSummary.textContent = !rows ? ''
        : (editable ? agentsHeaderText(rows) : state.runTarget === 'none' ? '' : 'select a project to change these');
      el.agentsSummary.classList.toggle('muted', !editable);
    }
    const anyModified = editable && !activeSetup() && !!rows && rows.some((r) => r.modified);
    if (el.agentsReset) el.agentsReset.hidden = !anyModified;
    if (el.agentsPromote) {
      const canPromote = anyModified && agentRowsWorkflowId && !isReservedWorkflowId(agentRowsWorkflowId);
      el.agentsPromote.hidden = !canPromote;
    }
    paintHiddenSettings();
  }

  function paintHiddenSettings() {
    const note = document.getElementById('level-hidden-note');
    if (!note) return;
    const sourceIsPrompt = !!document.querySelector('#source-seg [data-src="prompt"].on');
    keepVisible(document.querySelector('#target-seg [data-target="workspace"]'), state.runTarget === 'workspace');
    keepVisible(document.getElementById('source-field'), !sourceIsPrompt);
    keepVisible(document.getElementById('branch-fields'), !!(el.featureBranch && el.featureBranch.value.trim())
      || [...document.querySelectorAll('#branch-fields select')].some(branchNotFound));
    const items = [];
    if (!levelAtLeast('advanced')) {
      const gr = (state.guardrailSets || []).find((g) => g.id === state.guardrailsId);
      if (state.guardrailsId && state.guardrailsId !== state.guardrailsDefault) items.push(`${(gr && gr.name) || state.guardrailsId} guardrails`);
      if (activeSetup()) items.push(...presetHiddenItems(activeSetup().setup));
      else {
        const n = Object.values(agentRowsById || {}).filter((r) => r && r.modified).length;
        if (n) items.push(n === 1 ? '1 agent override' : `${n} agent overrides`);
      }
      const hitlRow = document.getElementById('hitl-row');
      if (el.humanInLoop && hitlRow && !hitlRow.hidden && !el.humanInLoop.checked) items.push('Human in the loop off');
    }
    note.hidden = !items.length;
    if (!items.length) return;
    const text = document.getElementById('level-hidden-text');
    text.textContent = '';
    const b = document.createElement('b');
    b.textContent = items.join(' · ');
    text.append('Set in Advanced mode and still applied to this run: ', b, '.');
    const sw = document.getElementById('level-hidden-show');
    sw.textContent = 'Switch to Advanced'; sw.dataset.modeSet = 'advanced';
  }

  function renderAgentRows(rows, workflowId) {
    const host = el.agentRows;
    if (!host) return;
    host.innerHTML = '';
    agentRowsById = Object.fromEntries(rows.map((r) => [r.nodeId, r]));
    agentRowsWorkflowId = workflowId;
    agentRowsProject = form.configProject;
    const ids = new Set(rows.map((r) => r.nodeId));
    for (const id of [...openAgentRows]) if (!ids.has(id)) openAgentRows.delete(id);

    rows.forEach((row) => {
      const open = openAgentRows.has(row.nodeId);
      const bodyId = `agent-body-${row.nodeId}`;

      const card = document.createElement('div');
      card.className = 'agent-row' + (open ? ' open' : '');
      card.dataset.nodeId = row.nodeId;

      const head = document.createElement('button');
      head.type = 'button';
      head.className = 'agent-row-head';
      head.dataset.nodeId = row.nodeId;
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
      head.setAttribute('aria-controls', bodyId);

      const chev = document.createElement('span');
      chev.className = 'agent-chev';
      chev.setAttribute('aria-hidden', 'true');

      const acc = document.createElement('span');
      acc.className = 'acc' + (row.color ? ' ' + row.color : '');

      const name = document.createElement('span');
      name.className = 'agent-name';
      name.textContent = row.label;
      name.title = row.description || row.label;

      const step = document.createElement('span');
      step.className = 'agent-step';
      step.textContent = row.parallel ? `step ${row.stepIndex + 1} · parallel` : `step ${row.stepIndex + 1}`;

      const sum = document.createElement('span');
      sum.className = 'agent-sum';
      sum.dataset.nodeId = row.nodeId;
      sum.textContent = agentSummaryText(row);

      head.append(chev, acc, name, step, sum);
      if (row.modified) {
        const dot = document.createElement('span');
        dot.className = 'agent-mod';
        dot.title = 'Overrides this workflow’s default';
        dot.textContent = '●';
        head.appendChild(dot);
      }
      card.appendChild(head);

      const body = document.createElement('div');
      body.className = 'agent-row-body';
      body.id = bodyId;
      body.hidden = !open;

      if (row.description) {
        const desc = document.createElement('small');
        desc.className = 'agent-desc';
        desc.textContent = row.description;
        body.appendChild(desc);
      }

      const picks = document.createElement('div');
      picks.className = 'picks';
      const mWrap = document.createElement('div');
      mWrap.className = 'agent-model';
      const trigger = modelTrigger({ doc: document, win: window, value: columnsValue({ model: row.model, engine: row.engine }),
        catalog: state.models, label: `Model for ${row.label}`, cls: 'step-model', defaultEngine: state.engine || 'claude',
        engines: readyEngineRows, inheritHint: 'workflow default', onAddModel: addModelOn, refocus: () => agentTriggerOf(row.nodeId) });
      trigger.dataset.nodeId = row.nodeId;
      if (row.role) trigger.dataset.role = row.role;
      mWrap.appendChild(trigger);
      const eWrap = document.createElement('div');
      eWrap.className = 'select-wrap';
      const effortSel = document.createElement('select');
      effortSel.className = 'step-effort select';
      effortSel.dataset.nodeId = row.nodeId;
      if (row.role) effortSel.dataset.role = row.role;
      effortSel.setAttribute('aria-label', `${row.label} effort`);
      eWrap.appendChild(effortSel);
      const fan = makeSwitch(document, { label: 'Fan-out', ariaLabel: `${row.label} fan-out`, checked: !!row.fanOut,
        inputClass: 'step-fanout', rowClass: 'fanout-toggle', data: { nodeId: row.nodeId, ...(row.role ? { role: row.role } : {}) } });
      const fanWrap = fan.row;
      const sWrap = document.createElement('div');
      sWrap.className = 'select-wrap';
      const subSel = document.createElement('select');
      subSel.className = 'step-subagent select';
      subSel.dataset.nodeId = row.nodeId;
      if (row.role) subSel.dataset.role = row.role;
      subSel.setAttribute('aria-label', `${row.label} sub-agent model`);
      subSel.title = 'Model for the sub-agents this node spawns (needs fan-out)';
      renderSubagentModelSelect(subSel, row.subagentModel);
      sWrap.appendChild(subSel);
      picks.append(mWrap, eWrap, fanWrap, sWrap);
      const rowDef = row.def || {};
      keepVisible(tagLevel(fanWrap, 'expert'), !!row.fanOut !== !!rowDef.fanOut);
      keepVisible(tagLevel(sWrap, 'expert'), (row.subagentModel || '') !== (rowDef.subagentModel || ''));
      if ((row.engine || state.engine) !== 'claude') sWrap.hidden = true;
      if (row.askQuestions !== null && row.askQuestions !== undefined) {
        const lockWhy = row.questionsLocked ? (row.askQuestions ? 'Always on for this agent' : 'Always off for this agent') : null;
        const q = makeSwitch(document, { label: 'Questions', ariaLabel: `${row.label} questions`, checked: !!row.askQuestions,
          inputClass: 'step-questions', rowClass: 'fanout-toggle questions-toggle', locked: lockWhy,
          data: { nodeId: row.nodeId, ...(row.role ? { role: row.role } : {}) } });
        const qWrap = q.row;
        keepVisible(tagLevel(qWrap, 'expert'), !row.questionsLocked && !!row.askQuestions !== !!rowDef.askQuestions);
        picks.appendChild(qWrap);
      }
      body.appendChild(picks);

      const origin = document.createElement('small');
      origin.className = 'agent-origin';
      origin.textContent = row.pinned ? PINNED_PAIR_TEXT : defaultOriginText(row);
      body.appendChild(origin);
      if (row.enginePair && row.enginePair.model) {
        const entry = modelById(row.enginePair.model);
        const owner = entry ? harnessesLabel(entry) : null;
        const kept = document.createElement('small');
        kept.className = 'agent-kept-pick hint';
        kept.textContent = owner
          ? `Your ${owner} pick ${entry.label || row.enginePair.model} is kept for ${owner} runs. Choose a model here to replace it.`
          : `Your pick ${row.enginePair.model} is kept for runs on its own engine. Choose a model here to replace it.`;
        body.appendChild(kept);
      }

      card.appendChild(body);
      renderEffortSelect(effortSel, { model: row.model, effort: row.effort, engine: row.engine });
      if (row.pinned) lockPinnedPair(trigger, effortSel);
      host.appendChild(card);
    });
    form.applyFreeDailyToNewView();
  }

  function renderSubagentModelSelect(sel, value) {
    const label = (v) => `subs: ${subagentAliasLabel(v)}`;
    sel.innerHTML = '';
    sel.appendChild(option('', 'subs: default (agent picks)'));
    for (const v of state.subagentModels) { const o = option(v, label(v)); const t = subagentAliasTitle(v); if (t) o.title = t; sel.appendChild(o); }
    sel.value = state.subagentModels.includes(value) ? value : '';
  }

  function paintRowSummary(row, body) {
    const head = el.agentRows && el.agentRows.querySelector(`.agent-sum[data-node-id="${row.nodeId}"]`);
    if (!head) return;
    head.textContent = agentSummaryText({ ...row, ...form.liveRowValues(row, body) });
  }

  function agentTriggerOf(nodeId) {
    if (!el.agentRows) return null;
    return [...el.agentRows.querySelectorAll('.step-model')].find((b) => b.dataset.nodeId === nodeId) || null;
  }

  function defaultOriginText(row) {
    if (!row.def.model) { const t = emptyStepText(row); return t ? `${t}.` : 'No model set for this workflow. It falls back to the CLI’s own default.'; }
    const m = modelById(row.def.model);
    const label = m ? m.label : row.def.model;
    const on = row.def.engine ? ` on ${engineLabel(row.def.engine)}` : '';
    return `This workflow’s default: ${label}${row.def.effort ? ` · ${row.def.effort}` : ''}${on}.`;
  }

  function renderFeedbackRows(rows) {
    const host = el.wfFeedbackConfig;
    if (!host) return;
    host.innerHTML = '';
    host.hidden = !rows.length;
    if (!rows.length) return;

    const open = openAgentRows.has(FEEDBACK_ROW_ID);
    const card = document.createElement('div');
    card.className = 'agent-row' + (open ? ' open' : '');
    card.dataset.nodeId = FEEDBACK_ROW_ID;

    const head = document.createElement('button');
    head.type = 'button';
    head.className = 'agent-row-head';
    head.dataset.nodeId = FEEDBACK_ROW_ID;
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    head.setAttribute('aria-controls', 'agent-body-feedbacks');

    const chev = document.createElement('span');
    chev.className = 'agent-chev';
    chev.setAttribute('aria-hidden', 'true');
    const acc = document.createElement('span');
    acc.className = 'acc neutral';
    const name = document.createElement('span');
    name.className = 'agent-name';
    name.textContent = 'Feedback loops';
    const sum = document.createElement('span');
    sum.className = 'agent-sum';
    sum.textContent = rows.map((r) => `${r.label} ×${r.maxCycles}`).join(' · ');
    head.append(chev, acc, name, sum);
    card.appendChild(head);

    const body = document.createElement('div');
    body.className = 'agent-row-body';
    body.id = 'agent-body-feedbacks';
    body.hidden = !open;

    const h = document.createElement('div');
    h.className = 'hint';
    h.style.margin = '0 0 8px';
    h.textContent = 'Max cycles before the loop gates to you.';
    body.appendChild(h);

    rows.forEach((row) => {
      const field = document.createElement('div');
      field.className = 'field fb-field';

      const label = document.createElement('label');
      label.textContent = `${row.label}: max cycles`;
      label.setAttribute('for', `fb-${row.fbId}`);
      field.appendChild(label);

      const input = document.createElement('input');
      input.id = `fb-${row.fbId}`;
      input.className = 'input';
      input.type = 'number';
      input.min = '1';
      input.value = String(row.maxCycles);
      input.dataset.fbId = row.fbId;
      field.appendChild(input);

      body.appendChild(field);
    });

    card.appendChild(body);
    host.appendChild(card);
  }

  return {
    openAgentRows, get agentRowsById() { return agentRowsById; }, get agentRowsWorkflowId() { return agentRowsWorkflowId; }, get agentRowsProject() { return agentRowsProject; }, buildGraphNodeRows, renderEffortSelect, agentsEditable,
    setAgentRowsEnabled, setAgentsHeader, paintHiddenSettings, renderAgentRows, paintRowSummary, agentTriggerOf, renderFeedbackRows,
  };
}
