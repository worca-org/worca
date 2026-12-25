// ui/server/token-expiry.mjs — closing a socket when the sign-in token it was opened with expires.

// A socket opened with an issuer's identity token closes when that token expires. The client
// reconnects at once through the gate in front, which checks the session again and hands over a
// fresh token, so access that ended (a removed member, a revoked session) ends for open tabs too.
// Cloudflare Access tokens are not short-lived per request, so those sockets stay as they were.
export const WS_TOKEN_EXPIRED = 4001;
const MAX_TIMER_MS = 2 ** 31 - 1;
export function closeAtTokenExpiry(ws, who, now = Date.now()) {
  if (who?.provider !== 'issuer' || typeof who.exp !== 'number') return null;
  const ms = Math.min(Math.max(0, who.exp * 1000 - now), MAX_TIMER_MS);
  const timer = setTimeout(() => {
    try { ws.close(WS_TOKEN_EXPIRED, 'sign-in token expired'); } catch { /* already closing */ }
  }, ms);
  timer.unref?.();
  ws.once('close', () => clearTimeout(timer));
  return timer;
}
