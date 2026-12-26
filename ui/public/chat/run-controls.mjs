// ui/public/chat/run-controls.mjs — what a run in the chat can be told to do (pause, resume, stop, answer, ship, push), and its open
// question drawn in a chat card. It holds no run: every action goes through the run page's own flows.
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { ownHead } from '../ask/card-chrome.mjs';
import { askKindOf } from '../ask/registry.mjs';
import { postPushSource } from '../history/pr-eligible.mjs';
import { nodeLabel } from '../run-glance.mjs';
import { disposeQpanel } from '../runs/question-panel.mjs';
import { isLive, isPaused, isPipelineRun } from '../runs/step-model.mjs';

export function createRunControls({ deps, chatDeps, latestPipelineRun, pokeAskRuns }) {
  const {
    runs, renderQpanel, setPanelBusy, paintQpanelDeadline, askHeading, pauseRun, resumeRunFromCard, resumePipeline, openStopModal, stepPost,
    confirmModal, prHostAvailable, folderApplyFlow, withWorkspaces, repaintOpenRunGroupLine, groupHomeOf, memoFor, groupAction, runAction,
  } = deps;
  // ---- Chat P3: the chat's run controls (the run line's Stop and the run question card, CONTRACT §5). A card is a view; every run
  // action goes through the SAME flows the run page uses — pauseRun, resumeRunFromCard / resumePipeline (with their
  // confirms, minus the hop to #running), openStopModal (the #stop-modal warning, R7), postAnswer and the run page's
  // question renderers (R11), and Ship-it (P2's chatDeps.openShipIt, R9 without a card link). ----
  /** The run a chat card names, in THIS tab: the pipeline's current lineage first (a resume moves the runId), else the runId. */
  function chatLiveRun(ref) {
    if (!ref) return null;
    // Why: After a resume ref.runId names the old copy: taken first, the new question cannot be answered.
    const byPipeline = ref.pipelineId ? latestPipelineRun(ref.pipelineId) : null;
    if (byPipeline) return byPipeline;
    const r = ref.runId ? runs.get(ref.runId) : null;
    return r && isPipelineRun(r) ? r : null;
  }
  /** paintRdQuestions' rebuild key, kept in step with it: question id, kind, form, version, count. */
  function chatQuestionKey(pq) {
    return [pq.id || 'pending', pq.kind || '', pq.form || '', pq.version == null ? '' : pq.version,
      Array.isArray(pq.questions) ? pq.questions.length : (Array.isArray(pq.issues) ? pq.issues.length : 0)].join('|');
  }
  /** Empty a chat card's question host and drop its panel from qpanelsFor (the question went away, or the card did). */
  function chatReleaseQuestion(host) {
    const panel = host && host.querySelector('.qpanel');
    if (!panel) return;
    for (const [runId, set] of deps.CHAT_QPANELS) { set.delete(panel); if (!set.size) deps.CHAT_QPANELS.delete(runId); }
    if (panel.dataset.qid === undefined && !panel.childNodes.length) return;
    disposeQpanel(panel);                        // a workflow body owns a graph mount + ResizeObserver
    panel.classList.remove('qpanel-workflow');
    panel.__wf = null;
    panel.__askForm = null;
    panel.innerHTML = '';
    panel.classList.add('hidden');
    delete panel.dataset.qid;
    delete panel.dataset.qrun;
  }
  /** Mount the run's pending question into a chat card's host (its .qpanel) with the run page's renderers. Rebuilt only
   *  when the question identity changes — or the lineage asking it does (a resume mints a new runId and may re-ask the
   *  same question) — so an unrelated frame never wipes a half-typed answer; the panel joins qpanelsFor(r) under the
   *  CURRENT runId, so postAnswer's busy sweep, its 422 marks and clearQpanel reach it. Null = nothing to ask here. */
  function chatPaintQuestion(ref, host) {
    const panel = host && host.querySelector('.qpanel');
    const r = chatLiveRun(ref);
    const pq = r && !r._finished ? openQuestion(r) : null;
    if (!panel || !pq) { chatReleaseQuestion(host); return null; }
    const key = chatQuestionKey(pq);
    if (panel.dataset.qid !== key || panel.dataset.qrun !== r.runId) {
      for (const [runId, old] of deps.CHAT_QPANELS) { old.delete(panel); if (!old.size) deps.CHAT_QPANELS.delete(runId); }
      renderQpanel(r, host);
      panel.dataset.qid = key;
      panel.dataset.qrun = r.runId;
      let set = deps.CHAT_QPANELS.get(r.runId);
      if (!set) { set = new Set(); deps.CHAT_QPANELS.set(r.runId, set); }
      set.add(panel);
      if (r._answering) setPanelBusy(r, true);   // an answer already in flight (paintRdQuestions' rule)
    }
    paintQpanelDeadline(r, host);                // the E2B release time follows state frames
    return { id: pq.id || null, kind: askKindOf(pq), heading: askHeading(r, pq),
      step: pq.nodeId ? nodeLabel(r.stepper, pq.nodeId) : '', stepCard: ownHead(pq) };
  }
  const chatRunControls = {
    pause(ref, btn = null) {
      const r = chatLiveRun(ref);
      if (!r) return Promise.resolve('This run is not running here');
      return pauseRun(r.runId, btn);
    },
    resume(ref, btn = null) {
      const r = chatLiveRun(ref);
      // A resume's local upsert / delete sends no frame: poke the chat's cards so they follow the new lineage at once
      // (else a card keeps painting the old paused snapshot until the next tick or frame).
      const follow = () => pokeAskRuns(null, 'resume');
      // costConfirm: the card has no cost banner — a run still past its own cost limit asks "Continue without cap?" first.
      if (r && isPaused(r)) return resumeRunFromCard(r.runId, btn, { navigate: false, costConfirm: true }).finally(follow);
      if (r && isLive(r)) return Promise.resolve();                // this tab already runs the pipeline: nothing to resume
      const pid = (r && r.pipelineId) || (ref && ref.pipelineId) || '';
      if (!pid) return Promise.resolve();
      const dir = (r && r.projectDir) || (ref && ref.projectDir) || '';
      // The History-row shape resumePipeline reads (title, branch, and the key its log seed is fetched under).
      const ws = ref && ref.workspaceId ? { target: 'workspace', projectKey: `workspaces/${ref.workspaceId}` } : { projectKey: (ref && ref.projectKey) || '' };
      // resumePipeline labels its button while it works (btnLabelEl): a caller without one gets a detached stand-in.
      return resumePipeline({ id: pid, title: (r && r.title) || (ref && ref.title) || pid, projectDir: dir,
        branch: (r && r.branchFeature) || (ref && ref.branch) || null, ...ws }, dir, btn || document.createElement('button'), { navigate: false, costConfirm: true }).finally(follow);
    },
    stop(ref, onStopped = null) {
      const r = chatLiveRun(ref);
      if (r && r.status === 'interrupted') return;                 // R7: an interrupted run is never stoppable
      if (r && (!r._finished || isPaused(r))) {
        // stopRun finishes a paused copy no frame will reach locally (finishRun): poke the cards, and let the card re-read.
        openStopModal({ runId: r.runId, onStopped: () => { pokeAskRuns(r.runId, 'stopped'); if (typeof onStopped === 'function') onStopped(); } });
        return;
      }
      if (ref && ref.pipelineId && ref.status === 'paused') {
        openStopModal({ pipelineId: ref.pipelineId, title: ref.title || ref.pipelineId, branch: ref.branch || '',
          onStopped: () => { if (typeof onStopped === 'function') onStopped(); } });
      }
    },
    answer(ref, questionId, payload) {
      const r = chatLiveRun(ref);
      if (!openQuestion(r)) return Promise.resolve(false);
      if (questionId && r.pendingQuestion.id && r.pendingQuestion.id !== questionId) return Promise.resolve(false);
      return stepPost(r, payload);
    },
    paintQuestion: chatPaintQuestion,
    releaseQuestion: chatReleaseQuestion,
    confirm: (o) => confirmModal(o),
    prHost: () => prHostAvailable(),
    /** The run card's Push (a run on its source branch): the run page's POST /api/push -> { ok, remote } | { ok:false, error }. */
    pushSource(ref) {
      return postPushSource({ projectKey: ref && ref.projectKey, projectDir: ref && ref.projectDir, id: ref && ref.pipelineId })
        .then((dd) => ({ ok: true, remote: dd.remote || 'the remote' }), (err) => ({ ok: false, error: err && err.message ? err.message : String(err) }));
    },
    openApply(ref, opener) { const pid = ref && ref.pipelineId; return pid ? folderApplyFlow({ pipelineId: pid, ...(opener ? { opener } : {}) }) : Promise.resolve(null); },
    openShipIt(ref, link) {
      // P2 Task 9: chatDeps.openShipIt = openShipItFor → Promise<{opened, url?, error?}>, settling when the dialog closes.
      if (typeof chatDeps.openShipIt === 'function') return chatDeps.openShipIt(ref, link);
      return Promise.resolve({ opened: false });
    },
    groupOf(ref, snap) {
      // Run-after chains live in schedulesView, which only the Runs and Schedules views load: load it once from here,
      // so a chain's card finds its group off those views too. The card repaints on its next frame or poll.
      if (!deps.schedulesView.isLoaded() && !chatRunControls.__chainsAsked) {
        chatRunControls.__chainsAsked = true;
        void withWorkspaces().then(() => deps.schedulesView.load()).catch(() => {}).then(() => { deps.routeChainsSettled = true; repaintOpenRunGroupLine(); });
      }
      const home = groupHomeOf((ref && ref.pipelineId) || (snap && snap.pipelineId) || '');
      return home ? home.row : null;
    },
    memoFor: (key) => (key ? memoFor(key) : null),
    // A group card passes its group row: the group page's groupAction then decides (D6), so card and page agree.
    // A card painted before the groups loaded passes no row: Stop / Archive still act on the run's group, as its page does.
    act: (ref, id, btn, m, row = null) => {
      const g = row || (id === 'stop' || id === 'archive' ? (groupHomeOf((ref && ref.pipelineId) || '') || {}).row || null : null);
      return g ? groupAction(g, id, btn) : runAction(ref, id, btn, m);
    },
  };

  return { chatRunControls, chatLiveRun, chatPaintQuestion, chatReleaseQuestion };
}
