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

const LIVE_WORDS = { running: 'running', finished: 'finished', error: 'error', stopped: 'stopped' };
function liveState(status) {
  const raw = status == null ? '' : String(status);
  return { word: LIVE_WORDS[raw] || raw, family: subRowStatus(raw) };
}

export const SAVED_AGENTS = Object.freeze({
  cls: 'hd-ag',
  defaultStatus: 'done',
  live: false,
  meta: ({ list }) => `${list.length} sub-agent${list.length === 1 ? '' : 's'}`,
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

export function createAgentsTab({ stepModelByNode, stepModelPillHtml, paintTelemetry }) {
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
