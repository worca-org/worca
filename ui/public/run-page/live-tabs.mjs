// ui/public/run-page/live-tabs.mjs — tabs of a running run: Overview, Workflow and Q&A.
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

// ── Saved run data (results, clarify record) ────────────────────────────────
// One fetch of the saved pipeline per run status: the glance's result sheet, the Q&A
// tab and the finished Diff read it. A status change (the run finished) refetches, as
// does a Q&A tab re-activation while the run is live (a new answer lands on disk).
function rdDataUrl(r) {
  if (!r || !r.pipelineId) return '';
  if (isNoProjectRun(r)) return '/api/history/' + NO_PROJECT_KEY + '/' + encodeURIComponent(r.pipelineId);
  if (r.workspaceId) return `/api/workspaces/${encodeURIComponent(r.workspaceId)}/runs/${encodeURIComponent(r.pipelineId)}`;
  if (!r.projectDir) return '';
  return `/api/runs/${encodeURIComponent(r.pipelineId)}?projectDir=${encodeURIComponent(r.projectDir)}`;
}

/** A run's set-skill card into `host` (hidden without a record). */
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

  // ── Workflow tab ────────────────────────────────────────────────────────────
  // The run's graph, moved off the glance. paintRdGraph paints into it on every frame
  // while it is visible (a hidden section is skipped: a flow laid out at 0px wide would
  // only be re-laid a frame later).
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
        // Repaint the open glance once the numbers land (a stale entry stays silent), and the
        // "Answered for you" heading, whose Away mode cost reads the same saved steps (rdGlanceRun).
        if (r._rdData === entry && rdOpenRun() === r && deps.runDetailState.screen) {
          ensureRdTabs(deps.runDetailState.screen, r);   // a workspace run's Folder members come with its saved state
          paintRdGlance(deps.runDetailState.screen, r);
          paintNightDecisions(deps.runDetailState.screen, r);
        }
        return data;
      });
    r._rdData = entry;
    return entry.promise;
  }

  // ── Q&A tab ─────────────────────────────────────────────────────────────────
  // History's Clarify renderer over the saved record. A question still waiting is on the
  // glance; this is the record of the ones answered (and asked) so far.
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

  // One line of current-state copy. Every arm is a fact the run model
  // already carries — nothing here is inferred or invented.
  function rdStateCopy(r, stepName) {
    const step = stepName || 'this step';
    if (openQuestion(r)) {
      return `Parked on ${step} until the questions above are answered.`;
    }
    // The cost arms reuse the banner's own wording (stats-view.mjs) so the Overview
    // line and the banner above the graph never disagree.
    if (r.pauseReason === 'cost_pipeline') return 'Paused: pipeline cost limit reached.';
    if (r.pauseReason === 'cost_total') return 'Paused: total budget reached.';
    if (r.pauseReason === 'cost_pipeline_policy') return 'Paused: team cost cap reached.';
    if (r.pauseReason === 'cost_total_policy') return 'Paused: team total cap reached.';
    if (r.pauseReason === 'night_guardrail') return r.pauseDetail || 'Paused: Away mode limit reached.';
    if (r.pauseReason === 'model_confirm') {
      // A premium model nobody chose — never resumed by itself; the person continues on it or switches.
      const id = r.modelConfirm?.model || '';
      const label = id ? (modelById(id)?.label || id) : 'a premium model';
      // An [init] pause may be a mismatch with a model the person chose: only the recorded reason says which.
      if (r.modelConfirm?.at === 'init' && r.pauseDetail) return `Paused: ${r.pauseDetail} Continue on ${label}, or switch model.`;
      return `Paused before ${step}: it would run on ${label}, a premium model nobody chose. Continue on it, or switch model.`;
    }
    if (r.pauseReason === 'drain') return 'Paused while worca was stopping. Resume continues from here. The worktree and progress are kept.';
    if (r.pauseReason === 'terminated') return 'Paused when worca was stopped. Resume continues from here. The worktree and progress are kept.';
    if (r.pauseReason === 'time_limit') {
      const why = r.pauseDetail ? `: ${r.pauseDetail}` : '';
      return `Paused at a node time limit${why}. Resume re-runs the step. The worktree and progress are kept.`;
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
      // OpenRouter's daily free requests: the detail already says when they come back and what to do.
      if (/^OpenRouter's free-model requests/.test(r.pauseDetail || '')) return `Paused: ${r.pauseDetail}.`;
      const whose = r.limitEngine ? `${engineLabel(r.limitEngine)}'s ` : '';
      return `Paused: ${whose}session/usage limit reached${r.pauseDetail ? ` (${r.pauseDetail})` : ''}. Resume after the reset.`;
    }
    if (r.pauseReason && (r.status === 'paused' || r.status === 'pausing' || r.status === 'interrupted')) {
      // A legacy reason is the orchestrator's own text (a pre-policy session/usage-limit line).
      return `Paused: ${r.pauseReason}. Resume once it clears.`;
    }
    if (r.status === 'paused' || r.status === 'pausing' || r.status === 'interrupted') {
      // Who paused it (shared deployments only): "by you" when it was the viewer, else the name.
      const by = r.lastAction && r.lastAction.kind === 'pause' ? personLabel(r.lastAction.by) : '';
      return `Paused${by ? ` by ${by}` : ''}. Agents in flight finished their checkpoint; nothing new is dispatched.`;
    }
    if (RD_TERMINAL.includes(r.status)) {
      // finishedAtMs is stamped by finishRun. Absent on a run this tab
      // never saw finish (hello-seeded lingerer) -> the sentence is simply omitted
      // rather than guessed from startedAt.
      const end = clockTime(r.finishedAtMs);
      const at = end ? ` Finished at ${end}${stopAfter(end)}` : '';
      if (r.status === 'stopped' && r.reviewStop && r.reviewStop.reason) return `${reviewerStopSentence(String(r.reviewStop.reason))}${at}`;
      const by = r.status === 'stopped' && r.lastAction && r.lastAction.kind === 'stop' ? personLabel(r.lastAction.by) : '';
      return `${runStatusMeta(r).word}${by ? ` by ${by}` : ''}.${at}`;
    }
    // A run that is simply working: the chip beside this line already names the active agent, so there is nothing to add.
    return '';
  }

  function buildRdTask(sec, ctx) {
    const r = ctx.run;
    // A workspace run carries NO projectDir (the New form sends workspaceId instead): name it by its member list
    // rather than letting projectName() print "(no project)".
    const project = isNoProjectRun(r) ? 'No project'   // its work folder is not a project name
      : r.projectDir ? projectName(r.projectDir) : (Array.isArray(r.projectNames) ? r.projectNames.join(' · ') : '');
    const paint = () => paintTaskTab(sec, runTaskCard(r.prompt, [project, r.branchSource || '', taskSubWord(r.subAgents)], { plan: !!r._planRef }), r.pipelineId, r);
    paint();
    // The prompt and the plan ride state snapshots, and a run parked on a question sends none after the page opens: a run
    // with no prompt reads them (and the source branch) from its saved state instead (a plan-only run has no prompt).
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

  /** The Overview's Perspective checklists, from the saved review rows of a finished run; a live run never
   *  fetches for it. */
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
    // The Task card is built ONCE and never re-rendered: the prompt cannot change
    // mid-run, and rebuilding it would slam the "Show more" expander shut under the
    // user on every arriving `state` frame. Time and cost are the Progress card's numerals; the Actions tab has the controls.
    // The blocks the canvas does not draw, under the Details strip, each in the card shell:
    // the Perspective checklists, then the skills.
    const skills = tagLevel(document.createElement('div'), 'advanced');   // the set skills it got
    skills.className = 'hd-ov-skills-host rov-card rov-extra';
    const checklists = document.createElement('div');   // Perspective checklists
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
