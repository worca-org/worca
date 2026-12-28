export function alreadyApplied(r, msg) {
  const seq = msg && typeof msg.seq === 'number' ? msg.seq : null;
  if (seq === null || !r) return false;
  if (seq <= (r.lastSeq || 0)) return true;
  r.lastSeq = seq;
  return false;
}

export function noteBoot(state, bootId, runsMap) {
  if (!bootId) return;
  if (state.serverBootId && state.serverBootId !== bootId) {
    for (const r of runsMap.values()) r.lastSeq = 0;
  }
  state.serverBootId = bootId;
}
