// ui/public/run-page/task-tab.mjs — the Task tab and the Memory tab of a run: what was asked and the setup it ran with,
// and the memory it read and wrote.
import { jsonResult } from '../http.mjs';
import { h } from '../dom.mjs';
import { memoryHeadText, memoryNoteRows } from '../results-view.mjs';
import { memoryRoute } from '../memory-view.mjs';
import { isWorcaSub } from './agent-groups.mjs';
import { renderRunSetup, runSetupModel } from '../run-setup-view.mjs';
import { renderRunPlan, runPlanModel } from '../run-plan-view.mjs';

// ── The Memory tab's body, one painter for both screens ─────────────────────────────
// One card, one row per note per execution (memoryNoteRows). Paths, agent keys and reasons are text; a
// row's link is only memoryRoute's: a row that opens nothing is a div.

/** The memory changes a run's Memory tab reads. A frame's `memory` (null included) is the truth for a run the
 *  harness drives; a run no frame described (a finished run seen through hello) reads its saved detail. Falling back on
 *  null too would flip the tab whenever a forced rdLoadData empties `_rdData`. */
function runMemoryOf(r) {
  if (!r) return null;
  if (r.memory !== undefined) return r.memory;
  const d = r._rdData && r._rdData.data;
  return (d && (d.memory || (d.results && d.results.memory))) || null;
}

function memoryCard(rows) {
  const card = document.createElement('div');
  card.className = 'rov-card rmem';
  const head = document.createElement('header');
  head.className = 'rov-card-head';
  const title = document.createElement('h2');
  title.className = 'rov-title';
  title.textContent = 'Memory changes';
  const count = document.createElement('span');
  count.className = 'rov-count';
  head.append(title, count);
  const list = document.createElement('ul');
  list.className = 'rmem-list';
  card.append(head, list);
  paintMemoryCard(card, rows);
  return card;
}

function paintMemoryCard(card, rows) {
  card.querySelector(':scope > .rov-card-head > .rov-count').textContent = memoryHeadText(rows);
  const text = (cls, value) => h(document, 'span', cls, value);
  card.querySelector(':scope > .rmem-list').replaceChildren(...rows.map((r) => {
    const li = document.createElement('li');
    const row = document.createElement(r.href ? 'a' : 'div');
    row.className = r.href ? 'row-btn rmem-row' : 'rmem-row';
    if (r.href) row.setAttribute('href', r.href);
    row.dataset.key = r.key;
    const path = text('rmem-path', r.path);
    path.title = r.path;
    row.append(path);
    if (r.state) {
      const st = text('rmem-state', r.state);
      if (r.bad) st.classList.add('is-bad');
      if (r.title) st.title = r.title;
      row.append(st);
    }
    row.append(text('rmem-agent', r.agent));
    li.append(row);
    return li;
  }));
}
// The agents' own sub-agents: worca's AI calls (run title, Auto workflow, Away mode) are on the Agents tab.
export const taskSubWord = (subs) => {
  const n = Array.isArray(subs) ? subs.filter((s) => !isWorcaSub(s)).length : 0;
  return n ? `${n} sub-agent${n === 1 ? '' : 's'}` : '';
};

