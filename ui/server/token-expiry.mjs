export const WS_TOKEN_EXPIRED = 4001;
const MAX_TIMER_MS = 2 ** 31 - 1;
export function closeAtTokenExpiry(ws, who, now = Date.now()) {
  if (who?.provider !== 'issuer' || typeof who.exp !== 'number') return null;
  const ms = Math.min(Math.max(0, who.exp * 1000 - now), MAX_TIMER_MS);
  const timer = setTimeout(() => {
    try { ws.close(WS_TOKEN_EXPIRED, 'sign-in token expired'); } catch {}
  }, ms);
  timer.unref?.();
  ws.once('close', () => clearTimeout(timer));
  return timer;
}
