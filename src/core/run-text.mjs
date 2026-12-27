import { redactHead, redactTail } from './ask/redact.mjs';

export const ERR_STREAM = Object.freeze({ stream: 'err' });

export function errDetail(res, max = 200) {
  const text = (res?.stderr || '').trim().replace(/\s+/g, ' ');
  return text ? `: ${clipMiddle(text, max)}` : '';
}

export function errStreamAttr(stderrText, extra = null) {
  if (!(stderrText && String(stderrText).trim())) return extra;
  return extra ? { ...extra, ...ERR_STREAM } : ERR_STREAM;
}

export function firstLine(text) {
  if (!text) return '';
  for (const line of String(text).split(/\r?\n/)) {
    const t = line.replace(/^#+\s*/, '').trim();
    if (t) return t;
  }
  return '';
}

export function clip(text, n) {
  if (!text) return '';
  const s = String(text).replace(/\s+/g, ' ').trim();
  return s.length > n ? redactHead(s, n - 1) + '…' : s;
}

export function clipMiddle(text, n) {
  if (!text) return '';
  const s = String(text).replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  const head = Math.floor((n - 1) / 3);
  return redactHead(s, head) + '…' + redactTail(s, n - 1 - head);
}

const ANSWER_SOURCE = Symbol('answer source');
export const answersFrom = (source, payload) => Object.defineProperty({ ...payload }, ANSWER_SOURCE, { value: source });
export const answerSourceOf = (payload) => (payload?.[ANSWER_SOURCE] ? { source: payload[ANSWER_SOURCE] } : {});

export function autoChoice(q) {
  const opts = (q && Array.isArray(q.options) ? q.options : []).filter((o) => typeof o === 'string' && o.trim());
  if (typeof q?.recommended === 'string' && opts.includes(q.recommended)) return q.recommended;
  return opts[0] || 'auto';
}

export function autoAnswerPayload(q) {
  switch (q?.kind) {
    case 'clarify': case 'questions': return { answers: (q.questions || []).map((x) => ({ id: x.id, choice: autoChoice(x) })) };
    case 'form': return { form: q.form, version: q.version, values: q.autoValues || {} };
    case 'recovery': return { decision: 'pause' };
    case 'workflow': return { decision: 'accept', name: q.workflow?.name, nodes: {} };
    default: return { decision: 'continue' };
  }
}

export function describeApiRetry(e) {
  const secs = (ms) => `${(Number(ms) / 1000).toFixed(1)}s`;
  const category = typeof e.reason === 'string' && e.reason ? e.reason : 'unknown';
  let reason = e.httpStatus != null
    ? `${category} (HTTP ${e.httpStatus})`
    : category === 'unknown' ? 'no HTTP response (timeout or connection error)' : category;
  if (Number.isFinite(e.waitedMs)) reason += ` after ${secs(e.waitedMs)}`;
  const of = Number.isFinite(e.maxRetries) ? `/${e.maxRetries}` : '';
  const wait = Number.isFinite(e.delayMs) ? ` in ${secs(e.delayMs)}` : '';
  return `API call failed: ${reason}; retry ${e.attempt ?? '?'}${of}${wait}`;
}

export function normalizeClarifyAnswer(payload, questions) {
  if (payload && typeof payload === 'object' && typeof payload.form === 'string' && payload.values) return [];
  const arr = Array.isArray(payload?.answers)
    ? payload.answers
    : Array.isArray(payload)
      ? payload
      : [];
  const byId = new Map();
  for (const a of arr) {
    if (a && a.id != null) byId.set(String(a.id), String(a.choice ?? ''));
  }
  return (questions || []).map((q) => ({
    id: q.id,
    choice: byId.has(q.id)
      ? byId.get(q.id)
      : (q.options && q.options.find((o) => o && o.trim())) || '',
    ...(byId.has(q.id) ? {} : { defaulted: true }),
  }));
}
