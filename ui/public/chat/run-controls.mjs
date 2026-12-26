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

  function chatLiveRun(ref) {
    if (!ref) return null;
    // Why: After a resume ref.runId names the old copy: taken first, the new question cannot be answered.
    const byPipeline = ref.pipelineId ? latestPipelineRun(ref.pipelineId) : null;
    if (byPipeline) return byPipeline;
    const r = ref.runId ? runs.get(ref.runId) : null;
    return r && isPipelineRun(r) ? r : null;
  }
  function chatQuestionKey(pq) {
    return [pq.id || 'pending', pq.kind || '', pq.form || '', pq.version == null ? '' : pq.version,
      Array.isArray(pq.questions) ? pq.questions.length : (Array.isArray(pq.issues) ? pq.issues.length : 0)].join('|');
  }
  function chatReleaseQuestion(host) {
    const panel = host && host.querySelector('.qpanel');
    if (!panel) return;
    for (const [runId, set] of deps.CHAT_QPANELS) { set.delete(panel); if (!set.size) deps.CHAT_QPANELS.delete(runId); }
    if (panel.dataset.qid === undefined && !panel.childNodes.length) return;
    disposeQpanel(panel);
    panel.classList.remove('qpanel-workflow');
    panel.__wf = null;
    panel.__askForm = null;
    panel.innerHTML = '';
    panel.classList.add('hidden');
    delete panel.dataset.qid;
    delete panel.dataset.qrun;
  }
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
      if (r._answering) setPanelBusy(r, true);
    }
    paintQpanelDeadline(r, host);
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
      const follow = () => pokeAskRuns(null, 'resume');
      if (r && isPaused(r)) return resumeRunFromCard(r.runId, btn, { navigate: false, costConfirm: true }).finally(follow);
      if (r && isLive(r)) return Promise.resolve();
      const pid = (r && r.pipelineId) || (ref && ref.pipelineId) || '';
      if (!pid) return Promise.resolve();
      const dir = (r && r.projectDir) || (ref && ref.projectDir) || '';
      const ws = ref && ref.workspaceId ? { target: 'workspace', projectKey: `workspaces/${ref.workspaceId}` } : { projectKey: (ref && ref.projectKey) || '' };
      return resumePipeline({ id: pid, title: (r && r.title) || (ref && ref.title) || pid, projectDir: dir,
        branch: (r && r.branchFeature) || (ref && ref.branch) || null, ...ws }, dir, btn || document.createElement('button'), { navigate: false, costConfirm: true }).finally(follow);
    },
    stop(ref, onStopped = null) {
      const r = chatLiveRun(ref);
      if (r && r.status === 'interrupted') return;
      if (r && (!r._finished || isPaused(r))) {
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
    pushSource(ref) {
      return postPushSource({ projectKey: ref && ref.projectKey, projectDir: ref && ref.projectDir, id: ref && ref.pipelineId })
        .then((dd) => ({ ok: true, remote: dd.remote || 'the remote' }), (err) => ({ ok: false, error: err && err.message ? err.message : String(err) }));
    },
    openApply(ref, opener) { const pid = ref && ref.pipelineId; return pid ? folderApplyFlow({ pipelineId: pid, ...(opener ? { opener } : {}) }) : Promise.resolve(null); },
    openShipIt(ref, link) {
      if (typeof chatDeps.openShipIt === 'function') return chatDeps.openShipIt(ref, link);
      return Promise.resolve({ opened: false });
    },
    groupOf(ref, snap) {
      if (!deps.schedulesView.isLoaded() && !chatRunControls.__chainsAsked) {
        chatRunControls.__chainsAsked = true;
        void withWorkspaces().then(() => deps.schedulesView.load()).catch(() => {}).then(() => { deps.routeChainsSettled = true; repaintOpenRunGroupLine(); });
      }
      const home = groupHomeOf((ref && ref.pipelineId) || (snap && snap.pipelineId) || '');
      return home ? home.row : null;
    },
    memoFor: (key) => (key ? memoFor(key) : null),
    act: (ref, id, btn, m, row = null) => {
      const g = row || (id === 'stop' || id === 'archive' ? (groupHomeOf((ref && ref.pipelineId) || '') || {}).row || null : null);
      return g ? groupAction(g, id, btn) : runAction(ref, id, btn, m);
    },
  };

  return { chatRunControls, chatLiveRun, chatPaintQuestion, chatReleaseQuestion };
}
