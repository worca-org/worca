import { SEND_BACKOFF_DELAYS } from './segments.mjs';

export function splitText(text, limit, { preferNewline = true } = {}) {
  const s = String(text ?? '');
  if (s.length <= limit) return [s];
  const chunks = [];
  let rest = s;
  while (rest.length > limit) {
    let cut = limit;
    if (preferNewline) {
      const nl = rest.lastIndexOf('\n', limit - 1);
      if (nl > limit / 2) cut = nl + 1;
    }
    const cc = rest.charCodeAt(cut - 1);
    if (cc >= 0xd800 && cc <= 0xdbff && cut > 1) cut -= 1;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  chunks.push(rest);
  return chunks;
}

export function sendError(kind, message, retryAfterMs) {
  const e = new Error(message);
  e.kind = kind;
  if (Number.isFinite(retryAfterMs)) e.retryAfterMs = retryAfterMs;
  return e;
}

export async function withRetryLadder(attempt, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
  let lastRetryMs = 0;
  for (let i = 0; i <= SEND_BACKOFF_DELAYS.length; i++) {
    const out = await attempt(i);
    if (!out || !Number.isFinite(out.retryAfterMs)) return out;
    lastRetryMs = out.retryAfterMs || SEND_BACKOFF_DELAYS[Math.min(i, SEND_BACKOFF_DELAYS.length - 1)];
    if (i === SEND_BACKOFF_DELAYS.length) break;
    await sleep(lastRetryMs);
  }
  throw sendError('rate-limit', 'platform rate limit persisted after retries', lastRetryMs);
}
