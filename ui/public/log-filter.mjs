const SUB_SEP = ` ${String.fromCodePoint(0x25b8)} `;

export function compileLogFilter(filter) {
  if (!filter) return () => true;
  const level = filter.level || '';
  const source = filter.source || '';
  const hasStep = filter.step !== undefined && filter.step !== '';
  const step = hasStep ? String(filter.step) : '';
  const hasNode = filter.node !== undefined && filter.node !== '';
  const node = hasNode ? String(filter.node) : '';
  const hasExec = filter.execution !== undefined && filter.execution !== '';
  const execution = hasExec ? String(filter.execution) : '';
  const hasCycle = filter.cycle !== undefined && filter.cycle !== '';
  const cycle = hasCycle ? String(filter.cycle) : '';
  const hasSession = filter.session != null && filter.session !== '';
  const session = hasSession ? String(filter.session) : '';
  const members = hasSession && Array.isArray(filter.sessionMembers) ? new Set(filter.sessionMembers.map(String)) : null;
  const term = filter.search ? String(filter.search).toLowerCase() : '';
  return (rec) => {
    if (level && (rec.level || 'info') !== level) return false;
    if (source) {
      const src = rec.source || '';
      if (src !== source && !src.startsWith(source + SUB_SEP)) return false;
    }
    if (hasStep && (rec.stepIndex == null || String(rec.stepIndex) !== step)) return false;
    if (hasNode && (rec.nodeId == null || String(rec.nodeId) !== node)) return false;
    if (hasExec && (rec.executionId == null || String(rec.executionId) !== execution)) return false;
    if (hasCycle && (rec.cycle == null || String(rec.cycle) !== cycle)) return false;
    if (hasSession && rec.session !== session && !(members && rec.nodeId != null && members.has(String(rec.nodeId)))) return false;
    if (term && !String(rec.text || '').toLowerCase().includes(term)
      && !String(rec.desc || '').toLowerCase().includes(term)) return false;
    return true;
  };
}

export function logLineVisible(rec, filter) {
  return compileLogFilter(filter)(rec);
}

export function logFacets(lines) {
  const sources = new Set();
  const levels = new Set();
  const steps = new Set();
  const cycles = new Set();
  const nodes = new Set();
  const executions = new Set();
  for (const rec of lines || []) {
    if (!rec) continue;
    const src = rec.source || '';
    if (src) {
      const sep = src.indexOf(SUB_SEP);
      sources.add(sep === -1 ? src : src.slice(0, sep));
    }
    levels.add(rec.level || 'info');
    if (rec.stepIndex != null) steps.add(rec.stepIndex);
    if (rec.cycle != null) cycles.add(rec.cycle);
    if (rec.nodeId != null) nodes.add(rec.nodeId);
    if (rec.executionId != null) executions.add(rec.executionId);
  }
  return {
    sources: [...sources].sort(),
    levels: [...levels].sort(),
    steps: [...steps].sort((a, b) => a - b),
    cycles: [...cycles].sort((a, b) => a - b),
    nodes: [...nodes].sort(),
    executions: [...executions].sort(),
  };
}
