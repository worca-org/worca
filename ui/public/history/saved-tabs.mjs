// ui/public/history/saved-tabs.mjs — the tabs of a saved run: Overview, Workflow, Q&A, Agents and Logs, and what each one draws.
import { copyButton, copyFromButton } from '../copy-button.mjs';
import { sessionsBadge, sessionsTabVisible } from '../run-sessions-view.mjs';
import { isFolderRun, isGitRun, isNoProjectRun } from '../run-kind.mjs';
import { changesCounts } from '../folder-changes.mjs';
import { worktreeNoticeModel, worktreeRowState } from '../worktree-notice.mjs';
import { syncFacts } from '../run-page-head.mjs';
import { memoryChanged, memoryNoteRows } from '../results-view.mjs';
import { SAVED_AGENTS } from '../run-page/agents-tab.mjs';
import { awayAnswerCounts } from '../../../src/shared/away-mode/labels.mjs';
import { tagLevel } from '../ui-level.mjs';
import { gitOn } from '../git-gate.mjs';
import { renderChecklistGroups } from '../runs/review-checklists.mjs';
import { renderAskForm } from '../ask/form-renderer.mjs';
import { PAUSED_STATUSES } from './saved-actions.mjs';
import { issueList } from './detail-head.mjs';
import { hdCheckoutFor, hdRetainedFor, memberNamesOf } from './retained-work.mjs';
import { paintRunSkills } from '../run-page/live-tabs.mjs';
import { HD_TAB_ICONS } from '../run-page/detail-tabs.mjs';
import { gitOnlyResults } from './diff-tab.mjs';

function hdClarifyCount(data) {
  const q = (data.clarify && Array.isArray(data.clarify.questions)) ? data.clarify.questions.length : 0;
  // A form ask is ONE ask, whatever its field count (one ask = one form).
  // The reader's field is `ask`, never `form`.
  const form = (data.clarify && data.clarify.ask) ? 1 : 0;
  const stepQ = hdStepRounds(data).reduce((n, r) => n + ((r && r.questions) || []).length + ((r && r.ask) ? 1 : 0), 0);
  return q + form + stepQ + awayAnswerCounts(hdAwayOthers(data)).answers;
}

/** The step rounds the Q&A tab lists: a graph Clarify node's round is the run's Clarify itself (data.clarify), so it
 *  is listed once, there. */
function hdStepRounds(data) {
  const rounds = data && Array.isArray(data.stepQuestions) ? data.stepQuestions : [];
  const asked = new Set(((data && data.clarify && data.clarify.questions) || []).map((q) => q && q.id));
  return rounds.filter((r) => !(r && r.agentKey === 'clarify' && !r.ask && (r.questions || []).length
    && r.questions.every((q) => q && asked.has(q.id))));
}

/** Away mode's answers that no question card shows: plan stops, review gates, workflows, retries, limits. A Clarify,
 *  a mid-step question or a form carries its own "Answered by Away mode" line. */
export function hdAwayOthers(data) {
  const all = data && Array.isArray(data.awayAnswers) ? data.awayAnswers : [];
  return all.filter((d) => d && (d.choice == null || !['clarify', 'questions', 'form'].includes(d.kind)));
}

// Legacy (v1) manifests name their nodes by uiPhase, but the lines those runs
// logged carry the agent
// ROLE. This is UI_PHASE (shared/graph/manifest.mjs) read backwards. The candidate
// list keeps BOTH spellings and the log's own dropdown picks the winner, so
// neither vintage has to be detected — and the phase spelling can never win by
// accident, because no log line has ever carried a phase string as its source
// (the orchestrator's _execCtx calls _onAgentEvent with a node's key only).
// The STAMP'S OWN spelling stays first, so a workflow that legitimately keys an
// agent `review` or `plan` still resolves to itself whenever the run logged
// under it; the legacy role is strictly a fallback.
// Only the phases a frozen v1 manifest can actually name are listed;
// `clarify` is absent because its key and its phase are the same string
// (UI_PHASE.clarify), so the single-candidate path already resolves it.
const LEGACY_PHASE_SOURCE = {
  plan: 'planner', refine: 'refiner', implement: 'implementer', review: 'reviewer',
};

/** Ordered log-source candidates for one node's data-log-source stamp. */
function logSourceCandidates(src) {
  const alt = LEGACY_PHASE_SOURCE[src];
  return alt && alt !== src ? [src, alt] : [src];
}

// --- Overview tab: verdict, stat cards, task card ---------------------------

