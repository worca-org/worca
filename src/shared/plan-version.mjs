export function planVersionOf(relPath) {
  return Number(/-v(\d+)\.md$/.exec(String(relPath || ''))?.[1] || 1);
}
