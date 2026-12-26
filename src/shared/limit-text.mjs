export const LIMIT_RESUME_MARGIN_MS = 5 * 60_000;

export function untilText(ms) {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  if (min < 1) return 'under a minute';
  const h = Math.floor(min / 60);
  return h ? `${h}h ${min % 60}m` : `${min}m`;
}
