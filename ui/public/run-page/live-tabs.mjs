import { jsonResult } from '../http.mjs';
import { reviewerStopSentence } from '../../../src/shared/reviewer-stop-words.mjs';
import { isNoProjectRun, NO_PROJECT_KEY } from '../run-kind.mjs';
import { engineLabel } from '../../../src/shared/engine-switch.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { renderRunSkills } from '../mcp-run-picker.mjs';
import { tagLevel } from '../ui-level.mjs';
import { renderChecklistGroups } from '../runs/review-checklists.mjs';
import { taskSubWord } from './task-tab.mjs';
import { projectName } from '../page-util.mjs';
import { RD_TERMINAL } from '../runs/step-model.mjs';
import { clockTime } from '../../../src/shared/format.mjs';
import { stopAfter } from '../../../src/shared/text.mjs';
import { pauseNoteOf } from '../../../src/shared/cli-finding.mjs';

function rdDataUrl(r) {
  if (!r || !r.pipelineId) return '';
  if (isNoProjectRun(r)) return '/api/history/' + NO_PROJECT_KEY + '/' + encodeURIComponent(r.pipelineId);
  if (r.workspaceId) return `/api/workspaces/${encodeURIComponent(r.workspaceId)}/runs/${encodeURIComponent(r.pipelineId)}`;
  if (!r.projectDir) return '';
  return `/api/runs/${encodeURIComponent(r.pipelineId)}?projectDir=${encodeURIComponent(r.projectDir)}`;
}

export function paintRunSkills(host, mount) {
  const card = renderRunSkills(mount, { doc: document });
  host.hidden = !card;
  host.replaceChildren(...(card ? [card] : []));
}

