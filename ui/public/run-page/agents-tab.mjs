// ui/public/run-page/agents-tab.mjs — the Agents tab of a run page: one card per main agent that ran, with its status,
// model, skills and figures, and a row per sub-agent. The saved page and the live page draw the same cards; what
// differs between them (class prefix, the status of an agent with nothing recorded, the head's first figure, a row's
// markup, live telemetry) is a variant.
import {
  agentGroupStatus, CYCLE_KEY_SEP, cycleAwareLabel, graphifyCountPillHtml, skillPillsHtml, stepGraphifyFromSteps, stepSkillsFromSteps,
  stepStatusByKey, subCostCellHtml, subDuration, subModelPillHtml, subRowLabel, subRowStatus, subsGroupsForRender, SUBS_STAT_TEXT, subTokPillHtml,
  subTypePillHtml,
} from './agent-groups.mjs';
import { telemetrySlotHtml } from '../run-telemetry-view.mjs';
import { fmtDuration, fmtUsd4 } from '../../../src/shared/format.mjs';
import { escapeHtml } from '../../../src/shared/html.mjs';

const durationText = (s) => {
  const dur = subDuration(s);
  return dur != null ? escapeHtml(fmtDuration(dur)) : '';
};

// The state word a live sub-agent row shows. The `subagent` stream carries exactly
// 'running', 'finished' | 'error' and onSubagent's finish default — nothing else.
// So those are the words rendered: no frame can produce a queued row, and no
// scheduling concept is invented for it. An unrecognized value prints verbatim
// rather than being dropped or renamed; the FAMILY still comes from subRowStatus so
// the colour vocabulary matches the rest of the app.
const LIVE_WORDS = { running: 'running', finished: 'finished', error: 'error', stopped: 'stopped' };
function liveState(status) {
  const raw = status == null ? '' : String(status);
  return { word: LIVE_WORDS[raw] || raw, family: subRowStatus(raw) };
}

/** The saved page: a finished run, so an agent with nothing recorded reads "done". */
export const SAVED_AGENTS = Object.freeze({
  cls: 'hd-ag',
  defaultStatus: 'done',
  live: false,
  meta: ({ list }) => `${list.length} sub-agent${list.length === 1 ? '' : 's'}`,
  // skillPillsHtml goes LAST: the pill block claims a full row of its own (`.subs-skills` is `flex:0 0 100%` there), so
  // a mid-row pill block would force-wrap the line and drop the status chip, duration and cost onto a second row with
  // the chip floated alone at the far right by `margin-left:auto`.
  row: (s) => {
    const rstat = subRowStatus(s && s.status);
    return `<span class="hd-ag-name">${escapeHtml(subRowLabel(s))}</span>` +
      subTypePillHtml(s) +
      subModelPillHtml(s && s.runModel) +
      subTokPillHtml(s) +
      graphifyCountPillHtml(s && s.graphifyCount) +
      `<span class="st ${rstat}">${SUBS_STAT_TEXT[rstat] || rstat}</span>` +
      `<span class="hd-ag-dur mono">${durationText(s)}</span>` +
      `<span class="hd-ag-cost mono">${subCostCellHtml(s)}</span>` +
      skillPillsHtml(s && s.skills);
  },
});

/** The live page: an agent with nothing recorded is still in flight, so it reads "running". */
export const LIVE_AGENTS = Object.freeze({
  cls: 'rd-ag',
  defaultStatus: 'run',
  live: true,
  meta: ({ tail }) => `cycle ${Number(tail) || 0}`,
  row: (s) => {
    const st = liveState(s && s.status);
    return `<span class="rd-ag-name">` +
        `<span class="rd-ag-dot ${st.family}"></span>` +
        `<span class="rd-ag-label">${escapeHtml(subRowLabel(s))}</span>` +
        subTypePillHtml(s) +
        subModelPillHtml(s && s.runModel) +
        subTokPillHtml(s) +
        graphifyCountPillHtml(s && s.graphifyCount) +
      `</span>` +
      `<span class="rd-ag-state ${st.family}">${escapeHtml(st.word)}</span>` +
      `<span class="rd-ag-dur mono">${durationText(s)}</span>` +
      `<span class="rd-ag-cost mono">${subCostCellHtml(s)}</span>` +
      skillPillsHtml(s && s.skills);
  },
});

