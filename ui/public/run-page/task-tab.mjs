import { jsonResult } from '../http.mjs';
import { button } from '../dom.mjs';
import { isWorcaSub } from './agent-groups.mjs';
import { renderRunSetup, runSetupModel } from '../run-setup-view.mjs';
import { renderRunPlan, runPlanModel } from '../run-plan-view.mjs';

export const taskSubWord = (subs) => {
  const n = Array.isArray(subs) ? subs.filter((s) => !isWorcaSub(s)).length : 0;
  return n ? `${n} sub-agent${n === 1 ? '' : 's'}` : '';
};

export function createTaskTab({ deps }) {
  const { bindMarkdown, bindMarkdownReady, openRunArtifactPopup } = deps;

  function runTaskCard(prompt, chips, { plan = false } = {}) {
    const card = document.createElement('div');
    card.className = 'run-task';
    const tags = document.createElement('div');
    tags.className = 'hd-ov-chips';
    for (const text of chips) {
      if (!text) continue;
      const c = document.createElement('span');
      c.className = 'hd-ov-tag mono';
      c.textContent = text;
      tags.appendChild(c);
    }
    if (tags.childElementCount) card.appendChild(tags);
    const body = document.createElement('div');
    body.className = 'run-task-body';
    const text = String(prompt || '').trim();
    if (!text && plan) return card;
    if (!text) body.textContent = '(no prompt recorded)';
    else if (!bindMarkdown(body, text)) void bindMarkdownReady().then((ok) => { if (ok && body.isConnected) bindMarkdown(body, text); });
    card.appendChild(body);
    return card;
  }

  const runSetupCache = new Map();
  function loadRunSetup(pipelineId) {
    if (!pipelineId) return Promise.resolve(null);
    if (!runSetupCache.has(pipelineId)) {
      runSetupCache.set(pipelineId, jsonResult('GET', `/api/pipelines/${encodeURIComponent(pipelineId)}/setup`).then(({ ok, status, data }) => {
        if (!status || (ok && !('setup' in data))) runSetupCache.delete(pipelineId);
        return (ok && data.setup) || null;
      }));
    }
    return runSetupCache.get(pipelineId);
  }
  function paintTaskTab(sec, card, pipelineId, state) {
    const planRef = state && (state.planRef || state._planRef);
    const runId = state && typeof state.runId === 'string' ? state.runId : null;
    const openFile = (relPath, kind) => { void openRunArtifactPopup({ pipelineId, ...(runId ? { runId } : {}) }, { relPath, kind }); };
    const plan = renderRunPlan(document, runPlanModel(planRef), { onOpen: (m) => openFile(`extras/${m.copy}`, 'plan') });
    if (plan) card.prepend(plan);
    const wrap = document.createElement('div');
    wrap.className = 'run-task-tab';
    const side = document.createElement('div');
    side.className = 'run-task-side';
    const showMemory = button(document, 'Show', { cls: 'link-btn', label: 'Show memory', onClick: () => openFile('memory-lines.md', 'memory-lines') });
    let setup = null;
    let run = state;
    let painted = null;
    const paint = () => {
      const model = runSetupModel(setup, run);
      const now = JSON.stringify(model);
      if (now === painted) return;
      painted = now;
      const focused = document.activeElement === showMemory;
      const el = renderRunSetup(document, model, { 'show-memory': showMemory });
      side.hidden = !el;
      side.replaceChildren(...(el ? [el] : []));
      if (focused) showMemory.focus({ preventScroll: true });
    };
    paint();
    wrap.append(card, side);
    sec.replaceChildren(wrap);
    void loadRunSetup(pipelineId).then((loaded) => { if (loaded && side.isConnected) { setup = loaded; paint(); } });
    return (now) => { run = now; paint(); };
  }
  function buildHdTask(sec, record, data) {
    const st = (data && data.state) || {};
    paintTaskTab(sec, runTaskCard(st.prompt, [
      record.projectName || record.projectKey || '',
      (st.branch && typeof st.branch === 'object' ? st.branch.source : '') || record.sourceBranch || '',
      taskSubWord(st.subAgents),
    ], { plan: !!st.planRef }), record.id, st);
  }

  return { runTaskCard, paintTaskTab, buildHdTask };
}