export function createLiveTabs({ deps }) {
  const {
    paintRdGraph, ensureRdTabs, rdOpenRun, paintNightDecisions, paintRdGlance, hdAwayOthers, buildHdClarify,
    historyKeyForRun, runStatusMeta, personLabel, modelById, runTaskCard, paintTaskTab, adoptRunCard,
  } = deps;

  function buildRdWorkflow(sec, ctx) {
    sec.innerHTML = '';
    const g = document.createElement('div');
    g.className = 'rd-graph';
    g.innerHTML = '<div class="run-flow-wrap"><div class="run-flow"></div></div>';
    sec.appendChild(g);
    const screen = ctx.screen || (deps.runDetailState && deps.runDetailState.screen);
    if (screen) {
      paintRdGraph(screen, ctx.run);
      g.classList.toggle('settled', RD_TERMINAL.includes(ctx.run.status));
    }
    deps.runPages.mountLiveDrawer(sec, ctx.run);
    sec.__update = (c) => {
      const s = c.screen || (deps.runDetailState && deps.runDetailState.screen);
      if (s) paintRdGraph(s, c.run);
      deps.runPages.refreshLiveDrawer(sec, c.run);
    };
  }

  function rdLoadData(r, { force = false } = {}) {
    const url = rdDataUrl(r);
    if (!url) return Promise.resolve(null);
    const key = `${url}|${r.status}`;
    if (!force && r._rdData && r._rdData.key === key) return r._rdData.promise;
    const entry = { key, data: null, promise: null };
    entry.promise = jsonResult('GET', url)
      .then((res) => {
        const data = res.ok ? res.data : null;
        entry.data = data;
        if (r._rdData === entry && rdOpenRun() === r && deps.runDetailState.screen) {
          ensureRdTabs(deps.runDetailState.screen, r);
          paintRdGlance(deps.runDetailState.screen, r);
          paintNightDecisions(deps.runDetailState.screen, r);
        }
        return data;
      });
    r._rdData = entry;
    return entry.promise;
  }

  function buildRdQa(sec, ctx) {
    const r = ctx.run;
    sec.innerHTML = '';
    const hint = document.createElement('div');
    hint.className = 'hint';
    hint.textContent = 'Loading…';
    sec.appendChild(hint);
    const live = !RD_TERMINAL.includes(r.status);
    void rdLoadData(r, { force: live }).then((data) => {
      if (!sec.isConnected || sec.hidden) return;
      const questions = (data && data.clarify && data.clarify.questions) || [];
      const rounds = (data && Array.isArray(data.stepQuestions)) ? data.stepQuestions : [];
      const hasAsk = data && data.clarify && data.clarify.ask;
      if (!data || (!questions.length && !rounds.length && !hasAsk && !hdAwayOthers(data).length)) {
        sec.innerHTML = '';
        const empty = document.createElement('div');
        empty.className = 'rd-empty';
        empty.textContent = openQuestion(r) ? 'The question waiting for you is on the run screen.' : 'No questions asked so far.';
        sec.appendChild(empty);
        return;
      }
      const record = r.workspaceId
        ? { id: r.pipelineId, projectKey: `workspaces/${r.workspaceId}`, target: 'workspace' }
        : { id: r.pipelineId, projectKey: historyKeyForRun(r), projectDir: r.projectDir };
      buildHdClarify(sec, record, data);
    });
  }

  function rdStateCopy(r, stepName) {
    const step = stepName || 'this step';
    if (openQuestion(r)) {
      return `Parked on ${step} until the questions above are answered.`;
    }
    if (r.pauseReason === 'cost_pipeline') return 'Paused: pipeline cost limit reached.';
    if (r.pauseReason === 'cost_total') return 'Paused: total budget reached.';
    if (r.pauseReason === 'cost_pipeline_policy') return 'Paused: team cost cap reached.';
    if (r.pauseReason === 'cost_total_policy') return 'Paused: team total cap reached.';
    if (r.pauseReason === 'night_guardrail') return r.pauseDetail || 'Paused: Away mode limit reached.';
    if (r.pauseReason === 'model_confirm') {
      const id = r.modelConfirm?.model || '';
      const label = id ? (modelById(id)?.label || id) : 'a premium model';
      if (r.modelConfirm?.at === 'init' && r.pauseDetail) return `Paused: ${r.pauseDetail} Continue on ${label}, or switch model.`;
      return `Paused before ${step}: it would run on ${label}, a premium model nobody chose. Continue on it, or switch model.`;
    }
    if (r.pauseReason === 'drain') return 'Paused while worca was stopping. Resume continues from here. The worktree and progress are kept.';
    if (r.pauseReason === 'terminated') return 'Paused when worca was stopped. Resume continues from here. The worktree and progress are kept.';
    if (r.pauseReason === 'time_limit') {
      const why = r.pauseDetail ? `: ${r.pauseDetail}` : '';
      return `Paused at a node time limit${why}. Resume re-runs the step. The worktree and progress are kept.`;
    }
    const note = (r.pauseReason === 'error' || r.pauseReason === 'recoverable') ? pauseNoteOf(r.pauseDetail) : null;
    if (note) {
      const before = note.before.replace(/\.$/, '');
      return `${r.pauseReason === 'error' ? 'Paused after an error' : 'Paused'}: ${before}. The worktree and progress are kept.`;
    }
    if (r.pauseReason === 'error') {
      const why = r.pauseDetail ? `: ${r.pauseDetail}` : '';
      return `Paused after an error${why}. Fix the cause, then Resume. The worktree and progress are kept.`;
    }
    if (r.pauseReason === 'recoverable') {
      const why = r.pauseDetail ? ` (${r.pauseDetail})` : '';
      return `Paused on a recoverable error${why}. Once it clears, Resume retries the step. The worktree and progress are kept.`;
    }
    if (r.pauseReason === 'usage_limit') {
      if (/^OpenRouter's free-model requests/.test(r.pauseDetail || '')) return `Paused: ${r.pauseDetail}.`;
      const whose = r.limitEngine ? `${engineLabel(r.limitEngine)}'s ` : '';
      return `Paused: ${whose}session/usage limit reached${r.pauseDetail ? ` (${r.pauseDetail})` : ''}. Resume after the reset.`;
    }
    if (r.pauseReason && (r.status === 'paused' || r.status === 'pausing' || r.status === 'interrupted')) {
      return `Paused: ${r.pauseReason}. Resume once it clears.`;
    }
    if (r.status === 'paused' || r.status === 'pausing' || r.status === 'interrupted') {
      const by = r.lastAction && r.lastAction.kind === 'pause' ? personLabel(r.lastAction.by) : '';
      return `Paused${by ? ` by ${by}` : ''}. Agents in flight finished their checkpoint; nothing new is dispatched.`;
    }
    if (RD_TERMINAL.includes(r.status)) {
      const end = clockTime(r.finishedAtMs);
      const at = end ? ` Finished at ${end}${stopAfter(end)}` : '';
      if (r.status === 'stopped' && r.reviewStop && r.reviewStop.reason) return `${reviewerStopSentence(String(r.reviewStop.reason))}${at}`;
      const by = r.status === 'stopped' && r.lastAction && r.lastAction.kind === 'stop' ? personLabel(r.lastAction.by) : '';
      return `${runStatusMeta(r).word}${by ? ` by ${by}` : ''}.${at}`;
    }
    return '';
  }

  function buildRdTask(sec, ctx) {
    const r = ctx.run;
    const project = isNoProjectRun(r) ? 'No project'
      : r.projectDir ? projectName(r.projectDir) : (Array.isArray(r.projectNames) ? r.projectNames.join(' · ') : '');
    const paint = () => {
      const card = runTaskCard(r.prompt, [project, r.branchSource || '', taskSubWord(r.subAgents)], { plan: !!r._planRef });
      const repaintSetup = paintTaskTab(sec, card, r.pipelineId, r);
      sec.__update = (c) => repaintSetup(c.run);
    };
    paint();
    if (String(r.prompt || '').trim()) return;
    const wrap = sec.firstElementChild;
    void rdLoadData(r).then((data) => {
      const st = data && data.state;
      if (!st || sec.firstElementChild !== wrap) return;
      const gotPlan = !r._planRef && st.planRef && typeof st.planRef === 'object';
      const gotPrompt = !String(r.prompt || '').trim() && !!String(st.prompt || '').trim();
      if (!gotPlan && !gotPrompt) return;
      if (gotPlan) r._planRef = st.planRef;
      if (gotPrompt) r.prompt = st.prompt;
      if (!r.branchSource && st.branch && typeof st.branch === 'object' && st.branch.source) r.branchSource = st.branch.source;
      paint();
    });
  }

  function paintRdChecklists(host, run) {
    if (!RD_TERMINAL.includes(run.status)) { host.hidden = true; return; }
    const sig = `${run.status}|${JSON.stringify(run.nodeStatus || {})}`;
    if (host.dataset.sig === sig) return;
    host.dataset.sig = sig;
    void rdLoadData(run).then((data) => {
      if (!host.isConnected || host.dataset.sig !== sig) return;
      const el = renderChecklistGroups(document, data && data.reviews);
      host.hidden = !el;
      host.replaceChildren(...(el ? [el] : []));
    });
  }

  function buildRdOverview(sec, ctx) {
    const wrap = document.createElement('div');
    wrap.className = 'hd-ov';
    const skills = tagLevel(document.createElement('div'), 'advanced');
    skills.className = 'hd-ov-skills-host rov-card rov-extra';
    const checklists = document.createElement('div');
    checklists.className = 'rd-checklists rov-card rov-extra';
    checklists.hidden = true;
    const below = document.createElement('div');
    below.className = 'hd-ov hd-ov-below';
    wrap.append(checklists, skills);
    adoptRunCard(sec, wrap, below);
    const paint = (c) => {
      paintRdChecklists(checklists, c.run);
      paintRunSkills(skills, c.run.skillMount);
    };
    paint(ctx);
    sec.__update = paint;
  }

  return {
    buildRdWorkflow, rdLoadData, buildRdQa, rdStateCopy, buildRdTask, buildRdOverview,
  };
}
