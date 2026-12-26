import { failedTitle } from '../action-errors.mjs';
import { jsonResult, refusalText } from '../http.mjs';
import { icon } from '../icons.mjs';
import { groupRow, whenLabel } from '../runs-list.mjs';
import { buildGroupPage, paintGroupPage, runReceipts } from '../group-page.mjs';
import { renderHeadButtons } from '../run-head.mjs';
import { delegateQuestion } from '../question-delegate.mjs';
import { rowTarget } from '../runs-selection.mjs';
import { notify } from '../feedback.mjs';
import { levelAtLeast } from '../ui-level.mjs';
import { plainFormDrawn } from '../ask/card-chrome.mjs';
import { labelChip } from '../label-picker.mjs';
import { createSingleFlight } from '../single-flight.mjs';
import { cssEscape } from '../page-util.mjs';
import { openQuestion } from '../../../src/shared/run-status.mjs';
import { paintPrCta } from '../run-page/pr-button.mjs';

function groupMessage(host, cls, text) {
  const back = Object.assign(document.createElement('a'), { className: 'btn btn-sm btn-quiet btn-icon gpage-back', href: '#runs' });
  back.append(icon(document, 'chevron-left', 16));
  back.setAttribute('aria-label', 'Back to Runs');
  back.title = 'Back to Runs';
  const bar = Object.assign(document.createElement('div'), { className: 'gpage-bar' });
  bar.append(back);
  const p = Object.assign(document.createElement('p'), { className: cls, textContent: text });
  keepGroupBack(host, () => host.replaceChildren(bar, p));
  return p;
}
function keepGroupBack(host, rebuild) {
  const a = document.activeElement;
  const had = !!a && host.contains(a) && a.matches('.gpage-back');
  rebuild();
  if (had) host.querySelector('.gpage-back')?.focus({ preventScroll: true });
}
const SEQUENCE_HEAD_VERBS = Object.freeze({ 'seq-cancel': 'cancel', 'seq-skip': 'skip', 'seq-retry': 'retry', 'seq-build': 'build' });
const SEQUENCE_VERB_FAIL = Object.freeze({ cancel: ['Could not cancel the rest', 'The rest may not have been cancelled'], skip: ['Could not skip', 'The run may not have been skipped'],
  retry: ['Could not retry', 'The retry may not have started'], build: ['Could not build anyway', 'The build may not have started'] });
async function answerSequenceStop(row, verb, btn) {
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  const { ok, status, data } = await jsonResult('POST', `/api/run-sequences/${encodeURIComponent(row.groupId)}/${verb}`, {});
  if (btn) btn.disabled = false;
  if (!ok) notify({ tone: 'err', title: failedTitle(status, ...SEQUENCE_VERB_FAIL[verb]), detail: refusalText(status, data), key: 'sequence-stop' });
}

