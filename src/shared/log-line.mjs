export function logLineClass(level, sub) {
  return 'log-line lvl-' + (level || 'info') + (sub ? ' sub-agent' : '');
}

export function logLineTime(ts) {
  const d = ts ? new Date(ts) : new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function logLineText(rec) {
  if (!rec) return '';
  const src = rec.source ? `[${rec.source}] ` : '';
  return `${logLineTime(rec.ts)} ${src}${rec.text == null ? '' : String(rec.text)}`;
}

export function serializeLog(recs) {
  const out = [];
  const state = newCycleState();
  for (const rec of recs || []) {
    if (!rec) continue;
    const sep = cycleSeparatorBefore(state, rec);
    if (sep) out.push(`── ${sep} ──`);
    out.push(logLineText(rec));
  }
  return out.join('\n');
}

export function projectLogRecord(rec) {
  return {
    source: rec.source, level: rec.level, text: rec.text, ts: rec.ts, sub: !!rec.sub,
    ...(rec.stepIndex != null ? { stepIndex: rec.stepIndex } : {}),
    ...(rec.cycle != null ? { cycle: rec.cycle } : {}),
    ...(rec.nodeId != null ? { nodeId: rec.nodeId } : {}),
    ...(rec.executionId != null ? { executionId: rec.executionId } : {}),
    ...(rec.stream ? { stream: rec.stream } : {}),
    ...(rec.path != null ? { path: rec.path } : {}),
    ...(rec.kind != null ? { kind: rec.kind } : {}),
    ...(typeof rec.desc === 'string' && rec.desc ? { desc: rec.desc } : {}),
    ...(typeof rec.session === 'string' && rec.session ? { session: rec.session } : {}),
  };
}

export const THINKING_KIND = 'thinking';

export function isThinkingRec(rec) {
  return rec?.kind === THINKING_KIND && rec.level !== 'artifact';
}

export function plainMarkdownLine(line) {
  let s = String(line ?? '').trim();
  if (/^[-*_=#]+$/.test(s)) return '';
  s = s.replace(/^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/, '');
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1').replace(/`([^`]+)`/g, '$1');
  s = s.replace(/(^|[^\w*])\*([^*\s](?:[^*]*[^*\s])?)\*(?![\w*])/g, '$1$2');
  s = s.replace(/(^|[^\w])_([^_\s](?:[^_]*[^_\s])?)_(?![\w])/g, '$1$2');
  return s.trim();
}

export function thinkingExcerpt(text, max = 120) {
  if (typeof text !== 'string') return '';
  let first = '';
  for (const l of text.split('\n')) { first = plainMarkdownLine(l); if (first) break; }
  return first.length > max ? `${first.slice(0, max)}…` : first;
}

export function compactLogText(rec) {
  if (isThinkingRec(rec)) return `Thinking: ${thinkingExcerpt(rec.text)}`;
  return rec?.text;
}

export function newCycleState() {
  return new Map();
}

export function cycleSeparatorBefore(highestCycleByNode, rec) {
  if (!rec || rec.cycle == null || !(highestCycleByNode instanceof Map)) return null;
  const nodeId = rec.nodeId == null ? '' : String(rec.nodeId);
  const cycle = Number(rec.cycle);
  if (!Number.isFinite(cycle)) return null;
  const highest = highestCycleByNode.get(nodeId);
  highestCycleByNode.set(nodeId, highest == null ? cycle : Math.max(highest, cycle));
  return highest == null || cycle <= highest ? null : `Cycle ${rec.cycle}`;
}
