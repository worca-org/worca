// ui/public/runs/group-pane.mjs — the page of a run group: its members, the questions one of them asks, and Start, Stop or Skip.
import { failedTitle } from '../action-errors.mjs';
import { jsonResult, refusalText } from '../http.mjs';
import { icon } from '../icons.mjs';
import { groupRow } from '../runs-list.mjs';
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

// ── The group page: #group/ID[/tab] ──
// Loading / gone / error keep the bar's Back, so a phone is never stranded. Returns the message line.
function groupMessage(host, cls, text) {
  const back = Object.assign(document.createElement('a'), { className: 'btn btn-sm btn-quiet btn-icon gpage-back', href: '#runs' });
  back.append(icon(document, 'chevron-left', 16));       // the run page's 28px Back
  back.setAttribute('aria-label', 'Back to Runs');
  back.title = 'Back to Runs';
  const bar = Object.assign(document.createElement('div'), { className: 'gpage-bar' });
  bar.append(back);
  const p = Object.assign(document.createElement('p'), { className: cls, textContent: text });
  keepGroupBack(host, () => host.replaceChildren(bar, p));
  return p;
}
// A rebuild of the pane (message -> page) keeps a focused Back focused (rule: app-js-repaint-drops-focus).
function keepGroupBack(host, rebuild) {
  const a = document.activeElement;
  const had = !!a && host.contains(a) && a.matches('.gpage-back');
  rebuild();
  if (had) host.querySelector('.gpage-back')?.focus({ preventScroll: true });
}
/** One handler for a group's actions, from the group page and from a group's chat card (chatRunControls.act). */
/** The group page head's answers to a stopped run sequence → the routes of its verbs. */
// A growing sequence's growth stop adds Build anyway (its Plan again is seq-retry).
const SEQUENCE_HEAD_VERBS = Object.freeze({ 'seq-cancel': 'cancel', 'seq-skip': 'skip', 'seq-retry': 'retry', 'seq-build': 'build' });
// What a failed one says: the server's no, and no answer at all.
const SEQUENCE_VERB_FAIL = Object.freeze({ cancel: ['Could not cancel the rest', 'The rest may not have been cancelled'], skip: ['Could not skip', 'The run may not have been skipped'],
  retry: ['Could not retry', 'The retry may not have started'], build: ['Could not build anyway', 'The build may not have started'] });