export function createGroupPane({ host: el, deps }) {
  const {
    state, currentView, pokeAskRuns, scheduleRunsPaint, repaintOpenRunGroupLine, updateNavCounts, backToRunsList,
    withWorkspaces, readLastRun, forgetLastRun, histOf, runsGroupItems, focusGroupHead, openGroupMoreMenu,
    answerLabelOf, openGroupPrMenu, postAnswer, chatLiveRun, chatReleaseQuestion, chatPaintQuestion,
    runBulkAction, groupShip, runAction, paintAwayAnswers, rememberRun, runsLayout, syncRunsPane, holdRunsAnim,
    releaseRunsList,
  } = deps;

  const GROUP_PAGE = { host: null, route: '', id: '', tab: 'runs', resolving: false, paintQueued: false };
  const runGroupsFlight = createSingleFlight({ run: () => loadRunGroupsOnce() });
  function loadRunGroups() { return runGroupsFlight.call(); }
  async function loadRunGroupsOnce() {
    const { ok, data } = await jsonResult('GET', '/api/run-groups');
    const listed = ok && Array.isArray(data.groups);
    state.runGroups = (listed ? data.groups : state.runGroups) || [];
    state.runGroupsFailed = !listed;
    state.runGroupsLoaded = true;
    updateNavCounts();
    scheduleRunsPaint();
    paintGroupPageNow();
    repaintOpenRunGroupLine();
    if (currentView() === 'schedules') deps.schedulesView.repaint();
    pokeAskRuns(null, 'run-groups');
  }
  function mountGroupPage(host, { route, id, tab }) {
    const fresh = GROUP_PAGE.host !== host || GROUP_PAGE.route !== route || GROUP_PAGE.id !== id;
    Object.assign(GROUP_PAGE, { host, route, id, tab, ...(fresh ? { resolving: false } : {}) });
    if (fresh) {
      groupMessage(host, 'feature-page-loading', 'Loading group…');
      host.__gp = null;
      if (!state.runGroupsLoaded) void loadRunGroups();
      if (!deps.schedulesView.isLoaded()) {
        GROUP_PAGE.resolving = true;
        void withWorkspaces().then(() => deps.schedulesView.load()).catch(() => {}).finally(() => {
          if (GROUP_PAGE.id === id && GROUP_PAGE.route === route) { GROUP_PAGE.resolving = false; paintGroupPageNow(); }
        });
      }
    }
    paintGroupPageNow();
  }
  function paintGroupPageNow() {
    const { host, route, id, tab } = GROUP_PAGE;
    if (!host || !host.isConnected || host.closest('.view.hidden') || !(el.groupShell && el.groupShell.classList.contains('detail-open'))) return;
    const it = state.runGroupsLoaded ? runsGroupItems().find((g) => g.id === id) : null;
    if (!it && state.runGroupsFailed) {
      const p = groupMessage(host, 'feature-page-error', "Could not load this group: Worca's server could not be reached. It loads when the connection is back. ");
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-sm btn-secondary', textContent: 'Try again' });
      b.addEventListener('click', () => { void loadRunGroups(); });
      p.append(b);
      host.__gp = null;
      return;
    }
    if (!it) {
      if (state.runGroupsLoaded && !GROUP_PAGE.resolving) {
        const chain = /^[pt]:/.test(id);
        const gone = groupMessage(host, 'feature-page-gone', chain ? 'This chain has finished. Its runs are in the Runs list.' : 'This group no longer exists.');
        gone.append(' ', Object.assign(document.createElement('a'), { href: '#runs', textContent: 'Open the Runs list' }));
        host.__gp = null;
        const last = readLastRun();
        if (last && last.group && last.group === `${route}/${encodeURIComponent(id)}`) forgetLastRun();
      }
      return;
    }
    const row = groupRow(it, { now: Date.now() });
    if (!host.__gp) {
      host.__gp = buildGroupPage(document);
      host.__gp.addEventListener('step-primary', () => scheduleGroupPagePaint());
      keepGroupBack(host, () => host.replaceChildren(host.__gp));
    }
    const base = `#group/${encodeURIComponent(id)}`;
    const labels = [...new Set(row.members.flatMap((mb) => (histOf(mb.pipelineId) || {}).labels || []))].sort();
    const logsHref = (mb) => {
      const page = mb.runId ? `#running/${mb.runId}` : mb.href || '#runs';
      return mb.runId || page.startsWith('#history/') ? `${page}/details/logs` : page;
    };
    const serverGroup = (state.runGroups || []).find((g) => g && g.id === id) || null;
    const firstHist = histOf((row.members.find((mb) => mb.pipelineId) || {}).pipelineId);
    const facts = serverGroup && serverGroup.kind === 'sequence'
      ? { sourceBranch: serverGroup.sourceBranch || '', pr: serverGroup.pr || null }
      : { sourceBranch: (firstHist && (firstHist.sourceBranch || (firstHist.branch && firstHist.branch.source))) || '' };
    paintGroupPage(host.__gp, { row, project: row.groupName || '', tab, logs: levelAtLeast('expert'), labels, facts, now: Date.now() }, {
      onAction: (aid, b) => groupAction(row, aid, b),
      onMore: (anchor) => openGroupMoreMenu(anchor, row),
      paintHead: (acts, slot, head) => {
        const inHead = (n) => !!n && (acts.contains(n) || slot.contains(n));
        const had = inHead(document.activeElement);
        paintPrCta(slot, { ...(head.cta || { state: 'none' }), onClick: () => groupAction(row, 'ship', null) });
        slot._prMenu = (anchor) => openGroupPrMenu(row, anchor);
        renderHeadButtons(acts, head, slot, { onHead: (id, b) => (id === 'ship' ? groupAction(row, 'ship', b)
          : SEQUENCE_HEAD_VERBS[id] ? answerSequenceStop(row, SEQUENCE_HEAD_VERBS[id], b) : undefined) });
        if (had && !inHead(document.activeElement)) focusGroupHead();
      },
      labelChip: (d, l) => labelChip(d, l, {}),
      onTab: (t) => { location.hash = t === 'runs' ? base : `${base}/${t}`; },
      mountQuestion: (slot, mb) => paintGroupQuestion(slot, mb),
      plainQuestion: (slot) => plainFormDrawn(slot, slot && slot.__runId ? deps.runs.get(slot.__runId) : null),
      answerLabel: () => answerLabelOf(host.__gp.querySelector('.gpage-question')),
      mountDecisions: (h, r) => { void paintGroupDecisions(h, r); },
      logsHref,
    });
  }
  function scheduleGroupPagePaint() {
    if (GROUP_PAGE.paintQueued) return;
    GROUP_PAGE.paintQueued = true;
    queueMicrotask(() => { GROUP_PAGE.paintQueued = false; paintGroupPageNow(); });
  }
  function paintGroupQuestion(slot, mb) {
    const r = mb && mb.runId ? deps.runs.get(mb.runId) : null;
    if (!openQuestion(r)) { chatReleaseQuestion(slot); slot.hidden = true; slot.__runId = ''; return; }
    if (!slot.querySelector('.qpanel')) slot.appendChild(Object.assign(document.createElement('div'), { className: 'qpanel hidden' }));
    if (!slot.__offQ) {
      // Why: A resume gives the run a new id: read from an old one, the question is gone and no answer is sent.
      const cur = () => chatLiveRun({ runId: slot.__runId, pipelineId: slot.__pipelineId });
      slot.__offQ = delegateQuestion(slot, {
        question: () => openQuestion(cur()),
        send: (payload) => { const c = cur(); if (c) void postAnswer(c, payload); },
      });
    }
    slot.__runId = r.runId;
    slot.__pipelineId = r.pipelineId || '';
    slot.hidden = false;
    chatPaintQuestion({ runId: r.runId, pipelineId: r.pipelineId }, slot);
  }

  function groupAction(row, id, btn) {
    const cur = row.members.find((mb) => mb.model === row.model.current) || null;
    const ref = cur ? { runId: cur.runId || null, pipelineId: cur.pipelineId || null, ticketId: cur.ticketId || null, title: cur.title,
      status: (cur.run && cur.run.status) || '' } : {};
    switch (id) {
      case 'stop': case 'archive': return runBulkAction(id, [rowTarget(row)]);
      case 'ship': {
        if (!row.model.actions.includes('ship')) return undefined;
        const slot = document.querySelector('#group-detail .gpage-card .rd-pr-slot');
        return groupShip(row, slot, btn && btn.dataset && btn.dataset.head === 'ship' ? btn : null);
      }
      case 'open-pr': {
        const url = row.model.prUrl || (row.model.pr && row.model.pr.url) || (row.model.current && row.model.current.pr && row.model.current.pr.url);
        if (url) window.open(url, '_blank', 'noopener');
        return undefined;
      }
      default: return runAction(ref, id, btn, cur ? cur.model : null);
    }
  }
  async function paintGroupDecisions(host, row) {
    const all = row.members.filter((mb) => mb.pipelineId);
    const receipts = all.map((mb) => runReceipts(mb.run));
    // Why: Without the member's state here, a decision made while this tab is open would not show.
    const sig = all.map((mb, i) => `${mb.pipelineId}:${mb.model ? mb.model.state : ''}:${receipts[i].length}`).join(',');
    if (host.dataset.sig === sig) return;
    host.dataset.sig = sig;
    const lists = await Promise.all(all.map((mb) => jsonResult('GET', `/api/night-decisions?pipelineId=${encodeURIComponent(mb.pipelineId)}`)
      .then(({ ok, data }) => (ok && data.decisions) || [])));
    if (host.dataset.sig !== sig) return;
    const secs = all.map((mb, i) => ({ mb, list: lists[i], got: receipts[i] })).filter((x) => x.list.length || x.got.length).map(({ mb, list, got }) => {
      const sec = Object.assign(document.createElement('section'), { className: 'rd-night-sec gpage-decision' });
      const h3 = Object.assign(document.createElement('h3'), { className: 'rd-night-h', textContent: mb.title || 'Run' });
      h3.append(Object.assign(document.createElement('span'), { className: 'rd-night-count' }));
      const ul = Object.assign(document.createElement('ul'), { className: 'gpage-receipts' });
      ul.append(...got.map((t) => Object.assign(document.createElement('li'), { className: 'gpage-receipt', textContent: t })));
      ul.hidden = !got.length;
      sec.append(h3, ul, Object.assign(document.createElement('div'), { className: 'rd-night-asks' }));
      if (list.length) paintAwayAnswers(sec, list, [], { at: whenLabel });
      sec.hidden = false;
      return sec;
    });
    host.replaceChildren(...(secs.length ? secs : [Object.assign(document.createElement('p'), { className: 'gpage-empty', textContent: 'No decisions recorded for these runs.' })]));
  }

  function openGroupPane(route, id, tab) {
    const shell = el.groupShell;
    const host = el.groupDetail;
    if (!shell || !host) return;
    const wasOpen = shell.classList.contains('detail-open');
    host.removeAttribute('inert');
    host.setAttribute('aria-hidden', 'false');
    shell.classList.add('detail-open');
    syncRunsPane();
    rememberRun({ group: `${route}/${encodeURIComponent(id)}` });
    mountGroupPage(host, { route, id, tab });
    if (!wasOpen && runsLayout() === 'slide') queueMicrotask(() => host.querySelector('.gpage-back')?.focus({ preventScroll: true }));
  }
  function closeGroupPane({ instant = false } = {}) {
    const shell = el.groupShell;
    const host = el.groupDetail;
    if (!shell || !host || !shell.classList.contains('detail-open')) return;
    const key = GROUP_PAGE.id;
    const slide = runsLayout() === 'slide';
    host.setAttribute('aria-hidden', 'true');
    if (slide && !instant) {
      releaseRunsList();
      el.runsList?.querySelector(`[data-row-key="chain:${cssEscape(key)}"] > a.runs-row`)?.focus({ preventScroll: true });
    }
    host.setAttribute('inert', '');
    if (instant || !slide) holdRunsAnim();
    shell.classList.remove('detail-open');
    syncRunsPane();
    if (instant || !slide) { host.replaceChildren(); host.__gp = null; GROUP_PAGE.host = null; }
  }

  function wire() {
    el.groupDetail?.addEventListener('click', (e) => {
      const back = e.target.closest && e.target.closest('.gpage-back');
      if (!back || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      backToRunsList();
    });
  }

  return {
    GROUP_PAGE, loadRunGroups, paintGroupPageNow, scheduleGroupPagePaint, groupAction, openGroupPane, closeGroupPane,
    wire,
  };
}