/**
 * The tab's one renderer. The models' names and the telemetry come from the page.
 * @param {{ stepModelByNode: Function, stepModelPillHtml: Function, paintTelemetry: Function }} deps
 * @returns {(sec: HTMLElement, model: { subAgents, steps, stepper, runEngine, telemetryId }, variant: object) => void}
 */
export function createAgentsTab({ stepModelByNode, stepModelPillHtml, paintTelemetry }) {
  // The whole tab is rebuilt on each paint: a handful of cards with a handful of rows costs less than reconciling them,
  // and the section itself does not scroll (the screen does), so a live frame loses nothing.
  return function render(sec, model, variant) {
    const doc = sec.ownerDocument;
    const { cls } = variant;
    sec.innerHTML = '';
    const groups = subsGroupsForRender(model.subAgents, model.steps, model.stepper);
    const keys = Object.keys(groups);
    if (!keys.length) {
      const empty = doc.createElement('div');
      empty.className = `hint ${cls}-empty`;
      empty.textContent = '(no sub-agents recorded)';
      sec.appendChild(empty);
      return;
    }
    const labelOf = cycleAwareLabel(model.stepper, model.subAgents, keys, model.steps);
    const skillsByGroup = stepSkillsFromSteps(model.steps);
    const graphifyByGroup = stepGraphifyFromSteps(model.steps);
    const statusOf = stepStatusByKey(model.steps, model.stepper);
    const modelByNode = stepModelByNode(model.stepper, model.runEngine || 'claude', model.steps);

    for (const key of keys) {
      const list = Array.isArray(groups[key]) ? groups[key] : [];
      const sep = String(key).indexOf(CYCLE_KEY_SEP);
      const card = doc.createElement('div');
      card.className = `${cls}-group`;
      // Non-empty: roll up from the rows. Empty: the main agent's own step status —
      // subGroupStatus would report a bare 'done' for an agent that is still running.
      const gstat = agentGroupStatus(list, statusOf[key], variant.defaultStatus);
      const durSum = list.reduce((n, s) => n + (subDuration(s) || 0), 0);
      const costSum = list.reduce((n, s) => n + (Number(s && s.costUsd) || 0), 0);
      const metaBits = [
        variant.meta({ list, tail: String(key).slice(sep + 1) }),
        durSum ? fmtDuration(durSum) : '',
        costSum ? fmtUsd4(costSum) : '',
      ].filter(Boolean).join(' · ');
      const head = doc.createElement('div');
      head.className = `${cls}-head`;
      // The skill pills go LAST here too: a mid-header block would push the figures onto a second line.
      head.innerHTML =
        `<b>${escapeHtml(labelOf(key))}</b>` +
        `<span class="subs-stat ${gstat}">${SUBS_STAT_TEXT[gstat] || gstat}</span>` +
        stepModelPillHtml(modelByNode[sep >= 0 ? String(key).slice(0, sep) : String(key)]) +
        graphifyCountPillHtml(graphifyByGroup[key]) +
        `<span class="${cls}-meta mono">${escapeHtml(metaBits)}</span>` +
        skillPillsHtml(skillsByGroup[key]);
      card.appendChild(head);
      card.insertAdjacentHTML('beforeend', telemetrySlotHtml(sep >= 0 ? String(key).slice(sep + 1) : null));
      if (!list.length) {
        const note = doc.createElement('div');
        note.className = `hint ${cls}-none`;
        note.textContent = 'No sub-agents spawned';
        card.appendChild(note);
      }
      for (const s of list) {
        const row = doc.createElement('div');
        row.className = `${cls}-row`;
        row.innerHTML = variant.row(s);
        card.appendChild(row);
      }
      sec.appendChild(card);
    }
    paintTelemetry(sec, model.telemetryId, { live: variant.live });
  };
}
