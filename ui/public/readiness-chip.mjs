import { projectSubject } from './feedback.mjs';

export const CHIP_WORDS = Object.freeze({ ready: 'Agent-ready', partial: 'Partly ready', 'not-ready': 'Not agent-ready' });
export const LEVEL_WORDS = Object.freeze({ ready: 'Ready', partial: 'Partly ready', 'not-ready': 'Not ready', unused: 'Not used' });

export const LEVEL_TONES = Object.freeze({ ready: 'green', partial: 'amber', 'not-ready': 'red', unused: '' });
const chipClass = (base, level) => ['badge', base, LEVEL_TONES[level]].filter(Boolean).join(' ');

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

export function renderLevelLabel(level, { doc = globalThis.document } = {}) {
  return Object.assign(doc.createElement('span'), { className: chipClass('rd-lbl', level), textContent: LEVEL_WORDS[level] || '' });
}

export function readinessMenuModel(report, { engineLabel }) {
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
  return {
    level: report.level,
    countLine: `${report.counts.passed} of ${report.counts.applicable} checks pass`,
    tools,
    notJudged: engines.filter(([, e]) => !e.used && e.level !== 'locked').map(([n]) => engineLabel(n)),
    failing, passed, ignored,
  };
}

export function readinessAddedToast(msg, { storage = globalThis.localStorage, run } = {}) {
  const key = msg && msg.projectKey;
  if (!key) return null;
  const seenKey = `readiness-toast-seen:${key}`;
  try {
    if (storage && storage.getItem(seenKey)) return null;
    if (storage) storage.setItem(seenKey, '1');
  } catch {}
  return {
    tone: 'warn',
    title: `${msg.name || key} is missing agent instructions for ${msg.engine}`,
    action: { label: 'See what to add', run },
    key: `readiness-${key}`,
    subject: projectSubject(key),
  };
}
