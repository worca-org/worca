// ui/public/new-run/agent-rows.mjs — the New run form's Agents block: one row per step with its model, effort and switches, the loop
// budgets, the header over them, and the note that names the settings the interface mode hides. step-config.mjs stores what is changed
// here.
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

/** Accordion key for the feedback-loops row (never a real node id). */
const FEEDBACK_ROW_ID = '__feedbacks__';

// Settings › Memory owns a Memory defragment run's model + effort (node-tunables.mjs `pinned`): shown, never edited
// here, and the trigger opens nothing. A row pinned to another harness is not locked: its trigger picks a model on
// any harness. `data-locked` keeps setAgentRowsEnabled from re-enabling them and liveRowValues from reading them back.
const PINNED_PAIR_TEXT = 'Set in Settings › Memory. Every Memory defragment run uses this model, whatever this project picked.';
function lockPinnedPair(trigger, effortSel) {
  for (const s of [trigger, effortSel]) {
    s.disabled = true;
    s.dataset.locked = '1';
    s.title = 'Set in Settings › Memory';
  }
}

// The rows stand in the Advanced section (§4.6), beside the guardrails and the Mock switch. It is ALWAYS collapsed on
// arrival — it never opens itself and carries no summary line. Nothing in it is lost by being closed: an agent override
// is stated by the accordion the moment you open it, and the config-load error hint lives in the main column precisely
// because this section stays shut.
export function createAgentRows({ host: el, deps, form }) {
  const { state, modelById, activeSetup, readyEngineRows, addModelOn, agentSummaryText, emptyStepText } = deps;

  // Rows currently expanded in the agents accordion, by node id. Ephemeral (§4.2):
  // kept across a re-render so saving a value does not slam the row shut under the
  // user, dropped when the workflow changes.
  const openAgentRows = new Set();

  // The row data behind the currently painted accordion, keyed by node id. Rebuilt
  // on every render; the change handlers read it so they never have to re-derive
  // the default layers from the DOM.
  let agentRowsById = {};
  // The workflow the rows and the loop budgets on screen belong to: they stand until those of a newly picked one are loaded.
  let agentRowsWorkflowId = '';
  let agentRowsProject = '';   // the project whose stored setup they show, for the same reason; '' when they show none

  // Thin wrappers: the resolution lives in node-tunables.mjs (shared with the Ask
  // Worca run card); this panel only adds its own ports source (panelPortsFn,
  // which can fall back to the Composer index for agents the palette omits).
  function buildGraphNodeRows(tpl, registry, runConfig, opts = {}) {
    // `models`: a row Settings › Memory pins heals the project's hidden pick against the catalog;
    // `engine`: a pick of the other engine is healed away for this run (D10, node-tunables healForEngine).
    return ntBuildGraphNodeRows(tpl, registry, runConfig, { models: state.models, engine: state.engine, slotDefaults: form.runSlotDefaults(), ...opts, portsFn: form.panelPortsFn(registry || {}) });
  }

  // Paint one Agents row's effort select from its pick {model, effort, engine}. The model itself is the row's columns
  // picker trigger (renderAgentRows); `engine` is the harness a pinned pick names, absent for a soft pick or inherit.
  function renderEffortSelect(effortSel, { model = '', effort = '', engine = '' } = {}) {
    // Filtered to the model's supported efforts. With no model (or one the catalog lost) there is no list to offer —
    // which efforts are valid is a property of the model — so the control is disabled. It SAYS so rather than just
    // greying out, because a dead dropdown next to a live one reads as a broken UI. A model the catalog lost keeps its
    // stored effort as the one option instead, so a save of another tunable sends the pick back unchanged (the server
    // keeps that pick unchecked).
    const m = modelById(model);
    const lostEffort = !m && model && effort ? effort : '';
    effortSel.innerHTML = '';
    effortSel.appendChild(lostEffort ? option(lostEffort, lostEffort) : option('', m ? '(default effort)' : '(pick a model first)'));
    // A model on two harnesses keeps its own efforts; a soft pick offers them mapped onto the run's harness (effortsOn).
    // A pinned pick offers its own efforts and the ones its harness maps (pickEffortsOn), so a stored own-only effort
    // still shows.
    const offered = m ? (engine ? pickEffortsOn(m, engine) : effortsOn(m, state.engine || 'claude')) : [];
    offered.forEach((e) => effortSel.appendChild(option(e, e)));
    effortSel.value = lostEffort || (effort && offered.includes(effort) ? effort : '');
    effortSel.disabled = !m;
    effortSel.title = m ? '' : 'Pick a model first. The effort levels on offer are that model’s own.';
  }

  // Per-agent config is stored PER PROJECT, so with no project selected there is
  // nowhere to write it. Rows still render (seeing what a workflow will do is
  // useful on its own) but every control is disabled and the header says why —
  // previously an edit was accepted, silently dropped by the save, and then
  // reverted by the re-render, which read as "the control doesn't work".
  function agentsEditable() {
    return state.runTarget !== 'none' && !!form.selectedProjectPath();
  }

  /** Disable (or re-enable) every control in the accordion. */
  function setAgentRowsEnabled(enabled) {
    const host = el.agentRows;
    if (!host) return;
    for (const c of host.querySelectorAll('.step-model,.step-fanout,.step-questions,.step-subagent')) {
      // data-locked: a manifest-fixed questions toggle, or a model Settings › Memory pins.
      c.disabled = !enabled || c.dataset.locked === '1';
    }
    for (const e of host.querySelectorAll('.step-effort')) {
      // Keep the model-dependency rule: effort stays disabled without a model.
      if (!enabled) e.disabled = true;
    }
    if (el.wfFeedbackConfig) {
      for (const i of el.wfFeedbackConfig.querySelectorAll('input[data-fb-id]')) i.disabled = !enabled;
    }
  }

  // Paint the accordion header: the "all defaults / N modified" summary plus the
  // two actions, which only appear when they would do something.
  function setAgentsHeader(rows, workflowName) {
    const editable = agentsEditable();
    // The picker sits up with the task now, so the header has to say which
    // workflow these rows belong to.
    if (el.agentsWorkflow) el.agentsWorkflow.textContent = workflowName || '';
    if (el.agentsSummary) {
      el.agentsSummary.textContent = !rows ? ''
        : (editable ? agentsHeaderText(rows) : state.runTarget === 'none' ? '' : 'select a project to change these');
      el.agentsSummary.classList.toggle('muted', !editable);
    }
    // Preset mode (#712): the rows show the preset's picks for this run; Reset and Save as workflow defaults would
    // write the project's or the workflow's config, so neither is offered.
    const anyModified = editable && !activeSetup() && !!rows && rows.some((r) => r.modified);
    if (el.agentsReset) el.agentsReset.hidden = !anyModified;
    if (el.agentsPromote) {
      // A graph BUILT-IN is frozen and never persisted, so it has no row to carry defaults
      // (design D6) — offering the button there would only fail (setWorkflowNodeDefaults throws).
      const canPromote = anyModified && agentRowsWorkflowId && !isReservedWorkflowId(agentRowsWorkflowId);
      el.agentsPromote.hidden = !canPromote;
    }
    paintHiddenSettings();
  }

  // New pipeline × interface mode (docs/ui-levels.md): a setting made in a higher mode keeps
  // applying to the run, so it must not vanish. A gated field OUTSIDE the Advanced disclosure that
  // holds a non-default value is simply kept on screen; what sits INSIDE the (hidden) disclosure is
  // named in one line above Start run, with the switch that reveals it.
  function paintHiddenSettings() {
    const note = document.getElementById('level-hidden-note');
    if (!note) return;
    const sourceIsPrompt = !!document.querySelector('#source-seg [data-src="prompt"].on');
    keepVisible(document.querySelector('#target-seg [data-target="workspace"]'), state.runTarget === 'workspace');   // P3: the field shows at every level
    keepVisible(document.getElementById('source-field'), !sourceIsPrompt);
    keepVisible(document.getElementById('branch-fields'), !!(el.featureBranch && el.featureBranch.value.trim())
      || [...document.querySelectorAll('#branch-fields select')].some(branchNotFound));   // a branch that is gone is said at every level
    const items = [];
    if (!levelAtLeast('advanced')) {
      const gr = (state.guardrailSets || []).find((g) => g.id === state.guardrailsId);
      if (state.guardrailsId && state.guardrailsId !== state.guardrailsDefault) items.push(`${(gr && gr.name) || state.guardrailsId} guardrails`);
      if (activeSetup()) items.push(...presetHiddenItems(activeSetup().setup));   // the preset's (or the rerun's) picks, counted once (#712)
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
    sw.textContent = 'Switch to Advanced'; sw.dataset.modeSet = 'advanced';   // same words as the page banner
  }

  // Build the agents accordion into #agents-rows: one collapsed .agent-row per node
  // (accent + name + effective-config caption + modified dot), whose body holds the
  // same model/effort/fan-out/questions controls the old always-open .stage-cfg card
  // did — same classes and data-node-id, so the one delegated change handler serves
  // them (newpipeline-ux-design.md §4.2). The model is the columns picker's trigger
  // (models/model-columns.mjs), a button the handler reads in its own branch: it offers
  // every harness, opens on the run's default harness, and a pick names the harness it
  // was picked on.
  function renderAgentRows(rows, workflowId) {
    const host = el.agentRows;
    if (!host) return;
    host.innerHTML = '';
    agentRowsById = Object.fromEntries(rows.map((r) => [r.nodeId, r]));
    agentRowsWorkflowId = workflowId;
    agentRowsProject = form.configProject;
    // Rows that vanished (workflow switched) must not keep the accordion open.
    const ids = new Set(rows.map((r) => r.nodeId));
    for (const id of [...openAgentRows]) if (!ids.has(id)) openAgentRows.delete(id);

    rows.forEach((row) => {
      const open = openAgentRows.has(row.nodeId);
      const bodyId = `agent-body-${row.nodeId}`;

      const card = document.createElement('div');
      card.className = 'agent-row' + (open ? ' open' : '');
      card.dataset.nodeId = row.nodeId;

      // --- collapsed head (the whole row is one button: click or Enter/Space) ---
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

      // --- expanded body: the controls, unchanged in class + data contract ---
      const body = document.createElement('div');
      body.className = 'agent-row-body';
      body.id = bodyId;
      body.hidden = !open;

      // What this agent does, in full. The collapsed head has no room for it, so
      // the blurb lives here where it can wrap instead of being ellipsized away.
      if (row.description) {
        const desc = document.createElement('small');
        desc.className = 'agent-desc';
        desc.textContent = row.description;
        body.appendChild(desc);
      }

      const picks = document.createElement('div');
      picks.className = 'picks';
      // The model: the columns picker's trigger, with a <select>'s contract (`value`, `disabled`, one bubbling
      // `change` per pick) and `data-engine`, the harness a pick names ('' = soft or inherit).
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
      // Sub-agent model: what this node's Task children run on. Rendered beside
      // Fan-out (whose children it governs) and, like it, offered on every agent —
      // the row's own fan-out toggle is what decides whether it bites.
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
      // Model and effort are advanced (the accordion's own level); the three below are expert
      // (docs/ui-levels.md). One that deviates from its default stays on screen at any mode.
      const rowDef = row.def || {};
      keepVisible(tagLevel(fanWrap, 'expert'), !!row.fanOut !== !!rowDef.fanOut);
      keepVisible(tagLevel(sWrap, 'expert'), (row.subagentModel || '') !== (rowDef.subagentModel || ''));
      // Only a step on Claude Code has a sub-agent model to pick: Codex has its own spawn_agent, Copilot's sub-agents run on the
      // node's own model, OpenCode's investigator runs on the node's model, and Cursor, Gemini CLI, Goose and Qwen Code have none.
      // A row pinned to a harness runs there whatever the run's; a pick made here hides or shows it with the save's re-render.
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

      // Where this row's values come from when nothing is overridden — the answer
      // to "what does 'default' actually mean here", without opening a doc.
      const origin = document.createElement('small');
      origin.className = 'agent-origin';
      origin.textContent = row.pinned ? PINNED_PAIR_TEXT : defaultOriginText(row);
      body.appendChild(origin);
      // A pick of the other engine was healed off this run's row (D10) but stays stored and is
      // re-sent on save: say so, so it is never invisible — picking a model here replaces it.
      if (row.enginePair && row.enginePair.model) {
        const entry = modelById(row.enginePair.model);
        // The model's own engine; a pick the catalog no longer holds belongs to an engine this run is not on.
        const owner = entry ? harnessesLabel(entry) : null;
        const kept = document.createElement('small');
        kept.className = 'agent-kept-pick hint';
        kept.textContent = owner
          ? `Your ${owner} pick ${entry.label || row.enginePair.model} is kept for ${owner} runs. Choose a model here to replace it.`
          : `Your pick ${row.enginePair.model} is kept for runs on its own engine. Choose a model here to replace it.`;
        body.appendChild(kept);
      }

      card.appendChild(body);
      // The collapsed head IS this row's caption (`sum` above), so the controls get
      // no second one — paintRowSummary keeps the head in step with the live controls.
      renderEffortSelect(effortSel, { model: row.model, effort: row.effort, engine: row.engine });
      if (row.pinned) lockPinnedPair(trigger, effortSel);
      host.appendChild(card);
    });
    form.applyFreeDailyToNewView();   // a :free model among the rows may need the allowance warning
  }

  // Fill a sub-agent model dropdown. '' is "unset" — the run resolves it to the
  // auto default (the agent picks per spawn), so the blank option says exactly
  // that instead of masquerading as a value. 'inherit' is the stored opt-out
  // (children ride the CLI's own resolution: agent frontmatter, else this node's
  // model); 'auto' is the stored form of the default.
  function renderSubagentModelSelect(sel, value) {
    const label = (v) => `subs: ${subagentAliasLabel(v)}`;
    sel.innerHTML = '';
    sel.appendChild(option('', 'subs: default (agent picks)'));
    for (const v of state.subagentModels) { const o = option(v, label(v)); const t = subagentAliasTitle(v); if (t) o.title = t; sel.appendChild(o); }
    sel.value = state.subagentModels.includes(value) ? value : '';
  }

  // Repaint one row's collapsed caption from what its controls currently show, so
  // the head never lags the selects between a change and the save's re-render.
  function paintRowSummary(row, body) {
    const head = el.agentRows && el.agentRows.querySelector(`.agent-sum[data-node-id="${row.nodeId}"]`);
    if (!head) return;
    head.textContent = agentSummaryText({ ...row, ...form.liveRowValues(row, body) });
  }

  /** The model trigger (button.mdl-pick.step-model) of the Agents row for `nodeId`, looked up again after a repaint. */
  function agentTriggerOf(nodeId) {
    if (!el.agentRows) return null;
    return [...el.agentRows.querySelectorAll('.step-model')].find((b) => b.dataset.nodeId === nodeId) || null;
  }

  // One line naming what this row falls back to once its override is gone — the
  // answer to "what does 'default' actually mean here", without opening a doc.
  function defaultOriginText(row) {
    if (!row.def.model) { const t = emptyStepText(row); return t ? `${t}.` : 'No model set for this workflow. It falls back to the CLI’s own default.'; }
    const m = modelById(row.def.model);
    const label = m ? m.label : row.def.model;
    const on = row.def.engine ? ` on ${engineLabel(row.def.engine)}` : '';   // the workflow's own pin names its harness
    return `This workflow’s default: ${label}${row.def.effort ? ` · ${row.def.effort}` : ''}${on}.`;
  }

  // Build the feedback-loop cycle counts as the accordion's LAST row (§4.2, D4):
  // one number input per loop, keyed by data-fb-id, collapsed by default because 3
  // cycles is the sensible default nobody needs to see. A workflow with no loops
  // renders no row at all.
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
    acc.className = 'acc neutral'; // not an agent: no registry colour to carry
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
