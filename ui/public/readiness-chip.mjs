import { projectSubject } from './feedback.mjs';

export const CHIP_WORDS = Object.freeze({ ready: 'Agent-ready', partial: 'Partly ready', 'not-ready': 'Not agent-ready' });
export const LEVEL_WORDS = Object.freeze({ ready: 'Ready', partial: 'Partly ready', 'not-ready': 'Not ready', unused: 'Not used' });

export const LEVEL_TONES = Object.freeze({ ready: 'green', partial: 'amber', 'not-ready': 'red', unused: '' });
export const chipClass = (base, level) => ['badge', base, LEVEL_TONES[level]].filter(Boolean).join(' ');

export function chipTooltip(s) {
  const parts = [s.mustFix && `${s.mustFix} must fix`, s.shouldFix && `${s.shouldFix} should fix`].filter(Boolean);
  return `${parts.length ? `${parts.join(', ')}. ` : ''}${s.passed} of ${s.applicable} checks pass.`;
}

export function renderReadinessChip(summary, { doc = globalThis.document } = {}) {
  if (!summary || !CHIP_WORDS[summary.level]) return null;
  const span = doc.createElement('span');
  span.className = chipClass('pl-rd', summary.level);
  span.append(doc.createTextNode(CHIP_WORDS[summary.level]));
  const n = summary.level === 'ready' ? 0 : summary.failingCount;
  if (n > 0) span.append(Object.assign(doc.createElement('span'), { className: 'rd-n', textContent: String(n) }));
  const tip = chipTooltip(summary);
  span.title = tip;
  span.setAttribute('aria-label', `${CHIP_WORDS[summary.level]}${n ? `, ${n} open problem${n > 1 ? 's' : ''}` : ''}. ${tip}`);
  return span;
}

export function workspaceReadinessAggregate(summaries) {
  const order = ['not-ready', 'partial', 'ready'];
  const list = Array.isArray(summaries) ? summaries : [];
  const known = list.filter((s) => s && order.includes(s.level));
  return {
    level: known.length && known.length === list.length ? order[Math.min(...known.map((s) => order.indexOf(s.level)))] : 'unknown',
    ready: known.filter((s) => s.level === 'ready').length,
    total: list.length,
    known: known.length,
  };
}

export function renderLevelLabel(level, { doc = globalThis.document } = {}) {
  return Object.assign(doc.createElement('span'), { className: chipClass('rd-lbl', level), textContent: LEVEL_WORDS[level] || '' });
}

const RUN_OVER = ['done', 'error', 'failed', 'stopped', 'interrupted', 'completed'];
const RUN_WORDS = { done: 'ready to ship', completed: 'ready to ship', error: 'failed', failed: 'failed', stopped: 'stopped', interrupted: 'stopped' };
const isLive = (r) => !!r && !RUN_OVER.includes(String(r.status || ''));
export const READINESS_CHECK_WORKFLOW_ID = 'wfp_ai-readiness_check';
export const READINESS_SETUP_WORKFLOW_ID = 'wfp_ai-readiness_setup';
const isCheck = (r) => !!r && r.workflowId === READINESS_CHECK_WORKFLOW_ID;

function runLine(r, kind, projectKey, workspaceName) {
  const status = String(r.status || '');
  const live = isLive(r);
  const histKey = r.workspaceId ? `workspaces/${r.workspaceId}` : projectKey;
  const href = live && r.runId ? `#running/${r.runId}`
    : r.pipelineId && histKey ? `#history/${histKey}/${r.pipelineId}`
      : r.runId ? `#running/${r.runId}` : null;
  const words = live ? 'running' : RUN_WORDS[status] || status;
  const label = kind === 'check' ? 'Evaluation' : 'Setup run';
  let text;
  if (live && r.workspaceId) text = `${label} (workspace ${(workspaceName && workspaceName(r.workspaceId)) || r.workspaceId}): ${words}`;
  else if (kind === 'check' && !live && typeof r.score === 'number') text = `Evaluated: ${r.score}/100`;
  else text = `${label}: ${words}`;
  return { ...r, words, href, text };
}

