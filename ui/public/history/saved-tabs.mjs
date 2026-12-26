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
import { isDisplayableArtifact } from '../run-page/open-artifact.mjs';
import { gitOnlyResults } from './diff-tab.mjs';

function hdClarifyCount(data) {
  const q = (data.clarify && Array.isArray(data.clarify.questions)) ? data.clarify.questions.length : 0;
  const form = (data.clarify && data.clarify.ask) ? 1 : 0;
  const stepQ = hdStepRounds(data).reduce((n, r) => n + ((r && r.questions) || []).length + ((r && r.ask) ? 1 : 0), 0);
  return q + form + stepQ + awayAnswerCounts(hdAwayOthers(data)).answers;
}

function hdStepRounds(data) {
  const rounds = data && Array.isArray(data.stepQuestions) ? data.stepQuestions : [];
  const asked = new Set(((data && data.clarify && data.clarify.questions) || []).map((q) => q && q.id));
  return rounds.filter((r) => !(r && r.agentKey === 'clarify' && !r.ask && (r.questions || []).length
    && r.questions.every((q) => q && asked.has(q.id))));
}

export function hdAwayOthers(data) {
  const all = data && Array.isArray(data.awayAnswers) ? data.awayAnswers : [];
  return all.filter((d) => d && (d.choice == null || !['clarify', 'questions', 'form'].includes(d.kind)));
}

const LEGACY_PHASE_SOURCE = {
  plan: 'planner', refine: 'refiner', implement: 'implementer', review: 'reviewer',
};

function logSourceCandidates(src) {
  const alt = LEGACY_PHASE_SOURCE[src];
  return alt && alt !== src ? [src, alt] : [src];
}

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

export function hdChecks(r) {
  if (!r) return [];
  if (r.perProject && typeof r.perProject === 'object') {
    return Object.entries(r.perProject).flatMap(([k, pr]) =>
      ((pr && pr.keyThingsToCheck) || []).map((c) => ({ ...c, location: c.location ? `${k}: ${c.location}` : k })));
  }
  return r.keyThingsToCheck || [];
}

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