// The worktree is the Details strip's Worktree cell (Expert). Its word, bare text
// (Released, Retained, Checked out), and its one control: a note for a released or checked-out worktree, else the copy
// button for its path while it is on disk, shortened to its last segments (the full path in the tooltip and on the
// clipboard). null without a word.
function hdWorktreeRow(word, dir) {
  if (!word) return null;
  const shown = word[0].toUpperCase() + word.slice(1);
  if (word === 'released' || !dir) {
    const note = word === 'released' ? 'Removed when the run ended' : word === 'checked out' ? 'Checked out to try; discard it from the card above' : '';
    if (!note) return { word: shown, control: null };
    const n = document.createElement('p');
    n.className = 'hint';
    n.textContent = note;
    return { word: shown, control: n };
  }
  const segs = String(dir).split('/').filter(Boolean);
  const short = segs.length > 3 ? `…/${segs.slice(-3).join('/')}` : dir;
  const btn = copyButton(document, { name: 'Copy worktree path', label: short, title: dir });
  btn.addEventListener('click', () => copyFromButton(btn, dir));
  return { word: shown, control: btn };
}
/** A block the canvas does not draw, in the card shell; `title` gives it a head. */
function rovExtraShell(title, ...kids) {
  const shell = document.createElement('div');
  shell.className = 'rov-card rov-extra';
  if (title) {
    const head = document.createElement('header');
    head.className = 'rov-card-head';
    const h = document.createElement('h2');
    h.className = 'rov-title';
    h.textContent = title;
    head.append(h);
    shell.append(head);
  }
  shell.append(...kids);
  return shell;
}

// Workspace results have NO top-level keyThingsToCheck — findings live under
// perProject[<key>].keyThingsToCheck (the rollup summary only counts them), so a
// workspace run would otherwise always read "Clean".
export function hdChecks(r) {
  if (!r) return [];
  if (r.perProject && typeof r.perProject === 'object') {
    return Object.entries(r.perProject).flatMap(([k, pr]) =>
      ((pr && pr.keyThingsToCheck) || []).map((c) => ({ ...c, location: c.location ? `${k}: ${c.location}` : k })));
  }
  return r.keyThingsToCheck || [];
}

// One level (no separate glance): the run card is the Overview tab's body. Moves the screen's card (.rd-glance) into
// `sec`, puts the Overview's own blocks (`side`: the blocks the canvas does not draw, each in the card shell) at the end of the card's nav, and `below` right under the sheet, full width (empty since its Memory
// changes became the Memory tab; run-card.css hides it then), so the Live workflow card (.rwf) stays the card's last. A screen without the card gets both alone. A rebuild swaps only the Overview's
// own parts:
// the card stays attached, so a field being edited in it (Edit cost tags) keeps its focus.
export function adoptRunCard(sec, side, below) {
  const glance = sec.closest('.rd, .hd')?.querySelector('.rd-glance') || null;
  for (const c of [...sec.children]) if (c !== glance) c.remove();
  const nav = glance && glance.querySelector('.rd-sheet-nav');
  const sheet = glance && glance.querySelector(':scope > .rd-sheet');
  if (!nav || !sheet) { sec.append(side, below); return; }
  for (const old of glance.querySelectorAll('.hd-ov')) old.remove();
  nav.append(side);
  sheet.after(below);
  if (glance.parentNode !== sec) sec.appendChild(glance);
}

// A preview file of a PERSISTED ask, read by the saved run's id (askFileUrl's route, which takes either id). Both
// other segments are encoded because an askId is agent-adjacent data.
function askHistoryFileUrl(record, askId, index) {
  if (!record || !record.id || !askId) return null;       // the file widgets draw their no-file tile
  return `/api/runs/${encodeURIComponent(record.id)}/ask-files/${encodeURIComponent(askId)}/${encodeURIComponent(index)}`;
}

async function askHistoryLoadText(record, askId, index) {
  const res = await fetch(askHistoryFileUrl(record, askId, index));
  if (!res.ok) throw new Error(`ask file ${index}: ${res.status}`);
  return res.text();
}

