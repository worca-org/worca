import { DIRECTION_MAX_CHARS } from '../../src/shared/run-limits.mjs';

export const PINPOINT_ACTIONS = Object.freeze({
  chat: [['copy', 'Copy', 'C', false], ['explain', 'Explain', 'E', true], ['alts', 'Alternatives', 'A', true], ['disagree', 'Disagree', 'D', true], ['quote', 'Quote in reply', 'Q', false]],
  artifact: [['copy', 'Copy', 'C', false], ['explain', 'Explain', 'E', true], ['alts', 'Alternatives', 'A', true], ['disagree', 'Disagree', 'D', true], ['note', 'Note', 'N', true], ['|'], ['send', 'Send to chat', 'S', false]],
  diff: [['copy', 'Copy', 'C', false], ['explain', 'Explain', 'E', true], ['alts', 'Alternatives', 'A', true], ['comment', 'Comment', 'M', true], ['|'], ['send', 'Send to chat', 'S', false]],
  web: [['copy', 'Copy', 'C', false], ['explain', 'Explain', 'E', true], ['alts', 'Alternatives', 'A', true], ['|'], ['send', 'Send to chat', 'S', false]],
});

export const DISAGREE_REASONS = Object.freeze(['Too risky', 'Out of scope', 'Simpler please', 'Wrong assumption']);

export const PENDING_KINDS = Object.freeze({ disagree: 'Disagree', alt: 'Alternative', note: 'Note' });

export const QUOTE_MAX = 2000;
export const CONTEXT_MAX = 6000;

export const normText = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

export function shortText(s, n = 46) {
  const t = normText(s);
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
}

export function clipQuote(s) {
  const t = String(s ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/^\n+|\n+$/g, '');
  return t.length > QUOTE_MAX ? `${t.slice(0, QUOTE_MAX - 1).trimEnd()}…` : t;
}

export function contextAround(full, start, end, max = CONTEXT_MAX) {
  const text = String(full ?? '');
  if (text.length <= max) return text;
  const s = Math.max(0, Math.min(start, text.length));
  const e = Math.max(s, Math.min(end, text.length));
  let a = Math.max(0, s - Math.floor(Math.max(0, max - (e - s)) / 2));
  let b = a + max;
  if (b > text.length) { b = text.length; a = Math.max(0, b - max); }
  const lead = a > 0 ? text.indexOf(' ', a) : a;
  const tail = b < text.length ? text.lastIndexOf(' ', b) : b;
  const from = lead > -1 && lead < s ? lead + 1 : a;
  const to = tail > e ? tail : b;
  return `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
}

const FROM_RE = /^From (.+):$/;

export function formatQuotedMessage(quote, text) {
  const q = clipQuote(quote && quote.text);
  const body = String(text ?? '').trim();
  if (!q) return body;
  const src = normText(quote.src);
  const lines = [...(src ? [`From ${src.replace(/:+$/, '')}:`] : []), ...q.split('\n')];
  return `${lines.map((l) => (l ? `> ${l}` : '>')).join('\n')}${body ? `\n\n${body}` : ''}`;
}

export function parseQuotedMessage(text) {
  const s = String(text ?? '');
  const lines = s.split('\n');
  let i = 0;
  while (i < lines.length && /^>( |$)/.test(lines[i])) i += 1;
  if (!i || (i < lines.length && lines[i].trim())) return { quote: null, rest: s };
  const q = lines.slice(0, i).map((l) => l.replace(/^> ?/, ''));
  const from = FROM_RE.exec(q[0] || '');
  const src = from ? from[1] : '';
  const quoted = (from ? q.slice(1) : q).join('\n').trim();
  if (!quoted) return { quote: null, rest: s };
  return { quote: { text: quoted, src }, rest: lines.slice(i).join('\n').trim() };
}

export function disagreeText(reason, text) {
  const r = normText(reason);
  const t = String(text ?? '').trim();
  if (r && t) return `I disagree (${r.toLowerCase()}): ${t}`;
  if (r) return `I disagree: ${r.toLowerCase()}.`;
  return t ? `I disagree: ${t}` : '';
}

export function useAltText(alt) {
  const title = normText(alt && alt.title);
  const detail = normText(alt && alt.detail);
  return detail ? `Use this instead: ${title} — ${detail}` : `Use this instead: ${title}`;
}

export const trayKey = (runId, rel) => `worca.pinpoint.${runId}::${rel}`;

export function readTray(raw) {
  let v = null;
  try { v = JSON.parse(raw || 'null'); } catch { v = null; }
  const items = v && Array.isArray(v.items) ? v.items : [];
  const ok = items.filter((p) => p && typeof p.quote === 'string' && p.quote && PENDING_KINDS[p.kind] && Number.isInteger(p.n));
  return { items: ok, seq: Math.max(Number.isInteger(v?.seq) ? v.seq : 0, ...ok.map((p) => p.n), 0) };
}

export function addTrayItem(tray, { kind, quote, at = null, text = '' }) {
  const n = tray.seq + 1;
  return { items: [...tray.items, { n, kind, quote: clipQuote(quote), ...(Number.isInteger(at) ? { at } : {}), text: String(text ?? '').trim() }], seq: n };
}

export const removeTrayItem = (tray, n) => ({ items: tray.items.filter((p) => p.n !== n), seq: tray.seq });

export function trayDirection(items, file) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return '';
  const head = `Feedback on ${file || 'the artifact'} — please revise and address each point:`;
  const line = (p, i, qmax) => `${i + 1}. ${PENDING_KINDS[p.kind]} on “${shortText(p.quote, qmax)}”${p.text ? `: ${normText(p.text)}` : ''}`;
  for (const qmax of [400, 160, 60]) {
    const out = [head, ...list.map((p, i) => line(p, i, qmax))].join('\n');
    if (out.length <= DIRECTION_MAX_CHARS) return out;
  }
  const kept = [];
  let len = head.length;
  for (let i = 0; i < list.length; i++) {
    const l = line(list[i], i, 60);
    if (len + l.length + 1 + 40 > DIRECTION_MAX_CHARS) break;
    kept.push(l);
    len += l.length + 1;
  }
  const out = [head, ...kept, `(${list.length - kept.length} more not included)`].join('\n');
  return out.length <= DIRECTION_MAX_CHARS ? out : out.slice(0, DIRECTION_MAX_CHARS);
}

export function diffCommentBody(quote, text) {
  const q = clipQuote(quote);
  const t = String(text ?? '').trim();
  if (!q) return t;
  return `${q.split('\n').map((l) => `> \`${l.replace(/`/g, 'ˋ')}\``).join('\n')}${t ? `\n\n${t}` : ''}`;
}

export function quoteOfCommentBody(body) {
  const lines = String(body ?? '').split('\n');
  const q = [];
  for (const l of lines) {
    const m = /^> `(.*)`$/.exec(l);
    if (!m) break;
    q.push(m[1].replace(/ˋ/g, '`'));
  }
  return q.join('\n');
}