function askHistoryFileUrl(record, askId, index) {
  if (!record || !record.id || !askId) return null;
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
    buildMemberChanges, hdFolderMembers, memberChangesTotal, buildHdArtifacts, initDetailTabs,
    hdCurrentRecord, detailTabsOf, hdRunOf, bindMarkdownReady, pageMarkdown, personShown, personLabel,
    paintAwayAnswers, historyRunUrl, loadLiveLogs,
  } = deps;

  const HD_TABS = [
    { key: 'overview', label: 'Overview', level: 'simple', badge: () => null, visible: () => true, build: (...a) => buildHdOverview(...a) },
    { key: 'task', label: 'Task', menuIcon: 'tab-task', level: 'simple', badge: () => null, visible: () => true, build: (...a) => buildHdTask(...a) },
    { key: 'diff', label: 'Diff', menuIcon: 'tab-diff', level: 'simple', needsGit: true,
      badge: (d) => { const r = gitOnlyResults(d.results, (d.folderMembers || []).map((m) => m.memberKey)); return r && r.summary ? String((r.summary.filesNew || 0) + (r.summary.filesChanged || 0)) : null; },
      visible: (d) => isGitRun(d.state), build: (...a) => buildHdDiff(...a) },
    { key: 'changes', label: 'Changes', menuIcon: 'tab-changes', level: 'simple',
      badge: (d) => { const fm = d.folderMembers || []; const n = fm.length ? memberChangesTotal(fm) : ((changesCounts(d.changes) || {}).total || 0); return n ? String(n) : null; },
      visible: (d) => isFolderRun(d.state) || (d.folderMembers || []).length > 0,
      build: (sec, record, data) => {
        const fm = hdFolderMembers(record, data);
        if (fm.length) { buildMemberChanges(sec, { pipelineId: record.id, status: data.state.status, members: fm }); return; }
        buildChangesTab(sec, { pipelineId: record.id, status: data.state.status, changes: hdChangesOf(record, data) });
      } },
    { key: 'artifacts', label: 'Artifacts', menuIcon: 'cube', level: 'advanced',
      badge: (d) => {
        const n = Array.isArray(d.artifacts) ? d.artifacts.filter(isDisplayableArtifact).length : 0;
        return n ? String(n) : null;
      },
      visible: (d) => Array.isArray(d.artifacts) && d.artifacts.some(isDisplayableArtifact),
      build: (...a) => buildHdArtifacts(...a) },
    { key: 'memory', label: 'Memory', menuIcon: 'brain', level: 'advanced',
      badge: (d) => { const n = memoryChanged(memoryNoteRows(d.memory || (d.results && d.results.memory))); return n ? String(n) : null; },
      visible: (d) => memoryChanged(memoryNoteRows(d.memory || (d.results && d.results.memory))) > 0,
      build: (...a) => buildHdMemory(...a) },
    { key: 'actions', label: 'Actions', menuIcon: 'play', level: 'advanced', needsGit: true, badge: () => null, visible: (d) => isGitRun(d.state),
      build: (...a) => buildHdActions(...a) },
    { key: 'workflow', label: 'Workflow', menuIcon: 'workflow', level: 'simple', badge: () => null, visible: () => true,
      build: (sec) => {
        const screen = sec.closest('.hd');
        const g = screen && screen.querySelector('.hd-graph');
        if (g && g.parentElement !== sec) sec.appendChild(g);
        if (sec.__drawer) sec.appendChild(sec.__drawer.el);
      } },
    { key: 'clarify', label: 'Q&A', menuIcon: 'tab-qa', level: 'simple',
      badge: (d) => String(hdClarifyCount(d)),
      visible: (d) => hdClarifyCount(d) > 0, build: (...a) => buildHdClarify(...a) },
    { key: 'logs', label: 'Logs', menuIcon: 'tab-logs', level: 'expert', badge: () => null,
      visible: (d) => Array.isArray(d.artifacts) && d.artifacts.some((a) => a && a.kind === 'live-log'),
      build: (...a) => buildHdLogs(...a) },
    { key: 'sessions', label: 'Sessions', menuIcon: 'terminal', level: 'advanced', badge: (d) => sessionsBadge(d.state), visible: (d) => sessionsTabVisible(d.state), build: (...a) => deps.sessionsTab.buildSaved(...a) },
    { key: 'agents', label: 'Agents', menuIcon: 'agent', level: 'expert',
      badge: (d) => ((Array.isArray(d.state.subAgents) && d.state.subAgents.length) ? String(d.state.subAgents.length) : null),
      visible: () => true, build: (...a) => buildHdAgents(...a) },
  ];

  function initHdTabs(screen, record, data) {
    const ch = hdChangesOf(record, data); const fm = hdFolderMembers(record, data);
    const ctx = (ch && data && data.changes !== ch) || fm.length ? { ...data, ...(ch ? { changes: ch } : {}), folderMembers: fm } : data;
    const noProject = isNoProjectRun({ ...hdCurrentRecord(record), state: data && data.state });
    initDetailTabs(screen, HD_TABS.map((t) => ({ ...t, icon: t.key === 'workflow' ? deps.RD_WORKFLOW_ICON : HD_TAB_ICONS[t.key], ...(t.key === 'artifacts' && noProject ? { level: 'simple' } : {}) })), ctx, {
      initial: () => (noProject ? 'artifacts' : null),
      tabsSel: '.hd-tabs', secsSel: '.hd-sections',
      tabClass: 'hd-tab', secClass: 'hd-sec', badgeClass: 'hd-tab-badge',
      idPrefix: 'hd',
      overflow: {},
      // Why: A newer row replaces this record, so a tab opened later would draw the outdated one.
      buildArgs: () => [hdCurrentRecord(record), data],
    });
  }

  function wireHdGraphLogLinks(screen) {
    const graph = screen.querySelector('.hd-graph');
    const tabs = detailTabsOf(screen);
    if (!graph || !tabs || !tabs.cells.has('logs')) return;
    graph.classList.add('linked');

    for (const el of graph.querySelectorAll('.run-node[data-log-source], .node[data-node-id]')) {
      el.setAttribute('role', 'link');
      el.tabIndex = 0;
      const label = el.querySelector('.nmeta b, .nlabel .tt');
      el.setAttribute('aria-label', `Show the log of ${label ? label.textContent : (el.dataset.nodeId || el.dataset.logSource)} below the workflow`);
    }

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
        const patch = { node: node.dataset.nodeId, execution: '', session: '', sessionMembers: [] };
        if (typeof cell.sec.__setLogFilter === 'function') cell.sec.__setLogFilter(patch);
        else cell.sec.__pendingLogFilter = patch;
        tabs.activate('logs');
        cell.sec.scrollIntoView({ block: 'nearest' });
        return;
      }
      const list = logSourceCandidates(node.dataset.logSource);
      if (typeof cell.sec.__setLogSource === 'function') cell.sec.__setLogSource(list);
      else cell.sec.__pendingLogSource = list;
      tabs.activate('logs');
      cell.sec.scrollIntoView({ block: 'nearest' });
    };

    graph.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('.xfoot')) return;
      const node = e.target.closest && e.target.closest('.run-node[data-log-source], .node[data-node-id]');
      if (node && graph.contains(node)) open(node);
    });

    graph.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
      const node = e.target.closest && e.target.closest('.run-node[data-log-source], .node[data-node-id]');
      if (!node || !graph.contains(node)) return;
      e.preventDefault();
      open(node);
    });
  }

  function refreshHdOverviewTab() {
    if (!deps.histDetailState || !deps.histDetailState.screen || !deps.histDetailState.data) return;
    const tabs = detailTabsOf(deps.histDetailState.screen);
    if (!tabs) return;
    const cell = tabs.cells.get('overview');
    if (!cell || cell.sec.dataset.loaded !== '1') return;
    buildHdOverview(cell.sec, hdCurrentRecord(), deps.histDetailState.data);
  }

  function buildHdOverview(sec, record, data) {
    const st = data.state;
    const results = data.results;
    const wrap = document.createElement('div');
    wrap.className = 'hd-ov';
    const below = document.createElement('div');
    below.className = 'hd-ov hd-ov-below';
    adoptRunCard(sec, wrap, below);

    const checks = hdChecks(results);
    const git = gitOn() && isGitRun(hdRunOf(record, data));
    if (checks.length) wrap.appendChild(rovExtraShell('Findings', issueList(checks.map((c) => ({ ...c, origin: 'review' })))));
    const cl = renderChecklistGroups(document, data.reviews);
    if (cl) wrap.appendChild(rovExtraShell('', cl));

    const wt = st.branch && typeof st.branch === 'object' ? st.branch : {};
    const wtStatus = String(st.status || '').toLowerCase();
    const wtLive = PAUSED_STATUSES.includes(wtStatus) || ['running', 'starting'].includes(wtStatus);
    const retained = !!record.retainedWork || (wtLive && !!wt.worktreeDir && wt.worktreeRemoved !== true);
    const ovModel = worktreeNoticeModel({ ...hdRetainedFor(record, st), checkout: hdCheckoutFor(record),
      workspace: record.target === 'workspace', names: memberNamesOf(record) });
    const wtRowState = worktreeRowState(ovModel, { dir: wt.worktreeDir || '' });
    if (wtRowState.word === 'released' && retained) wtRowState.word = 'retained';
    const wtCell = sec.querySelector('.rd-glance .rov-strip > .rd-kv-row[data-fact="worktree"]');
    if (wtCell) {
      const parts = git ? hdWorktreeRow(wtRowState.word, wtRowState.dir || wt.worktreeDir || '') : null;
      wtCell.querySelector('.rd-kv-v').replaceChildren(...(parts ? [document.createTextNode(parts.word), ...(parts.control ? [parts.control] : [])] : []));
      syncFacts(wtCell.closest('.rd-kv'));
    }
    const skills = tagLevel(document.createElement('div'), 'advanced');
    skills.className = 'hd-ov-skills-host rov-card rov-extra';
    paintRunSkills(skills, data.skillMount);
    wrap.appendChild(skills);
  }

  function buildHdAgents(sec, record, data) {
    const st = data.state;
    deps.renderAgentsTab(sec, { subAgents: st.subAgents, steps: st.steps, stepper: st.stepper, runEngine: st.runEngine,
      telemetryId: st.id || (record && record.id) }, SAVED_AGENTS);
  }

  function hdRenderAskForm(record, ask, captionPrefix = '') {
    const card = document.createElement('div');
    card.className = 'hd-cl-form';
    const caption = document.createElement('div');
    caption.className = 'hint hd-cl-caption';
    const name = `${ask.form || 'form'} · v${ask.version == null ? 1 : ask.version}`;
    caption.textContent = captionPrefix ? `${captionPrefix}: ${name}` : name;
    card.appendChild(caption);
    const askId = ask.askId || '';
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
    card.__askForm = handle;
    return card;
  }

  function buildHdClarify(sec, record, data) {
    for (const old of sec.querySelectorAll('.hd-cl-form')) {
      if (old.__askForm) { try { old.__askForm.dispose(); } catch {} }
    }
    sec.innerHTML = '';
    const wrap = document.createElement('div');
    wrap.className = 'hd-cl';
    sec.appendChild(wrap);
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
      const nd = night && Array.isArray(night.questions) ? night.questions.find((d) => d && d.id === q.id) : null;
      if (nd && nd.rationale) {
        const why = document.createElement('div');
        why.className = 'hint hd-cl-away' + (nd.flagged ? ' flagged' : '');
        why.textContent = `${nd.flagged ? 'Away mode, please check' : 'Away mode'}: ${String(nd.rationale).trim().replace(/\.$/, '')}.`;
        card.appendChild(why);
      }
      wrap.appendChild(card);
    };
    const answeredByLine = (by, night) => {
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

  function buildHdLogs(sec, record, data) {
    sec.classList.add('hd-sec-logs');
    loadLiveLogs(sec, historyRunUrl(record.id, record, '/log'), (data && data.state) || null).catch(() => {});
  }

  return {
    initHdTabs, wireHdGraphLogLinks, refreshHdOverviewTab, buildHdOverview, buildHdClarify,
  };
}
