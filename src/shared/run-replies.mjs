function isRunEventRow(row) {
  return !!row && row.role === 'user' && Array.isArray(row.blocks)
    && row.blocks.some((b) => b && b.kind === 'notice' && b.synthetic === true && b.event === 'run');
}

export function isSilentRunReply(row, prev) {
  if (!row || row.role !== 'assistant' || row.status !== 'done') return false;
  if (typeof row.text === 'string' && row.text.trim()) return false;
  if ((Array.isArray(row.blocks) ? row.blocks : []).some((b) => b && b.kind === 'card')) return false;
  return isRunEventRow(prev);
}