export function readinessMenuModel(report, { engineLabel, run = null, projectKey = '', workspaceName = null }) {
  const engines = Object.entries(report.engines || {});
  const usedNames = engines.filter(([, e]) => e.used).map(([n]) => n);
  const runs = (e) => (e.reasons || []).some((r) => r.kind === 'run-engine');
  const ordered = [...usedNames].sort((a, b) => Number(runs(report.engines[b])) - Number(runs(report.engines[a])));
  const checks = report.checks || [];
  const tools = ordered.map((n) => {
    const e = report.engines[n];
    const fail = checks.find((c) => c.scope === 'tool' && c.engine === n && c.status === 'fail');
    return { name: n, label: engineLabel(n), reason: e.reasons?.[0]?.text || '', level: e.level,
      detail: fail ? fail.detail || null : null, fix: fail ? fail.fix : null, runs: runs(e) };
  });
  const repo = checks.filter((c) => c.scope === 'repository');
  const failing = { blocker: [], warn: [], info: [] };
  for (const c of repo) if (c.status === 'fail') failing[c.severity].push(c);
  const passed = [
    ...repo.filter((c) => c.status === 'pass').map((c) => ({ title: c.title, detail: c.detail || '' })),
    ...checks.filter((c) => c.scope === 'tool' && usedNames.includes(c.engine) && c.status === 'pass')
      .map((c) => ({ title: `${c.title} (${engineLabel(c.engine)})`, detail: c.detail || '' })),
  ];
  const seen = new Set();
  const ignored = checks.filter((c) => c.status === 'ignored' && !seen.has(c.id) && seen.add(c.id)).map((c) => ({ id: c.id, title: c.title }));
  const fixable = checks.some((c) => c.status === 'fail'
    && ((c.scope === 'tool' && usedNames.includes(c.engine)) || c.id === 'ignore.heavy-dirs' || c.id === 'commands.test'));
  const ri = run || {};
  const avail = ri.available || {};
  const withCode = !!ri.hasCode;
  const live = isLive(ri.live) ? ri.live : null;
  const same = (a, b) => !!a && !!b && ((a.runId && a.runId === b.runId) || (a.pipelineId && a.pipelineId === b.pipelineId));
  const last = (r, kind) => (r && !same(r, live) ? runLine(r, kind, projectKey, workspaceName) : null);
  return {
    level: report.level,
    run: {
      evaluate: { show: !!avail.check && withCode && !live },
      setup: { show: !!avail.setup && withCode && fixable && !live },
      lastCheck: last(ri.lastCheck, 'check'),
      lastSetup: last(ri.lastSetup, 'setup'),
      live: live ? runLine(live, isCheck(live) ? 'check' : 'setup', projectKey, workspaceName) : null,
    },
    countLine: `${report.counts.passed} of ${report.counts.applicable} checks pass`,
    tools,
    notJudged: engines.filter(([, e]) => !e.used && e.level !== 'locked').map(([n]) => engineLabel(n)),
    failing, passed, ignored,
  };
}

export function readinessAddedToast(msg, { storage = globalThis.localStorage, run, setup = null, check = null } = {}) {
  const key = msg && msg.projectKey;
  if (!key) return null;
  const seenKey = `readiness-toast-seen:${key}`;
  try {
    if (storage && storage.getItem(seenKey)) return null;
    if (storage) storage.setItem(seenKey, '1');
  } catch {}
  const can = (x) => x && x.available && typeof x.run === 'function';
  const offer = can(setup) ? { label: 'Set up with AI', run: setup.run } : can(check) ? { label: 'Evaluate in depth', run: check.run } : null;
  return {
    tone: 'warn',
    title: `${msg.name || key} is missing agent instructions for ${msg.engine}`,
    action: { label: 'See what to add', run },
    ...(offer ? { extraAction: offer } : {}),
    key: `readiness-${key}`,
    subject: projectSubject(key),
  };
}