export function createTaskTab({ deps }) {
  const {
    state, hdStoreKey, bindMarkdown, bindMarkdownReady, openRunArtifactPopup,
  } = deps;

  /** The store key of a live run's project: the `state.projects` entry at its folder, '' for none (a workspace run, the
   *  projects not loaded yet). A live run never carries `projectKey`. */
  function rdMemoryStoreKey(r) {
    const dir = r && r.projectDir;
    const p = dir ? (state.projects || []).find((x) => x && x.path === dir) : null;
    return (p && p.key) || '';
  }

  /** The live run's Memory rows. */
  function rdMemoryRows(r) {
    return memoryNoteRows(runMemoryOf(r), { storeKey: rdMemoryStoreKey(r), route: memoryRoute });
  }

  /** The saved screen's Memory tab: the detail's memory, linked through the record's store key. */
  function buildHdMemory(sec, record, data) {
    sec.replaceChildren(memoryCard(memoryNoteRows(data.memory || (data.results && data.results.memory), { storeKey: hdStoreKey(record), route: memoryRoute })));
  }

  /** The live screen's Memory tab. Each frame (rdUpdateSections, the open tab only) repaints the card only when its rows'
   *  keys, states or links changed (the store key can land after the frame); the focused row keeps the focus, found by
   *  its key (agent-written: never a selector). */
  function buildRdMemory(sec, ctx) {
    const card = memoryCard([]);
    let seen = '';
    const paint = (c) => {
      const rows = rdMemoryRows(c.run);
      const sig = JSON.stringify(rows.map((r) => [r.key, r.state, r.href]));
      if (sig === seen) return;
      seen = sig;
      const had = document.activeElement;
      const key = had && had !== card && card.contains(had) ? had.closest('.rmem-row')?.dataset.key : undefined;
      paintMemoryCard(card, rows);
      if (key === undefined) return;
      // Why: An agent writes the key: in a selector a quote in it would throw and stop the repaint.
      const again = [...card.querySelectorAll('.rmem-row')].find((el) => el.dataset.key === key);
      if (again) again.focus({ preventScroll: true });
    };
    sec.replaceChildren(card);
    paint(ctx);
    sec.__update = paint;
  }

  /** The Task tab: the run's prompt in full, rendered as the markdown it was written in, under the run's place (project,
   *  source branch, sub-agents). `chips`: those words, empty ones dropped. `plan`: the run was given a plan, which the
   *  tab shows (paintTaskTab), so a run with no request of its own says nothing about a missing prompt. */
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
    if (!text && plan) return card;   // a plan-only run: the plan is the task
    if (!text) body.textContent = '(no prompt recorded)';
    else if (!bindMarkdown(body, text)) void bindMarkdownReady().then((ok) => { if (ok && body.isConnected) bindMarkdown(body, text); });
    card.appendChild(body);
    return card;
  }

  /** The run's setup as it started (GET /api/pipelines/:id/setup), once per run per page load: it never changes. */
  const runSetupCache = new Map();   // pipelineId → Promise<setup | null>
  function loadRunSetup(pipelineId) {
    if (!pipelineId) return Promise.resolve(null);
    if (!runSetupCache.has(pipelineId)) {
      runSetupCache.set(pipelineId, jsonResult('GET', `/api/pipelines/${encodeURIComponent(pipelineId)}/setup`).then(({ ok, status, data }) => {
        if (!status || (ok && !('setup' in data))) runSetupCache.delete(pipelineId);   // no answer, or one nobody can read: the next look asks again
        return (ok && data.setup) || null;
      }));
    }
    return runSetupCache.get(pipelineId);
  }
  /** The Task tab's body: the plan the run was given first, the prompt, and beside them (under them when
   *  narrow) the choices the run started with. `state`: the saved state (`planRef`) or the live run (`_planRef`). */
  function paintTaskTab(sec, card, pipelineId, state) {
    const planRef = state && (state.planRef || state._planRef);
    const runId = state && typeof state.runId === 'string' ? state.runId : null;
    const plan = renderRunPlan(document, runPlanModel(planRef), {
      onOpen: (m) => { void openRunArtifactPopup({ pipelineId, ...(runId ? { runId } : {}) }, { relPath: `extras/${m.copy}`, kind: 'plan' }); },
    });
    // Inside the task card, first: the tab's two-column grid keeps the card beside the setup.
    if (plan) card.prepend(plan);
    const wrap = document.createElement('div');
    wrap.className = 'run-task-tab';
    const side = document.createElement('div');
    side.className = 'run-task-side';
    const paint = (setup) => {
      const el = renderRunSetup(document, runSetupModel(setup, state));
      side.hidden = !el;
      side.replaceChildren(...(el ? [el] : []));
    };
    paint(null);
    wrap.append(card, side);
    sec.replaceChildren(wrap);
    void loadRunSetup(pipelineId).then((setup) => { if (setup && side.isConnected) paint(setup); });
  }
  function buildHdTask(sec, record, data) {
    const st = (data && data.state) || {};
    paintTaskTab(sec, runTaskCard(st.prompt, [
      record.projectName || record.projectKey || '',
      (st.branch && typeof st.branch === 'object' ? st.branch.source : '') || record.sourceBranch || '',
      taskSubWord(st.subAgents),
    ], { plan: !!st.planRef }), record.id, st);
  }

  return {
    rdMemoryRows, buildHdMemory, buildRdMemory, runTaskCard, paintTaskTab, buildHdTask,
  };
}
