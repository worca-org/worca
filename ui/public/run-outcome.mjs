export function openIssueCount(st) {
  const list = Array.isArray(st?.openIssues) ? st.openIssues : [];
  return list.reduce((n, o) => n + (Number(o?.count) || 0), 0);
}

export function outcomeNote(st) {
  if (!st || st.status !== 'done') return null;
  const n = Number.isFinite(st.openIssueCount) ? st.openIssueCount : openIssueCount(st);
  if (n > 0) {
    return {
      text: `${n} open issue${n === 1 ? '' : 's'}`,
      title: 'A review loop ran out of cycles with blocking issues still open, and the run continued past them',
    };
  }
  if (st.endReached === false) {
    return { text: 'End not reached', title: 'The run went quiet before its End card fired; part of the graph did not run' };
  }
  return null;
}