export const openFixComments = (comments) => (Array.isArray(comments) ? comments : []).filter((c) => c && !c.parentId && !c.resolved && !c.sentRunId);

export function fixRunRequest(comments, runId) {
  const refs = comments.map((c) => `- [diff comment ${c.id} — ${c.path}:${c.line} (${c.side})] ${shortText(c.body, 120)}`);
  return `Propose a fix run for run ${runId} that addresses these diff comments (pass their ids as commentIds):\n${refs.join('\n')}`;
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

export function lineRect(rects, backward = false) {
  const rs = [...(rects || [])].filter((r) => r && r.width > 0.5 && r.height > 0.5);
  if (!rs.length) return null;
  const pick = backward ? rs[0] : rs[rs.length - 1];
  const mid = pick.top + pick.height / 2;
  const same = rs.filter((r) => Math.abs(r.top + r.height / 2 - mid) < Math.max(6, pick.height / 2));
  const left = Math.min(...same.map((r) => r.left));
  const right = Math.max(...same.map((r) => r.right));
  return { left, right, width: right - left, top: Math.min(...same.map((r) => r.top)), bottom: Math.max(...same.map((r) => r.bottom)) };
}

export function placeBar(r, { w, h }, view) {
  const cx = r.left + r.width / 2;
  const left = clamp(cx - w / 2, view.left + 8, Math.max(view.left + 8, view.right - w - 8));
  const below = r.top - view.top < 48 + h / 2;
  return { left, top: below ? r.bottom + 10 : r.top - h - 10, below, arrow: clamp(cx - left, 14, w - 14) };
}

export function placePop(r, { w, h }, view) {
  const cx = r.left + r.width / 2;
  const left = clamp(cx - w / 2, view.left + 8, Math.max(view.left + 8, view.right - w - 8));
  const above = r.bottom + 10 + h > view.bottom && r.top - view.top > view.bottom - r.bottom;
  return { left, top: above ? Math.max(view.top + 8, r.top - 10 - h) : r.bottom + 10, above, arrow: clamp(cx - left, 16, w - 16) };
}

export function findQuote(full, quote, at = 0) {
  const text = String(full ?? '');
  const q = String(quote ?? '');
  if (!q) return { index: -1, length: 0 };
  let best = -1;
  for (let i = text.indexOf(q); i > -1; i = text.indexOf(q, i + 1)) if (best < 0 || Math.abs(i - at) < Math.abs(best - at)) best = i;
  if (best > -1) return { index: best, length: q.length };
  const words = normText(q).split(' ').filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return { index: -1, length: 0 };
  const m = new RegExp(words.join('\\s+')).exec(text);
  return m ? { index: m.index, length: m[0].length } : { index: -1, length: 0 };
}

export function normalizeAlternatives(list) {
  const tones = new Set(['ok', 'warn', 'bad']);
  return (Array.isArray(list) ? list : []).map((a) => ({
    title: normText(a && a.title).slice(0, 120),
    detail: String((a && a.detail) ?? '').trim().slice(0, 600),
    tradeoffs: (Array.isArray(a && a.tradeoffs) ? a.tradeoffs : [])
      .map((t) => ({ tone: tones.has(t && t.tone) ? t.tone : 'warn', text: normText(t && t.text).slice(0, 60) }))
      .filter((t) => t.text).slice(0, 3),
  })).filter((a) => a.title).slice(0, 3);
}