export function createSavedTabs({ deps }) {
  const {
    hdMarkdown, buildHdMemory, buildHdTask, buildHdDiff, buildHdActions, hdChangesOf, buildChangesTab,
    buildMemberChanges, hdFolderMembers, memberChangesTotal, isDisplayableArtifact, buildHdArtifacts, initDetailTabs,
    hdCurrentRecord, detailTabsOf, hdRunOf, bindMarkdownReady, pageMarkdown, personShown, personLabel,
    paintAwayAnswers, historyRunUrl, loadLiveLogs,
  } = deps;

  const HD_TABS = [
    // File count = filesNew + filesChanged ONLY: deleted files carry status 'D'
    // INSIDE changedFiles (bucketFiles in results.mjs; NEW_STATUS is {A,C}) and are ALSO
    // counted in filesDeleted, so adding filesDeleted double-counts every deletion
    // against the rendered file list.
    // ONE order on both run pages (RD_TABS matches), in the order a reader asks: what did
    // it produce and what was it asked (Overview · Task · Diff · Artifacts), what can I do with it (Actions), then how did it
    // get there, coarse to fine (Workflow · Q&A · Logs · Agents). "Details ›" opens the first shown tab.
    { key: 'overview', label: 'Overview', level: 'simple', badge: () => null, visible: () => true, build: (...a) => buildHdOverview(...a) },
    // The run's prompt, second: what it was asked, right after what it did.
    { key: 'task', label: 'Task', menuIcon: 'tab-task', level: 'simple', badge: () => null, visible: () => true, build: (...a) => buildHdTask(...a) },
    { key: 'diff', label: 'Diff', menuIcon: 'tab-diff', level: 'simple', needsGit: true,
      badge: (d) => { const r = gitOnlyResults(d.results, (d.folderMembers || []).map((m) => m.memberKey)); return r && r.summary ? String((r.summary.filesNew || 0) + (r.summary.filesChanged || 0)) : null; },
      visible: (d) => isGitRun(d.state), build: (...a) => buildHdDiff(...a) },
    // Folder runs (Projects, any way): what the run changed on its copy, in place of Diff and Actions (it made no
    // branch). Simple: a person who works in a plain folder lands the run from here.
    // A workspace run with Folder members (`d.folderMembers`, initHdTabs) shows it too, one section per member.
    { key: 'changes', label: 'Changes', menuIcon: 'tab-changes', level: 'simple',
      badge: (d) => { const fm = d.folderMembers || []; const n = fm.length ? memberChangesTotal(fm) : ((changesCounts(d.changes) || {}).total || 0); return n ? String(n) : null; },
      visible: (d) => isFolderRun(d.state) || (d.folderMembers || []).length > 0,
      build: (sec, record, data) => {
        const fm = hdFolderMembers(record, data);
        if (fm.length) { buildMemberChanges(sec, { pipelineId: record.id, status: data.state.status, members: fm }); return; }
        buildChangesTab(sec, { pipelineId: record.id, status: data.state.status, changes: hdChangesOf(record, data) });
      } },
    // The saved detail payload's `artifacts` is listArtifacts' [{kind, relPath}] (no
    // step attribution); it only gates VISIBILITY here — buildHdArtifacts fetches the
    // attributed GET /api/runs/:id/artifacts before rendering. Hidden when a run has
    // no indexed artifact beyond the transient live-log / run-dir markers.
    { key: 'artifacts', label: 'Artifacts', menuIcon: 'cube', level: 'advanced',
      badge: (d) => {
        const n = Array.isArray(d.artifacts) ? d.artifacts.filter(isDisplayableArtifact).length : 0;
        return n ? String(n) : null;
      },
      visible: (d) => Array.isArray(d.artifacts) && d.artifacts.some(isDisplayableArtifact),
      build: (...a) => buildHdArtifacts(...a) },
    // What the run changed in memory, right after Artifacts as on the Running page, and only
    // when it changed something (a refused or failed write is listed, never a reason for the tab). Read from the detail.
    { key: 'memory', label: 'Memory', menuIcon: 'brain', level: 'advanced',
      badge: (d) => { const n = memoryChanged(memoryNoteRows(d.memory || (d.results && d.results.memory))); return n ? String(n) : null; },
      visible: (d) => memoryChanged(memoryNoteRows(d.memory || (d.results && d.results.memory))) > 0,
      build: (...a) => buildHdMemory(...a) },
    { key: 'actions', label: 'Actions', menuIcon: 'play', level: 'advanced', needsGit: true, badge: () => null, visible: (d) => isGitRun(d.state),
      build: (...a) => buildHdActions(...a) },
    // The graph, moved off the page body into its own tab (as on the Running page).
    // loadHistDetailScreen paints it into `.hd-graph` before the tabs exist; the builder
    // MOVES that node, so its mounted view, decor and log links come along.
    { key: 'workflow', label: 'Workflow', menuIcon: 'workflow', level: 'simple', badge: () => null, visible: () => true,
      build: (sec) => {
        const screen = sec.closest('.hd');
        const g = screen && screen.querySelector('.hd-graph');
        if (g && g.parentElement !== sec) sec.appendChild(g);
        if (sec.__drawer) sec.appendChild(sec.__drawer.el);   // the step log drawer stays under the graph
      } },
    { key: 'clarify', label: 'Q&A', menuIcon: 'tab-qa', level: 'simple',
      badge: (d) => String(hdClarifyCount(d)),
      visible: (d) => hdClarifyCount(d) > 0, build: (...a) => buildHdClarify(...a) },
    { key: 'logs', label: 'Logs', menuIcon: 'tab-logs', level: 'expert', badge: () => null,
      visible: (d) => Array.isArray(d.artifacts) && d.artifacts.some((a) => a && a.kind === 'live-log'),
      build: (...a) => buildHdLogs(...a) },
    // Session groups: only on a run that has a session (its summaries, or a session in its manifest).
    { key: 'sessions', label: 'Sessions', menuIcon: 'terminal', level: 'advanced', badge: (d) => sessionsBadge(d.state), visible: (d) => sessionsTabVisible(d.state), build: (...a) => deps.sessionsTab.buildSaved(...a) },
    { key: 'agents', label: 'Agents', menuIcon: 'agent', level: 'expert',
      badge: (d) => ((Array.isArray(d.state.subAgents) && d.state.subAgents.length) ? String(d.state.subAgents.length) : null),
      visible: () => true, build: (...a) => buildHdAgents(...a) },
  ];

  function initHdTabs(screen, record, data) {
    // HD_TABS carries no `icon` key (the old initHdTabs injected HD_TAB_ICONS[key]
    // itself). Map it on here rather than editing six table entries — the engine
    // reads `t.icon`.
    const ch = hdChangesOf(record, data); const fm = hdFolderMembers(record, data);
    const ctx = (ch && data && data.changes !== ch) || fm.length ? { ...data, ...(ch ? { changes: ch } : {}), folderMembers: fm } : data;
    const noProject = isNoProjectRun({ ...hdCurrentRecord(record), state: data && data.state });
    initDetailTabs(screen, HD_TABS.map((t) => ({ ...t, icon: t.key === 'workflow' ? deps.RD_WORKFLOW_ICON : HD_TAB_ICONS[t.key], ...(t.key === 'artifacts' && noProject ? { level: 'simple' } : {}) })), ctx, {
      initial: () => (noProject ? 'artifacts' : null),
      tabsSel: '.hd-tabs', secsSel: '.hd-sections',
      tabClass: 'hd-tab', secClass: 'hd-sec', badgeClass: 'hd-tab-badge',
      idPrefix: 'hd',
      overflow: {},
      // hdCurrentRecord(), NOT the captured `record`: build() runs at CLICK time,
      // and refreshHdFromRow REPLACES histDetailState.record (deep link, and every
      // pipelines-changed forced reload). Closing over the load-time object is
      // exactly what the record-identity rule forbids — a tab first opened after the
      // real row landed would otherwise still render the minimal stub. This is why
      // initDetailTabs takes buildArgs as a THUNK.
      // No `initial`: "Details ›" opens the first tab the level shows (Overview), as on
      // the Running page.
      buildArgs: () => [hdCurrentRecord(record), data],
    });
  }

  // Make the History detail's run-graph nodes drive the Logs tab's `source` filter:
  // click a node -> open Logs, narrow to that agent, scroll the panel into view.
  // ONLY `source` is set; level/step/cycle/search stay the user's, and a second
  // click on the same node re-applies rather than toggling (there is no selected
  // state to keep in sync with a hand-edited dropdown).
  //
  // No-op when the run has no live-log artifact: initHdTabs then renders no Logs
  // tab at all, so the graph stays unlinked, unstyled and inert — nothing invites
  // a click that could not do anything. MUST run after initHdTabs (it reads the
  // screen's tab cells) and after the graph is painted (it reads the built nodes);
  // both hold at the single call site, with no await between them.
  function wireHdGraphLogLinks(screen) {
    const graph = screen.querySelector('.hd-graph');
    const tabs = detailTabsOf(screen);
    if (!graph || !tabs || !tabs.cells.has('logs')) return;
    graph.classList.add('linked');

    // A div that behaves like a link must SAY so and be reachable without a mouse.
    // `link`, not `button`: button is children-presentational and would prune this
    // node's status caption, duration, cost and model line out of the a11y tree —
    // information a run with no sub-agents can find nowhere else. Done gets
    // neither attribute, because it has no data-log-source to match.
    //
    // Unlike the delegated listeners below, this pass is a SNAPSHOT: it decorates
    // the nodes that exist right now. That is enough on this screen — the only
    // repaint a History detail ever does is paintRunGraph, which mutates nodes in
    // place and writes no attribute on a NODE's root element (its only data-*
    // writes are host.dataset.wiresSig/ns on .run-flow itself) —
    // and nothing here re-runs the renderer's structural rebuild. If that ever
    // changes, this pass has to move with it; the listeners would not.
    // v1 cards carry data-log-source and title in `.nmeta b`; v2 (graph) cards carry
    // data-node-id and title in `.nlabel .tt` (the shared renderer's head).
    for (const el of graph.querySelectorAll('.run-node[data-log-source], .node[data-node-id]')) {
      el.setAttribute('role', 'link');
      el.tabIndex = 0;
      const label = el.querySelector('.nmeta b, .nlabel .tt');
      el.setAttribute('aria-label', `Show the log of ${label ? label.textContent : (el.dataset.nodeId || el.dataset.logSource)} below the workflow`);
    }

    // A click opens the step's log in the drawer under the graph; its "Open in Logs" runs openInLogs.
    const open = (node) => {
      const label = node.querySelector('.nmeta b, .nlabel .tt');
      const name = label ? label.textContent : (node.dataset.nodeId || node.dataset.logSource);
      const target = node.dataset.nodeId
        ? { node: node.dataset.nodeId, label: name }
        : { sources: logSourceCandidates(node.dataset.logSource), mark: node.dataset.logSource, label: name };
      deps.runPages.openSavedCard(screen, target, () => openInLogs(node));
    };
    const openInLogs = (node) => {
      const cell = tabs.cells.get('logs');
      if (!cell) return;
      if (node.dataset.nodeId) {
        // A v2 graph card drives the NODE axis (v2 lines carry nodeId, and one
        // agent key may back several nodes). Same park-or-apply contract as the
        // source path below; the drain lives beside __pendingLogSource's.
        const patch = { node: node.dataset.nodeId, execution: '', session: '', sessionMembers: [] };   // a card is one step: not a session, not one run of it
        if (typeof cell.sec.__setLogFilter === 'function') cell.sec.__setLogFilter(patch);
        else cell.sec.__pendingLogFilter = patch;
        tabs.activate('logs');
        cell.sec.scrollIntoView({ block: 'nearest' });
        return;
      }
      const list = logSourceCandidates(node.dataset.logSource);
      // Park the intent when the panel has not fetched yet (loadLiveLogs drains it
      // after its first paint); apply it directly when it has. Setting it BEFORE
      // activate() is load-bearing: activate() is what triggers the fetch.
      if (typeof cell.sec.__setLogSource === 'function') cell.sec.__setLogSource(list);
      else cell.sec.__pendingLogSource = list;
      tabs.activate('logs');
      cell.sec.scrollIntoView({ block: 'nearest' });   // AFTER activate: the panel is no longer hidden
    };

    // Delegated, so the real event target — always a descendant (.nmeta b, .nic
    // svg, .nstat), never the node div — still resolves, and so a STRUCTURAL
    // rebuild (the renderer wiping host.innerHTML when the node-id signature
    // changes) could not orphan the handler. The Done bookend carries
    // no data-log-source, so the selector skips it.
    graph.addEventListener('click', (e) => {
      // The footer strips are their own controls (expand a strip, pick an execution
      // row -> focusLogExecution). The graph now lives in the Workflow tab, so treating
      // an expand click as "open Logs" would hide the graph being expanded.
      if (e.target.closest && e.target.closest('.xfoot')) return;
      const node = e.target.closest && e.target.closest('.run-node[data-log-source], .node[data-node-id]');
      if (node && graph.contains(node)) open(node);
    });

    graph.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      const node = e.target.closest && e.target.closest('.run-node[data-log-source], .node[data-node-id]');
      if (!node || !graph.contains(node)) return;
      e.preventDefault();   // Space would otherwise scroll the detail body too
      open(node);
    });
  }

  // Overview is the ONLY tab body that reads mutable record fields
  // (record.retainedWork -> the WORKTREE card, record.projectName / sourceBranch ->
  // the chips). Diff and Logs touch the record only for URL building (id /
  // projectKey / target, all stable across row instances), and Agents / Clarify read
  // `data` alone. So when the authoritative row lands (deep link) or a forced reload
  // mints a new row, repaint just that one body — cheap, and it avoids tearing down
  // the Diff selection or the Logs filter/scroll state that a blanket rebuild would.
  // Only if it was already built; an unbuilt tab picks the current record up anyway
  // via hdCurrentRecord() in activate().
  function refreshHdOverviewTab() {
    if (!deps.histDetailState || !deps.histDetailState.screen || !deps.histDetailState.data) return;
    const tabs = detailTabsOf(deps.histDetailState.screen);
    if (!tabs) return;
    const cell = tabs.cells.get('overview');
    if (!cell || cell.sec.dataset.loaded !== '1') return;
    // No "cells belong to a superseded screen" guard any more: the cells are read
    // from histDetailState.screen itself, so a stale screen's cells are structurally
    // unreachable rather than merely filtered out.
    buildHdOverview(cell.sec, hdCurrentRecord(), deps.histDetailState.data);   // the accessor, like every other consumer
  }

  function buildHdOverview(sec, record, data) {
    const st = data.state;
    const results = data.results;
    // The blocks the canvas does not draw go in the card's nav, each in the card shell. `below` sits under the card,
    // full width, and holds nothing since the Memory changes became the Memory tab.
    const wrap = document.createElement('div');
    wrap.className = 'hd-ov';
    const below = document.createElement('div');
    below.className = 'hd-ov hd-ov-below';
    adoptRunCard(sec, wrap, below);

    // The review's verdict is the Result card's first row. The blocks the canvas does not
    // draw follow the Details strip, each in the card shell: the findings, the Perspective checklists, the skills.
    const checks = hdChecks(results);
    // The pull request is the card head's; the Actions tab has the controls.
    const git = gitOn() && isGitRun(hdRunOf(record, data));
    if (checks.length) wrap.appendChild(rovExtraShell('Findings', issueList(checks.map((c) => ({ ...c, origin: 'review' })))));
    // The same groups as the run page
    const cl = renderChecklistGroups(document, data.reviews);
    if (cl) wrap.appendChild(rovExtraShell('', cl));

    // The worktree is the Details strip's Expert cell.
    const wt = st.branch && typeof st.branch === 'object' ? st.branch : {};
    // `worktreeRemoved` is ABSENT on a paused run, `true` after teardown
    // (the run harness's worktree and run-root teardowns) and explicitly `false` on the
    // commit-failure path (_recordCommitFailure; test/run-root-teardown.test.mjs asserts it).
    // So it is tri-state, and `!== true` is the correct test for all three — do NOT
    // "simplify" it to `=== false`, which would read `released` for every paused run.
    // Running rows are in History too (listAllPipelines filters only
    // `archived_at IS NULL`), and a live run's worktree is very much still on disk —
    // gating on PAUSED_STATUSES alone printed the live path under "released".
    const wtStatus = String(st.status || '').toLowerCase();
    const wtLive = PAUSED_STATUSES.includes(wtStatus) || ['running', 'starting'].includes(wtStatus);
    const retained = !!record.retainedWork || (wtLive && !!wt.worktreeDir && wt.worktreeRemoved !== true);
    // NOTE: `record.retainedWork` is stripped from the localStorage cache
    // (writeHistoryCache) and absent from a deep link's stub, so this card can read
    // `released` for a commit-failed run until the authoritative row lands. That
    // window closes ONLY because refreshHdOverviewTab() repaints this body from
    // refreshHdFromRow — nothing else ever rebuilds a tab. (Do not "simplify" that
    // call away: the header painters run on every row arrival, but the tab bodies do
    // not, so without it the card would read `released` for the life of the screen.)
    // The row and the notice card read one model: a checkout shows here as well as on the card.
    const ovModel = worktreeNoticeModel({ ...hdRetainedFor(record, st), checkout: hdCheckoutFor(record),
      workspace: record.target === 'workspace', names: memberNamesOf(record) });
    const wtRowState = worktreeRowState(ovModel, { dir: wt.worktreeDir || '' });
    if (wtRowState.word === 'released' && retained) wtRowState.word = 'retained';
    // A git run's only (git off, a Folder or no-project run: the cell is emptied, and syncFacts hides it).
    const wtCell = sec.querySelector('.rd-glance .rov-strip > .rd-kv-row[data-fact="worktree"]');
    if (wtCell) {
      const parts = git ? hdWorktreeRow(wtRowState.word, wtRowState.dir || wt.worktreeDir || '') : null;
      wtCell.querySelector('.rd-kv-v').replaceChildren(...(parts ? [document.createTextNode(parts.word), ...(parts.control ? [parts.control] : [])] : []));
      syncFacts(wtCell.closest('.rd-kv'));
    }
    // The set skills the run got (run.json.skillMount, in the detail payload), in the host the
    // live page fills (Advanced).
    const skills = tagLevel(document.createElement('div'), 'advanced');
    skills.className = 'hd-ov-skills-host rov-card rov-extra';
    paintRunSkills(skills, data.skillMount);
    wrap.appendChild(skills);
    // The quiescence line is one of the run's warnings: the row that needs you says it.
  }

  function buildHdAgents(sec, record, data) {
    const st = data.state;
    deps.renderAgentsTab(sec, { subAgents: st.subAgents, steps: st.steps, stepper: st.stepper, runEngine: st.runEngine,
      telemetryId: st.id || (record && record.id) }, SAVED_AGENTS);
  }

  /** One persisted form ask, rendered by the LIVE renderer in readonly mode. The
   *  caption names the form and its version; `caption` is the same `.hd-cl-caption`
   *  a step round already uses, so the tab keeps one rhythm. */
  function hdRenderAskForm(record, ask, captionPrefix = '') {
    const card = document.createElement('div');
    card.className = 'hd-cl-form';
    const caption = document.createElement('div');
    caption.className = 'hint hd-cl-caption';
    const name = `${ask.form || 'form'} · v${ask.version == null ? 1 : ask.version}`;
    caption.textContent = captionPrefix ? `${captionPrefix}: ${name}` : name;
    card.appendChild(caption);
    const askId = ask.askId || '';          // the route token, NOT the question id
    const handle = renderAskForm(ask, {
      doc: document,
      readonly: true,
      values: ask.values || {},
      fileUrl: (index) => askHistoryFileUrl(record, askId, index),
      loadText: (index) => askHistoryLoadText(record, askId, index),
      markdown: pageMarkdown,
      highlight: (el) => hdMarkdown.highlight(el),
    });
    card.appendChild(handle.el);
    bindMarkdownReady().then((ok) => { if (ok) handle.paintMarkdown(); });
    // The tab is rebuilt wholesale on every open, so the handle rides on the card
    // and buildHdClarify disposes the previous build's handles before it draws.
    card.__askForm = handle;
    return card;
  }

  // Clarify tab: the run's own clarification round first, then one captioned block
  // per mid-run step round. Every question is a card with its ASK line and its ANS
  // line, so an unanswered question still reads as a question that was asked.
  function buildHdClarify(sec, record, data) {
    // Dispose any handle the previous build of this tab left behind, BEFORE the
    // markup goes: a pending loadText must never paint into a detached tree.
    for (const old of sec.querySelectorAll('.hd-cl-form')) {
      if (old.__askForm) { try { old.__askForm.dispose(); } catch { /* never block a repaint */ } }
    }
    sec.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'hd-cl';
    sec.appendChild(wrap);
    // readPipelineExtras already UNWRAPS clarify to {questions:[…], answers:[…]};
    // answers are {id, question, choice}.
    const questions = (data.clarify && data.clarify.questions) || [];
    const answers = (data.clarify && data.clarify.answers) || [];
    const byId = new Map(answers.map((a) => [a.id, a]));
    const addCard = (q, ans, night = null) => {
      const card = document.createElement('div');
      card.className = 'hd-cl-card';
      const qRow = document.createElement('div');
      qRow.className = 'hd-cl-q';
      const qChip = document.createElement('span');
      qChip.className = 'hd-cl-chip ask mono';
      qChip.textContent = 'Q';
      qChip.title = 'Question';
      const qText = document.createElement('span');
      qText.textContent = typeof q.question === 'string' ? q.question : '';
      qRow.append(qChip, qText);
      const aRow = document.createElement('div');
      aRow.className = 'hd-cl-a';
      const aChip = document.createElement('span');
      aChip.className = 'hd-cl-chip ans mono';
      aChip.textContent = 'A';
      aChip.title = 'Answer';
      const aText = document.createElement('span');
      const chosen = ans && typeof ans.choice === 'string' ? ans.choice.trim() : '';
      aText.textContent = chosen || '(none)';
      aRow.append(aChip, aText);
      card.append(qRow, aRow);
      // Away mode's reason for this one answer (its per-question record), flagged ones marked.
      const nd = night && Array.isArray(night.questions) ? night.questions.find((d) => d && d.id === q.id) : null;
      if (nd && nd.rationale) {
        const why = document.createElement('div');
        why.className = 'hint hd-cl-away' + (nd.flagged ? ' flagged' : '');
        why.textContent = `${nd.flagged ? 'Away mode, please check' : 'Away mode'}: ${String(nd.rationale).trim().replace(/\.$/, '')}.`;
        card.appendChild(why);
      }
      wrap.appendChild(card);
    };
    // Who answered (step 3): shown under step 2's rule (shared sign-ins only, "you" for the viewer).
    const answeredByLine = (by, night) => {
      // Away mode is named for every viewer: it is not a person, and a solo user needs to know it most.
      if (night || by === 'night-mode') {
        const el = document.createElement('div');
        el.className = 'hint hd-cl-by hd-cl-by-away';
        el.textContent = `Answered by Away mode${night && night.flagged ? ' · please check' : ''}`;
        return el;
      }
      const who = personLabel(by);
      if (!who) return null;
      const el = document.createElement('div');
      el.className = 'hint hd-cl-by';
      el.textContent = `answered by ${who}`;
      el.title = `Answered by ${personShown(by)}`;
      return el;
    };
    for (const q of questions) addCard(q, byId.get(q.id), data.clarify && data.clarify.night);
    if (questions.length && data.clarify) { const by = answeredByLine(data.clarify.answeredBy, data.clarify.night); if (by) wrap.appendChild(by); }
    if (data.clarify && data.clarify.ask) wrap.appendChild(hdRenderAskForm(record, data.clarify.ask));
    for (const r of hdStepRounds(data)) {
      const roundLabel = `${r && (r.agentKey || r.nodeId) ? (r.agentKey || r.nodeId) : 'agent'}, round ${r && r.round}`
        + (String((r && r.stepKey) || '').split('#')[1] ? ` · cycle ${String(r.stepKey).split('#')[1]}` : '');
      if (r && r.ask) {
        wrap.appendChild(hdRenderAskForm(record, r.ask, roundLabel));
        const by = answeredByLine(r.answeredBy, r.night);
        if (by) wrap.appendChild(by);
      }
      if (!((r && r.questions) || []).length) continue;
      const caption = document.createElement('div');
      caption.className = 'hint hd-cl-caption';
      caption.textContent = roundLabel;
      wrap.appendChild(caption);
      const rById = new Map((r.answers || []).map((a) => [a.id, a]));
      for (const q of r.questions) addCard(q, rById.get(q.id), r.night);
      const by = answeredByLine(r.answeredBy, r.night);
      if (by) wrap.appendChild(by);
    }
    // Away mode's other answers (plan stops, review gates, workflows, retries), each with its reason: the run card's
    // Away note jumps here.
    const others = hdAwayOthers(data);
    if (others.length) {
      const away = Object.assign(document.createElement('section'), { className: 'rd-night-sec hd-cl-away-sec' });
      const h3 = Object.assign(document.createElement('h3'), { className: 'rd-night-h', textContent: 'Answered for you' });
      h3.append(Object.assign(document.createElement('span'), { className: 'rd-night-count' }));
      away.append(h3, Object.assign(document.createElement('div'), { className: 'rd-night-asks' }));
      wrap.appendChild(away);
      paintAwayAnswers(away, others, []);
    }
  }

  // Logs tab: no fork of the log stack. loadLiveLogs owns the markup (the filter bar
  // cloned from #log-bar-tpl + the .log box), the fetch, the facets, the filter and
  // the cycle separators, so the detail gets exactly the Running view's behavior.
  function buildHdLogs(sec, record, data) {
    sec.classList.add('hd-sec-logs');
    // Safe to call on a section initHdTabs has already stamped: loadLiveLogs has no
    // dataset.loaded guard of its own (its callers own that), and its error
    // path clears panel.dataset.loaded — the SAME flag the tab uses — so a failed
    // fetch re-arms the tab to retry on the next activation.
    //
    // `.catch` is not decoration: loadLiveLogs is async and called fire-and-forget,
    // and its first statements (buildLogFilterBar(), panel.innerHTML = '') sit OUTSIDE
    // its own try. An unhandled rejection fails the entire node --test file and
    // misattributes it to another test.
    // `data.state` feeds the node select's labels (manifest) and the execution
    // chip's text (ledger) — a legacy row without a saved state degrades to ids.
    loadLiveLogs(sec, historyRunUrl(record.id, record, '/log'), (data && data.state) || null).catch(() => {});
  }

  return {
    initHdTabs, wireHdGraphLogLinks, refreshHdOverviewTab, buildHdOverview, buildHdClarify,
  };
}