/** Posts one answer with no card named (the route flips the sequence's open stop cards itself); a refusal is a toast.
 *  The button is held while the request is out; the sequence's run-groups-changed frame repaints the head. */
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
    withWorkspaces, readLastRun, forgetLastRun, histOf, runsGroupItems, focusGroupHead, hhmm, openGroupMoreMenu,
    answerLabelOf, paintPrCta, openGroupPrMenu, postAnswer, chatLiveRun, chatReleaseQuestion, chatPaintQuestion,
    runBulkAction, groupShip, runAction, paintAwayAnswers, rememberRun, runsLayout, syncRunsPane, holdRunsAnim,
    releaseRunsList,
  } = deps;

  // The group page that shows, and what a load still on its way was asked for.
  const GROUP_PAGE = { host: null, route: '', id: '', tab: 'runs', resolving: false, paintQueued: false };
  /** Run groups: user groups and run sequences, reloaded at boot and on run-groups-changed, schedules-changed and
   *  pipelines-changed. A failed load keeps the last list. */
  const runGroupsFlight = createSingleFlight({ run: () => loadRunGroupsOnce() });
  function loadRunGroups() { return runGroupsFlight.call(); }
  async function loadRunGroupsOnce() {
    const { ok, data } = await jsonResult('GET', '/api/run-groups');
    // A failed load is not an answer, nor is one whose body could not be read; the group page says "could not load",
    // never "no longer exists".
    const listed = ok && Array.isArray(data.groups);
    state.runGroups = (listed ? data.groups : state.runGroups) || [];
    state.runGroupsFailed = !listed;
    state.runGroupsLoaded = true;                    // every outcome: the group page tells "loading" from "no such group"
    updateNavCounts();                               // a confirmation hold counts in the Runs badge
    scheduleRunsPaint();
    paintGroupPageNow();
    repaintOpenRunGroupLine();                       // the Group row changes at once after Add to group
    if (currentView() === 'schedules') deps.schedulesView.repaint();   // the page's run sequences
    pokeAskRuns(null, 'run-groups');                 // Chat cards (a finished one gets no frame) become group cards now
  }
  function mountGroupPage(host, { route, id, tab }) {
    const fresh = GROUP_PAGE.host !== host || GROUP_PAGE.route !== route || GROUP_PAGE.id !== id;
    Object.assign(GROUP_PAGE, { host, route, id, tab, ...(fresh ? { resolving: false } : {}) });
    if (fresh) {
      groupMessage(host, 'feature-page-loading', 'Loading group…');
      host.__gp = null;
      // state.runGroups starts as [], so a separate flag says whether GET /api/run-groups has answered.
      if (!state.runGroupsLoaded) void loadRunGroups();   // a deep link before the boot load: loadRunGroups repaints this page
      // Run-after chains come from schedulesView, which loads only on the Runs and Schedules views. A #group/CHAIN deep
      // link or reload loads it here.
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
      // "Gone" only after every source has answered: a frame while the chains load is in flight must not flash
      // "no longer exists".
      if (state.runGroupsLoaded && !GROUP_PAGE.resolving) {
        // runChains lists a chain while a member is current or waiting, or until its PRs end; its id is the root's key.
        const chain = /^[pt]:/.test(id);
        const gone = groupMessage(host, 'feature-page-gone', chain ? 'This chain has finished. Its runs are in the Runs list.' : 'This group no longer exists.');
        gone.append(' ', Object.assign(document.createElement('a'), { href: '#runs', textContent: 'Open the Runs list' }));
        host.__gp = null;
        // #runs never reopens a group that is gone.
        const last = readLastRun();
        if (last && last.group && last.group === `${route}/${encodeURIComponent(id)}`) forgetLastRun();
      }
      return;                                        // not loaded yet: "Loading group…" stays; loadRunGroups repaints
    }
    const row = groupRow(it, { now: Date.now() });
    if (!host.__gp) {
      host.__gp = buildGroupPage(document);
      // A question card set or changed its primary's label: the bar's Answer follows it.
      host.__gp.addEventListener('step-primary', () => scheduleGroupPagePaint());
      keepGroupBack(host, () => host.replaceChildren(host.__gp));
    }
    const base = `#group/${encodeURIComponent(id)}`;
    // The run page's Logs tab is Expert-only, so the group page offers its Logs (links to those tabs) at Expert too.
    // The group's Labels fact is the read-only union of its members' History labels.
    const labels = [...new Set(row.members.flatMap((mb) => (histOf(mb.pipelineId) || {}).labels || []))].sort();
    // A member with no run page yet (a waiting ticket) links its row's own href.
    const logsHref = (mb) => {
      const page = mb.runId ? `#running/${mb.runId}` : mb.href || '#runs';
      return mb.runId || page.startsWith('#history/') ? `${page}/details/logs` : page;
    };
    // The facts footer (group card plan): a sequence's own sourceBranch and PR policy come from its /api/run-groups entry; a
    // chain's start branch from its first member's History row.
    const serverGroup = (state.runGroups || []).find((g) => g && g.id === id) || null;
    const firstHist = histOf((row.members.find((mb) => mb.pipelineId) || {}).pipelineId);
    const facts = serverGroup && serverGroup.kind === 'sequence'
      ? { sourceBranch: serverGroup.sourceBranch || '', pr: serverGroup.pr || null }
      : { sourceBranch: (firstHist && (firstHist.sourceBranch || (firstHist.branch && firstHist.branch.source))) || '' };
    const whenOf = (iso) => { const d = new Date(iso); if (!Number.isFinite(d.getTime())) return ''; return d.toDateString() === new Date().toDateString() ? hhmm(iso) : `${d.toLocaleDateString([], { weekday: 'short' })} ${hhmm(iso)}`; };
    paintGroupPage(host.__gp, { row, project: row.groupName || '', tab, logs: levelAtLeast('expert'), labels, facts, now: Date.now() }, {
      at: hhmm, when: whenOf,
      onAction: (aid, b) => groupAction(row, aid, b),
      onMore: (anchor) => openGroupMoreMenu(anchor, row),
      // One ship flow: Create PR / View PR ▾ / View PRs ▾ on the status line, for every group kind.
      paintHead: (acts, slot, head) => {
        // A late repaint (drafts closed, PRs readied) rebuilds the control under focus: keep focus on the head.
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
      // The Decisions tab draws each member's receipts and away-mode decisions; the per-run receipts stay on each
      // run's page too.
      mountDecisions: (h, r) => { void paintGroupDecisions(h, r); },
      logsHref,
    });
  }
  // Frames arrive in bursts: paint the group page once per microtask. The flag lives on GROUP_PAGE (declared at the
  // top) because History's cached paint can call this during boot, before a `let` down here is initialised.
  function scheduleGroupPagePaint() {
    if (GROUP_PAGE.paintQueued) return;
    GROUP_PAGE.paintQueued = true;
    queueMicrotask(() => { GROUP_PAGE.paintQueued = false; paintGroupPageNow(); });
  }
  /** The group page's question, answered through the one question delegate. */
  function paintGroupQuestion(slot, mb) {
    const r = mb && mb.runId ? deps.runs.get(mb.runId) : null;
    if (!openQuestion(r)) { chatReleaseQuestion(slot); slot.hidden = true; slot.__runId = ''; return; }
    if (!slot.querySelector('.qpanel')) slot.appendChild(Object.assign(document.createElement('div'), { className: 'qpanel hidden' }));
    if (!slot.__offQ) {
      // chatLiveRun follows the pipeline's newest run (as chatPaintQuestion does), so an answer after a resume goes to
      // the run that asks, not to the runId the slot was first painted for.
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
        // A stray press opens nothing: the model alone says whether the group offers Create PR (a sequence that will
        // still open its own pull request does not).
        if (!row.model.actions.includes('ship')) return undefined;
        // One ship flow: a chain and a user group ship through the group Create PR dialog. The slot's own Create PR
        // passes no button; a head button (a partly shipped group) passes itself.
        const slot = document.querySelector('#group-detail .gpage-card .rd-pr-slot');
        return groupShip(row, slot, btn && btn.dataset && btn.dataset.head === 'ship' ? btn : null);
      }
      case 'open-pr': {
        // The group's one PR (groupModel prUrl), else its own or the current member's.
        const url = row.model.prUrl || (row.model.pr && row.model.pr.url) || (row.model.current && row.model.current.pr && row.model.current.pr.url);
        if (url) window.open(url, '_blank', 'noopener');
        return undefined;
      }
      default: return runAction(ref, id, btn, cur ? cur.model : null);
    }
  }
  /** The Decisions tab: per member, its plan / review receipts, then its away-mode decisions. */
  async function paintGroupDecisions(host, row) {
    const all = row.members.filter((mb) => mb.pipelineId);
    // The receipts come from the member's raw run (the live run object for a running member), with no fetch.
    const receipts = all.map((mb) => runReceipts(mb.run));
    // The members' states and receipt counts are in the signature: a member that moves on (answers, finishes, passes a
    // review) may have new decisions, so the tab refetches then, and not on every frame.
    const sig = all.map((mb, i) => `${mb.pipelineId}:${mb.model ? mb.model.state : ''}:${receipts[i].length}`).join(',');
    if (host.dataset.sig === sig) return;
    host.dataset.sig = sig;
    const lists = await Promise.all(all.map((mb) => jsonResult('GET', `/api/night-decisions?pipelineId=${encodeURIComponent(mb.pipelineId)}`)
      .then(({ ok, data }) => (ok && data.decisions) || [])));
    if (host.dataset.sig !== sig) return;
    const secs = all.map((mb, i) => ({ mb, list: lists[i], got: receipts[i] })).filter((x) => x.list.length || x.got.length).map(({ mb, list, got }) => {
      // paintAwayAnswers writes into .rd-night-count and .rd-night-asks inside its section (the run page's markup).
      const sec = Object.assign(document.createElement('section'), { className: 'rd-night-sec gpage-decision' });
      const h3 = Object.assign(document.createElement('h3'), { className: 'rd-night-h', textContent: mb.title || 'Run' });
      h3.append(Object.assign(document.createElement('span'), { className: 'rd-night-count' }));
      const ul = Object.assign(document.createElement('ul'), { className: 'gpage-receipts' });
      ul.append(...got.map((t) => Object.assign(document.createElement('li'), { className: 'gpage-receipt', textContent: t })));
      ul.hidden = !got.length;
      sec.append(h3, ul, Object.assign(document.createElement('div'), { className: 'rd-night-asks' }));
      if (list.length) paintAwayAnswers(sec, list, [], { clock: hhmm });
      sec.hidden = false;
      return sec;
    });
    host.replaceChildren(...(secs.length ? secs : [Object.assign(document.createElement('p'), { className: 'gpage-empty', textContent: 'No decisions recorded for these runs.' })]));
  }

  // The group page's shell in the Runs pane, the twin of openRunDetail / closeRunDetail.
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

  /** The listeners of the page, put on once by app.js. */
  function wire() {
    // The group Back is a link (#runs) for a middle-click, but a plain click asks for the list itself; at split a
    // bare #runs would reopen this very group.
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
